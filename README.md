# Dependency Mapper

A two-part local toolchain for visualising codebase dependency graphs as part of a migration pipeline.

> **Backend** — one-shot Python CLI that parses a codebase from entry files, tags every node with AI, and outputs `output/graph.json`.  
> **Frontend** — zero-build static HTML app that loads the JSON and renders an interactive D3 force-directed dependency graph.

---

## Screenshots

### Graph overview — Path layout
![Graph overview](docs/screenshots/graph-overview.png)

### Node detail panel
![Node detail panel](docs/screenshots/node-panel.png)

### AI Select + selection stats
![AI Select](docs/screenshots/ai-select.png)

---

## Features

### Graph visualisation
- **D3 force-directed** spider map with zoom and pan
- **Heat map** colouring — logarithmic scale from few connections (blue) to many (red)
- **Tag colouring** mode — each tag gets a distinct hue across the full colour wheel
- **Four layout modes** — Path (tree by import depth + file path), Import Depth (tree by BFS depth), Tag (clustered by primary tag), Default (free force simulation)
- **Node size** scales with connection count
- **Edge types** — Import, Template, Style, Selector, Lazy/Dynamic — each a distinct colour with directional arrows

### Selection system
- **Human selection** — right-click any node to recursively select it and all its dependencies (both forward and backward)
- **AI selection** — type a natural language query and let Claude pick the relevant nodes, then expand them recursively
- **Direct vs recursive** — directly selected nodes show a solid ring; recursively selected nodes show a dimmed dashed ring
- **Promote to direct** — right-click a recursive node to promote it to a direct root without deselecting
- **Selection stats** — live count in the toolbar: total selected, direct, and recursive
- All selections are saved back to `graph.json` immediately and persist across reloads

### Side panel
- Click any node to open a floating detail panel showing summary, tags, connection counts (total / inbound / outbound), imports, exports, and selection state
- Each section is independently collapsible

### AI features
- **AI Select** — describe the nodes you want in plain English; the backend calls Claude and returns matching node IDs which are then expanded recursively
- **AI Activity Log** — live dock at the bottom of the screen showing every AI call with timing
- **AI tagging** — during analysis, every file is tagged and summarised by Claude

### Layout & Forces panel
- **Node spacing** slider for Path and Import Depth modes
- **Link strength**, **link distance**, **charge**, and **cluster strength** sliders for physics-based modes
- Irrelevant controls are hidden per layout mode

### File watching
- Toggle file watching to auto-reload the graph whenever `graph.json` changes on disk (polls every 2 seconds)

---

## Project structure

```
dependency-mapper/
├── backend/
│   ├── server.py          # Flask API server (localhost:5174)
│   ├── analyzer.py        # Entry-point traversal and graph builder
│   ├── ai_client.py       # Claude CLI wrapper for tagging and AI select
│   ├── schema.py          # Pydantic models — source of truth for JSON shape
│   ├── config.py          # Environment / API key loading
│   └── parsers/
│       ├── factory.py     # Parser factory — maps file extensions to parsers
│       ├── typescript.py
│       ├── javascript.py
│       ├── python_parser.py
│       ├── java_parser.py
│       ├── css_parser.py
│       ├── html_parser.py
│       ├── angular_parser.py
│       ├── angular_html_parser.py
│       └── ai_fallback.py
├── frontend/
│   ├── index.html         # App shell
│   ├── app.js             # State, file I/O, AI select, side panel
│   ├── graph.js           # D3 rendering, layouts, selection logic
│   └── styles.css
├── .env.example
└── CLAUDE.md              # Project rules for AI-assisted development
```

---

## Requirements

### Backend
- Python 3.10+
- [Claude Code CLI](https://claude.ai/code) — used for AI tagging and AI select (requires a Claude Pro subscription; no API key needed)
- Dependencies: `flask`, `flask-sock`, `pydantic`, `click`, `python-dotenv`

### Frontend
- Any modern browser — no build step, no bundler
- The app opens by double-clicking `index.html` OR is served automatically after a backend analysis run

---

## Getting started

### 1. Install backend dependencies

```bash
pip install flask flask-sock pydantic click python-dotenv
```

Or with `uv`:

```bash
uv run --python 3.12 --with flask --with flask-sock --with pydantic --with click --with python-dotenv backend/server.py
```

### 2. Start the backend server

```bash
python backend/server.py
```

The server starts on `http://localhost:5174`. The green dot in the toolbar confirms it's reachable.

### 3. Run an analysis

Click **Analyse** in the toolbar, add your entry files (e.g. `src/main.ts`, `src/app.module.ts`), and click **Run Analysis**.

The backend traverses the codebase from those entry points, tags every file with Claude, and writes `output/graph.json`. The frontend auto-loads the result when analysis finishes.

To skip AI tagging (faster, no Claude calls):

```bash
python backend/main.py --no-ai src/main.ts
```

### 4. Load an existing graph

Click **Load Graph** and pick any `graph.json` file previously generated by the backend.

---

## Usage

### Navigating the graph
| Action | Result |
|---|---|
| Scroll | Zoom in / out |
| Click + drag (background) | Pan |
| Left-click a node | Open detail panel, highlight direct neighbours |
| Right-click a node | Toggle human selection (recursive) |
| Click background | Clear focus / close panel |

### Selecting nodes
- **Right-click** a node → selects it and all connected nodes recursively (both directions)
- **Right-click a recursive node** → promotes it to a direct selection root
- **Right-click a direct root** → deselects the entire selection tree
- **AI Select** → type a description in the search bar and press Enter or click **AI Select**

### Layout modes
| Mode | Description |
|---|---|
| **Path** *(default)* | Tree diagram — rows = import depth, columns = file path order |
| **Import Depth** | Same pyramid but columns sorted by connection count (hubs centred) |
| **Tag** | Nodes clustered by their primary tag |
| **Default** | Free force-directed simulation |

---

## Adding a new language parser

1. Create `backend/parsers/<language>_parser.py` implementing `AbstractParser`
2. Register it in `backend/parsers/factory.py` with the relevant file extensions

The `ai_fallback.py` parser is the last resort for unrecognised file types.

---

## License

MIT
