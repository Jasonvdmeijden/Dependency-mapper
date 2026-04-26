from __future__ import annotations
import re
from pathlib import Path
from analyzer.parsers.javascript import JavaScriptParser
from analyzer.schema import NodeImport

_DECORATOR_TEMPLATE_RE = re.compile(r"""templateUrl\s*:\s*['"]([^'"]+)['"]""")
_DECORATOR_STYLE_RE = re.compile(r"""styleUrls\s*:\s*\[([^\]]+)\]""")
_STYLE_ITEM_RE = re.compile(r"""['"]([^'"]+)['"]""")

_TYPE_EXPORT_RE = re.compile(
    r"""export\s+(?:type\s+)?(?:interface|enum|type)\s+(\w+)""",
    re.MULTILINE,
)


class TypeScriptParser(JavaScriptParser):
    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        imports, exports = super().parse(path)

        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return imports, exports

        # Angular component template / style references as internal imports
        for m in _DECORATOR_TEMPLATE_RE.finditer(src):
            imports.append(NodeImport(type="internal", path=m.group(1)))

        for m in _DECORATOR_STYLE_RE.finditer(src):
            for sm in _STYLE_ITEM_RE.finditer(m.group(1)):
                imports.append(NodeImport(type="internal", path=sm.group(1)))

        for m in _TYPE_EXPORT_RE.finditer(src):
            name = m.group(1)
            if name not in exports:
                exports.append(name)

        return imports, exports
