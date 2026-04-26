from __future__ import annotations
import re
from pathlib import Path
from analyzer.parsers.base import AbstractParser
from analyzer.schema import NodeImport

_IMPORT_RE = re.compile(
    r"""@(?:import|use|forward)\s+['"]([^'"]+)['"]""",
    re.MULTILINE,
)
_EXTERNAL_RE = re.compile(r"^https?://|^//")


class CSSParser(AbstractParser):
    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return [], []

        imports: list[NodeImport] = []
        for m in _IMPORT_RE.finditer(src):
            spec = m.group(1)
            if _EXTERNAL_RE.match(spec):
                imports.append(NodeImport(type="external", module=spec))
            else:
                imports.append(NodeImport(type="internal", path=spec))

        return imports, []
