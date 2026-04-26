from __future__ import annotations
import re
from pathlib import Path
from analyzer.parsers.base import AbstractParser
from analyzer.schema import NodeImport

# ── Standard HTML refs ────────────────────────────────────────
_SCRIPT_SRC_RE = re.compile(r"""<script[^>]+src=['"]([^'"]+)['"]""", re.IGNORECASE)
_LINK_HREF_RE = re.compile(
    r"""<link[^>]+rel=['"]stylesheet['"][^>]*href=['"]([^'"]+)['"]"""
    r"""|<link[^>]+href=['"]([^'"]+)['"][^>]*rel=['"]stylesheet['"]""",
    re.IGNORECASE,
)

# ── Angular lazy routes inside templates (rare but valid) ─────
_LOAD_CHILDREN_RE = re.compile(
    r"""import\(\s*['"]([^'"]+)['"]\s*\)""", re.MULTILINE
)

# ── Angular component selector tags ──────────────────────────
# Matches any custom element: <app-foo>, <my-component>, <mat-button> etc.
# Standard HTML elements are filtered by a known-element exclusion list.
_CUSTOM_TAG_RE = re.compile(r"""<([a-z][a-z0-9]*(?:-[a-z0-9]+)+)[\s>\/]""", re.MULTILINE)

# ── Angular router-outlet and ng- built-ins ───────────────────
_ROUTER_OUTLET_RE = re.compile(r"""<router-outlet[\s>\/]""", re.MULTILINE)
_NG_TEMPLATE_RE = re.compile(r"""<ng-(?:template|container|content)[\s>\/]""", re.MULTILINE)

# ── Angular structural directives (ngIf / ngFor / ngSwitch) ──
_STRUCTURAL_RE = re.compile(
    r"""\*(?:ngIf|ngFor|ngSwitch|ngSwitchCase|ngSwitchDefault)\b""", re.MULTILINE
)

# ── Angular Material / CDK component prefixes ─────────────────
_MATERIAL_PREFIXES = frozenset(["mat", "cdk", "mdc"])

# Known app-namespace prefixes stripped before deriving a filename.
# Only the first matching prefix is removed (one pass, first match wins).
_STRIP_PREFIXES: tuple[str, ...] = ("app-", "shared-", "core-", "lib-", "my-", "the-")

# Angular built-in structural / router elements — not user components
_ANGULAR_BUILTINS = frozenset([
    "router-outlet", "router-link", "router-link-active",
    "ng-template", "ng-container", "ng-content",
    "ng-component",
])

# Common HTML5 element names we should NOT treat as component selectors
_HTML5_ELEMENTS = frozenset([
    "a", "abbr", "address", "article", "aside", "audio",
    "b", "blockquote", "body", "br", "button",
    "canvas", "caption", "cite", "code", "col", "colgroup",
    "data", "datalist", "dd", "del", "details", "dfn", "dialog", "div", "dl", "dt",
    "em", "embed",
    "fieldset", "figcaption", "figure", "footer", "form",
    "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hr", "html",
    "i", "iframe", "img", "input", "ins",
    "kbd",
    "label", "legend", "li", "link",
    "main", "map", "mark", "menu", "meta", "meter",
    "nav", "noscript",
    "object", "ol", "optgroup", "option", "output",
    "p", "picture", "pre", "progress",
    "q",
    "rp", "rt", "ruby",
    "s", "samp", "script", "section", "select", "small", "source",
    "span", "strong", "style", "sub", "summary", "sup",
    "table", "tbody", "td", "template", "textarea", "tfoot", "th", "thead",
    "time", "title", "tr", "track",
    "u", "ul",
    "var", "video",
    "wbr",
])

_EXTERNAL_RE = re.compile(r"^https?://|^//")


def _strip_selector_prefix(selector: str) -> str:
    """Remove the first matching known namespace prefix; leave unknown prefixes intact."""
    for prefix in _STRIP_PREFIXES:
        stripped = selector.removeprefix(prefix)
        if stripped != selector:
            return stripped
    return selector


def _selector_to_filename_candidates(selector: str) -> list[str]:
    """
    Heuristically derive possible component filenames from a selector.

    e.g. 'app-user-profile' → ['user-profile.component.ts',
                                'user-profile/user-profile.component.ts']
    'mat-button' → []  (Angular Material — external)
    """
    first_segment = selector.split("-")[0]
    if first_segment in _MATERIAL_PREFIXES:
        return []

    base = _strip_selector_prefix(selector)
    if not base:
        return []

    return [
        f"{base}.component.ts",
        f"{base}/{base}.component.ts",
    ]


class AngularHTMLParser(AbstractParser):
    """
    Parser for Angular HTML templates (.component.html files).

    Captures:
    • <script src="..."> and <link rel="stylesheet" href="..."> (standard HTML)
    • Dynamic import() inside templates (rare, but used in route config snippets)
    • Custom component selector tags → attempts filename resolution
    """

    def _parse_html_src(self, src: str) -> list[NodeImport]:
        """Parse an HTML string (from file or inline template) and return imports."""
        imports: list[NodeImport] = []
        handled: set[str] = set()

        # ── Standard HTML resource refs ───────────────────────
        for m in _SCRIPT_SRC_RE.finditer(src):
            spec = m.group(1)
            if spec in handled:
                continue
            if _EXTERNAL_RE.match(spec):
                imports.append(NodeImport(type="external", module=spec))
            else:
                imports.append(NodeImport(type="internal", path=spec))
            handled.add(spec)

        for m in _LINK_HREF_RE.finditer(src):
            spec = m.group(1) or m.group(2)
            if not spec or spec in handled:
                continue
            if _EXTERNAL_RE.match(spec):
                imports.append(NodeImport(type="external", module=spec))
            else:
                imports.append(NodeImport(type="internal", path=spec))
            handled.add(spec)

        # ── Dynamic imports ───────────────────────────────────
        for m in _LOAD_CHILDREN_RE.finditer(src):
            spec = m.group(1)
            if spec in handled:
                continue
            if spec.startswith(".") or spec.startswith("/"):
                imports.append(NodeImport(type="internal", path=spec, imported_names=["*"]))
            else:
                imports.append(NodeImport(type="external", module=spec, imported_names=["*"]))
            handled.add(spec)

        # ── Custom component selector tags ────────────────────
        for m in _CUSTOM_TAG_RE.finditer(src):
            selector = m.group(1)
            if selector in _HTML5_ELEMENTS or selector in _ANGULAR_BUILTINS or selector.startswith("ng-"):
                continue
            if selector in handled:
                continue
            handled.add(selector)

            candidates = _selector_to_filename_candidates(selector)
            if candidates:
                for candidate in candidates:
                    rel = f"./{candidate}"
                    imports.append(NodeImport(
                        type="internal",
                        path=rel,
                        imported_names=[selector],
                    ))
            else:
                prefix = selector.split("-")[0]
                imports.append(NodeImport(
                    type="external",
                    module=f"@angular/{prefix}" if prefix == "ng" else prefix,
                    imported_names=[selector],
                ))

        return imports

    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            return [], []
        return self._parse_html_src(src), []
