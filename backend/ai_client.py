from __future__ import annotations
import json
import logging
import os
import subprocess
import time
from pathlib import Path

from backend.schema import Tag

log = logging.getLogger("depserver")

_TAG_VALUES = [t.value for t in Tag]
_TIMEOUT = 120  # seconds


def _run_claude(prompt: str, system: str) -> dict:
    """Run claude CLI in non-interactive mode and return the parsed JSON result."""
    cmd = [
        "claude", "-p",
        "--system-prompt", system,
        "--output-format", "json",
        "--model", "haiku",
    ]
    # Strip ANTHROPIC_API_KEY so the claude CLI uses OAuth session auth
    # rather than attempting (and failing) API-key auth.
    env = {k: v for k, v in os.environ.items() if k != "ANTHROPIC_API_KEY"}
    t0 = time.time()
    result = subprocess.run(
        cmd,
        input=prompt,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=_TIMEOUT,
        env=env,
    )
    log.debug("claude CLI returned in %.2fs (exit %d)", time.time() - t0, result.returncode)
    if result.returncode != 0:
        raise RuntimeError(f"claude CLI error: {result.stderr.strip() or result.stdout.strip()}")
    outer = json.loads(result.stdout)
    if outer.get("is_error"):
        raise RuntimeError(f"claude error: {outer.get('result', 'unknown')}")
    raw = outer.get("result", "").strip()
    # Strip markdown code fences if present
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
    if not raw:
        raise RuntimeError(f"Empty result from claude. Full output: {result.stdout[:500]}")
    return json.loads(raw)


class AIClient:
    """Uses the claude CLI for inference — works with Claude Code subscription auth."""

    def __init__(self, broadcast=None):
        self._broadcast = broadcast or (lambda e: None)

    def tag_and_summarize(
        self,
        path: Path,
        content_snippet: str,
        imports: list[str],
        exports: list[str],
    ) -> tuple[list[str], str]:
        prompt = (
            f"File: {path}\n"
            f"Imports: {', '.join(imports[:20]) or 'none'}\n"
            f"Exports: {', '.join(exports[:20]) or 'none'}\n\n"
            f"Content (first 2000 chars):\n{content_snippet[:2000]}"
        )
        system = (
            f"Classify the source file. "
            f"Reply with ONLY a raw JSON object — no markdown, no explanation. "
            f'Example: {{"tags": ["API"], "summary": "Handles authentication."}} '
            f"Valid tags: {_TAG_VALUES}"
        )
        t0 = time.time()
        self._broadcast({"type": "ai_start", "op": "tag", "file": path.name, "ts": t0})
        try:
            data = _run_claude(prompt, system)
            tags = [t for t in data.get("tags", []) if t in _TAG_VALUES]
            summary = data.get("summary", "")
            self._broadcast({"type": "ai_done", "op": "tag", "file": path.name,
                             "tags": tags, "elapsed": round(time.time() - t0, 2), "ts": time.time()})
            return tags, summary
        except Exception as e:
            self._broadcast({"type": "ai_error", "op": "tag", "file": path.name,
                             "error": str(e), "elapsed": round(time.time() - t0, 2), "ts": time.time()})
            return [], ""

    def ai_select(self, query: str, graph_summary: dict) -> list[str]:
        """Return node IDs that best match the natural-language query."""
        nodes_compact = {
            nid: {
                "path": n.get("path"),
                "tags": n.get("tags"),
                "node_type": n.get("node_type"),
                "summary": n.get("summary"),
            }
            for nid, n in graph_summary.get("nodes", {}).items()
        }
        prompt = (
            f'Query: "{query}"\n\n'
            f"Nodes (id → details):\n{json.dumps(nodes_compact, indent=2)}"
        )
        system = (
            "You are a code-analysis assistant. Given dependency graph nodes and a query, "
            "return the exact node IDs (the keys) that best match. "
            "Reply with ONLY a raw JSON object — no markdown, no explanation. "
            'Example: {"node_ids": ["src/foo.js", "src/bar.js"]}'
        )
        data = _run_claude(prompt, system)
        return data.get("node_ids", [])
