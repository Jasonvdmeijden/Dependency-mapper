from __future__ import annotations
import logging
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from flask import Flask, jsonify, request
from flask.wrappers import Response
from flask_sock import Sock
from server.api import ws_manager
from server.api.file_api import (
    read_file, write_file, stat_file, latest_output, MAX_UPLOAD_BYTES, OUTPUT_DIR
)

app = Flask(__name__)
sock = Sock(app)


@sock.route("/ws")
def ws_handler(ws):
    ws_manager.register(ws)
    try:
        while True:
            ws.receive(timeout=30)
    except Exception:
        pass
    finally:
        ws_manager.unregister(ws)


_LOG_FILE = OUTPUT_DIR / "server.log"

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


@app.before_request
def handle_preflight():
    if request.method == "OPTIONS":
        return jsonify({}), 200


@app.route("/health", methods=["GET"])
def health():
    return jsonify({"status": "ok"})


@app.route("/schema/version", methods=["GET"])
def schema_version():
    from analyzer.analysis.graph_builder import CURRENT_SCHEMA_VERSION
    return jsonify({"version": CURRENT_SCHEMA_VERSION})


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
    except (ImportError, RuntimeError, OSError) as e:
        return jsonify({"error": str(e)}), 500


@app.route("/output/latest", methods=["GET"])
def route_latest_output():
    content, file_path, err, status = latest_output(OUTPUT_DIR)
    if err:
        return jsonify({"error": err}), status
    return content, 200, {"Content-Type": "application/json", "X-File-Path": file_path}


@app.route("/file/stat", methods=["GET"])
def file_stat():
    mtime, err, status = stat_file(request.args.get("path", ""))
    if err:
        return jsonify({"error": err}), status
    return jsonify({"mtime": mtime})


@app.route("/file", methods=["GET"])
def serve_file():
    content, err, status = read_file(request.args.get("path", ""))
    if err:
        return jsonify({"error": err}), status
    return content, 200, {"Content-Type": "application/json"}


@app.route("/file", methods=["PUT"])
def route_write_file():
    ok, err, status = write_file(
        request.args.get("path", ""),
        request.get_data(as_text=True),
        request.content_length or 0,
    )
    if err:
        return jsonify({"error": err}), status
    return jsonify({"ok": ok}), 200


@app.route("/analyze", methods=["POST", "OPTIONS"])
def analyze():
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
    output_path = OUTPUT_DIR / f"{name}.json"

    log.info("Analysis started — entries: %s  no_ai=%s", [f.name for f in entry_files], no_ai)
    t0 = time.time()
    ws_manager.broadcast({"type": "ai_start", "op": "analyze",
                   "entries": [f.name for f in entry_files], "ts": t0})
    try:
        from analyzer.analysis.analyzer import Analyzer

        ai_client = None
        if not no_ai:
            try:
                from ai.client import AIClient
                ai_client = AIClient(broadcast=ws_manager.broadcast)
            except EnvironmentError as e:
                log.warning("AI client unavailable: %s", e)

        analyzer = Analyzer(ai_client=ai_client, use_ai=not no_ai and ai_client is not None)
        graph = analyzer.run(entry_files, output_path)

        elapsed = round(time.time() - t0, 2)
        log.info("Analysis complete — %d nodes, %d edges -> %s", graph.metadata.total_nodes, graph.metadata.total_edges, output_path.name)
        ws_manager.broadcast({"type": "ai_done", "op": "analyze",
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
        ws_manager.broadcast({"type": "ai_error", "op": "analyze",
                       "error": str(e), "elapsed": elapsed, "ts": time.time()})
        return jsonify({"error": str(e)}), 500


@app.route("/ai/select", methods=["POST", "OPTIONS"])
def ai_select():
    body = request.get_json(force=True)
    query: str = body.get("query", "").strip()
    graph_summary: dict = body.get("graph", {})
    node_count = len(graph_summary.get("nodes", {}))

    if not query:
        return jsonify({"error": "query is required"}), 400

    log.info("AI select — query: %r  nodes: %d", query, node_count)
    t0 = time.time()
    ws_manager.broadcast({"type": "ai_start", "op": "select", "query": query, "ts": t0})
    try:
        from ai.client import AIClient
        client = AIClient()
        node_ids = client.ai_select(query, graph_summary)
        elapsed = round(time.time() - t0, 2)
        log.info("AI select returned %d node(s): %s", len(node_ids), node_ids[:10])
        ws_manager.broadcast({"type": "ai_done", "op": "select", "query": query,
                       "node_ids": node_ids, "elapsed": elapsed, "ts": time.time()})
        return jsonify({"node_ids": node_ids})
    except Exception as e:
        elapsed = round(time.time() - t0, 2)
        log.exception("AI select failed: %s", e)
        ws_manager.broadcast({"type": "ai_error", "op": "select", "query": query,
                       "error": str(e), "elapsed": elapsed, "ts": time.time()})
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    port = 5174
    log.info("Dependency Chart backend starting on http://localhost:%d", port)
    app.run(host="localhost", port=port, debug=False, threaded=True)
