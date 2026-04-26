from __future__ import annotations
import re
from pathlib import Path
from analyzer.parsers.base import AbstractParser
from analyzer.schema import NodeImport

_SCRIPT_SRC_RE = re.compile(r"""<script[^>]+src=['"]([^'"]+)['"]""", re.IGNORECASE)
_LINK_HREF_RE = re.compile(
    r"""<link[^>]+rel=['"]stylesheet['"][^>]+href=['"]([^'"]+)['"]"""
    r"""|<link[^>]+href=['"]([^'"]+)['"][^>]+rel=['"]stylesheet['"]""",
    re.IGNORECASE,
)
_ROUTER_OUTLET_RE = re.compile(r"""loadChildren\s*:\s*\(\s*\)\s*=>\s*import\(['"]([^'"]+)['"]\)""")
_EXTERNAL_RE = re.compile(r"^https?://|^//")


class HTMLParser(AbstractParser):
    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return [], []

        imports: list[NodeImport] = []

        for m in _SCRIPT_SRC_RE.finditer(src):
            spec = m.group(1)
            if _EXTERNAL_RE.match(spec):
                imports.append(NodeImport(type="external", module=spec))
            else:
                imports.append(NodeImport(type="internal", path=spec))

        for m in _LINK_HREF_RE.finditer(src):
            spec = m.group(1) or m.group(2)
            if spec:
                if _EXTERNAL_RE.match(spec):
                    imports.append(NodeImport(type="external", module=spec))
                else:
                    imports.append(NodeImport(type="internal", path=spec))

        for m in _ROUTER_OUTLET_RE.finditer(src):
            imports.append(NodeImport(type="internal", path=m.group(1)))

        return imports, []
