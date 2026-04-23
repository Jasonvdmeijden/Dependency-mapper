# Dependency Mapping Tool — Task Plan

Legend: `[ ]` not started · `[~]` in progress · `[x]` complete

---

## Phase 0 — Foundation
- [x] **0.1** Create project folder structure (`backend/`, `frontend/`, `backend/parsers/`, `output/`)
- [x] **0.2** Write `CLAUDE.md`
- [x] **0.3** Write `backend/requirements.txt`
- [x] **0.4** Write `.env.example`

## Phase 1 — Backend: Schema & Config
- [x] **1.1** `backend/schema.py` — Pydantic models: `NodeImport`, `NodeModel`, `GraphModel`, `GraphMetadata`
- [x] **1.2** `backend/config.py` — load `ANTHROPIC_API_KEY` from env / `.env`

## Phase 2 — Backend: Parser Factory
- [x] **2.1** `backend/parsers/base.py` — `AbstractParser` interface
- [x] **2.2** `backend/parsers/factory.py` — extension → parser mapping with AI fallback
- [x] **2.3** `backend/parsers/javascript.py` — `.js / .mjs / .cjs`
- [x] **2.4** `backend/parsers/typescript.py` — `.ts / .tsx / .jsx`, Angular decorators
- [x] **2.5** `backend/parsers/python_parser.py` — `.py`
- [x] **2.6** `backend/parsers/java_parser.py` — `.java / .kt`
- [x] **2.7** `backend/parsers/css_parser.py` — `.css / .scss / .less`
- [x] **2.8** `backend/parsers/html_parser.py` — `.html`, Angular template refs
- [x] **2.9** `backend/parsers/ai_fallback.py` — Claude-based catch-all

## Phase 3 — Backend: AI Tagging & Summaries
- [x] **3.1** `backend/ai_client.py` — `AIClient` wrapper; `tag_and_summarize()` method
- [x] **3.2** Structured prompt using tool-use / JSON mode, tag enum, one-liner summary
- [x] **3.3** Retry with exponential backoff

## Phase 4 — Backend: Analyser & CLI
- [x] **4.1** `backend/analyzer.py` — BFS traversal, dedup, path resolution, skip lists
- [x] **4.2** Populate `connection_count` (in + out degree)
- [x] **4.3** Compute `metadata.min_connections` / `max_connections`
- [x] **4.4** `backend/main.py` — Click CLI: `--entry` (multiple), `--output`, `--no-ai` flag
- [x] **4.5** Smoke test against this project

## Phase 5 — Frontend: Layout & File Loading
- [x] **5.1** `frontend/index.html` — toolbar, SVG canvas, side panel
- [x] **5.2** `frontend/styles.css` — dark theme, selection rings, legend
- [x] **5.3** `frontend/app.js` — `loadFile()`, `watchFile()` (2s poll), `saveFile()`

## Phase 6 — Frontend: D3 Graph
- [x] **6.1** `frontend/graph.js` — force simulation setup
- [x] **6.2** Logarithmic heatmap colour function
- [x] **6.3** Charge strength by `connection_count` for clustering
- [x] **6.4** Node circles: size + colour + selection rings
- [x] **6.5** Edge lines with opacity
- [x] **6.6** Zoom / pan + node drag
- [x] **6.7** Hover tooltip
- [x] **6.8** Click to toggle human selection + auto-save
- [x] **6.9** Legend (gradient bar + colour key)

## Phase 7 — Frontend: AI Selection
- [x] **7.1** Settings panel with API key input → `localStorage`
- [x] **7.2** `aiSelect(prompt)` — POST to Anthropic API, receive node ID array, apply `selection.ai`
- [x] **7.3** Visual distinction: dashed purple ring (AI) vs solid gold ring (human)
- [x] **7.4** Auto-save after AI selection

## Phase 8 — Verification
- [x] **8.1** Backend: run against this project, JSON output verified
- [x] **8.2** Frontend: renders correctly in browser
- [ ] **8.3** Heatmap spans blue→red correctly (needs real project with varied node counts)
- [ ] **8.4** Human selection persists across file reloads
- [ ] **8.5** AI selection visually distinct and saved
- [ ] **8.6** File watcher reloads on external edit

---

## Phase 9 — Output Naming Per Project
- [ ] **9.1** `backend/main.py` — derive output filename from entry file basenames when `--output` not set
  - e.g. entries `[src/main.ts, src/app.ts]` → `output/main-app.json`
  - `--output` flag still overrides
- [ ] **9.2** Backend server: return the resolved output path in the API response so frontend knows which file to load

## Phase 10 — Recursive Human Selection
- [ ] **10.1** `frontend/graph.js` — `collectDescendants(nodeId)`: BFS over edges from node, return all reachable node IDs
- [ ] **10.2** On human node click: select clicked node AND all descendants; toggle behaviour: if node is already selected, deselect clicked node + all descendants
- [ ] **10.3** Update `updateAllNodeSelections()` after recursive operation, then `saveFile()`

## Phase 11 — Backend Trigger from Frontend
- [ ] **11.1** `backend/server.py` — lightweight Flask HTTP server on `localhost:5174`
  - `POST /analyze` — body: `{ entry_files: string[], no_ai: bool }` → runs Analyzer, returns `{ output_file, nodes, edges }`
  - `GET /health` — returns `{ status: "ok" }`
  - CORS: allow `*` (local tool only)
- [ ] **11.2** `backend/requirements.txt` — add `flask`
- [ ] **11.3** `frontend/index.html` — add "Analyse" panel: multi-line textarea for entry file paths, `--no-ai` checkbox, "Run Analysis" button, status/output line
- [ ] **11.4** `frontend/app.js` — `runAnalysis()`: POST to `http://localhost:5174/analyze`, on success auto-load the returned output file path via `loadFileByPath()`
  - Since File System Access API needs user gesture to open a file, show the output path and a "Load result" button if auto-open fails
- [ ] **11.5** `.claude/launch.json` — add second config to start the Flask server via `uv run`
- [ ] **11.6** `frontend/styles.css` — style the analysis panel
