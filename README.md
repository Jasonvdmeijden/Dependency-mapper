# Dependency Chart

A local toolchain for visualising codebase dependency graphs as part of a migration pipeline. Parse a codebase from entry files, tag every node with AI, and explore the result as an interactive D3 force-directed graph.

---

## Packages

| Package | Description | README |
|---|---|---|
| [`analyzer/`](analyzer/README.md) | Standalone CLI — traverses a codebase and outputs `graph.json` | [→](analyzer/README.md) |
| [`ai/`](ai/README.md) | Provider abstraction — Claude CLI, Anthropic SDK, and Ollama | [→](ai/README.md) |
| [`server/`](server/README.md) | Optional Flask service — exposes analyzer and AI over HTTP/WebSocket | [→](server/README.md) |
| [`frontend/`](frontend/README.md) | Zero-build static web app — loads `graph.json` and renders the graph | [→](frontend/README.md) |

---

## How it fits together

```
analyzer/ ──→ output/graph.json ──→ frontend/
    ↑                                   ↑
   ai/          server/ ────────────────┘
                (optional)
```

- **`analyzer`** is the core. Run it from the CLI to produce a `graph.json`.
- **`ai`** is used by `analyzer` for tagging and by `server` for AI select. Swap providers via `.env`.
- **`server`** is optional. It lets the frontend trigger analysis, watch files, and run AI select without using the filesystem directly.
- **`frontend`** is always standalone. Load any `graph.json` by double-clicking `index.html`.

---

## Quick start

**1. Run the analyzer (no server needed)**

```bash
uv run --python 3.12 --with click --with pydantic --with python-dotenv \
  analyzer/main.py -e src/main.ts --no-ai
```

**2. Open the graph**

Double-click `frontend/index.html`, click **Load Graph**, and select the file from `output/`.

**3. Start the server (optional — enables Analyse button and AI Select in the UI)**

```bash
start-server-claude.bat    # Claude CLI provider
start-server-ollama.bat    # Ollama provider
```

---

## Features

- D3 force-directed graph with zoom and pan
- Heat map and tag-based node colouring
- Four layout modes: Path, Import Depth, Tag, Default
- Human and AI node selection — recursive, saved back to `graph.json`
- Side panel with summary, tags, imports, exports, and connection counts
- Live AI activity log with per-call timing
- File watching — auto-reloads when `graph.json` changes on disk

---

## Configuration

Copy `.env.example` to `.env` and set your provider:

```bash
AI_PROVIDER=claude-cli    # claude-cli | anthropic | ollama
AI_MODEL=                 # leave blank for provider default
AI_API_KEY=               # required for anthropic only
OLLAMA_BASE_URL=http://localhost:11434
```

Pre-built env files: `.env.claude-cli`, `.env.ollama`.

---

## Adding a language parser

1. Create `analyzer/parsers/<language>_parser.py` implementing `AbstractParser`
2. Register it in `analyzer/parsers/factory.py` with the relevant file extensions

---

## License

MIT
