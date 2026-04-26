from __future__ import annotations
import logging
import time
from pathlib import Path

from ai.providers import AIProvider, ProviderError, make_provider
from analyzer.config import get_provider_config

log = logging.getLogger("depserver")


class AIClient:
    """Broadcast-aware facade over an AIProvider. Emits ai_start/ai_done/ai_error events."""

    def __init__(self, broadcast=None, provider: AIProvider | None = None) -> None:
        self._broadcast = broadcast or (lambda e: None)
        self._provider = provider or make_provider(get_provider_config())

    def tag_and_summarize(
        self,
        path: Path,
        content: str,
        imports: list[str],
        exports: list[str],
        *,
        model: str | None = None,
        provider: str | None = None,
    ) -> tuple[list[str], str]:
        p = self._resolve_provider(provider)
        t0 = time.time()
        self._broadcast({"type": "ai_start", "op": "tag", "file": path.name, "ts": t0})
        try:
            tags, summary = p.tag_and_summarize(path, content, imports, exports, model=model)
            self._broadcast({
                "type": "ai_done", "op": "tag", "file": path.name,
                "tags": tags, "elapsed": round(time.time() - t0, 2), "ts": time.time(),
            })
            return tags, summary
        except ProviderError as e:
            self._broadcast({
                "type": "ai_error", "op": "tag", "file": path.name,
                "error": str(e), "elapsed": round(time.time() - t0, 2), "ts": time.time(),
            })
            log.warning("AI tagging failed for %s: %s", path.name, e)
            return [], ""

    def ai_select(
        self,
        query: str,
        graph_summary: dict,
        *,
        model: str | None = None,
        provider: str | None = None,
    ) -> list[str]:
        p = self._resolve_provider(provider)
        return p.ai_select(query, graph_summary, model=model)

    def parse(
        self,
        path: Path,
        content: str,
        *,
        model: str | None = None,
        provider: str | None = None,
    ) -> tuple[list, list]:
        p = self._resolve_provider(provider)
        return p.parse(path, content, model=model)

    def _resolve_provider(self, provider_key: str | None) -> AIProvider:
        if provider_key is None:
            return self._provider
        from ai.providers import PROVIDERS, ProviderConfig
        cls = PROVIDERS.get(provider_key)
        if cls is None:
            raise ValueError(f"Unknown provider: {provider_key!r}")
        cfg = get_provider_config()
        cfg.ai_provider = provider_key
        return cls(cfg)
