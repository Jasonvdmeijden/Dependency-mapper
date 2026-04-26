from __future__ import annotations
import logging
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from analyzer.schema import GraphModel
from analyzer.analysis.resolver import detect_base_urls
from analyzer.analysis.traversal import traverse, NodeData
from analyzer.analysis.tagger import language_tags, apply_ai_tags
from analyzer.analysis.graph_builder import build_graph, preserve_selections, write_graph

log = logging.getLogger("depserver")

_DEFAULT_TAG_CONCURRENCY = 4


def _tag_concurrency() -> int:
    try:
        return int(os.environ.get("AI_TAGGING_CONCURRENCY", _DEFAULT_TAG_CONCURRENCY))
    except (TypeError, ValueError):
        return _DEFAULT_TAG_CONCURRENCY


class Analyzer:
    def __init__(self, ai_client=None, use_ai: bool = True) -> None:
        self._use_ai = use_ai and ai_client is not None
        self._ai_client = ai_client

    def run(self, entry_files: list[Path], output_path: Path) -> GraphModel:
        base_urls = detect_base_urls(entry_files)
        if base_urls:
            log.info("Detected baseUrl roots: %s", [str(b) for b in base_urls])

        result = traverse(entry_files, base_urls)

        tag_map, summary_map = self._tag_all(result.nodes)

        graph = build_graph(result, entry_files, tag_map, summary_map)
        preserve_selections(graph, output_path)
        write_graph(graph, output_path)
        return graph

    def _tag_all(
        self, nodes: dict[str, NodeData]
    ) -> tuple[dict[str, list], dict[str, str]]:
        tag_map: dict[str, list] = {}
        summary_map: dict[str, str] = {}

        if not self._use_ai:
            for node_id, node_data in nodes.items():
                tag_map[node_id] = language_tags(node_data)
                summary_map[node_id] = ""
            return tag_map, summary_map

        concurrency = _tag_concurrency()
        log.info("AI tagging %d nodes with concurrency=%d", len(nodes), concurrency)

        def _tag_one(item: tuple[str, NodeData]) -> tuple[str, list, str]:
            node_id, node_data = item
            base_tags = language_tags(node_data)
            ai_tags, summary = apply_ai_tags(node_data, self._ai_client)
            merged = base_tags[:]
            for tag in ai_tags:
                if tag not in merged:
                    merged.append(tag)
            return node_id, merged, summary

        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            futures = {pool.submit(_tag_one, item): item[0] for item in nodes.items()}
            for fut in as_completed(futures):
                try:
                    node_id, tags, summary = fut.result()
                except Exception as exc:
                    node_id = futures[fut]
                    log.warning("AI tagging failed for %s: %s", node_id, exc)
                    tags = language_tags(nodes[node_id])
                    summary = ""
                tag_map[node_id] = tags
                summary_map[node_id] = summary

        return tag_map, summary_map
