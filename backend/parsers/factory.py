from __future__ import annotations
from functools import lru_cache
from pathlib import Path
from backend.parsers.base import AbstractParser
from backend.parsers.javascript import JavaScriptParser
from backend.parsers.typescript import TypeScriptParser
from backend.parsers.angular_parser import AngularParser
from backend.parsers.angular_html_parser import AngularHTMLParser
from backend.parsers.python_parser import PythonParser
from backend.parsers.java_parser import JavaParser
from backend.parsers.css_parser import CSSParser
from backend.parsers.html_parser import HTMLParser

_JS = JavaScriptParser()
_TS = TypeScriptParser()
_ANGULAR = AngularParser()
_ANGULAR_HTML = AngularHTMLParser()
_PY = PythonParser()
_JAVA = JavaParser()
_CSS = CSSParser()
_HTML = HTMLParser()

_JS_EXTS = frozenset([".js", ".mjs", ".cjs"])
_TS_EXTS = frozenset([".ts", ".tsx", ".jsx"])
_CSS_EXTS = frozenset([".css", ".scss", ".sass", ".less"])
_HTML_EXTS = frozenset([".html", ".htm"])


@lru_cache(maxsize=32)
def _is_angular_project(start: Path) -> bool:
    """
    Walk up from `start` looking for angular.json, or @angular/core in
    package.json dependencies.  Result is cached per directory.
    """
    import json
    for parent in [start] + list(start.parents):
        if (parent / "angular.json").is_file():
            return True
        pkg = parent / "package.json"
        if pkg.is_file():
            try:
                data = json.loads(pkg.read_text(encoding="utf-8"))
                deps = {
                    **data.get("dependencies", {}),
                    **data.get("devDependencies", {}),
                }
                if "@angular/core" in deps:
                    return True
            except Exception:
                pass
            break  # stop climbing after first package.json
    return False


def _pick_ts_parser(path: Path) -> AbstractParser:
    """Return AngularParser for Angular projects, TypeScriptParser otherwise."""
    if _is_angular_project(path.parent):
        return _ANGULAR
    return _TS


def _pick_html_parser(path: Path) -> AbstractParser:
    """
    Use AngularHTMLParser for *.component.html or any HTML inside an Angular project.
    Fall back to plain HTMLParser otherwise.
    """
    name = path.name.lower()
    if name.endswith(".component.html"):
        return _ANGULAR_HTML
    if _is_angular_project(path.parent):
        return _ANGULAR_HTML
    return _HTML


class ParserFactory:
    def __init__(self, ai_client=None) -> None:
        self._ai_client = ai_client
        self._fallback: AbstractParser | None = None

    def _get_fallback(self) -> AbstractParser | None:
        if self._ai_client is None:
            return None
        if self._fallback is None:
            from backend.parsers.ai_fallback import AIFallbackParser
            self._fallback = AIFallbackParser(self._ai_client)
        return self._fallback

    def get(self, path: Path) -> AbstractParser | None:
        ext = path.suffix.lower()

        if ext in _JS_EXTS:
            return _JS

        if ext in _TS_EXTS:
            return _pick_ts_parser(path)

        if ext in _CSS_EXTS:
            return _CSS

        if ext in _HTML_EXTS:
            return _pick_html_parser(path)

        if ext == ".py":
            return _PY

        if ext in (".java", ".kt"):
            return _JAVA

        return self._get_fallback()
