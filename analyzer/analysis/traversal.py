from __future__ import annotations
import logging
import os
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path
from analyzer.schema import NodeImport
from analyzer.analysis.resolver import resolve_import

log = logging.getLogger("depserver")

_SKIP_DIRS = frozenset([
    "node_modules", "__pycache__", "dist", "build", ".git",
    "venv", ".venv", ".next", "out", "coverage", ".angular", ".cache",
])

_FILE_TYPE_MAP: dict[str, str] = {
    ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript",
    ".jsx": "jsx", ".ts": "typescript", ".tsx": "tsx",
    ".py": "python", ".java": "java", ".kt": "kotlin",
    ".css": "css", ".scss": "scss", ".sass": "scss", ".less": "less",
    ".html": "html", ".htm": "html",
}


def _should_skip(path: Path) -> bool:
    return any(part in _SKIP_DIRS for part in path.parts)


@dataclass
class NodeData:
    path: Path
    file_type: str
    imports: list[NodeImport]
    exports: list[str]
    is_barrel: bool


@dataclass
class TraversalResult:
    nodes: dict[str, NodeData] = field(default_factory=dict)
    edges: list[tuple[str, str, list[str]]] = field(default_factory=list)
    in_degree: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    out_degree: dict[str, int] = field(default_factory=lambda: defaultdict(int))


def _parse_worker(path_str: str) -> tuple[str, list, list, bool]:
    """Top-level picklable worker: parse one file without AI fallback."""
    from pathlib import Path
    from analyzer.parsers.factory import ParserFactory

    path = Path(path_str)
    factory = ParserFactory()
    parser = factory.get(path)
    if parser:
        raw_imports, exports = parser.parse(path)
        is_barrel = bool(hasattr(parser, "is_barrel") and parser.is_barrel(path))
    else:
        raw_imports, exports, is_barrel = [], [], False
    return path_str, raw_imports, exports, is_barrel


def _resolve_imports(
    path: Path,
    raw_imports: list[NodeImport],
    base_urls: list[Path],
    visited: set[Path],
) -> tuple[list[NodeImport], list[tuple[Path, list[str]]]]:
    """Resolve raw imports; return (resolved_imports, [(resolved_path, imported_names)])."""
    resolved_imports: list[NodeImport] = []
    new_edges: list[tuple[Path, list[str]]] = []

    for imp in raw_imports:
        resolved: Path | None = None

        if imp.type == "internal" and imp.path:
            resolved = resolve_import(path.parent, imp.path)
        elif imp.type == "external" and imp.module and base_urls:
            for base_url in base_urls:
                candidate = resolve_import(base_url, imp.module)
                if candidate and not _should_skip(candidate):
                    imp.type = "internal"
                    imp.path = str(candidate)
                    imp.module = None
                    resolved = candidate
                    break

        if resolved and not _should_skip(resolved):
            if imp.type == "internal":
                imp.path = str(resolved)
            new_edges.append((resolved, imp.imported_names))

        resolved_imports.append(imp)

    return resolved_imports, new_edges


def traverse(
    entry_files: list[Path],
    base_urls: list[Path],
) -> TraversalResult:
    """Frontier-based BFS; each frontier is parsed in parallel across CPU cores."""
    result = TraversalResult()
    visited: set[Path] = set()

    frontier: list[Path] = []
    for f in entry_files:
        if f.is_file():
            p = f.resolve()
            if not _should_skip(p):
                frontier.append(p)
                visited.add(p)

    processed = 0
    max_workers = os.cpu_count() or 4

    with ProcessPoolExecutor(max_workers=max_workers) as pool:
        while frontier:
            log.info("Frontier: %d file(s), %d processed so far", len(frontier), processed)

            futures = {pool.submit(_parse_worker, str(p)): p for p in frontier}
            next_frontier: list[Path] = []

            for fut in as_completed(futures):
                path = futures[fut]
                node_id = str(path)
                file_type = _FILE_TYPE_MAP.get(path.suffix.lower(), "unknown")

                try:
                    _, raw_imports, exports, is_barrel = fut.result()
                except Exception as exc:
                    log.warning("Parse failed for %s: %s", path.name, exc)
                    raw_imports, exports, is_barrel = [], [], False

                resolved_imports, new_edges = _resolve_imports(path, raw_imports, base_urls, visited)

                for resolved_path, imported_names in new_edges:
                    if resolved_path not in visited:
                        visited.add(resolved_path)
                        next_frontier.append(resolved_path)
                    result.in_degree[str(resolved_path)] += 1
                    result.out_degree[node_id] += 1
                    result.edges.append((node_id, str(resolved_path), imported_names))

                result.nodes[node_id] = NodeData(
                    path=path,
                    file_type=file_type,
                    imports=resolved_imports,
                    exports=exports,
                    is_barrel=is_barrel,
                )
                processed += 1

            frontier = next_frontier

    log.info("Traversal complete — %d files, %d edges", processed, len(result.edges))
    return result
