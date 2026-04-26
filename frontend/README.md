# frontend

Zero-build static web app. Open `index.html` directly in a browser — no server, no bundler, no install step.

## Usage

1. Double-click `index.html`
2. Click **Load Graph** and select a `graph.json` from `output/`
3. Optionally start the backend server to enable **Analyse** and **AI Select**

## Features

- D3 force-directed graph with heat map and tag-based colouring
- Four layout modes: Default, Path, Tag, Import Depth
- Right-click a node to select it and its descendants (human or AI selection)
- AI Select: describe nodes in plain English, backend selects matching nodes
- File watching: auto-reloads when `graph.json` changes on disk (requires server)
- Selection state is saved back to `graph.json` immediately on every change

## Structure

```
frontend/
  index.html   — Shell, toolbar, panels, modals
  app.js       — State, file I/O, AI select, WebSocket, bootstrap
  graph.js     — D3 rendering, layouts, forces, node/edge visuals
  styles.css   — All styles
```

## Server integration (optional)

When `server/server.py` is running on `localhost:5174` the frontend gains:

- **Analyse** button — triggers a full analysis run from the UI
- **File watching** — polls `/file/stat` every 2 s, reloads on change
- **AI Select** — proxies the query through the backend AI provider
- **WebSocket** — streams live `ai_start/ai_done/ai_error` events to the activity log

Without the server, Load Graph and all selection features still work fully offline.
