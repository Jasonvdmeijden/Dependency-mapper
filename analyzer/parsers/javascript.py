from __future__ import annotations
import re
from pathlib import Path
from analyzer.parsers.base import AbstractParser
from analyzer.schema import NodeImport

_EXTERNAL_RE = re.compile(r"^[^./]")

# export * from '...' and export { X, Y as Z } from '...'
_REEXPORT_RE = re.compile(
    r"""export\s+(\*(?:\s+as\s+\w+)?|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]""",
    re.MULTILINE,
)

# export default/class/function/const declarations
_EXPORT_RE = re.compile(
    r"""export\s+(?:default\s+)?(?:class|function\*?|const|let|var|async\s+function\*?)\s+(\w+)"""
    r"""|export\s*\{([^}]+)\}(?!\s*from)""",
    re.MULTILINE,
)

# import * as ns from './module'
_NAMESPACE_IMPORT_RE = re.compile(
    r"""import\s+\*\s+as\s+(\w+)\s+from\s+['"]([^'"]+)['"]""",
    re.MULTILINE,
)

# import { X, Y as Z } from './module'  or  import Default, { X } from './module'
_NAMED_IMPORT_RE = re.compile(
    r"""import\s+(type\s+)?(\w+(?:\s*,\s*\{[^}]*\})?|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]""",
    re.MULTILINE | re.DOTALL,
)

# import 'side-effect'
_SIDE_EFFECT_IMPORT_RE = re.compile(
    r"""import\s+['"]([^'"]+)['"]""",
    re.MULTILINE,
)

# const { X, Y } = require('./module')
_DESTRUCTURED_REQUIRE_RE = re.compile(
    r"""(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)""",
    re.MULTILINE,
)

# const ns = require('./module')
_VAR_REQUIRE_RE = re.compile(
    r"""(?:const|let|var)\s+(\w+)\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)""",
    re.MULTILINE,
)

# Bare require('./module') not assigned to variable
_BARE_REQUIRE_RE = re.compile(
    r"""(?<![\w=])\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)""",
    re.MULTILINE,
)


def _is_external(spec: str) -> bool:
    return bool(_EXTERNAL_RE.match(spec))


def _parse_named_block(block: str) -> list[str]:
    """Extract original exported names from { X, Y as Z, type W } block."""
    names = []
    for item in block.split(","):
        item = item.strip()
        if not item or item in ("", "type"):
            continue
        # strip leading `type` keyword for type-only imports
        if item.startswith("type "):
            item = item[5:].strip()
        # `X as local` — we want X (the name the module exports)
        original = item.split(" as ")[0].strip()
        if original and original != "type":
            names.append(original)
    return names


def _find_namespace_usages(src: str, alias: str) -> list[str]:
    """Return unique property names accessed on a namespace alias: alias.Prop"""
    pattern = re.compile(rf"\b{re.escape(alias)}\.(\w+)", re.MULTILINE)
    seen: dict[str, None] = {}
    for m in pattern.finditer(src):
        seen[m.group(1)] = None
    return list(seen)


def _parse_reexport_names(specifier_block: str) -> list[str]:
    """Names visible to consumers of a re-export statement."""
    block = specifier_block.strip()
    if block.startswith("*"):
        return ["*"]
    brace = re.search(r"\{([^}]*)\}", block, re.DOTALL)
    if not brace:
        return ["*"]
    names = []
    for item in brace.group(1).split(","):
        item = item.strip()
        if not item:
            continue
        # `X as Y` — consumers see Y
        parts = [p.strip() for p in item.split(" as ")]
        name = parts[-1] if len(parts) > 1 else parts[0]
        if name:
            names.append(name)
    return names or ["*"]


def _is_barrel(src: str, path: Path) -> bool:
    if path.stem.lower() != "index":
        return False
    return len(_REEXPORT_RE.findall(src)) > 0


def _make_import(spec: str, names: list[str], is_type_only: bool = False) -> NodeImport | None:
    if is_type_only:
        return None  # type-only imports don't create runtime edges
    if _is_external(spec):
        return NodeImport(type="external", module=spec, imported_names=names)
    return NodeImport(type="internal", path=spec, imported_names=names)


class JavaScriptParser(AbstractParser):
    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return [], []

        imports: list[NodeImport] = []
        # Track handled module paths to avoid duplicates
        handled: set[str] = set()

        # ── Re-exports ────────────────────────────────────────────
        for m in _REEXPORT_RE.finditer(src):
            names = _parse_reexport_names(m.group(1))
            spec = m.group(2)
            imp = _make_import(spec, names)
            if imp:
                imports.append(imp)
            handled.add(spec)

        # ── Namespace imports (import * as ns) ────────────────────
        for m in _NAMESPACE_IMPORT_RE.finditer(src):
            alias, spec = m.group(1), m.group(2)
            usages = _find_namespace_usages(src, alias)
            names = usages if usages else ["*"]
            imp = _make_import(spec, names)
            if imp:
                imports.append(imp)
            handled.add(spec)

        # ── Named / default imports ───────────────────────────────
        for m in _NAMED_IMPORT_RE.finditer(src):
            is_type_only = bool(m.group(1))
            specifier_block = m.group(2).strip()
            spec = m.group(3)
            if spec in handled:
                continue
            # Skip pure namespace imports (handled above)
            if specifier_block.startswith("*"):
                continue
            names: list[str] = []
            # Default part: `Default` or `Default, { X }`
            before_brace = specifier_block.split("{")[0].strip().rstrip(",").strip()
            if before_brace and before_brace not in ("type", ""):
                token = before_brace.split()[-1]
                if token and token != "type":
                    names.append("default")
            # Named part: `{ X, Y as Z }`
            brace = re.search(r"\{([^}]*)\}", specifier_block, re.DOTALL)
            if brace:
                names.extend(_parse_named_block(brace.group(1)))
            imp = _make_import(spec, names or ["*"], is_type_only)
            if imp:
                imports.append(imp)
            handled.add(spec)

        # ── Side-effect imports ───────────────────────────────────
        for m in _SIDE_EFFECT_IMPORT_RE.finditer(src):
            spec = m.group(1)
            if spec not in handled:
                imp = _make_import(spec, ["*"])
                if imp:
                    imports.append(imp)
                handled.add(spec)

        # ── Destructured require: const { X } = require('...') ───
        for m in _DESTRUCTURED_REQUIRE_RE.finditer(src):
            spec = m.group(2)
            if spec in handled:
                continue
            names = _parse_named_block(m.group(1))
            imp = _make_import(spec, names or ["*"])
            if imp:
                imports.append(imp)
            handled.add(spec)

        # ── Variable require: const ns = require('...') ──────────
        for m in _VAR_REQUIRE_RE.finditer(src):
            alias, spec = m.group(1), m.group(2)
            if spec in handled:
                continue
            usages = _find_namespace_usages(src, alias)
            names = usages if usages else ["*"]
            imp = _make_import(spec, names)
            if imp:
                imports.append(imp)
            handled.add(spec)

        # ── Bare require: require('...') ─────────────────────────
        for m in _BARE_REQUIRE_RE.finditer(src):
            spec = m.group(1)
            if spec not in handled:
                imp = _make_import(spec, ["*"])
                if imp:
                    imports.append(imp)
                handled.add(spec)

        # ── Exports ───────────────────────────────────────────────
        exports: list[str] = []
        for m in _EXPORT_RE.finditer(src):
            if m.group(1):
                exports.append(m.group(1))
            elif m.group(2):
                for name in m.group(2).split(","):
                    name = name.strip().split(" as ")[0].strip()
                    if name:
                        exports.append(name)

        return imports, exports

    def is_barrel(self, path: Path) -> bool:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return False
        return _is_barrel(src, path)
