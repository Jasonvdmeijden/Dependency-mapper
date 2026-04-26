from __future__ import annotations
import re
from pathlib import Path
from analyzer.parsers.typescript import TypeScriptParser
from analyzer.schema import NodeImport

# ── Dynamic / lazy imports ────────────────────────────────────
# Matches: import('./path'), loadChildren/loadComponent lazy arrow fns
_DYNAMIC_IMPORT_RE = re.compile(
    r"""(?<!\w)import\(\s*['"]([^'"]+)['"]\s*\)""",
    re.MULTILINE,
)

# ── @Component / @Directive / @Pipe metadata ─────────────────
_COMPONENT_META_RE = re.compile(
    r"""@(?:Component|Directive|Pipe)\s*\(\s*(\{[\s\S]*?\})\s*\)(?=\s*(?:export\s+)?(?:abstract\s+)?class)""",
    re.MULTILINE,
)
_TEMPLATE_URL_RE = re.compile(r"""templateUrl\s*:\s*['"]([^'"]+)['"]""")
# Inline template: template: `...` or template: '...' or template: "..."
_INLINE_TEMPLATE_RE = re.compile(
    r"""template\s*:\s*(?:`([^`]*)`|'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")""",
    re.MULTILINE | re.DOTALL,
)
# styleUrls: [...] (Angular ≤16) and styleUrl: '...' (Angular 17+)
_STYLE_URLS_RE = re.compile(r"""styleUrls\s*:\s*\[([^\]]+)\]""")
_STYLE_URL_SINGLE_RE = re.compile(r"""styleUrl\s*:\s*['"]([^'"]+)['"]""")
_QUOTED_RE = re.compile(r"""['"]([^'"]+)['"]""")
_SELECTOR_RE = re.compile(r"""selector\s*:\s*['"]([^'"]+)['"]""")

# ── @NgModule metadata ────────────────────────────────────────
_NGMODULE_META_RE = re.compile(
    r"""@NgModule\s*\(\s*(\{[\s\S]*?\})\s*\)(?=\s*(?:export\s+)?class)""",
    re.MULTILINE,
)
# Extracts array values from NgModule fields
_NGMODULE_ARRAY_RE = re.compile(
    r"""(?:imports|declarations|exports|bootstrap|providers)\s*:\s*\[([^\]]*)\]""",
    re.MULTILINE | re.DOTALL,
)
_CLASS_NAME_RE = re.compile(r"""[A-Z]\w+""")

# ── Constructor injection ─────────────────────────────────────
_CTOR_RE = re.compile(r"""constructor\s*\(([^)]{0,2000})\)""", re.MULTILINE | re.DOTALL)
# Match typed param: optional access modifier + param name + : TypeName
_CTOR_PARAM_RE = re.compile(
    r"""(?:(?:private|public|protected|readonly)\s+)*\w+\s*[?!]?\s*:\s*([A-Z]\w+)"""
)

# ── inject() function (Angular 14+) ──────────────────────────
_INJECT_RE = re.compile(r"""\binject\s*\(\s*([A-Z]\w+)\s*[,)]""", re.MULTILINE)

# ── @ViewChild / @ContentChild ────────────────────────────────
_VIEW_CHILD_RE = re.compile(
    r"""@(?:ViewChild|ContentChild|ViewChildren|ContentChildren)\s*\(\s*([A-Z]\w+)""",
    re.MULTILINE,
)

# ── Exports ───────────────────────────────────────────────────
_CLASS_EXPORT_RE = re.compile(
    r"""export\s+(?:abstract\s+)?class\s+(\w+)""", re.MULTILINE
)
_FN_EXPORT_RE = re.compile(
    r"""export\s+(?:async\s+)?function\s+(\w+)""", re.MULTILINE
)
_CONST_EXPORT_RE = re.compile(r"""export\s+const\s+(\w+)""", re.MULTILINE)


def _extract_decorator_body(src: str, decorator_re: re.Pattern) -> list[str]:
    """Return all matched decorator body strings, handling nested braces."""
    results = []
    for m in decorator_re.finditer(src):
        results.append(m.group(1))
    return results


def _resolve_relative(raw: str) -> str | None:
    """Return path if it looks like a relative/internal reference."""
    if raw.startswith(".") or raw.startswith("/"):
        return raw
    return None


class AngularParser(TypeScriptParser):
    """
    Full Angular 16 parser — handles:
    • Standard TS/ES module imports (via TypeScriptParser → JavaScriptParser)
    • templateUrl, styleUrls, styleUrl from @Component / @Directive
    • Lazy routes: loadChildren / loadComponent dynamic imports
    • All other dynamic import() calls
    • @NgModule declaration/import class names (resolved against top-level imports)
    • Constructor DI type names (resolved against top-level imports)
    • inject() function token types
    • @ViewChild / @ContentChild type references
    • Selector export for later template resolution
    • Rich export detection (classes, functions, const)
    """

    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        # Base: all standard ES/TS imports + templateUrl/styleUrls + type exports
        imports, exports = super().parse(path)

        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return imports, exports

        # Annotate template/style imports that were already captured by the
        # parent TypeScriptParser with meaningful imported_names
        for imp in imports:
            if imp.type == "internal" and imp.path:
                p = imp.path
                if p.endswith((".html", ".htm")) and not imp.imported_names:
                    imp.imported_names = ["template"]
                elif p.endswith((".css", ".scss", ".sass", ".less")) and not imp.imported_names:
                    imp.imported_names = ["style"]

        handled: set[str] = {
            imp.path or imp.module or "" for imp in imports
        }

        # ── Dynamic imports (lazy routes, code splitting) ─────
        for m in _DYNAMIC_IMPORT_RE.finditer(src):
            spec = m.group(1)
            if spec in handled:
                continue
            if spec.startswith(".") or spec.startswith("/"):
                imports.append(NodeImport(type="internal", path=spec, imported_names=["*"]))
            else:
                imports.append(NodeImport(type="external", module=spec, imported_names=["*"]))
            handled.add(spec)

        # ── @Component / @Directive / @Pipe ──────────────────
        for body in _extract_decorator_body(src, _COMPONENT_META_RE):
            # templateUrl
            m = _TEMPLATE_URL_RE.search(body)
            if m:
                p = m.group(1)
                if p not in handled:
                    imports.append(NodeImport(type="internal", path=p, imported_names=["template"]))
                    handled.add(p)

            # inline template: parse it for component selector usages
            m = _INLINE_TEMPLATE_RE.search(body)
            if m:
                inline_html = m.group(1) or m.group(2) or m.group(3) or ""
                if inline_html.strip():
                    from analyzer.parsers.angular_html_parser import AngularHTMLParser
                    html_parser = AngularHTMLParser()
                    # Parse as a virtual file in the same directory
                    virtual = path.parent / "__inline_template__.html"
                    for hi in html_parser._parse_html_src(inline_html):
                        key = hi.path or hi.module or ""
                        if key and key not in handled:
                            imports.append(hi)
                            handled.add(key)

            # styleUrls: [...]
            for sm in _STYLE_URLS_RE.finditer(body):
                for qm in _QUOTED_RE.finditer(sm.group(1)):
                    p = qm.group(1)
                    if p not in handled:
                        imports.append(NodeImport(type="internal", path=p, imported_names=["style"]))
                        handled.add(p)

            # styleUrl: '...' (single, Angular 17+)
            for sm in _STYLE_URL_SINGLE_RE.finditer(body):
                p = sm.group(1)
                if p not in handled:
                    imports.append(NodeImport(type="internal", path=p, imported_names=["style"]))
                    handled.add(p)

        # ── @NgModule ─────────────────────────────────────────
        # Class names in NgModule arrays are already imported at the top of the
        # file via standard TS imports, so we don't need to add edges — they're
        # already captured. We DO capture bootstrap/declarations for exports.
        for body in _extract_decorator_body(src, _NGMODULE_META_RE):
            for am in _NGMODULE_ARRAY_RE.finditer(body):
                for cls in _CLASS_NAME_RE.findall(am.group(1)):
                    if cls not in exports:
                        exports.append(cls)

        # ── Constructor injection ─────────────────────────────
        # Types are already brought in by standard TS imports at the top of
        # the file — we mine ctor params only to emit them as exports so the
        # graph knows this class depends on those types.
        for cm in _CTOR_RE.finditer(src):
            for pm in _CTOR_PARAM_RE.finditer(cm.group(1)):
                type_name = pm.group(1)
                if type_name not in exports:
                    exports.append(type_name)

        # ── inject() ─────────────────────────────────────────
        for m in _INJECT_RE.finditer(src):
            token = m.group(1)
            if token not in exports:
                exports.append(token)

        # ── @ViewChild / @ContentChild ────────────────────────
        for m in _VIEW_CHILD_RE.finditer(src):
            token = m.group(1)
            if token not in exports:
                exports.append(token)

        # ── Rich export detection ─────────────────────────────
        for pattern in (_CLASS_EXPORT_RE, _FN_EXPORT_RE, _CONST_EXPORT_RE):
            for m in pattern.finditer(src):
                name = m.group(1)
                if name not in exports:
                    exports.append(name)

        return imports, exports

    def is_barrel(self, path: Path) -> bool:
        # Angular public API files are also barrels
        if path.stem.lower() in ("index", "public_api", "public-api"):
            try:
                src = path.read_text(encoding="utf-8", errors="ignore")
                from analyzer.parsers.javascript import _REEXPORT_RE
                return len(_REEXPORT_RE.findall(src)) > 0
            except OSError:
                pass
        return super().is_barrel(path)
