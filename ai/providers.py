from __future__ import annotations
import json
import logging
import os
import subprocess
import time
import urllib.request
import urllib.error
from abc import ABC, abstractmethod
from pathlib import Path

from analyzer.schema import Tag

log = logging.getLogger("depserver")

_TAG_VALUES = [t.value for t in Tag]
_TIMEOUT = 120  # seconds


class ProviderError(RuntimeError):
    """Raised by any AIProvider when inference fails. Wraps provider-specific exceptions."""


def _strip_fences(raw: str) -> str:
    """Remove markdown code fences from a string if present."""
    raw = raw.strip()
    if raw.startswith("```"):
        raw = raw.split("\n", 1)[-1].rsplit("```", 1)[0].strip()
    return raw


# ── Provider config ───────────────────────────────────────────

class ProviderConfig:
    def __init__(
        self,
        ai_provider: str = "claude-cli",
        ai_model: str | None = None,
        ai_api_key: str | None = None,
        ollama_base_url: str = "http://localhost:11434",
    ) -> None:
        self.ai_provider = ai_provider
        self.ai_model = ai_model
        self.ai_api_key = ai_api_key
        self.ollama_base_url = ollama_base_url


# ── Abstract base ─────────────────────────────────────────────

class AIProvider(ABC):
    REQUIRES_API_KEY: bool = False
    DEFAULT_MODEL: str = ""

    def __init__(self, config: ProviderConfig) -> None:
        self._config = config

    def _resolve_model(self, override: str | None) -> str:
        return override or self._config.ai_model or self.DEFAULT_MODEL

    @abstractmethod
    def tag_and_summarize(
        self,
        path: Path,
        content: str,
        imports: list[str],
        exports: list[str],
        *,
        model: str | None = None,
    ) -> tuple[list[str], str]: ...

    @abstractmethod
    def ai_select(
        self,
        query: str,
        graph_summary: dict,
        *,
        model: str | None = None,
    ) -> list[str]: ...

    @abstractmethod
    def parse(
        self,
        path: Path,
        content: str,
        *,
        model: str | None = None,
    ) -> tuple[list, list]: ...


# ── Claude CLI provider ───────────────────────────────────────

class ClaudeCLIProvider(AIProvider):
    DEFAULT_MODEL = "claude-sonnet-4-6"

    def _run(self, prompt: str, system: str, model: str | None = None) -> dict:
        cmd = [
            "claude", "-p",
            "--system-prompt", system,
            "--output-format", "json",
            "--model", self._resolve_model(model),
        ]
        # Strip AI_API_KEY so the CLI uses OAuth session auth
        env = {k: v for k, v in os.environ.items() if k not in ("AI_API_KEY", "ANTHROPIC_API_KEY")}
        try:
            result = subprocess.run(
                cmd, input=prompt, capture_output=True, text=True,
                encoding="utf-8", timeout=_TIMEOUT, env=env,
            )
        except (subprocess.TimeoutExpired, OSError) as e:
            raise ProviderError(f"claude CLI failed: {e}") from e
        if result.returncode != 0:
            raise ProviderError(f"claude CLI error: {result.stderr.strip() or result.stdout.strip()}")
        try:
            outer = json.loads(result.stdout)
        except json.JSONDecodeError as e:
            raise ProviderError(f"claude CLI returned non-JSON: {result.stdout[:200]}") from e
        if outer.get("is_error"):
            raise ProviderError(f"claude error: {outer.get('result', 'unknown')}")
        raw = _strip_fences(outer.get("result", ""))
        if not raw:
            raise ProviderError("Empty result from claude CLI")
        try:
            return json.loads(raw)
        except json.JSONDecodeError as e:
            raise ProviderError(f"claude CLI returned invalid JSON in result: {raw[:200]}") from e

    def tag_and_summarize(self, path, content, imports, exports, *, model=None):
        prompt = (
            f"File: {path}\n"
            f"Imports: {', '.join(imports[:20]) or 'none'}\n"
            f"Exports: {', '.join(exports[:20]) or 'none'}\n\n"
            f"Content (first 2000 chars):\n{content[:2000]}"
        )
        system = (
            "Classify the source file. "
            "Reply with ONLY a raw JSON object — no markdown, no explanation. "
            f'Example: {{"tags": ["API"], "summary": "Handles authentication."}} '
            f"Valid tags: {_TAG_VALUES}"
        )
        data = self._run(prompt, system, model)
        tags = [t for t in data.get("tags", []) if t in _TAG_VALUES]
        return tags, data.get("summary", "")

    def ai_select(self, query, graph_summary, *, model=None):
        nodes_compact = {
            nid: {"path": n.get("path"), "tags": n.get("tags"),
                  "node_type": n.get("node_type"), "summary": n.get("summary")}
            for nid, n in graph_summary.get("nodes", {}).items()
        }
        prompt = f'Query: "{query}"\n\nNodes (id → details):\n{json.dumps(nodes_compact, indent=2)}'
        system = (
            "You are a code-analysis assistant. Given dependency graph nodes and a query, "
            "return the exact node IDs (the keys) that best match. "
            "Reply with ONLY a raw JSON object — no markdown, no explanation. "
            'Example: {"node_ids": ["src/foo.js", "src/bar.js"]}'
        )
        data = self._run(prompt, system, model)
        return data.get("node_ids", [])

    def parse(self, path, content, *, model=None):
        prompt = (
            f"Analyse this {path.suffix} file and extract its imports and exports.\n"
            "Return ONLY valid JSON: "
            '{"imports": [{"type": "internal"|"external", "path": "..."|null, "module": "..."|null}], "exports": ["name"]}\n\n'
            f"File path: {path}\n\nContent:\n{content[:8000]}"
        )
        system = "Extract imports and exports. Reply with ONLY raw JSON, no markdown."
        data = self._run(prompt, system, model)
        return data.get("imports", []), data.get("exports", [])


# ── Anthropic SDK provider ────────────────────────────────────

class AnthropicProvider(AIProvider):
    REQUIRES_API_KEY = True
    DEFAULT_MODEL = "claude-sonnet-4-6"

    def __init__(self, config: ProviderConfig) -> None:
        super().__init__(config)
        import anthropic
        self._client = anthropic.Anthropic(api_key=config.ai_api_key)

    def _complete(self, prompt: str, system: str, model: str | None = None) -> dict:
        import anthropic
        try:
            response = self._client.messages.create(
                model=self._resolve_model(model),
                max_tokens=1024,
                system=system,
                messages=[{"role": "user", "content": prompt}],
            )
        except anthropic.APIError as e:
            raise ProviderError(f"Anthropic API error: {e}") from e
        try:
            raw = _strip_fences(response.content[0].text)
            return json.loads(raw)
        except json.JSONDecodeError as e:
            raise ProviderError(f"Anthropic returned invalid JSON: {raw[:200]}") from e

    def tag_and_summarize(self, path, content, imports, exports, *, model=None):
        prompt = (
            f"File: {path}\nImports: {', '.join(imports[:20]) or 'none'}\n"
            f"Exports: {', '.join(exports[:20]) or 'none'}\n\nContent:\n{content[:2000]}"
        )
        system = (
            "Classify the source file. Reply with ONLY raw JSON. "
            f'Example: {{"tags": ["API"], "summary": "..."}} Valid tags: {_TAG_VALUES}'
        )
        data = self._complete(prompt, system, model)
        tags = [t for t in data.get("tags", []) if t in _TAG_VALUES]
        return tags, data.get("summary", "")

    def ai_select(self, query, graph_summary, *, model=None):
        nodes_compact = {
            nid: {"path": n.get("path"), "tags": n.get("tags"), "summary": n.get("summary")}
            for nid, n in graph_summary.get("nodes", {}).items()
        }
        prompt = f'Query: "{query}"\n\nNodes:\n{json.dumps(nodes_compact, indent=2)}'
        system = (
            "Return node IDs matching the query. "
            'Reply with ONLY raw JSON: {"node_ids": ["id1", "id2"]}'
        )
        data = self._complete(prompt, system, model)
        return data.get("node_ids", [])

    def parse(self, path, content, *, model=None):
        prompt = (
            f"Extract imports and exports from this {path.suffix} file.\n"
            'Reply ONLY with JSON: {"imports": [...], "exports": [...]}\n\n'
            f"Content:\n{content[:8000]}"
        )
        system = "Extract imports and exports. Reply with ONLY raw JSON."
        data = self._complete(prompt, system, model)
        return data.get("imports", []), data.get("exports", [])


# ── Ollama provider ───────────────────────────────────────────

class OllamaProvider(AIProvider):
    DEFAULT_MODEL = "llama3.2"

    def _complete(self, prompt: str, system: str, model: str | None = None) -> dict:
        url = f"{self._config.ollama_base_url}/v1/chat/completions"
        payload = json.dumps({
            "model": self._resolve_model(model),
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": prompt},
            ],
            "stream": False,
        }).encode("utf-8")
        req = urllib.request.Request(
            url, data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=_TIMEOUT) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, OSError) as e:
            raise ProviderError(f"Ollama request failed: {e}") from e
        try:
            raw = _strip_fences(data["choices"][0]["message"]["content"])
            return json.loads(raw)
        except (KeyError, json.JSONDecodeError) as e:
            raise ProviderError(f"Ollama returned unexpected response: {e}") from e

    def tag_and_summarize(self, path, content, imports, exports, *, model=None):
        prompt = (
            f"File: {path}\nImports: {', '.join(imports[:20]) or 'none'}\n"
            f"Exports: {', '.join(exports[:20]) or 'none'}\n\nContent:\n{content[:2000]}"
        )
        system = (
            "Classify the source file. Reply with ONLY raw JSON. "
            f'Example: {{"tags": ["API"], "summary": "..."}} Valid tags: {_TAG_VALUES}'
        )
        data = self._complete(prompt, system, model)
        tags = [t for t in data.get("tags", []) if t in _TAG_VALUES]
        return tags, data.get("summary", "")

    def ai_select(self, query, graph_summary, *, model=None):
        nodes_compact = {
            nid: {"path": n.get("path"), "tags": n.get("tags"), "summary": n.get("summary")}
            for nid, n in graph_summary.get("nodes", {}).items()
        }
        prompt = f'Query: "{query}"\n\nNodes:\n{json.dumps(nodes_compact, indent=2)}'
        system = 'Return node IDs matching the query. Reply ONLY with JSON: {"node_ids": ["id1"]}'
        data = self._complete(prompt, system, model)
        return data.get("node_ids", [])

    def parse(self, path, content, *, model=None):
        prompt = (
            f"Extract imports and exports from this {path.suffix} file.\n"
            'Reply ONLY with JSON: {"imports": [...], "exports": [...]}\n\n'
            f"Content:\n{content[:8000]}"
        )
        system = "Extract imports and exports. Reply with ONLY raw JSON."
        data = self._complete(prompt, system, model)
        return data.get("imports", []), data.get("exports", [])


# ── Factory ───────────────────────────────────────────────────

PROVIDERS: dict[str, type[AIProvider]] = {
    "claude-cli":  ClaudeCLIProvider,
    "anthropic":   AnthropicProvider,
    "ollama":      OllamaProvider,
}


def make_provider(config: ProviderConfig) -> AIProvider:
    cls = PROVIDERS.get(config.ai_provider)
    if cls is None:
        raise ValueError(
            f"Unknown AI provider: {config.ai_provider!r}. "
            f"Choose from: {list(PROVIDERS)}"
        )
    if cls.REQUIRES_API_KEY and not config.ai_api_key:
        raise ValueError(
            f"Provider '{config.ai_provider}' requires AI_API_KEY to be set."
        )
    return cls(config)
