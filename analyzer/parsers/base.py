from __future__ import annotations
from abc import ABC, abstractmethod
from pathlib import Path
from analyzer.schema import NodeImport


class AbstractParser(ABC):
    @abstractmethod
    def parse(self, path: Path) -> tuple[list[NodeImport], list[str]]:
        """Return (imports, exports) for the given file."""
