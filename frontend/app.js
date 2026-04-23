// File I/O, state management, AI selection, and app bootstrap

const state = {
  graph: null,
  fileHandle: null,
  serverFilePath: null,
  watchInterval: null,
  lastModified: null,
  selectedNodeId: null,
  focusNodeId: null,       // left-click focus — highlights one-level deps permanently until cleared
  hoverNodeId: null,       // transient hover highlight, only active when focusNodeId is null
  selectionRoots: new Set(),   // IDs directly right-clicked; descendants are recursive
  aiSelectionRoots: new Set(), // IDs directly returned by AI; descendants are recursive
  backendOnline: false,
};

// ── File I/O ────────────────────────────────────────────────

async function loadFile() {
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
    });
    state.fileHandle = handle;
    state.serverFilePath = null;
    await readAndApply();
    updateWatchDot(true);
  } catch (e) {
    if (e.name !== 'AbortError') showToast('Failed to open file: ' + e.message);
  }
}

async function readAndApply() {
  if (!state.fileHandle) return;
  const file = await state.fileHandle.getFile();
  state.lastModified = file.lastModified;
  const text = await file.text();
  state.graph = JSON.parse(text);
  _restoreSelectionRoots();
  document.getElementById('empty-state').style.display = 'none';
  renderGraph(state.graph);
  refreshPanel();
}

let _saveTimer = null;
function scheduleSave() {
  clearTimeout(_saveTimer);
  _saveTimer = setTimeout(saveFile, 500);
}

async function saveFile() {
  if (!state.graph) return;
  const body = JSON.stringify(state.graph, null, 2);
  try {
    if (state.fileHandle) {
      const writable = await state.fileHandle.createWritable();
      await writable.write(body);
      await writable.close();
      // Update lastModified so the watcher doesn't treat our own save as an external change
      state.lastModified = (await state.fileHandle.getFile()).lastModified;
    } else if (state.serverFilePath) {
      const res = await fetch(
        `http://localhost:5174/file?path=${encodeURIComponent(state.serverFilePath)}`,
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }
      );
      if (!res.ok) throw new Error(await res.text());
      // Update lastModified so the watcher doesn't treat our own save as an external change
      const statRes = await fetch(`http://localhost:5174/file/stat?path=${encodeURIComponent(state.serverFilePath)}`);
      if (statRes.ok) state.lastModified = (await statRes.json()).mtime;
    }
  } catch (e) {
    showToast('Save failed: ' + e.message);
  }
}

async function autoLoadLatest() {
  try {
    const res = await fetch('http://localhost:5174/output/latest');
    if (!res.ok) return;
    const filePath = res.headers.get('X-File-Path');
    const graph = await res.json();
    state.graph = graph;
    _restoreSelectionRoots();
    state.fileHandle = null;
    state.serverFilePath = filePath;
    const statRes = await fetch(`http://localhost:5174/file/stat?path=${encodeURIComponent(filePath)}`);
    state.lastModified = statRes.ok ? (await statRes.json()).mtime : null;
    updateWatchDot(true);
    document.getElementById('empty-state').style.display = 'none';
    renderGraph(state.graph);
    refreshPanel();
    showToast(`Auto-loaded ${Object.keys(graph.nodes).length} nodes from ${filePath.split(/[\\/]/).pop()}`);
  } catch (_) {}
}

async function loadFileFromServer(filePath) {
  try {
    const res = await fetch(`http://localhost:5174/file?path=${encodeURIComponent(filePath)}`);
    if (!res.ok) throw new Error(await res.text());
    state.graph = await res.json();
    _restoreSelectionRoots();
    state.fileHandle = null;
    state.serverFilePath = filePath;
    // Seed mtime so first poll doesn't immediately trigger a reload
    const statRes = await fetch(`http://localhost:5174/file/stat?path=${encodeURIComponent(filePath)}`);
    state.lastModified = statRes.ok ? (await statRes.json()).mtime : null;
    updateWatchDot(true);
    document.getElementById('empty-state').style.display = 'none';
    renderGraph(state.graph);
    refreshPanel();
    showToast(`Loaded ${Object.keys(state.graph.nodes).length} nodes from ${filePath.split(/[\\/]/).pop()}`);
  } catch (e) {
    showToast('Auto-load failed: ' + e.message);
  }
}

// ── File watcher ─────────────────────────────────────────────

function startWatch() {
  if (state.watchInterval) return;
  state.watchInterval = setInterval(async () => {
    try {
      if (state.fileHandle) {
        // Handle-based watch (loaded via file picker)
        const file = await state.fileHandle.getFile();
        if (file.lastModified !== state.lastModified) {
          await readAndApply();
          showToast('Graph reloaded (file changed)');
        }
      } else if (state.serverFilePath) {
        // Server-based watch (loaded after analysis)
        const res = await fetch(
          `http://localhost:5174/file/stat?path=${encodeURIComponent(state.serverFilePath)}`
        );
        if (!res.ok) return;
        const { mtime } = await res.json();
        if (mtime !== state.lastModified) {
          state.lastModified = mtime;
          await loadFileFromServer(state.serverFilePath);
          showToast('Graph reloaded (file changed)');
        }
      }
    } catch (_) {}
  }, 2000);
}

function stopWatch() {
  clearInterval(state.watchInterval);
  state.watchInterval = null;
}

function updateWatchDot(active) {
  document.querySelector('.toggle-dot').classList.toggle('active', active);
  if (active) startWatch(); else stopWatch();
}

// ── Selection ────────────────────────────────────────────────

function updateSelectionStats() {
  const el = document.getElementById('selection-stats');
  if (!el || !state.graph) { el?.classList.add('hidden'); return; }

  const selectedIds = new Set(
    Object.entries(state.graph.nodes)
      .filter(([, n]) => n.selection?.human || n.selection?.ai)
      .map(([id]) => id)
  );

  if (!selectedIds.size) { el.classList.add('hidden'); return; }

  let direct = 0;
  selectedIds.forEach(id => {
    if (state.selectionRoots.has(id) || state.aiSelectionRoots.has(id)) direct++;
  });
  const recursive = selectedIds.size - direct;

  document.getElementById('sel-count').textContent = selectedIds.size;
  document.getElementById('sel-direct').textContent = direct;
  document.getElementById('sel-recursive').textContent = recursive;
  el.classList.remove('hidden');
}

function _restoreSelectionRoots() {
  state.selectionRoots.clear();
  state.aiSelectionRoots.clear();
  if (!state.graph) return;
  Object.entries(state.graph.nodes).forEach(([id, n]) => {
    if (n.selection?.human_root) state.selectionRoots.add(id);
    if (n.selection?.ai_root)    state.aiSelectionRoots.add(id);
  });
}

// Human selection is handled recursively in graph.js: toggleHumanSelectionRecursive()

// ── Backend health polling ────────────────────────────────────

async function checkBackendHealth() {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch('http://localhost:5174/health', { signal: controller.signal });
    clearTimeout(tid);
    state.backendOnline = res.ok;
  } catch {
    clearTimeout(tid);
    state.backendOnline = false;
  }
  const dot = document.getElementById('backend-dot');
  if (state.backendOnline) {
    dot.className = 'online';
    dot.title = 'Backend server reachable';
  } else {
    dot.className = 'offline';
    dot.title = 'Backend server offline — start backend/server.py on localhost:5174';
  }
}

// ── Analyse (trigger backend) ────────────────────────────────

function openAnalyse() {
  document.getElementById('analyse-overlay').classList.remove('hidden');
  setAnalyseStatus('', '');
}

function closeAnalyse() {
  document.getElementById('analyse-overlay').classList.add('hidden');
}

function setAnalyseStatus(type, msg) {
  const el = document.getElementById('analyse-status');
  el.className = `analyse-status${type ? ' ' + type : ' hidden'}`;
  el.textContent = msg;
}

// ── Entry file chips ──────────────────────────────────────────

const _entryFiles = []; // {name, path, handle}

function _renderEntryChips() {
  const container = document.getElementById('entry-chips');
  container.innerHTML = '';
  _entryFiles.forEach((f, i) => {
    const chip = document.createElement('div');
    chip.className = 'entry-chip';
    chip.innerHTML = `<span class="entry-chip-name" title="${f.path}">${f.name}</span>
      <button class="entry-chip-remove" data-i="${i}" title="Remove">×</button>`;
    chip.querySelector('.entry-chip-remove').addEventListener('click', () => {
      _entryFiles.splice(i, 1);
      _renderEntryChips();
    });
    container.appendChild(chip);
  });
}

async function openEntryFilePicker() {
  if (!state.backendOnline) {
    showToast('Backend must be running to browse files');
    return;
  }
  try {
    const res = await fetch('http://localhost:5174/browse');
    if (!res.ok) throw new Error(await res.text());
    const { files, error } = await res.json();
    if (error) throw new Error(error);
    (files || []).forEach(fullPath => {
      if (_entryFiles.find(f => f.path === fullPath)) return;
      const name = fullPath.replace(/\\/g, '/').split('/').pop();
      _entryFiles.push({ name, path: fullPath });
    });
    _renderEntryChips();
  } catch (e) {
    showToast('Browse failed: ' + e.message);
  }
}

async function runAnalysis() {
  const noAi = document.getElementById('analyse-no-ai').checked;
  const entries = _entryFiles.map(f => f.path).filter(Boolean);

  if (!entries.length) { setAnalyseStatus('error', 'Add at least one entry file.'); return; }
  if (!state.backendOnline) {
    setAnalyseStatus('error', 'Backend server is offline. Start it with:\nuv run --python 3.12 --with flask --with anthropic --with pydantic --with click --with python-dotenv backend/server.py');
    return;
  }

  setAnalyseStatus('running', 'Running analysis…');
  document.getElementById('analyse-run').disabled = true;

  try {
    const res = await fetch('http://localhost:5174/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entry_files: entries,
        no_ai: noAi,

      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);

    const { output_file, nodes, edges } = data;
    showToast(`Analysis complete: ${nodes} nodes, ${edges} edges`);
    closeAnalyse();
    await loadFileFromServer(output_file);
  } catch (e) {
    const msg = e.message.includes('Failed to fetch')
      ? 'Cannot reach backend. Start server.py on localhost:5174.'
      : e.message;
    setAnalyseStatus('error', msg);
  } finally {
    document.getElementById('analyse-run').disabled = false;
  }
}


// ── Clear selections ─────────────────────────────────────────

function clearSelections() {
  if (!state.graph) return;
  Object.values(state.graph.nodes).forEach(n => {
    n.selection.human = false;
    n.selection.ai = false;
    n.selection.human_root = false;
    n.selection.ai_root = false;
  });
  state.selectionRoots.clear();
  state.aiSelectionRoots.clear();
  scheduleSave();
  updateAllNodeSelections();
  updateSelectionStats();
  refreshPanel();
  showToast('Selections cleared');
}

// ── AI Selection ──────────────────────────────────────────────

async function runAiSelect() {
  const prompt = document.getElementById('search-input').value.trim();
  if (!prompt) { showToast('Enter a search prompt first'); return; }
  if (!state.graph) { showToast('Load a graph file first'); return; }
  if (!state.backendOnline) { showToast('Backend server is offline'); return; }

  document.getElementById('ai-loading').classList.remove('hidden');

  Object.values(state.graph.nodes).forEach(n => { n.selection.ai = false; });
  state.aiSelectionRoots.clear();

  const graphSummary = {
    nodes: Object.fromEntries(
      Object.entries(state.graph.nodes).map(([id, n]) => [id, {
        id, path: n.path, tags: n.tags, node_type: n.node_type,
        summary: n.summary, connection_count: n.connection_count, exports: n.exports,
      }])
    ),
    edges: state.graph.edges,
  };

  try {
    const res = await fetch('http://localhost:5174/ai/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: prompt, graph: graphSummary }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);

    const aiSelected = new Set();
    (data.node_ids || []).forEach(id => {
      if (state.graph.nodes[id]) {
        state.aiSelectionRoots.add(id);
        collectDescendants(id).forEach(d => aiSelected.add(d));
      }
    });
    aiSelected.forEach(id => {
      if (state.graph.nodes[id]) {
        state.graph.nodes[id].selection.ai = true;
        state.graph.nodes[id].selection.ai_root = state.aiSelectionRoots.has(id);
      }
    });
    const matched = aiSelected.size;

    await saveFile();
    updateAllNodeSelections();
    refreshPanel();
    showToast(`AI selected ${matched} node${matched !== 1 ? 's' : ''}`);
  } catch (e) {
    showToast('AI select failed: ' + e.message);
  } finally {
    document.getElementById('ai-loading').classList.add('hidden');
  }
}

// ── Side panel ───────────────────────────────────────────────

function selectNode(nodeId) {
  if (state.focusNodeId === nodeId) {
    closePanel();
    return;
  }
  state.selectedNodeId = nodeId;
  state.focusNodeId = nodeId;
  state.hoverNodeId = null;
  applyFocusHighlight();
  refreshPanel();
  document.getElementById('side-panel').classList.remove('hidden');
}

function refreshPanel() {
  if (!state.selectedNodeId || !state.graph?.nodes[state.selectedNodeId]) return;
  const n = state.graph.nodes[state.selectedNodeId];

  const pathEl = document.getElementById('panel-path');
  const filename = n.path.replace(/\\/g, '/').split('/').pop();
  pathEl.textContent = filename;
  pathEl.title = n.path;
  document.getElementById('panel-summary').textContent = n.summary || '—';

  const tagsEl = document.getElementById('panel-tags');
  const typeChip = n.node_type ? `<span class="tag-chip tag-chip-type">${n.node_type}</span>` : '';
  tagsEl.innerHTML = typeChip + (n.tags || []).map(t => `<span class="tag-chip">${t}</span>`).join('');

  document.getElementById('panel-connections').textContent = n.connection_count;
  const inCount = (state.graph.edges || []).filter(e => e.target === n.id).length;
  const outCount = (state.graph.edges || []).filter(e => e.source === n.id).length;
  document.getElementById('panel-in').textContent = inCount;
  document.getElementById('panel-out').textContent = outCount;

  const importsEl = document.getElementById('panel-imports');
  const internal = n.imports.filter(i => i.type === 'internal');
  const external = n.imports.filter(i => i.type === 'external');
  importsEl.innerHTML = [
    ...internal.map(i => `<div class="dep-item internal">${i.path || ''}</div>`),
    ...external.map(i => `<div class="dep-item">${i.module || ''}</div>`),
  ].join('') || '<div class="dep-item">—</div>';

  const exportsEl = document.getElementById('panel-exports');
  exportsEl.innerHTML = n.exports.map(e => `<div class="dep-item internal">${e}</div>`).join('')
    || '<div class="dep-item">—</div>';

  const hSel = n.selection?.human;
  const aSel = n.selection?.ai;
  document.getElementById('badge-human').className = `sel-badge ${hSel ? 'human-yes' : 'human-no'}`;
  document.getElementById('badge-human').textContent = hSel ? 'Selected' : 'Not selected';
  document.getElementById('badge-ai').className = `sel-badge ${aSel ? 'ai-yes' : 'ai-no'}`;
  document.getElementById('badge-ai').textContent = aSel ? 'Selected' : 'Not selected';
}

function closePanel() {
  document.getElementById('side-panel').classList.add('hidden');
  state.selectedNodeId = null;
  state.focusNodeId = null;
  state.hoverNodeId = null;
  applyFocusHighlight();
}

function togglePanelCard(card) {
  const collapsed = card.classList.toggle('collapsed');
  card.querySelector('.panel-card-toggle').textContent = collapsed ? '+' : '−';
}

// ── Toast ─────────────────────────────────────────────────────

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

// ── AI activity log (WebSocket) ───────────────────────────────

let _ws = null;

function _wsConnect() {
  if (_ws && (_ws.readyState === WebSocket.OPEN || _ws.readyState === WebSocket.CONNECTING)) return;
  try {
    _ws = new WebSocket('ws://localhost:5174/ws');
    _ws.onmessage = e => {
      try { _wsHandleEvent(JSON.parse(e.data)); } catch (_) {}
    };
    _ws.onclose = () => {
      _ws = null;
      // Retry after 5 s if backend is online
      setTimeout(() => { if (state.backendOnline) _wsConnect(); }, 5000);
    };
    _ws.onerror = () => _ws?.close();
  } catch (_) {}
}

function _wsHandleEvent(ev) {
  const log = document.getElementById('ai-log-list');
  if (!log) return;

  const item = document.createElement('div');
  item.className = `ai-log-item ai-log-${ev.type}`;

  const ts = new Date(ev.ts * 1000).toLocaleTimeString();
  let text = '';

  if (ev.type === 'ai_start') {
    if (ev.op === 'select') text = `[${ts}] AI select — "${ev.query}"`;
    else if (ev.op === 'analyze') text = `[${ts}] Analysis started — ${(ev.entries || []).join(', ')}`;
    else if (ev.op === 'tag') text = `[${ts}] Tagging ${ev.file}…`;
  } else if (ev.type === 'ai_done') {
    if (ev.op === 'select') text = `[${ts}] AI select done — ${ev.node_ids?.length ?? 0} node(s) in ${ev.elapsed}s`;
    else if (ev.op === 'analyze') text = `[${ts}] Analysis done — ${ev.nodes} nodes, ${ev.edges} edges in ${ev.elapsed}s`;
    else if (ev.op === 'tag') text = `[${ts}] ${ev.file} — [${(ev.tags || []).join(', ') || 'no tags'}] (${ev.elapsed}s)`;
  } else if (ev.type === 'ai_error') {
    text = `[${ts}] Error (${ev.op}${ev.file ? ' ' + ev.file : ''}) — ${ev.error}`;
  }

  item.textContent = text;
  log.appendChild(item);
  log.scrollTop = log.scrollHeight;

  // Badge on header
  const badge = document.getElementById('ai-log-badge');
  if (badge) {
    const n = parseInt(badge.textContent || '0', 10);
    badge.textContent = n + 1;
    badge.classList.remove('hidden');
  }
}

function toggleAiLog() {
  const panel = document.getElementById('ai-log-panel');
  const collapsed = panel.classList.toggle('collapsed');
  document.getElementById('ai-log-toggle').textContent = collapsed ? '∨' : '∧';
  document.getElementById('canvas').classList.toggle('log-collapsed', collapsed);
  document.getElementById('left-panels').classList.toggle('log-collapsed', collapsed);
  document.getElementById('side-panel').classList.toggle('log-collapsed', collapsed);
  if (!collapsed) {
    const badge = document.getElementById('ai-log-badge');
    if (badge) badge.classList.add('hidden');
  }
}

// ── Boot ──────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
  // Defer so neither call blocks initial page load / preview rendering
  setTimeout(async () => {
    await checkBackendHealth();
    if (state.backendOnline) {
      autoLoadLatest();
      _wsConnect();
    }
  }, 500);
  setInterval(async () => {
    await checkBackendHealth();
    if (state.backendOnline) _wsConnect();
  }, 5000);

  document.getElementById('btn-load').addEventListener('click', loadFile);
  document.getElementById('btn-clear').addEventListener('click', clearSelections);

  const legendHeader = document.getElementById('legend-header');
  const legendToggle = document.getElementById('legend-toggle');
  legendHeader.addEventListener('click', () => {
    const collapsed = document.getElementById('legend').classList.toggle('collapsed');
    legendToggle.textContent = collapsed ? '+' : '−';
  });
  document.getElementById('entry-add-btn').addEventListener('click', openEntryFilePicker);
  document.getElementById('btn-analyse').addEventListener('click', openAnalyse);
  document.getElementById('analyse-cancel').addEventListener('click', closeAnalyse);
  document.getElementById('analyse-run').addEventListener('click', runAnalysis);
  document.getElementById('btn-ai-select').addEventListener('click', runAiSelect);
  document.getElementById('panel-close').addEventListener('click', closePanel);
  document.querySelectorAll('.panel-card .panel-card-header').forEach(header => {
    header.addEventListener('click', () => togglePanelCard(header.closest('.panel-card')));
  });
  document.getElementById('search-input').addEventListener('keydown', e => {
    if (e.key === 'Enter') runAiSelect();
  });

  document.getElementById('ai-log-header').addEventListener('click', toggleAiLog);

  document.getElementById('watch-toggle').addEventListener('click', () => {
    const active = document.querySelector('.toggle-dot').classList.contains('active');
    updateWatchDot(!active);
  });
});
