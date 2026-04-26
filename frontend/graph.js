// D3 force-directed dependency graph

// ── Renderer state (F03) ─────────────────────────────────────
const _r = {
  simulation: null,
  nodeElements: null,
  linkElements: null,
  svg: null,
  g: null,
};

// ── Persisted prefs (F23) ────────────────────────────────────
let colorMode  = localStorage.getItem('colorMode')  || 'heat';
let groupMode  = localStorage.getItem('groupMode')  || 'path';
let nodeSpacing = +(localStorage.getItem('nodeSpacing') || 60);
const forceParams = Object.assign(
  { linkStrength: 0.4, linkDistance: 80, charge: 160, clusterStrength: 0.20 },
  (() => { try { return JSON.parse(localStorage.getItem('forceParams') || '{}'); } catch { return {}; } })()
);

// ── Per-graph caches ─────────────────────────────────────────
let _nodeRadiusCache = null; // Map<id, radius>  (F14)
let _adjOut = null;          // { [id]: [{target, names}] }  (F17)
let _adjIn  = null;          // { [id]: string[] }           (F17)

// ── Tag colours ───────────────────────────────────────────────
const _TAG_COLORS = {
  API:         [16,  185, 129],
  STORE:       [217, 119,   6],
  SERVICE:     [99,  102, 241],
  COMPONENT:   [168,  85, 247],
  TEMPLATE:    [6,   182, 212],
  STYLE:       [236,  72, 153],
  UTIL:        [133,  77,  14],
  CONFIG:      [71,   85, 105],
  TEST:        [132, 204,  22],
  TYPESCRIPT:  [37,   99, 235],
  JAVASCRIPT:  [250, 204,  21],
  PYTHON:      [34,  197,  94],
  JAVA:        [185,  50,  10],
  CSS:         [14,  165, 233],
  SCSS:        [192,  38, 211],
  HTML:        [249, 115,  22],
  JSX:         [20,  184, 166],
  ANGULAR:     [220,  38,  38],
  REACT:       [103, 232, 249],
  BARREL:      [107, 114, 128],
  ROOT_NODE:   [251, 191,  36],
  LEAF_NODE:   [251, 113, 133],
  BRANCH_NODE: [124,  58, 237],
};

// ── Edge type (F08) ───────────────────────────────────────────

const EDGE_COLORS = {
  template: '#22d3ee',
  style:    '#f472b6',
  selector: '#c084fc',
  lazy:     '#fb923c',
  import:   '#7c90b8',
};

const EDGE_TYPE_PREDICATES = [
  { test: names => names.includes('template'), type: 'template' },
  { test: names => names.includes('style'),    type: 'style'    },
  { test: names => names.includes('*'),        type: 'lazy'     },
  { test: names => names.some(n => /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(n)), type: 'selector' },
];

function edgeType(importedNames) {
  const names = importedNames || [];
  return EDGE_TYPE_PREDICATES.find(p => p.test(names))?.type ?? 'import';
}

// ── Node color (F07) ──────────────────────────────────────────

const NODE_COLOR_RESOLVERS = [
  { test: node => (node?.tags || []).includes('BARREL'), color: () => '#4b5563' },
  { test: () => colorMode === 'tags', color: node => tagBlendColor(node?.tags) },
  { test: () => true, color: (_node, d, minC, maxC) => heatColor(d.connection_count, minC, maxC) },
];

function nodeColor(d, minC, maxC) {
  const node = state.graph?.nodes[d.id];
  const resolver = NODE_COLOR_RESOLVERS.find(r => r.test(node, d));
  return resolver.color(node, d, minC, maxC);
}

// ── Color mode (F06) ──────────────────────────────────────────

const COLOR_MODE_CONFIG = {
  tags: { title: 'Tag Colors', showHeatmap: false, showTagLegend: true  },
  heat: { title: 'Heat Map',   showHeatmap: true,  showTagLegend: false },
};

function refreshNodeColors() {
  if (!_r.nodeElements || !state.graph) return;
  const { min_connections: minC, max_connections: maxC } = state.graph.metadata;
  _r.nodeElements.select('circle:first-child').attr('fill', d => nodeColor(d, minC, maxC));

  const cfg = COLOR_MODE_CONFIG[colorMode] ?? COLOR_MODE_CONFIG.heat;
  const legendTitle = document.getElementById('legend-title');
  if (legendTitle) legendTitle.textContent = cfg.title;
  document.getElementById('heatmap-bar')?.classList.toggle('hidden', !cfg.showHeatmap);
  document.querySelector('.legend-ends')?.classList.toggle('hidden', !cfg.showHeatmap);
  document.getElementById('tag-legend')?.classList.toggle('hidden', !cfg.showTagLegend);
}

function setColorMode(mode) {
  colorMode = mode;
  localStorage.setItem('colorMode', mode);
  document.querySelectorAll('.color-mode-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === mode)
  );
  refreshNodeColors();
}

// ── Helpers ───────────────────────────────────────────────────

function tagBlendColor(tags) {
  const colors = (tags || []).map(t => _TAG_COLORS[t]).filter(Boolean);
  if (!colors.length) return '#6b7280';
  const r = Math.round(colors.reduce((s, c) => s + c[0], 0) / colors.length);
  const g = Math.round(colors.reduce((s, c) => s + c[1], 0) / colors.length);
  const b = Math.round(colors.reduce((s, c) => s + c[2], 0) / colors.length);
  return `rgb(${r},${g},${b})`;
}

function nodeLabel(path) {
  const parts = path.replace(/\\/g, '/').split('/');
  const filename = parts[parts.length - 1];
  const stem = filename.replace(/\.[^.]+$/, '');
  if (stem.toLowerCase() === 'index' && parts.length >= 2) return parts[parts.length - 2];
  return filename;
}

function nodeRadius(d, minC, maxC) {
  const base = 5, range = 20;
  if (maxC === minC) return base + range / 2;
  const t = Math.log1p(d.connection_count - minC) / Math.log1p(maxC - minC);
  return base + t * range;
}

// ── Heatmap ───────────────────────────────────────────────────

function heatColor(connections, minC, maxC) {
  if (maxC === minC) return '#3b82f6';
  const t = Math.log1p(connections - minC) / Math.log1p(maxC - minC);
  return interpolateHeat(Math.max(0, Math.min(1, t)));
}

function interpolateHeat(t) {
  const stops = [
    [0.00, [59,  130, 246]],
    [0.25, [34,  197,  94]],
    [0.50, [234, 179,   8]],
    [0.75, [249, 115,  22]],
    [1.00, [239,  68,  68]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i], [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0);
      return `rgb(${Math.round(c0[0] + f * (c1[0] - c0[0]))},${Math.round(c0[1] + f * (c1[1] - c0[1]))},${Math.round(c0[2] + f * (c1[2] - c0[2]))})`;
    }
  }
  return '#ef4444';
}

// ── Per-graph cache builders ──────────────────────────────────

function _buildNodeRadiusCache(graphData) {
  const { min_connections: minC, max_connections: maxC } = graphData.metadata;
  _nodeRadiusCache = new Map(Object.values(graphData.nodes).map(n => [n.id, nodeRadius(n, minC, maxC)]));
}

function _buildAdjacency(graphData) {
  _adjOut = {};
  _adjIn  = {};
  (graphData.edges || []).forEach(e => {
    const src = e.source?.id ?? e.source;
    const tgt = e.target?.id ?? e.target;
    if (!_adjOut[src]) _adjOut[src] = [];
    _adjOut[src].push({ target: tgt, names: e.imported_names || [] });
    if (!_adjIn[tgt])  _adjIn[tgt]  = [];
    _adjIn[tgt].push(src);
  });
}

// ── renderGraph ───────────────────────────────────────────────

function renderGraph(graphData) {
  const svgEl = document.getElementById('graph');
  svgEl.innerHTML = '';

  const nodes = Object.values(graphData.nodes).map(n => ({ ...n }));
  const nodeById = Object.fromEntries(nodes.map(n => [n.id, n]));
  const links = (graphData.edges || [])
    .filter(e => nodeById[e.source] && nodeById[e.target])
    .map(e => ({ source: e.source, target: e.target, imported_names: e.imported_names || [] }));

  const { min_connections: minC, max_connections: maxC } = graphData.metadata;

  _buildNodeRadiusCache(graphData);
  _buildAdjacency(graphData);

  _r.svg = d3.select(svgEl);
  const width = svgEl.clientWidth || 1200;
  const height = svgEl.clientHeight || 800;

  const zoom = d3.zoom()
    .filter(event => !event.target.closest('.node'))
    .scaleExtent([0.05, 8])
    .on('zoom', e => _r.g.attr('transform', e.transform));
  _r.svg.call(zoom);
  _r.svg.on('dblclick.zoom', null);

  _r.g = _r.svg.append('g');

  const defs = _r.svg.append('defs');
  Object.entries(EDGE_COLORS).forEach(([type, color]) => {
    defs.append('marker')
      .attr('id', `arrow-${type}`)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 0).attr('refY', 0)
      .attr('markerWidth', 10).attr('markerHeight', 10)
      .attr('markerUnits', 'userSpaceOnUse')
      .attr('orient', 'auto')
      .append('path').attr('d', 'M0,-5L10,0L0,5').attr('fill', color);
  });

  _r.linkElements = _r.g.append('g').attr('class', 'links')
    .selectAll('line').data(links).join('line')
    .attr('class', 'link')
    .attr('stroke', d => EDGE_COLORS[edgeType(d.imported_names)])
    .attr('marker-end', d => `url(#arrow-${edgeType(d.imported_names)})`)
    .attr('stroke-opacity', 0.75)
    .style('display', 'none');

  const r = d => _nodeRadiusCache.get(d.id) ?? nodeRadius(d, minC, maxC);

  _r.nodeElements = _r.g.append('g').attr('class', 'nodes')
    .selectAll('g').data(nodes).join('g')
    .attr('class', 'node')
    .attr('data-id', d => d.id)
    .on('click', (event, d) => { event.stopPropagation(); selectNode(d.id); })
    .on('contextmenu', (event, d) => { event.preventDefault(); event.stopPropagation(); toggleHumanSelectionRecursive(d.id); })
    .on('mouseover', (event, d) => {
      showTooltip(event, d);
      if (!state.focusNodeId) { state.hoverNodeId = d.id; applyFocusHighlight(); }
    })
    .on('mousemove', moveTooltip)
    .on('mouseout', (event, d) => {
      hideTooltip();
      if (!state.focusNodeId) { state.hoverNodeId = null; refreshVisuals(); }
    });

  _r.nodeElements.append('circle')
    .attr('r', r)
    .attr('fill', d => nodeColor(d, minC, maxC));

  _r.nodeElements.append('circle').attr('class', 'ring-human-svg')
    .attr('r', d => r(d) + 4)
    .style('display', d => d.selection?.human ? null : 'none')
    .classed('ring-human-recursive', d => d.selection?.human && !state.selectionRoots.has(d.id));

  _r.nodeElements.append('circle').attr('class', 'ring-ai-svg')
    .attr('r', d => r(d) + 8)
    .style('display', d => d.selection?.ai ? null : 'none')
    .classed('ring-ai-recursive', d => d.selection?.ai && !state.aiSelectionRoots.has(d.id));

  _r.nodeElements.append('circle').attr('class', 'ring-focus-svg')
    .attr('r', d => r(d) + 12).style('display', 'none');

  _r.nodeElements.append('circle').attr('class', 'ring-focus-self-svg')
    .attr('r', d => r(d) + 12).style('display', 'none');

  _r.nodeElements.append('text').attr('class', 'node-label')
    .attr('dy', d => r(d) + 13)
    .attr('text-anchor', 'middle')
    .attr('pointer-events', 'none')
    .text(d => d.connection_count >= (maxC * 0.2) ? nodeLabel(d.path) : '');

  _r.simulation = d3.forceSimulation(nodes)
    .force('link', d3.forceLink(links).id(d => d.id).distance(forceParams.linkDistance).strength(forceParams.linkStrength))
    .force('charge', d3.forceManyBody().strength(-forceParams.charge))
    .force('collide', d3.forceCollide().radius(d => r(d) + 28).strength(1))
    .force('center', d3.forceCenter(width / 2, height / 2))
    .on('tick', ticked);

  applyForces();

  // Build tag legend from tags in this graph
  const tagLegend = document.getElementById('tag-legend');
  if (tagLegend) {
    const presentTags = new Set();
    Object.values(graphData.nodes).forEach(n => (n.tags || []).forEach(t => presentTags.add(t)));
    tagLegend.innerHTML = [...presentTags].sort().map(tag => {
      const c = _TAG_COLORS[tag];
      const color = c ? `rgb(${c[0]},${c[1]},${c[2]})` : '#6b7280';
      return `<div class="tag-legend-item"><span class="tag-dot" style="background:${color}"></span><span>${tag}</span></div>`;
    }).join('');
  }

  _r.svg.on('click', () => { hideTooltip(); closePanel(); });
  refreshNodeColors();
  updateAllNodeSelections();
}

// ── Tick (F16) ────────────────────────────────────────────────

function ticked() {
  if (_r.linkElements && state.graph) {
    _r.linkElements
      .attr('x1', d => d.target.x)
      .attr('y1', d => d.target.y)
      .each(function(d) {
        const dx = d.source.x - d.target.x;
        const dy = d.source.y - d.target.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const rr = (_nodeRadiusCache?.get(d.source.id) ?? 0) + 12;
        d3.select(this)
          .attr('x2', dist === 0 ? d.source.x : d.source.x - (dx / dist) * rr)
          .attr('y2', dist === 0 ? d.source.y : d.source.y - (dy / dist) * rr);
      });
  }
  if (_r.nodeElements) {
    _r.nodeElements.attr('transform', d => `translate(${d.x},${d.y})`);
  }
}

// ── Layout / tree computations ────────────────────────────────

function _compassXY(i, n, cx, cy, r) {
  const rad = (i / n) * 2 * Math.PI;
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

// Unified tree layout (F11) — sortBy: 'path' | 'depth'
function _computeTreeLayout(graphNodes, width, height, opts = {}) {
  const { collapseDepth = 10, sortBy = 'path' } = opts;
  const edges = state.graph?.edges || [];

  const hasIncoming = new Set(edges.map(e => e.target?.id ?? e.target));
  let rootIds = Object.keys(graphNodes).filter(id => graphNodes[id].tags?.includes('ROOT_NODE'));
  if (!rootIds.length) rootIds = Object.keys(graphNodes).filter(id => !hasIncoming.has(id));
  if (!rootIds.length) rootIds = [Object.keys(graphNodes)[0]];

  const levelOf = {};
  rootIds.forEach(id => { levelOf[id] = 0; });
  const adjOut = {};
  edges.forEach(e => {
    const s = e.source?.id ?? e.source, t = e.target?.id ?? e.target;
    if (!adjOut[s]) adjOut[s] = [];
    adjOut[s].push(t);
  });
  const queue = rootIds.map(id => ({ id, depth: 0 }));
  while (queue.length) {
    const { id, depth } = queue.shift();
    (adjOut[id] || []).forEach(tid => {
      if (levelOf[tid] === undefined) { levelOf[tid] = depth + 1; queue.push({ id: tid, depth: depth + 1 }); }
    });
  }
  const maxLevel = Math.max(0, ...Object.values(levelOf));
  Object.keys(graphNodes).forEach(id => { if (levelOf[id] === undefined) levelOf[id] = maxLevel + 1; });

  const nodeList = Object.values(graphNodes);

  let allParts = null, prefixLen = 0;
  if (sortBy === 'path') {
    allParts = nodeList.map(n => n.path.replace(/\\/g, '/').split('/'));
    outer: while (true) {
      const seg = allParts[0]?.[prefixLen];
      if (!seg) break;
      for (const p of allParts) { if (p[prefixLen] !== seg) break outer; }
      prefixLen++;
    }
  }

  const levels = {};
  nodeList.forEach((node, ni) => {
    const lv = levelOf[node.id] ?? (maxLevel + 1);
    if (!levels[lv]) levels[lv] = [];
    const sortKey = sortBy === 'path'
      ? allParts[ni].slice(prefixLen).slice(0, collapseDepth).join('/')
      : node.connection_count;
    levels[lv].push({ node, sortKey });
  });

  if (sortBy === 'path') {
    Object.values(levels).forEach(arr => arr.sort((a, b) => a.sortKey.localeCompare(b.sortKey)));
  } else {
    Object.values(levels).forEach(arr => arr.sort((a, b) => b.sortKey - a.sortKey));
  }

  const padY = height * 0.08, vSpacing = nodeSpacing * 1.6;
  const positions = {};

  Object.entries(levels).forEach(([lv, entries]) => {
    const y = padY + Number(lv) * vSpacing;
    if (sortBy === 'depth') {
      const ordered = [];
      let lo = 0, hi = entries.length - 1, left = true;
      while (lo <= hi) { ordered.push(left ? entries[lo++] : entries[hi--]); left = !left; }
      const rowW = (ordered.length - 1) * nodeSpacing;
      const startX = width / 2 - rowW / 2;
      ordered.forEach((entry, i) => {
        positions[entry.node.id] = { x: ordered.length === 1 ? width / 2 : startX + i * nodeSpacing, y };
      });
    } else {
      const rowW = (entries.length - 1) * nodeSpacing;
      const startX = width / 2 - rowW / 2;
      entries.forEach((entry, i) => {
        positions[entry.node.id] = { x: entries.length === 1 ? width / 2 : startX + i * nodeSpacing, y };
      });
    }
  });

  return positions;
}

// ── Forces (F04) ──────────────────────────────────────────────

const LAYOUT_HANDLERS = {
  default: (width, height, cx, cy) => {
    _r.simulation.force('gravity',
      d3.forceRadial(0, cx, cy).strength(d => 0.06 / Math.max(1, d.connection_count))
    );
  },
  path: (width, height) => {
    const positions = _computeTreeLayout(state.graph.nodes, width, height, { sortBy: 'path', collapseDepth: 10 });
    _r.nodeElements?.each(function(d) {
      const pos = positions[d.id]; if (pos) { d.fx = pos.x; d.fy = pos.y; }
    });
  },
  tag: (width, height, cx, cy) => {
    const tagSet = new Set();
    Object.values(state.graph.nodes).forEach(n => { if (n.tags?.[0]) tagSet.add(n.tags[0]); });
    const tags = [...tagSet].sort();
    const rr = Math.min(width, height) * 0.35;
    const pos = {};
    tags.forEach((t, i) => { pos[t] = _compassXY(i, tags.length, cx, cy, rr); });
    _r.simulation
      .force('groupX', d3.forceX(d => { const t = state.graph.nodes[d.id]?.tags?.[0]; return t ? (pos[t]?.x ?? cx) : cx; }).strength(forceParams.clusterStrength))
      .force('groupY', d3.forceY(d => { const t = state.graph.nodes[d.id]?.tags?.[0]; return t ? (pos[t]?.y ?? cy) : cy; }).strength(forceParams.clusterStrength));
  },
  depth: (width, height) => {
    const positions = _computeTreeLayout(state.graph.nodes, width, height, { sortBy: 'depth' });
    _r.nodeElements?.each(function(d) {
      const pos = positions[d.id]; if (pos) { d.fx = pos.x; d.fy = pos.y; }
    });
  },
};

function applyForces() {
  if (!_r.simulation || !state.graph) return;
  const svgEl = document.getElementById('graph');
  const width = svgEl.clientWidth || 1200;
  const height = svgEl.clientHeight || 800;
  const cx = width / 2, cy = height / 2;

  _r.simulation.force('link').strength(forceParams.linkStrength).distance(forceParams.linkDistance);
  _r.simulation.force('charge').strength(-forceParams.charge);
  _r.simulation.force('groupX', null).force('groupY', null).force('gravity', null);

  if (groupMode !== 'path' && groupMode !== 'depth' && _r.nodeElements) {
    _r.nodeElements.each(function(d) { d.fx = null; d.fy = null; });
  }

  LAYOUT_HANDLERS[groupMode]?.(width, height, cx, cy);
  _r.simulation.alpha(0.4).restart();
}

// ── Recursive selection (F17 — uses cached adjacency) ─────────

function collectDescendants(rootId) {
  if (!state.graph || !_adjOut) return new Set();
  const isBarrel = id => state.graph.nodes[id]?.tags?.includes('BARREL');
  const visited = new Set();
  const queue = [{ id: rootId, requestedNames: null }];

  while (queue.length) {
    const { id, requestedNames } = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    for (const edge of (_adjOut[id] || [])) {
      if (visited.has(edge.target)) continue;
      if (isBarrel(id) && requestedNames && !requestedNames.includes('*')) {
        const edgeNames = edge.names;
        if (edgeNames.includes('*')) {
          const targetExports = state.graph.nodes[edge.target]?.exports || [];
          if (targetExports.length > 0 && !requestedNames.some(n => targetExports.includes(n))) continue;
        } else if (edgeNames.length > 0 && !edgeNames.some(n => requestedNames.includes(n))) {
          continue;
        }
        queue.push({ id: edge.target, requestedNames: null });
      } else {
        const nextRequested = (edge.names.length > 0 && !edge.names.includes('*')) ? edge.names : null;
        queue.push({ id: edge.target, requestedNames: nextRequested });
      }
    }
  }
  return visited;
}

function toggleHumanSelectionRecursive(nodeId) {
  if (!state.graph?.nodes[nodeId] || !_adjIn) return;
  const node = state.graph.nodes[nodeId];
  const isHumanSelected = node.selection.human;
  const isHumanRoot = state.selectionRoots.has(nodeId);

  if ((isHumanSelected || node.selection.ai) && !isHumanRoot) {
    state.selectionRoots.add(nodeId);
    node.selection.human = true;
    node.selection.human_root = true;
    scheduleSave();
    refreshVisuals();
    refreshPanel();
    showToast('Promoted to direct selection');
    return;
  }

  const affected = collectDescendants(nodeId);
  const queue = [nodeId];
  while (queue.length) {
    const id = queue.shift();
    (_adjIn[id] || []).forEach(src => {
      if (!affected.has(src)) { affected.add(src); queue.push(src); }
    });
  }

  const willSelect = !isHumanSelected;
  affected.forEach(id => {
    if (!state.graph.nodes[id]) return;
    state.graph.nodes[id].selection.human = willSelect;
    state.graph.nodes[id].selection.human_root = willSelect && id === nodeId;
  });

  if (!willSelect) {
    affected.forEach(id => state.selectionRoots.delete(id));
  } else {
    state.selectionRoots.add(nodeId);
  }

  scheduleSave();
  refreshVisuals();
  refreshPanel();
  showToast(`${willSelect ? 'Selected' : 'Deselected'} ${affected.size} node${affected.size !== 1 ? 's' : ''}`);
}

// ── Selection updates ─────────────────────────────────────────

function updateAllNodeSelections() {
  if (!_r.nodeElements || !state.graph) return;
  const anySelected = Object.values(state.graph.nodes).some(n => n.selection?.human || n.selection?.ai);
  const { min_connections: minC, max_connections: maxC } = state.graph.metadata;

  _r.nodeElements.each(function(d) {
    const node = state.graph.nodes[d.id];
    if (!node) return;
    d.selection = node.selection;
    const grp = d3.select(this);
    const selected = node.selection?.human || node.selection?.ai;

    grp.select('.ring-human-svg')
      .style('display', node.selection?.human ? null : 'none')
      .classed('ring-human-recursive', node.selection?.human && !state.selectionRoots.has(d.id));
    grp.select('.ring-ai-svg')
      .style('display', node.selection?.ai ? null : 'none')
      .classed('ring-ai-recursive', node.selection?.ai && !state.aiSelectionRoots.has(d.id));
    grp.select('circle:first-child')
      .style('opacity', anySelected && !selected ? '0.12' : null);

    const alwaysShow = node.selection?.human || node.selection?.ai;
    const thresholdShow = node.connection_count >= (maxC * 0.2);
    grp.select('.node-label')
      .text(alwaysShow || thresholdShow ? nodeLabel(node.path) : '')
      .style('fill', alwaysShow ? '#e2e8f0' : '#8892a4')
      .style('font-size', alwaysShow ? '11px' : (node.connection_count > maxC * 0.5 ? '11px' : '9px'))
      .style('opacity', anySelected && !selected ? '0' : null);
  });

  updateSelectionStats();

  const hasFocus = state.focusNodeId || state.hoverNodeId;
  if (!hasFocus && _r.linkElements) {
    if (anySelected) {
      _r.linkElements.style('display', d => {
        const src = state.graph.nodes[d.source?.id ?? d.source];
        const tgt = state.graph.nodes[d.target?.id ?? d.target];
        const srcSel = src?.selection?.human || src?.selection?.ai;
        const tgtSel = tgt?.selection?.human || tgt?.selection?.ai;
        return (srcSel && tgtSel) ? null : 'none';
      });
    } else {
      _r.linkElements.style('display', 'none');
    }
  }
}

// ── Focus highlight (F18) ─────────────────────────────────────

function refreshVisuals() {
  updateAllNodeSelections();
  applyFocusHighlight();
}

function applyFocusHighlight() {
  if (!_r.nodeElements || !_r.linkElements || !state.graph) return;

  const focusId = state.focusNodeId ?? state.hoverNodeId;

  // Always reset focus rings first
  _r.nodeElements.select('.ring-focus-svg').style('display', 'none');
  _r.nodeElements.select('.ring-focus-self-svg').style('display', 'none');

  if (!focusId) {
    _r.nodeElements.style('opacity', null);
    return;
  }

  const neighbourIds = new Set();
  (state.graph.edges || []).forEach(e => {
    const src = e.source?.id ?? e.source, tgt = e.target?.id ?? e.target;
    if (src === focusId) neighbourIds.add(tgt);
    if (tgt === focusId) neighbourIds.add(src);
  });
  const highlightIds = new Set([focusId, ...neighbourIds]);

  _r.nodeElements.each(function(d) {
    const grp = d3.select(this);
    grp.style('opacity', highlightIds.has(d.id) ? null : 0.15);
    if (d.id === focusId) grp.select('.ring-focus-self-svg').style('display', null);
    else if (neighbourIds.has(d.id)) grp.select('.ring-focus-svg').style('display', null);
  });

  // Force labels visible and fully opaque for all highlighted nodes
  _r.nodeElements.each(function(d) {
    if (!highlightIds.has(d.id)) return;
    const node = state.graph.nodes[d.id];
    if (!node) return;
    d3.select(this).style('opacity', null)
      .select('.node-label')
        .text(nodeLabel(node.path))
        .style('fill', '#e2e8f0')
        .style('font-size', '11px')
        .style('opacity', null);
  });

  _r.linkElements.each(function(d) {
    const srcId = d.source?.id ?? d.source, tgtId = d.target?.id ?? d.target;
    const isFocusEdge = srcId === focusId || tgtId === focusId;
    if (isFocusEdge) {
      d3.select(this)
        .style('display', null)
        .attr('stroke', EDGE_COLORS[edgeType(d.imported_names)])
        .attr('stroke-opacity', 1)
        .attr('stroke-width', 2);
    } else {
      d3.select(this).style('display', 'none');
    }
  });
}

// ── Tooltip ───────────────────────────────────────────────────

function showTooltip(event, d) {
  const tip = document.getElementById('tooltip');
  document.getElementById('tooltip-path').textContent = d.path;
  const node = state.graph?.nodes[d.id];
  const typeLabel = node?.node_type ? `[${node.node_type}]` : '';
  document.getElementById('tooltip-tags').textContent = [typeLabel, (d.tags || []).join(' · ')].filter(Boolean).join('  ');
  document.getElementById('tooltip-summary').textContent = d.summary || '';
  document.getElementById('tooltip-connections').textContent = `${d.connection_count} connections`;
  tip.classList.add('visible');
  moveTooltip(event);
}

function moveTooltip(event) {
  const tip = document.getElementById('tooltip');
  const x = event.clientX + 14, y = event.clientY - 10;
  tip.style.left = `${Math.min(x, window.innerWidth - tip.offsetWidth - 20)}px`;
  tip.style.top = `${y}px`;
}

function hideTooltip() {
  document.getElementById('tooltip').classList.remove('visible');
}

// ── Forces panel ──────────────────────────────────────────────

function _debounce(fn, ms) {
  let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

const _FORCES_VISIBLE = {
  default: { link: true,  distance: true,  charge: true,  cluster: false, spacing: false },
  path:    { link: false, distance: false,  charge: false, cluster: false, spacing: true  },
  tag:     { link: true,  distance: true,   charge: true,  cluster: true,  spacing: false },
  depth:   { link: false, distance: false,  charge: false, cluster: false, spacing: true  },
};

function _updateForcesVisibility(mode) {
  const v = _FORCES_VISIBLE[mode] ?? _FORCES_VISIBLE.default;
  const toggle = (id, show) => document.getElementById(id)?.classList.toggle('hidden', !show);
  toggle('row-link-strength',    v.link);
  toggle('row-link-distance',    v.distance);
  toggle('row-charge',           v.charge);
  toggle('row-cluster-strength', v.cluster);
  toggle('row-node-spacing',     v.spacing);
  toggle('forces-section-label', v.link || v.distance || v.charge || v.cluster || v.spacing);
}

function _persist() {
  localStorage.setItem('forceParams', JSON.stringify(forceParams));
  localStorage.setItem('nodeSpacing', nodeSpacing);
}

function _initForcesPanel() {
  const header = document.getElementById('forces-header');
  const toggle = document.getElementById('forces-toggle');
  const panel  = document.getElementById('forces-panel');
  header.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    toggle.textContent = collapsed ? '+' : '−';
  });

  // Color mode buttons (F19 — moved from inline onclick)
  document.querySelectorAll('.color-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => setColorMode(btn.dataset.mode));
  });

  document.querySelectorAll('.group-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      groupMode = btn.dataset.mode;
      localStorage.setItem('groupMode', groupMode);
      document.querySelectorAll('.group-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
      _updateForcesVisibility(groupMode);
      applyForces();
    });
  });

  // Restore active group mode button from persisted value
  document.querySelectorAll('.group-mode-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === groupMode)
  );
  _updateForcesVisibility(groupMode);

  const debouncedApply = _debounce(applyForces, 150);

  const spacingSlider = document.getElementById('node-spacing-slider');
  spacingSlider.value = nodeSpacing;
  document.getElementById('node-spacing-val').textContent = nodeSpacing;
  spacingSlider.addEventListener('input', () => {
    nodeSpacing = +spacingSlider.value;
    document.getElementById('node-spacing-val').textContent = nodeSpacing;
    _persist();
    debouncedApply();
  });

  const linkStrSlider = document.getElementById('link-strength-slider');
  linkStrSlider.value = forceParams.linkStrength;
  document.getElementById('link-strength-val').textContent = forceParams.linkStrength.toFixed(2);
  linkStrSlider.addEventListener('input', () => {
    forceParams.linkStrength = +linkStrSlider.value;
    document.getElementById('link-strength-val').textContent = forceParams.linkStrength.toFixed(2);
    _persist();
    debouncedApply();
  });

  const linkDistSlider = document.getElementById('link-distance-slider');
  linkDistSlider.value = forceParams.linkDistance;
  document.getElementById('link-distance-val').textContent = forceParams.linkDistance;
  linkDistSlider.addEventListener('input', () => {
    forceParams.linkDistance = +linkDistSlider.value;
    document.getElementById('link-distance-val').textContent = forceParams.linkDistance;
    _persist();
    debouncedApply();
  });

  const chargeSlider = document.getElementById('charge-slider');
  chargeSlider.value = forceParams.charge;
  document.getElementById('charge-val').textContent = forceParams.charge;
  chargeSlider.addEventListener('input', () => {
    forceParams.charge = +chargeSlider.value;
    document.getElementById('charge-val').textContent = forceParams.charge;
    _persist();
    debouncedApply();
  });

  const clusterStrSlider = document.getElementById('cluster-strength-slider');
  clusterStrSlider.value = forceParams.clusterStrength;
  document.getElementById('cluster-strength-val').textContent = forceParams.clusterStrength.toFixed(2);
  clusterStrSlider.addEventListener('input', () => {
    forceParams.clusterStrength = +clusterStrSlider.value;
    document.getElementById('cluster-strength-val').textContent = forceParams.clusterStrength.toFixed(2);
    _persist();
    debouncedApply();
  });

  // Restore active color mode button
  document.querySelectorAll('.color-mode-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === colorMode)
  );
}

document.addEventListener('DOMContentLoaded', _initForcesPanel);
