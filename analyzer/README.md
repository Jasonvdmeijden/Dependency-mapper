# analyzer

Standalone CLI that traverses a codebase from one or more entry files and outputs a `graph.json` dependency graph. No server required.

## Usage

```bash
# With AI tagging (requires a configured provider)
uv run --python 3.12 --with click --with pydantic --with anthropic --with python-dotenv \
  analyzer/main.py -e src/index.ts

# Without AI (faster, no API key needed)
uv run --python 3.12 --with click --with pydantic --with python-dotenv \
  analyzer/main.py -e src/index.ts --no-ai

# Multiple entry files, custom output path
analyzer/main.py -e src/main.ts -e src/polyfills.ts -o output/my-graph.json
```

Output is written to `output/<entry-stems>.json` by default.

## Structure

```
analyzer/
  main.py          — CLI entrypoint (Click)
  schema.py        — Pydantic models (source of truth for graph.json shape)
  config.py        — Loads .env and builds ProviderConfig
  analysis/
    analyzer.py    — Orchestrates traversal → tagging → graph build
    traversal.py   — Frontier BFS, parallel file parsing (ProcessPoolExecutor)
    resolver.py    — Import path resolution, tsconfig/jsconfig baseUrl detection
    tagger.py      — Language tags + AI tag/summary calls
    graph_builder.py — Assembles GraphModel, preserves selections from prior run
  parsers/
    factory.py     — Returns the right parser for a given file extension
    base.py        — AbstractParser interface
    typescript.py, javascript.py, python_parser.py, ...
```

## Supported languages

TypeScript, JavaScript (ESM/CJS), JSX/TSX, Python, Java, Kotlin, CSS/SCSS/LESS, HTML, Angular templates.

## Dependencies

- `analyzer` → `ai` (optional, only when `--no-ai` is not set)
- No dependency on `server` or `frontend`
