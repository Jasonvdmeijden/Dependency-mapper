from __future__ import annotations
import json
import logging
import sys
import time
from collections import deque, defaultdict
from pathlib import Path
from backend.schema import GraphModel, GraphMetadata, NodeModel, Edge, Tag, NodeType
from backend.parsers.factory import ParserFactory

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

_LANG_TAG_MAP: dict[str, str] = {
    "javascript": "JAVASCRIPT", "jsx": "JSX", "typescript": "TYPESCRIPT",
    "tsx": "JSX", "python": "PYTHON", "java": "JAVA", "kotlin": "JAVA",
    "css": "CSS", "scss": "SCSS", "html": "HTML",
}

_EXT_CANDIDATES = [".ts", ".tsx", ".jsx", ".js", "/index.ts", "/index.tsx", "/index.jsx", "/index.js"]


def _resolve_from(base_dir: Path, spec: str) -> Path | None:
    """Resolve spec relative to base_dir, trying common extensions."""
    already_has_ext = spec.endswith((".ts", ".tsx", ".js", ".jsx", ".py",
                                      ".java", ".kt", ".css", ".scss", ".sass",
                                      ".less", ".html", ".htm"))
    candidates = [spec] if already_has_ext else [spec + ext for ext in _EXT_CANDIDATES] + [spec]
    for c in candidates:
        resolved = (base_dir / c).resolve()
        if resolved.is_file():
            return resolved
    return None


def _detect_base_urls(entry_files: list[Path]) -> list[Path]:
    """
    Walk up from each entry file looking for jsconfig.json / tsconfig.json.
    Return any directories named as baseUrl in those configs.
    """
    base_urls: list[Path] = []
    seen_roots: set[Path] = set()

    for entry in entry_files:
        for parent in entry.parents:  # entry.parents[0] == entry.parent
            if parent in seen_roots:
                break
            seen_roots.add(parent)
            for cfg_name in ("jsconfig.json", "tsconfig.json"):
                cfg = parent / cfg_name
                if cfg.is_file():
                    try:
                        data = json.loads(cfg.read_text(encoding="utf-8"))
                        base_url = data.get("compilerOptions", {}).get("baseUrl")
                        if base_url:
                            resolved = (parent / base_url).resolve()
                            if resolved.is_dir() and resolved not in base_urls:
                                base_urls.append(resolved)
                    except Exception:
                        pass
            # Stop climbing once we hit a directory with package.json (project root)
            if (parent / "package.json").is_file():
                break

    return base_urls


def _should_skip(path: Path) -> bool:
    return any(part in _SKIP_DIRS for part in path.parts)


class Analyzer:
    def __init__(self, ai_client=None, use_ai: bool = True) -> None:
        self._use_ai = use_ai and ai_client is not None
        self._ai_client = ai_client
        self._factory = ParserFactory(ai_client if use_ai else None)

    def run(self, entry_files: list[Path], output_path: Path) -> GraphModel:
        graph = GraphModel(root_files=[str(f) for f in entry_files])

        base_urls = _detect_base_urls(entry_files)
        if base_urls:
            log.info("Detected baseUrl roots: %s", [str(b) for b in base_urls])

        queue: deque[Path] = deque()
        visited: set[Path] = set()

        for f in entry_files:
            if f.is_file():
                queue.append(f.resolve())

        in_degree: dict[str, int] = defaultdict(int)
        out_degree: dict[str, int] = defaultdict(int)
        processed = 0

        while queue:
            path = queue.popleft()
            if path in visited or _should_skip(path):
                continue
            visited.add(path)
            processed += 1

            node_id = str(path)
            file_type = _FILE_TYPE_MAP.get(path.suffix.lower(), "unknown")
            queued_remaining = len(queue)

            log.info("[%d done, %d queued] Parsing: %s", processed, queued_remaining, path.name)

            parser = self._factory.get(path)
            if parser:
                imports, exports = parser.parse(path)
            else:
                imports, exports = [], []

            resolved_imports = []
            for imp in imports:
                resolved: Path | None = None

                if imp.type == "internal" and imp.path:
                    resolved = _resolve_from(path.parent, imp.path)

                elif imp.type == "external" and imp.module and base_urls:
                    module = imp.module
                    for base_url in base_urls:
                        candidate = _resolve_from(base_url, module)
                        if candidate and not _should_skip(candidate):
                            imp.type = "internal"
                            imp.path = str(candidate)
                            imp.module = None
                            resolved = candidate
                            break

                if resolved and not _should_skip(resolved):
                    if imp.type == "internal":
                        imp.path = str(resolved)
                    if resolved not in visited:
                        queue.append(resolved)
                    out_degree[node_id] += 1
                    in_degree[str(resolved)] += 1
                    graph.edges.append(Edge(
                        source=node_id,
                        target=str(resolved),
                        imported_names=imp.imported_names,
                    ))

                resolved_imports.append(imp)

            tags: list[Tag] = []
            summary = ""

            if hasattr(parser, "is_barrel") and parser.is_barrel(path):
                tags.append(Tag.BARREL)

            lang_tag = _LANG_TAG_MAP.get(file_type)
            if lang_tag:
                try:
                    tags.append(Tag(lang_tag))
                except ValueError:
                    pass

            if self._use_ai:
                try:
                    content = path.read_text(encoding="utf-8", errors="ignore")
                except OSError:
                    content = ""
                import_names = [i.module or i.path or "" for i in resolved_imports]
                log.info("  -> AI tagging: %s (%d imports, %d exports)",
                         path.name, len(import_names), len(exports))
                t0 = time.time()
                ai_tags, summary = self._ai_client.tag_and_summarize(
                    path, content, import_names, exports
                )
                elapsed = round(time.time() - t0, 2)
                log.info("  -> AI done in %.2fs: tags=%s summary=%r",
                         elapsed, ai_tags, summary[:80] if summary else "")
                for t in ai_tags:
                    try:
                        tag = Tag(t)
                        if tag not in tags:
                            tags.append(tag)
                    except ValueError:
                        pass

            graph.nodes[node_id] = NodeModel(
                id=node_id,
                path=node_id,
                file_type=file_type,
                summary=summary,
                tags=tags,
                imports=resolved_imports,
                exports=exports,
            )

        log.info("Parse phase complete — %d files, %d edges", processed, len(graph.edges))

        for node_id, node in graph.nodes.items():
            total = in_degree[node_id] + out_degree[node_id]
            node.connection_count = total

            if in_degree[node_id] == 0:
                node.node_type = NodeType.ROOT
            elif out_degree[node_id] == 0:
                node.node_type = NodeType.LEAF
            else:
                node.node_type = NodeType.BRANCH

        counts = [n.connection_count for n in graph.nodes.values() if Tag.BARREL not in n.tags]
        graph.metadata = GraphMetadata(
            total_nodes=len(graph.nodes),
            total_edges=len(graph.edges),
            min_connections=min(counts, default=0),
            max_connections=max(counts, default=0),
        )

        if output_path.exists():
            try:
                prev = GraphModel.model_validate_json(output_path.read_text(encoding="utf-8"))
                preserved = 0
                for node_id, node in graph.nodes.items():
                    if node_id in prev.nodes:
                        node.selection = prev.nodes[node_id].selection
                        preserved += 1
                if preserved:
                    log.info("Preserved selections for %d node(s) from previous run", preserved)
            except Exception:
                pass
            output_path.unlink()

        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(graph.to_json(), encoding="utf-8")
        log.info("Written %d nodes, %d edges -> %s", len(graph.nodes), len(graph.edges), output_path.name)

        return graph
