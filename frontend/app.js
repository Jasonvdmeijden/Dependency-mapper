// File I/O, state management, AI selection, and app bootstrap

const SERVER_BASE_URL = 'http://localhost:5174';
const WS_BASE_URL = SERVER_BASE_URL.replace(/^http/, 'ws');

const state = {
  graph: null,
  fileHandle: null,
  serverFilePath: null,
  watchInterval: null,
  lastModified: null,
  selectedNodeId: null,
  focusNodeId: null,
  hoverNodeId: null,
  selectionRoots: new Set(),
  aiSelectionRoots: new Set(),
  backendOnline: false,
  edgeIndex: null,   // Map<nodeId, {in, out}> — built on graph load
  entryFiles: [],    // {name, path} — active entry chips in the analyse modal
  saveTimer: null,
  toastTimer: null,
  ws: null,
};

// ── File sources dispatch (F10) ──────────────────────────────

const FILE_SOURCES = {
  handle: {
    active: () => !!state.fileHandle,
    async save() {
      const body = JSON.stringify(state.graph, null, 2);
      const writable = await state.fileHandle.createWritable();
      await writable.write(body);
      await writable.close();
      state.lastModified = (await state.fileHandle.getFile()).lastModified;
    },
    async checkModified() {
      const file = await state.fileHandle.getFile();
      if (file.lastModified !== state.lastModified) {
        await readAndApply();
        showToast('Graph reloaded (file changed)');
      }
    },
  },
  server: {
    active: () => !!state.serverFilePath,
    async save() {
      const body = JSON.stringify(state.graph, null, 2);
      const res = await fetch(
        `${SERVER_BASE_URL}/file?path=${encodeURIComponent(state.serverFilePath)}`,
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }
      );
      if (!res.ok) throw new Error(await res.text());
      const statRes = await fetch(`${SERVER_BASE_URL}/file/stat?path=${encodeURIComponent(state.serverFilePath)}`);
      if (statRes.ok) state.lastModified = (await statRes.json()).mtime;
    },
    async checkModified() {
      const res = await fetch(`${SERVER_BASE_URL}/file/stat?path=${encodeURIComponent(state.serverFilePath)}`);
      if (!res.ok) return;
      const { mtime } = await res.json();
      if (mtime !== state.lastModified) {
        state.lastModified = mtime;
        await loadFileFromServer(state.serverFilePath);
        showToast('Graph reloaded (file changed)');
      }
    },
  },
};

// ── Graph application (F09) ──────────────────────────────────

function _buildEdgeIndex(graphData) {
  const idx = new Map(Object.keys(graphData.nodes).map(id => [id, { in: 0, out: 0 }]));
  (graphData.edges || []).forEach(e => {
    const src = idx.get(e.source);
    const tgt = idx.get(e.target);
    if (src) src.out++;
    if (tgt) tgt.in++;
  });
  return idx;
}

function _applyGraph() {
  _restoreSelectionRoots();
  state.edgeIndex = _buildEdgeIndex(state.graph);
  document.getElementById('empty-state').classList.add('hidden');
  renderGraph(state.graph);
  refreshPanel();
}

// ── File I/O ─────────────────────────────────────────────────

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
  state.graph = JSON.parse(await file.text());
  _applyGraph();
}

function scheduleSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(saveFile, 500);
}

async function saveFile() {
  if (!state.graph) return;
  const source = Object.values(FILE_SOURCES).find(s => s.active());
  if (!source) return;
  try { await source.save(); } catch (e) { showToast('Save failed: ' + e.message); }
}

async function autoLoadLatest() {
  try {
    const res = await fetch(`${SERVER_BASE_URL}/output/latest`);
    if (!res.ok) return;
    const filePath = res.headers.get('X-File-Path');
    const graph = await res.json();
    state.graph = graph;
    state.fileHandle = null;
    state.serverFilePath = filePath;
    const statRes = await fetch(`${SERVER_BASE_URL}/file/stat?path=${encodeURIComponent(filePath)}`);
    state.lastModified = statRes.ok ? (await statRes.json()).mtime : null;
    updateWatchDot(true);
    _applyGraph();
    showToast(`Auto-loaded ${Object.keys(graph.nodes).length} nodes from ${filePath.split(/[\\/]/).pop()}`);
  } catch (_) {}
}

async function loadFileFromServer(filePath) {
  try {
    const res = await fetch(`${SERVER_BASE_URL}/file?path=${encodeURIComponent(filePath)}`);
    if (!res.ok) throw new Error(await res.text());
    state.graph = await res.json();
    state.fileHandle = null;
    state.serverFilePath = filePath;
    const statRes = await fetch(`${SERVER_BASE_URL}/file/stat?path=${encodeURIComponent(filePath)}`);
    state.lastModified = statRes.ok ? (await statRes.json()).mtime : null;
    updateWatchDot(true);
    _applyGraph();
    showToast(`Loaded ${Object.keys(state.graph.nodes).length} nodes from ${filePath.split(/[\\/]/).pop()}`);
  } catch (e) {
    showToast('Auto-load failed: ' + e.message);
  }
}

// ── File watcher ─────────────────────────────────────────────

async function _watchTick() {
  const source = Object.values(FILE_SOURCES).find(s => s.active());
  if (!source) return;
  try { await source.checkModified(); } catch (_) {}
}

function startWatch() {
  if (state.watchInterval) return;
  state.watchInterval = setInterval(_watchTick, 2000);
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

  document.getElementById('sel-count').textContent = selectedIds.size;
  document.getElementById('sel-direct').textContent = direct;
  document.getElementById('sel-recursive').textContent = selectedIds.size - direct;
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

// ── Backend health polling ────────────────────────────────────

async function checkBackendHealth() {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch(`${SERVER_BASE_URL}/health`, { signal: controller.signal });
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
    dot.title = `Backend server offline — start backend/server.py on ${SERVER_BASE_URL}`;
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

function _renderEntryChips() {
  const container = document.getElementById('entry-chips');
  container.innerHTML = '';
  state.entryFiles.forEach((f, i) => {
    const chip = document.createElement('div');
    chip.className = 'entry-chip';
    chip.innerHTML = `<span class="entry-chip-name" title="${f.path}">${f.name}</span>
      <button class="entry-chip-remove" data-i="${i}" title="Remove">×</button>`;
    chip.querySelector('.entry-chip-remove').addEventListener('click', () => {
      state.entryFiles.splice(i, 1);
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
    const res = await fetch(`${SERVER_BASE_URL}/browse`);
    if (!res.ok) throw new Error(await res.text());
    const { files, error } = await res.json();
    if (error) throw new Error(error);
    (files || []).forEach(fullPath => {
      if (state.entryFiles.find(f => f.path === fullPath)) return;
      const name = fullPath.replace(/\\/g, '/').split('/').pop();
      state.entryFiles.push({ name, path: fullPath });
    });
    _renderEntryChips();
  } catch (e) {
    showToast('Browse failed: ' + e.message);
  }
}

async function runAnalysis() {
  const noAi = document.getElementById('analyse-no-ai').checked;
  const entries = state.entryFiles.map(f => f.path).filter(Boolean);

  if (!entries.length) { setAnalyseStatus('error', 'Add at least one entry file.'); return; }
  if (!state.backendOnline) {
    setAnalyseStatus('error', 'Backend server is offline. See the start command above.');
    return;
  }

  setAnalyseStatus('running', 'Running analysis…');
  document.getElementById('analyse-run').disabled = true;

  try {
    const res = await fetch(`${SERVER_BASE_URL}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entry_files: entries, no_ai: noAi }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || res.statusText);

    const { output_file, nodes, edges } = data;
    showToast(`Analysis complete: ${nodes} nodes, ${edges} edges`);
    closeAnalyse();
    await loadFileFromServer(output_file);
  } catch (e) {
    const msg = e.message.includes('Failed to fetch')
      ? 'Cannot reach backend. See the start command above.'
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
  refreshVisuals();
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
    const res = await fetch(`${SERVER_BASE_URL}/ai/select`, {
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

    await saveFile();
    refreshVisuals();
    refreshPanel();
    showToast(`AI selected ${aiSelected.size} node${aiSelected.size !== 1 ? 's' : ''}`);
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
  refreshVisuals();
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
  const edgeInfo = state.edgeIndex?.get(n.id) ?? { in: 0, out: 0 };
  document.getElementById('panel-in').textContent = edgeInfo.in;
  document.getElementById('panel-out').textContent = edgeInfo.out;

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
  refreshVisuals();
}

function togglePanelCard(card) {
  const collapsed = card.classList.toggle('collapsed');
  card.querySelector('.panel-card-toggle').textContent = collapsed ? '+' : '−';
}

// ── Toast ─────────────────────────────────────────────────────

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

// ── AI activity log (WebSocket) ───────────────────────────────

const _ts = ev => new Date(ev.ts * 1000).toLocaleTimeString();

const EVENT_FORMATTERS = {
  'ai_start:select':  ev => `[${_ts(ev)}] AI select — "${ev.query}"`,
  'ai_start:analyze': ev => `[${_ts(ev)}] Analysis started — ${(ev.entries || []).join(', ')}`,
  'ai_start:tag':     ev => `[${_ts(ev)}] Tagging ${ev.file}…`,
  'ai_done:select':   ev => `[${_ts(ev)}] AI select done — ${ev.node_ids?.length ?? 0} node(s) in ${ev.elapsed}s`,
  'ai_done:analyze':  ev => `[${_ts(ev)}] Analysis done — ${ev.nodes} nodes, ${ev.edges} edges in ${ev.elapsed}s`,
  'ai_done:tag':      ev => `[${_ts(ev)}] ${ev.file} — [${(ev.tags || []).join(', ') || 'no tags'}] (${ev.elapsed}s)`,
  'ai_error':         ev => `[${_ts(ev)}] Error (${ev.op}${ev.file ? ' ' + ev.file : ''}) — ${ev.error}`,
};

function _wsConnect() {
  if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) return;
  try {
    state.ws = new WebSocket(`${WS_BASE_URL}/ws`);
    state.ws.onmessage = e => {
      try { _wsHandleEvent(JSON.parse(e.data)); } catch (_) {}
    };
    state.ws.onclose = () => {
      state.ws = null;
      setTimeout(() => { if (state.backendOnline) _wsConnect(); }, 5000);
    };
    state.ws.onerror = () => state.ws?.close();
  } catch (_) {}
}

function _wsHandleEvent(ev) {
  const log = document.getElementById('ai-log-list');
  if (!log) return;

  const key = ev.type === 'ai_error' ? 'ai_error' : `${ev.type}:${ev.op}`;
  const text = EVENT_FORMATTERS[key]?.(ev) ?? '';

  const item = document.createElement('div');
  item.className = `ai-log-item ai-log-${ev.type}`;
  item.textContent = text;
  log.appendChild(item);
  log.scrollTop = log.scrollHeight;

  const badge = document.getElementById('ai-log-badge');
  if (badge) {
    badge.textContent = (parseInt(badge.textContent || '0', 10) + 1).toString();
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
    document.getElementById('ai-log-badge')?.classList.add('hidden');
  }
}

// ── Boot ──────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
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

  document.getElementById('legend-header').addEventListener('click', () => {
    const collapsed = document.getElementById('legend').classList.toggle('collapsed');
    document.getElementById('legend-toggle').textContent = collapsed ? '+' : '−';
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
