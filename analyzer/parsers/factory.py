from __future__ import annotations
import json
from functools import lru_cache
from pathlib import Path
from typing import Callable
from analyzer.parsers.base import AbstractParser
from analyzer.parsers.javascript import JavaScriptParser
from analyzer.parsers.typescript import TypeScriptParser
from analyzer.parsers.angular_parser import AngularParser
from analyzer.parsers.angular_html_parser import AngularHTMLParser
from analyzer.parsers.python_parser import PythonParser
from analyzer.parsers.java_parser import JavaParser
from analyzer.parsers.css_parser import CSSParser
from analyzer.parsers.html_parser import HTMLParser

_JS = JavaScriptParser()
_TS = TypeScriptParser()
_ANGULAR = AngularParser()
_ANGULAR_HTML = AngularHTMLParser()
_PY = PythonParser()
_JAVA = JavaParser()
_CSS = CSSParser()
_HTML = HTMLParser()


@lru_cache(maxsize=32)
def _is_angular_project(start: Path) -> bool:
    for parent in [start] + list(start.parents):
        if (parent / "angular.json").is_file():
            return True
        pkg = parent / "package.json"
        if pkg.is_file():
            try:
                data = json.loads(pkg.read_text(encoding="utf-8"))
                deps = {**data.get("dependencies", {}), **data.get("devDependencies", {})}
                if "@angular/core" in deps:
                    return True
            except (OSError, json.JSONDecodeError):
                pass
            break
    return False


def _pick_ts_parser(path: Path) -> AbstractParser:
    return _ANGULAR if _is_angular_project(path.parent) else _TS


def _pick_html_parser(path: Path) -> AbstractParser:
    if path.name.lower().endswith(".component.html") or _is_angular_project(path.parent):
        return _ANGULAR_HTML
    return _HTML


# Every value is a (Path) -> AbstractParser callable.
# Singletons use a lambda; context-sensitive selections use a named function.
_PARSER_MAP: dict[str, Callable[[Path], AbstractParser]] = {
    ".js":   lambda _: _JS,
    ".mjs":  lambda _: _JS,
    ".cjs":  lambda _: _JS,
    ".ts":   _pick_ts_parser,
    ".tsx":  _pick_ts_parser,
    ".jsx":  _pick_ts_parser,
    ".css":  lambda _: _CSS,
    ".scss": lambda _: _CSS,
    ".sass": lambda _: _CSS,
    ".less": lambda _: _CSS,
    ".html": _pick_html_parser,
    ".htm":  _pick_html_parser,
    ".py":   lambda _: _PY,
    ".java": lambda _: _JAVA,
    ".kt":   lambda _: _JAVA,
}


class ParserFactory:
    def __init__(self, ai_client=None) -> None:
        self._ai_client = ai_client
        self._fallback: AbstractParser | None = None

    def _get_fallback(self) -> AbstractParser | None:
        if self._ai_client is None:
            return None
        if self._fallback is None:
            from analyzer.parsers.ai_fallback import AIFallbackParser
            self._fallback = AIFallbackParser(self._ai_client)
        return self._fallback

    def get(self, path: Path) -> AbstractParser | None:
        selector = _PARSER_MAP.get(path.suffix.lower())
        return selector(path) if selector else self._get_fallback()
