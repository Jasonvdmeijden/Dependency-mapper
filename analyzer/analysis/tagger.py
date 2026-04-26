from __future__ import annotations
import logging
import time
from pathlib import Path
from analyzer.schema import Tag
from analyzer.analysis.traversal import NodeData

log = logging.getLogger("depserver")

_LANG_TAG_MAP: dict[str, str] = {
    "javascript": "JAVASCRIPT", "jsx": "JSX", "typescript": "TYPESCRIPT",
    "tsx": "JSX", "python": "PYTHON", "java": "JAVA", "kotlin": "JAVA",
    "css": "CSS", "scss": "SCSS", "html": "HTML",
}


def language_tags(node: NodeData) -> list[Tag]:
    """Return deterministic language/barrel tags for a node."""
    tags: list[Tag] = []
    if node.is_barrel:
        tags.append(Tag.BARREL)
    lang_tag = _LANG_TAG_MAP.get(node.file_type)
    if lang_tag:
        try:
            tags.append(Tag(lang_tag))
        except ValueError:
            pass
    return tags


def apply_ai_tags(node: NodeData, ai_client) -> tuple[list[Tag], str]:
    """Call the AI client to tag and summarise a single node. Returns (tags, summary)."""
    try:
        content = node.path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        content = ""

    import_names = [i.module or i.path or "" for i in node.imports]
    log.info("  -> AI tagging: %s (%d imports, %d exports)",
             node.path.name, len(import_names), len(node.exports))
    t0 = time.time()
    ai_tags_raw, summary = ai_client.tag_and_summarize(
        node.path, content, import_names, node.exports
    )
    elapsed = round(time.time() - t0, 2)
    log.info("  -> AI done in %.2fs: tags=%s summary=%r",
             elapsed, ai_tags_raw, summary[:80] if summary else "")

    tags: list[Tag] = []
    for t in ai_tags_raw:
        try:
            tag = Tag(t)
            if tag not in tags:
                tags.append(tag)
        except ValueError:
            pass
    return tags, summary
