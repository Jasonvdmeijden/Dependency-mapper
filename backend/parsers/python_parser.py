from __future__ import annotations
import ast
from pathlib import Path
from backend.parsers.base import AbstractParser
from backend.schema import NodeImport

_STDLIB = frozenset([
    "os", "sys", "re", "json", "math", "time", "datetime", "pathlib",
    "typing", "collections", "itertools", "functools", "io", "abc",
    "enum", "dataclasses", "copy", "shutil", "subprocess", "threading",
    "logging", "unittest", "argparse", "hashlib", "base64", "urllib",
    "http", "socket", "struct", "ctypes", "platform", "inspect",
    "__future__", "builtins", "types", "weakref", "gc", "traceback",
    "contextlib", "warnings", "importlib", "pkgutil", "ast", "dis",
    "tokenize", "textwrap", "string", "pprint", "reprlib",
])


class PythonParser(AbstractParser):
    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        try:
            src = path.read_text(encoding="utf-8", errors="ignore")
            tree = ast.parse(src, filename=str(path))
        except (OSError, SyntaxError):
            return [], []

        imports: list[NodeImport] = []
        exports: list[str] = []

        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    # All absolute `import x` statements are external (stdlib or third-party)
                    imports.append(NodeImport(type="external", module=alias.name))

            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                level = node.level  # >0 means relative import

                if level > 0:
                    # Relative import → internal project file
                    spec = ("." * level) + mod
                    imports.append(NodeImport(type="internal", path=spec))
                elif mod.split(".")[0] in _STDLIB:
                    imports.append(NodeImport(type="external", module=mod))
                else:
                    # Could be third-party or project-local absolute import
                    imports.append(NodeImport(type="external", module=mod))

            elif isinstance(node, ast.Assign):
                for target in node.targets:
                    if isinstance(target, ast.Name) and target.id == "__all__":
                        if isinstance(node.value, (ast.List, ast.Tuple)):
                            for elt in node.value.elts:
                                if isinstance(elt, ast.Constant) and isinstance(elt.value, str):
                                    exports.append(elt.value)

        # Top-level public names as exports if __all__ not defined
        if not exports:
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    if not node.name.startswith("_"):
                        exports.append(node.name)

        return imports, exports
