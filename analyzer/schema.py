from __future__ import annotations
from datetime import datetime, timezone
from enum import Enum
from typing import Literal
from pydantic import BaseModel, Field


class NodeType(str, Enum):
    ROOT = "ROOT"
    LEAF = "LEAF"
    BRANCH = "BRANCH"


class Tag(str, Enum):
    API = "API"
    STORE = "STORE"
    SERVICE = "SERVICE"
    COMPONENT = "COMPONENT"
    TEMPLATE = "TEMPLATE"
    STYLE = "STYLE"
    UTIL = "UTIL"
    TYPESCRIPT = "TYPESCRIPT"
    JAVASCRIPT = "JAVASCRIPT"
    PYTHON = "PYTHON"
    JAVA = "JAVA"
    CSS = "CSS"
    SCSS = "SCSS"
    HTML = "HTML"
    JSX = "JSX"
    ANGULAR = "ANGULAR"
    REACT = "REACT"
    CONFIG = "CONFIG"
    TEST = "TEST"
    BARREL = "BARREL"


class NodeImport(BaseModel):
    type: Literal["internal", "external"]
    path: str | None = None
    module: str | None = None
    imported_names: list[str] = Field(default_factory=list)  # names imported from this module


class SelectionState(BaseModel):
    human: bool = False
    ai: bool = False
    human_root: bool = False  # True only on directly right-clicked nodes; False on recursive selections
    ai_root: bool = False     # True only on nodes directly returned by AI; False on recursive selections


class NodeModel(BaseModel):
    id: str
    path: str
    file_type: str
    summary: str = ""
    node_type: NodeType = NodeType.LEAF
    tags: list[Tag] = Field(default_factory=list)
    imports: list[NodeImport] = Field(default_factory=list)
    exports: list[str] = Field(default_factory=list)
    connection_count: int = 0
    selection: SelectionState = Field(default_factory=SelectionState)


class Edge(BaseModel):
    source: str
    target: str
    imported_names: list[str] = Field(default_factory=list)  # names source imports from target


class GraphMetadata(BaseModel):
    total_nodes: int = 0
    total_edges: int = 0
    min_connections: int = 0
    max_connections: int = 0


class GraphModel(BaseModel):
    version: str = "1.0.0"
    generated_at: str = Field(
        default_factory=lambda: datetime.now(timezone.utc).isoformat()
    )
    root_files: list[str] = Field(default_factory=list)
    nodes: dict[str, NodeModel] = Field(default_factory=dict)
    edges: list[Edge] = Field(default_factory=list)
    metadata: GraphMetadata = Field(default_factory=GraphMetadata)

    def to_json(self, indent: int = 2) -> str:
        return self.model_dump_json(indent=indent)
