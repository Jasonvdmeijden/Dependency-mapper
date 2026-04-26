from __future__ import annotations
import re
from pathlib import Path
from analyzer.parsers.base import AbstractParser
from analyzer.schema import NodeImport

_IMPORT_RE = re.compile(r"^import\s+(?:static\s+)?([\w.]+(?:\.\*)?)\s*;", re.MULTILINE)
_EXPORT_RE = re.compile(
    r"(?:public|protected)\s+(?:(?:abstract|final|static)\s+)*(?:class|interface|enum|record|@interface)\s+(\w+)",
    re.MULTILINE,
)
_KT_IMPORT_RE = re.compile(r"^import\s+([\w.]+(?:\.\*)?)", re.MULTILINE)
_KT_CLASS_RE = re.compile(
    r"(?:class|interface|object|enum class|data class|sealed class)\s+(\w+)",
    re.MULTILINE,
)

_INTERNAL_PREFIXES = ("com.", "org.", "net.", "io.", "dev.", "app.")


def _is_external_java(fqn: str) -> bool:
    return not any(fqn.startswith(p) for p in _INTERNAL_PREFIXES)


class JavaParser(AbstractParser):
    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return [], []

        is_kotlin = path.suffix == ".kt"

        imports: list[NodeImport] = []
        export_names: list[str] = []

        import_pattern = _KT_IMPORT_RE if is_kotlin else _IMPORT_RE
        for m in import_pattern.finditer(src):
            fqn = m.group(1)
            if _is_external_java(fqn):
                imports.append(NodeImport(type="external", module=fqn))
            else:
                imports.append(NodeImport(type="internal", path=fqn.replace(".", "/")))

        class_pattern = _KT_CLASS_RE if is_kotlin else _EXPORT_RE
        for m in class_pattern.finditer(src):
            export_names.append(m.group(1))

        return imports, export_names
