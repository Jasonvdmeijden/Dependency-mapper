from __future__ import annotations
import json
import logging
from pathlib import Path

log = logging.getLogger("depserver")

_EXT_CANDIDATES = [".ts", ".tsx", ".jsx", ".js", "/index.ts", "/index.tsx", "/index.jsx", "/index.js"]

_KNOWN_EXTS = frozenset([
    ".ts", ".tsx", ".js", ".jsx", ".py",
    ".java", ".kt", ".css", ".scss", ".sass", ".less", ".html", ".htm",
])


def resolve_import(base_dir: Path, spec: str) -> Path | None:
    """Resolve spec relative to base_dir, trying common extensions."""
    already_has_ext = Path(spec).suffix in _KNOWN_EXTS
    candidates = [spec] if already_has_ext else [spec + ext for ext in _EXT_CANDIDATES] + [spec]
    for c in candidates:
        resolved = (base_dir / c).resolve()
        if resolved.is_file():
            return resolved
    return None


def detect_base_urls(entry_files: list[Path]) -> list[Path]:
    """Walk up from each entry file looking for jsconfig/tsconfig baseUrl."""
    base_urls: list[Path] = []
    seen_roots: set[Path] = set()

    for entry in entry_files:
        for parent in entry.parents:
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
                    except (OSError, json.JSONDecodeError):
                        pass
            if (parent / "package.json").is_file():
                break

    return base_urls
