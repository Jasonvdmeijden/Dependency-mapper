from __future__ import annotations
from pathlib import Path
from analyzer.parsers.base import AbstractParser
from analyzer.schema import NodeImport


class AIFallbackParser(AbstractParser):
    def __init__(self, ai_client) -> None:
        self._ai_client = ai_client

    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            content = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return [], []
        try:
            raw_imports, exports = self._ai_client.parse(path, content)
            imports = [NodeImport(**i) for i in raw_imports if isinstance(i, dict)]
            return imports, exports
        except Exception:
            return [], []
