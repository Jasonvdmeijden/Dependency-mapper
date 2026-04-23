from __future__ import annotations
import json
from pathlib import Path
from backend.parsers.base import AbstractParser
from backend.schema import NodeImport


class AIFallbackParser(AbstractParser):
    def __init__(self, client) -> None:
        self._client = client

    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")[:8000]
        except OSError:
            return [], []

        prompt = (
            f"Analyse this {path.suffix} file and extract its imports and exports.\n"
            "Return ONLY valid JSON with this exact shape:\n"
            '{"imports": [{"type": "internal"|"external", "path": "..."|null, "module": "..."|null}], "exports": ["name"]}\n\n'
            f"File path: {path}\n\nContent:\n{src}"
        )

        try:
            response = self._client.messages.create(
                model="claude-sonnet-4-6",
                max_tokens=1024,
                messages=[{"role": "user", "content": prompt}],
            )
            raw = response.content[0].text.strip()
            # Strip markdown fences if present
            if raw.startswith("```"):
                raw = raw.split("```")[1]
                if raw.startswith("json"):
                    raw = raw[4:]
            data = json.loads(raw)
        except Exception:
            return [], []

        imports = [NodeImport(**i) for i in data.get("imports", [])]
        exports = data.get("exports", [])
        return imports, exports
