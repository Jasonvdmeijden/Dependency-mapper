# server

Optional Flask backend service. Exposes the analyzer and AI provider over HTTP/WebSocket so the frontend can trigger analysis, watch files, and run AI select without touching the filesystem directly.

## Start

```bash
# Claude CLI provider
start-server-claude.bat

# Ollama provider
start-server-ollama.bat

# Manual
ENV_FILE=.env.claude-cli uv run --python 3.12 \
  --with flask --with flask-sock --with pydantic --with anthropic --with python-dotenv --with click \
  C:/dev/ai/dependency-chart/server/server.py
```

Runs on `http://localhost:5174`.

## Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Liveness check |
| `GET` | `/schema/version` | Current graph.json schema version |
| `GET` | `/output/latest` | Serve the most recently written graph JSON |
| `GET` | `/file?path=` | Read a file (sandboxed to `ALLOWED_ROOT`) |
| `PUT` | `/file?path=` | Write a file (used by frontend to save selections) |
| `GET` | `/file/stat?path=` | Return `mtime` for file-watch polling |
| `GET` | `/browse` | Open a native file picker dialog, return selected paths |
| `POST` | `/analyze` | Run the analyzer against given entry files |
| `POST` | `/ai/select` | Run AI node selection against a graph summary |
| `WS` | `/ws` | WebSocket stream for `ai_start/ai_done/ai_error` events |

## Structure

```
server/
  server.py      — Flask app, all route handlers
  api/
    file_api.py  — Sandboxed file read/write/stat helpers
    ws_manager.py — WebSocket client registry + broadcast queue
```

## Dependencies

- `server` → `analyzer` (for analysis runs)
- `server` → `ai` (for AI select)
