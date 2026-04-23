# Dependency Chart — Project Rules

## What This Is
A two-part local toolchain for visualising codebase dependency graphs as part of a migration pipeline.
- **Backend** (`backend/`): One-shot Python CLI. Parses a codebase from entry files, tags nodes via Anthropic AI, outputs `output/graph.json`.
- **Frontend** (`frontend/`): Zero-build static HTML app. Loads the JSON, renders a D3 force-directed spider map, supports human and AI node selection saved back to the file.

## Stack
- Backend: Python 3.10+, Pydantic v2, Click, `anthropic` SDK, `python-dotenv`
- Frontend: Vanilla JS + HTML + CSS, D3.js v7 via CDN — **no build step, no bundler**
- AI: Anthropic `claude-sonnet-4-6` for tagging/summaries (backend) and node selection (frontend)

## Key Contracts
- `backend/schema.py` defines the Pydantic models that are the source of truth for the JSON shape.
- The JSON schema version lives in `GraphModel.version`. Bump it if the shape changes.
- `output/graph.json` is the **single source of truth** for both graph data and selection state.

## Backend Rules
- Parser architecture: factory pattern. Every language gets its own file in `backend/parsers/`. Add a new language by adding a class there and registering it in `factory.py`. Never add language-specific logic to `analyzer.py`.
- AI fallback parser is last resort only — prefer deterministic regex parsers.
- `ai_client.py` wraps the Anthropic SDK. If you want to swap providers, replace only this file. Expose `tag_and_summarize(path, content, imports, exports) -> (tags, summary)`.
- Skip `node_modules`, `__pycache__`, `dist`, `build`, `.git`, `venv`, `.venv` during traversal.
- The CLI always deletes the old output file before writing a new one.
- API key: read `ANTHROPIC_API_KEY` from environment or `.env` file.

## Frontend Rules
- The app must open by double-clicking `index.html` — no `localhost` server required.
- File I/O uses the **File System Access API** (`showOpenFilePicker`). The user grants write permission once; all saves happen in-place.
- File watching: poll the file handle every 2 seconds on `lastModified`. Reload graph on change.
- Human selections: solid gold ring (`#f59e0b`). AI selections: dashed purple ring (`#a855f7`). Both: both rings.
- Every selection change immediately calls `saveFile()`.
- API key for AI selection: stored in `localStorage` under key `anthropic_api_key`, entered via the settings panel.
- No comments explaining *what* code does. Only add comments for non-obvious *why* (hidden constraint, workaround, invariant).

## Heatmap
Logarithmic, relative to `metadata.min_connections` / `metadata.max_connections`:
`blue #3b82f6 → green #22c55e → yellow #eab308 → orange #f97316 → red #ef4444`

## Tag Enum (canonical list)
`ROOT_NODE | LEAF_NODE | BRANCH_NODE | API | STORE | SERVICE | COMPONENT | TEMPLATE | STYLE | UTIL | TYPESCRIPT | JAVASCRIPT | PYTHON | JAVA | CSS | SCSS | HTML | JSX | ANGULAR | REACT | CONFIG | TEST`
