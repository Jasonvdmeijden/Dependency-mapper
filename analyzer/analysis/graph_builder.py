from __future__ import annotations
import logging
from pathlib import Path
import json
from analyzer.schema import GraphModel, GraphMetadata, NodeModel, Edge, Tag, NodeType
from analyzer.analysis.traversal import TraversalResult

log = logging.getLogger("depserver")

CURRENT_SCHEMA_VERSION = "1.0.0"

# (has_incoming, has_outgoing) -> NodeType
_NODE_TYPE_MAP: dict[tuple[bool, bool], NodeType] = {
    (False, False): NodeType.ROOT,
    (False, True):  NodeType.ROOT,
    (True,  False): NodeType.LEAF,
    (True,  True):  NodeType.BRANCH,
}


def build_graph(
    result: TraversalResult,
    root_files: list[Path],
    tag_map: dict[str, list[Tag]],
    summary_map: dict[str, str],
) -> GraphModel:
    """Assemble a GraphModel from traversal result + computed tags/summaries."""
    graph = GraphModel(root_files=[str(f) for f in root_files])

    for node_id, node_data in result.nodes.items():
        tags = tag_map.get(node_id, [])
        summary = summary_map.get(node_id, "")
        total = result.in_degree[node_id] + result.out_degree[node_id]
        node_type = _NODE_TYPE_MAP[result.in_degree[node_id] > 0, result.out_degree[node_id] > 0]

        graph.nodes[node_id] = NodeModel(
            id=node_id,
            path=str(node_data.path),
            file_type=node_data.file_type,
            summary=summary,
            tags=tags,
            imports=node_data.imports,
            exports=node_data.exports,
            connection_count=total,
            node_type=node_type,
        )

    for source, target, imported_names in result.edges:
        graph.edges.append(Edge(source=source, target=target, imported_names=imported_names))

    counts = [
        n.connection_count for n in graph.nodes.values()
        if Tag.BARREL not in n.tags
    ]
    graph.metadata = GraphMetadata(
        total_nodes=len(graph.nodes),
        total_edges=len(graph.edges),
        min_connections=min(counts, default=0),
        max_connections=max(counts, default=0),
    )

    return graph


def preserve_selections(graph: GraphModel, output_path: Path) -> None:
    """Copy selection state from the previous run's output file into graph."""
    if not output_path.exists():
        return
    try:
        raw = output_path.read_text(encoding="utf-8")
        prev_version = json.loads(raw).get("version", "unknown")
        if prev_version != CURRENT_SCHEMA_VERSION:
            log.warning(
                "Previous graph.json has schema version %s (current: %s) — skipping selection restore",
                prev_version, CURRENT_SCHEMA_VERSION,
            )
            return
        prev = GraphModel.model_validate_json(raw)
        preserved = sum(
            1 for node_id, node in graph.nodes.items()
            if node_id in prev.nodes and _copy_selection(node, prev.nodes[node_id])
        )
        if preserved:
            log.info("Preserved selections for %d node(s) from previous run", preserved)
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        log.warning("Could not restore previous selections: %s", exc)


def _copy_selection(node: NodeModel, prev: NodeModel) -> bool:
    node.selection = prev.selection
    return True


def write_graph(graph: GraphModel, output_path: Path) -> None:
    if output_path.exists():
        output_path.unlink()
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(graph.to_json(), encoding="utf-8")
    log.info("Written %d nodes, %d edges -> %s",
             len(graph.nodes), len(graph.edges), output_path.name)
