# ai

Provider abstraction layer. Wraps all LLM calls behind a single interface so the rest of the codebase never touches a specific SDK directly.

## Structure

```
ai/
  client.py      — AIClient facade (broadcast-aware, routes calls to the active provider)
  providers.py   — AIProvider base class + ClaudeCLI, Anthropic SDK, and Ollama implementations
```

## Providers

| Key | Description | Requires |
|---|---|---|
| `claude-cli` | Shells out to the `claude` CLI using OAuth session auth | Claude Code installed |
| `anthropic` | Anthropic Python SDK | `AI_API_KEY` |
| `ollama` | Local Ollama server via REST | Ollama running on `OLLAMA_BASE_URL` |

## Configuration

Set via environment / `.env` file:

```
AI_PROVIDER=claude-cli       # claude-cli | anthropic | ollama
AI_MODEL=                    # override default model for the chosen provider
AI_API_KEY=                  # required for anthropic provider only
OLLAMA_BASE_URL=http://localhost:11434
```

## Interface

Every provider implements three methods:

```python
tag_and_summarize(path, content, imports, exports, *, model=None) -> (tags, summary)
ai_select(query, graph_summary, *, model=None) -> [node_ids]
parse(path, content, *, model=None) -> (imports, exports)
```

`AIClient` wraps whichever provider is active and emits `ai_start` / `ai_done` / `ai_error` broadcast events around each call.
