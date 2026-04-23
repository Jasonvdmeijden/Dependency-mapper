from __future__ import annotations
import json
import logging
import os
import re
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from flask import Flask, jsonify, request
from flask.wrappers import Response
from flask_sock import Sock

app = Flask(__name__)
sock = Sock(app)

# ── WebSocket broadcast ───────────────────────────────────────
_ws_clients: set = set()
_ws_lock = threading.Lock()

def _ws_broadcast(event: dict) -> None:
    threading.Thread(target=_ws_broadcast_sync, args=(event,), daemon=True).start()


def _ws_broadcast_sync(event: dict) -> None:
    global _ws_clients
    payload = json.dumps(event)
    with _ws_lock:
        dead = set()
        for client in _ws_clients:
            try:
                client.send(payload)
            except Exception:
                dead.add(client)
        _ws_clients -= dead

@sock.route("/ws")
def ws_handler(ws):
    with _ws_lock:
        _ws_clients.add(ws)
    try:
        while True:
            ws.receive(timeout=30)
    except Exception:
        pass
    finally:
        with _ws_lock:
            _ws_clients.discard(ws)


_OUTPUT_DIR = Path(__file__).parent.parent / "output"
_LOG_FILE = Path(__file__).parent.parent / "output" / "server.log"
_OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    handlers=[
        logging.StreamHandler(sys.stdout),
        logging.FileHandler(_LOG_FILE, encoding="utf-8"),
    ],
)
log = logging.getLogger("depserver")


def _add_cors(response: Response) -> Response:
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, OPTIONS"
    response.headers["Access-Control-Expose-Headers"] = "X-File-Path"
    return response


app.after_request(_add_cors)


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok"})


@app.route("/browse", methods=["GET"])
def browse_files():
    try:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        root.wm_attributes("-topmost", 1)
        files = filedialog.askopenfilenames(
            title="Select entry files",
            filetypes=[
                ("Source files", "*.js *.jsx *.ts *.tsx *.py *.java *.kt"),
                ("All files", "*.*"),
            ],
        )
        root.destroy()
        return jsonify({"files": list(files)})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/output/latest", methods=["GET"])
def latest_output():
    files = sorted(
        _OUTPUT_DIR.glob("*.json"),
        key=lambda f: f.stat().st_mtime,
        reverse=True,
    )
    if not files:
        return jsonify({"error": "no output files found"}), 404
    latest = files[0]
    try:
        return latest.read_text(encoding="utf-8"), 200, {
            "Content-Type": "application/json",
            "X-File-Path": str(latest),
        }
    except OSError as e:
        return jsonify({"error": str(e)}), 500


@app.route("/file/stat", methods=["GET"])
def file_stat():
    path_str = request.args.get("path", "")
    if not path_str:
        return jsonify({"error": "path query param required"}), 400
    path = Path(path_str)
    if not path.is_file():
        return jsonify({"error": "not found"}), 404
    return jsonify({"mtime": path.stat().st_mtime})


@app.route("/file", methods=["GET"])
def serve_file():
    path_str = request.args.get("path", "")
    if not path_str:
        return jsonify({"error": "path query param required"}), 400
    path = Path(path_str)
    if not path.is_file():
        return jsonify({"error": f"File not found: {path}"}), 404
    try:
        return path.read_text(encoding="utf-8"), 200, {"Content-Type": "application/json"}
    except OSError as e:
        return jsonify({"error": str(e)}), 500


@app.route("/file", methods=["PUT"])
def write_file():
    path_str = request.args.get("path", "")
    if not path_str:
        return jsonify({"error": "path query param required"}), 400
    path = Path(path_str)
    if not path.is_file():
        return jsonify({"error": f"File not found: {path}"}), 404
    try:
        path.write_text(request.get_data(as_text=True), encoding="utf-8")
        return jsonify({"ok": True}), 200
    except OSError as e:
        return jsonify({"error": str(e)}), 500


@app.route("/analyze", methods=["POST", "OPTIONS"])
def analyze():
    if request.method == "OPTIONS":
        return jsonify({}), 200

    body = request.get_json(force=True)
    entry_paths_raw: list[str] = body.get("entry_files", [])
    no_ai: bool = bool(body.get("no_ai", False))

    if not entry_paths_raw:
        return jsonify({"error": "entry_files is required"}), 400

    entry_files: list[Path] = []
    missing: list[str] = []
    for p in entry_paths_raw:
        resolved = Path(p.strip())
        if not resolved.is_file():
            missing.append(str(resolved))
        else:
            entry_files.append(resolved)

    if missing:
        log.warning("Analysis requested but files not found: %s", missing)
        return jsonify({"error": f"Files not found: {missing}"}), 400

    stems = [re.sub(r"[^\w-]", "", f.stem.replace(" ", "-")) for f in entry_files]
    name = "-".join(s for s in stems if s)[:60] or "graph"
    output_path = _OUTPUT_DIR / f"{name}.json"

    log.info("Analysis started — entries: %s  no_ai=%s", [f.name for f in entry_files], no_ai)
    t0 = time.time()
    _ws_broadcast({"type": "ai_start", "op": "analyze",
                   "entries": [f.name for f in entry_files], "ts": t0})
    try:
        from backend.analyzer import Analyzer

        ai_client = None
        if not no_ai:
            try:
                from backend.ai_client import AIClient
                ai_client = AIClient(broadcast=_ws_broadcast)
            except EnvironmentError as e:
                log.warning("AI client unavailable: %s", e)

        analyzer = Analyzer(ai_client=ai_client, use_ai=not no_ai and ai_client is not None)
        graph = analyzer.run(entry_files, output_path)

        elapsed = round(time.time() - t0, 2)
        log.info("Analysis complete — %d nodes, %d edges -> %s", graph.metadata.total_nodes, graph.metadata.total_edges, output_path.name)
        _ws_broadcast({"type": "ai_done", "op": "analyze",
                       "nodes": graph.metadata.total_nodes,
                       "edges": graph.metadata.total_edges,
                       "elapsed": elapsed, "ts": time.time()})
        return jsonify({
            "output_file": str(output_path),
            "nodes": graph.metadata.total_nodes,
            "edges": graph.metadata.total_edges,
        })
    except Exception as e:
        elapsed = round(time.time() - t0, 2)
        log.exception("Analysis failed: %s", e)
        _ws_broadcast({"type": "ai_error", "op": "analyze",
                       "error": str(e), "elapsed": elapsed, "ts": time.time()})
        return jsonify({"error": str(e)}), 500


@app.route("/ai/select", methods=["POST", "OPTIONS"])
def ai_select():
    if request.method == "OPTIONS":
        return jsonify({}), 200

    body = request.get_json(force=True)
    query: str = body.get("query", "").strip()
    graph_summary: dict = body.get("graph", {})
    node_count = len(graph_summary.get("nodes", {}))

    if not query:
        return jsonify({"error": "query is required"}), 400

    log.info("AI select — query: %r  nodes: %d", query, node_count)
    t0 = time.time()
    _ws_broadcast({"type": "ai_start", "op": "select", "query": query, "ts": t0})
    try:
        from backend.ai_client import AIClient
        client = AIClient()
        node_ids = client.ai_select(query, graph_summary)
        elapsed = round(time.time() - t0, 2)
        log.info("AI select returned %d node(s): %s", len(node_ids), node_ids[:10])
        _ws_broadcast({"type": "ai_done", "op": "select", "query": query,
                       "node_ids": node_ids, "elapsed": elapsed, "ts": time.time()})
        return jsonify({"node_ids": node_ids})
    except Exception as e:
        elapsed = round(time.time() - t0, 2)
        log.exception("AI select failed: %s", e)
        _ws_broadcast({"type": "ai_error", "op": "select", "query": query,
                       "error": str(e), "elapsed": elapsed, "ts": time.time()})
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    port = 5174
    log.info("Dependency Chart backend starting on http://localhost:%d", port)
    app.run(host="localhost", port=port, debug=False, threaded=True)
