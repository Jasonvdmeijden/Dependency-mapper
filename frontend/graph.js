// D3 force-directed dependency graph

let simulation = null;
let nodeElements = null;
let linkElements = null;
let svg = null;
let g = null; // zoomable group
let colorMode = 'heat'; // 'heat' | 'tags'

let groupMode = 'path'; // 'default' | 'path' | 'tag' | 'depth'
let nodeSpacing = 60; // min px between nodes in pinned (path/depth) layouts
const forceParams = { linkStrength: 0.4, linkDistance: 80, charge: 160, clusterStrength: 0.20 };

let _importDepthMap = null; // nodeId -> BFS depth from roots, computed on load

const _TAG_COLORS = {
  // ── Architecture roles ── spread across emerald→violet
  API:         [16,  185, 129],   // emerald
  STORE:       [217, 119,   6],   // amber
  SERVICE:     [99,  102, 241],   // indigo
  COMPONENT:   [168,  85, 247],   // violet
  TEMPLATE:    [6,   182, 212],   // cyan
  STYLE:       [236,  72, 153],   // pink
  UTIL:        [133,  77,  14],   // brown
  CONFIG:      [71,   85, 105],   // dark slate
  TEST:        [132, 204,  22],   // lime

  // ── Languages ── each a clearly distinct hue
  TYPESCRIPT:  [37,   99, 235],   // blue
  JAVASCRIPT:  [250, 204,  21],   // yellow
  PYTHON:      [34,  197,  94],   // green
  JAVA:        [185,  50,  10],   // rust
  CSS:         [14,  165, 233],   // sky
  SCSS:        [192,  38, 211],   // fuchsia
  HTML:        [249, 115,  22],   // orange
  JSX:         [20,  184, 166],   // teal
  ANGULAR:     [220,  38,  38],   // red
  REACT:       [103, 232, 249],   // light cyan

  // ── Graph topology ──
  BARREL:      [107, 114, 128],   // gray
  ROOT_NODE:   [251, 191,  36],   // gold
  LEAF_NODE:   [251, 113, 133],   // rose
  BRANCH_NODE: [124,  58, 237],   // deep purple
};

// ── Edge type classification ──────────────────────────────────

const EDGE_COLORS = {
  template: '#22d3ee',  // cyan
  style:    '#f472b6',  // pink
  selector: '#c084fc',  // purple
  lazy:     '#fb923c',  // orange
  import:   '#7c90b8',  // slate-blue — bright enough to read
};

function edgeType(importedNames) {
  const names = importedNames || [];
  if (names.includes('template')) return 'template';
  if (names.includes('style'))    return 'style';
  if (names.includes('*'))        return 'lazy';
  // Selector edges have lowercase hyphenated names like 'app-calculator'
  if (names.some(n => /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(n))) return 'selector';
  return 'import';
}

function tagBlendColor(tags) {
  const colors = (tags || []).map(t => _TAG_COLORS[t]).filter(Boolean);
  if (!colors.length) return '#6b7280';
  const r = Math.round(colors.reduce((s, c) => s + c[0], 0) / colors.length);
  const g = Math.round(colors.reduce((s, c) => s + c[1], 0) / colors.length);
  const b = Math.round(colors.reduce((s, c) => s + c[2], 0) / colors.length);
  return `rgb(${r},${g},${b})`;
}

function nodeLabel(path, tags) {
  const parts = path.replace(/\\/g, '/').split('/');
  const filename = parts[parts.length - 1];
  const stem = filename.replace(/\.[^.]+$/, '');
  if (stem.toLowerCase() === 'index' && parts.length >= 2) {
    return parts[parts.length - 2];
  }
  return filename;
}

function nodeColor(d, minC, maxC) {
  const node = state.graph?.nodes[d.id];
  if ((node?.tags || []).includes('BARREL')) return '#4b5563';
  if (colorMode === 'tags') return tagBlendColor(node?.tags);
  return heatColor(d.connection_count, minC, maxC);
}

function refreshNodeColors() {
  if (!nodeElements || !state.graph) return;
  const { min_connections: minC, max_connections: maxC } = state.graph.metadata;
  nodeElements.select('circle:first-child')
    .attr('fill', d => nodeColor(d, minC, maxC));

  const legendTitle = document.getElementById('legend-title');
  const heatmapBar = document.getElementById('heatmap-bar');
  const legendEnds = document.querySelector('.legend-ends');
  const tagLegend = document.getElementById('tag-legend');
  if (colorMode === 'tags') {
    if (legendTitle) legendTitle.textContent = 'Tag Colors';
    if (heatmapBar) heatmapBar.style.display = 'none';
    if (legendEnds) legendEnds.style.display = 'none';
    if (tagLegend) tagLegend.style.display = 'grid';
  } else {
    if (legendTitle) legendTitle.textContent = 'Heat Map';
    if (heatmapBar) heatmapBar.style.display = null;
    if (legendEnds) legendEnds.style.display = null;
    if (tagLegend) tagLegend.style.display = 'none';
  }
}

function setColorMode(mode) {
  colorMode = mode;
  document.querySelectorAll('.color-mode-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === mode)
  );
  refreshNodeColors();
}

function renderGraph(graphData) {
  const svgEl = document.getElementById('graph');
  svgEl.innerHTML = '';

  const nodes = Object.values(graphData.nodes).map(n => ({ ...n }));
  const nodeById = Object.fromEntries(nodes.map(n => [n.id, n]));

  const links = (graphData.edges || [])
    .filter(e => nodeById[e.source] && nodeById[e.target])
    .map(e => ({ source: e.source, target: e.target, imported_names: e.imported_names || [] }));

  const { min_connections: minC, max_connections: maxC } = graphData.metadata;

  svg = d3.select(svgEl);
  const width = svgEl.clientWidth || 1200;
  const height = svgEl.clientHeight || 800;

  // Zoom — ignore events that start on a node so clicks don't pan the graph
  const zoom = d3.zoom()
    .filter(event => !event.target.closest('.node'))
    .scaleExtent([0.05, 8])
    .on('zoom', e => g.attr('transform', e.transform));
  svg.call(zoom);
  svg.on('dblclick.zoom', null); // disable double-click zoom

  g = svg.append('g');

  // One arrow marker per edge type.
  // markerUnits="userSpaceOnUse" gives a fixed pixel size regardless of stroke-width.
  // refX=0 places the BASE of the triangle at the line endpoint — the fill covers
  // the line completely and the tip extends toward the target circle.
  const defs = svg.append('defs');
  Object.entries(EDGE_COLORS).forEach(([type, color]) => {
    defs.append('marker')
      .attr('id', `arrow-${type}`)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 0).attr('refY', 0)
      .attr('markerWidth', 10).attr('markerHeight', 10)
      .attr('markerUnits', 'userSpaceOnUse')
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', color);
  });

  // Links
  linkElements = g.append('g').attr('class', 'links')
    .selectAll('line')
    .data(links)
    .join('line')
    .attr('class', 'link')
    .attr('stroke', d => EDGE_COLORS[edgeType(d.imported_names)])
    .attr('marker-end', d => `url(#arrow-${edgeType(d.imported_names)})`)
    .attr('stroke-opacity', 0.75)
    .style('display', 'none');

  // Node groups
  nodeElements = g.append('g').attr('class', 'nodes')
    .selectAll('g')
    .data(nodes)
    .join('g')
    .attr('class', 'node')
    .attr('data-id', d => d.id)
    .on('click', (event, d) => {
      event.stopPropagation();
      selectNode(d.id);
    })
    .on('contextmenu', (event, d) => {
      event.preventDefault();
      event.stopPropagation();
      toggleHumanSelectionRecursive(d.id);
    })
    .on('mouseover', (event, d) => {
      showTooltip(event, d);
      if (!state.focusNodeId) {
        state.hoverNodeId = d.id;
        applyFocusHighlight();
      }
    })
    .on('mousemove', moveTooltip)
    .on('mouseout', (event, d) => {
      hideTooltip();
      if (!state.focusNodeId) {
        state.hoverNodeId = null;
        applyFocusHighlight();
      }
    });

  // Base circles
  nodeElements.append('circle')
    .attr('r', d => nodeRadius(d, minC, maxC))
    .attr('fill', d => nodeColor(d, minC, maxC));

  // Human selection ring (direct root = solid; recursive = dashed)
  nodeElements.append('circle')
    .attr('class', 'ring-human-svg')
    .attr('r', d => nodeRadius(d, minC, maxC) + 4)
    .style('display', d => d.selection?.human ? null : 'none')
    .classed('ring-human-recursive', d => d.selection?.human && !state.selectionRoots.has(d.id));

  // AI selection ring
  nodeElements.append('circle')
    .attr('class', 'ring-ai-svg')
    .attr('r', d => nodeRadius(d, minC, maxC) + 8)
    .style('display', d => d.selection?.ai ? null : 'none')
    .classed('ring-ai-recursive', d => d.selection?.ai && !state.aiSelectionRoots.has(d.id));

  // Focus dependency ring — shown on neighbours of the clicked node
  nodeElements.append('circle')
    .attr('class', 'ring-focus-svg')
    .attr('r', d => nodeRadius(d, minC, maxC) + 12)
    .style('display', 'none');

  // Focus self ring — shown on the clicked node itself
  nodeElements.append('circle')
    .attr('class', 'ring-focus-self-svg')
    .attr('r', d => nodeRadius(d, minC, maxC) + 12)
    .style('display', 'none');

  // Labels for high-degree nodes
  nodeElements.append('text')
    .attr('class', 'node-label')
    .attr('dy', d => nodeRadius(d, minC, maxC) + 13)
    .attr('text-anchor', 'middle')
    .attr('pointer-events', 'none')
    .text(d => {
      const node = state.graph?.nodes[d.id];
      return d.connection_count >= (maxC * 0.2) ? nodeLabel(d.path, node?.tags) : '';
    });

  // Force simulation
  simulation = d3.forceSimulation(nodes)
    .force('link', d3.forceLink(links)
      .id(d => d.id)
      .distance(forceParams.linkDistance)
      .strength(forceParams.linkStrength)
    )
    .force('charge', d3.forceManyBody().strength(-forceParams.charge))
    .force('collide', d3.forceCollide()
      .radius(d => nodeRadius(d, minC, maxC) + 28)
      .strength(1)
    )
    .force('center', d3.forceCenter(width / 2, height / 2))
    .on('tick', ticked);

  _importDepthMap = null; // reset depth cache on new graph load
  applyForces();

  // Build tag legend entries from tags present in this graph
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

  // Click on background clears focus and closes the panel
  svg.on('click', () => {
    hideTooltip();
    closePanel();
  });

  // Apply saved selection state visually on load
  updateAllNodeSelections();
}

// ── Tick ─────────────────────────────────────────────────────

function ticked() {
  if (linkElements && state.graph) {
    const { min_connections: minC, max_connections: maxC } = state.graph.metadata;
    // Arrow points at the IMPORTER (source), so the line runs from target→source.
    // We offset the endpoint to the source circle's edge so the arrowhead sits
    // just outside it.
    linkElements
      .attr('x1', d => d.target.x)
      .attr('y1', d => d.target.y)
      .attr('x2', d => {
        const dx = d.source.x - d.target.x, dy = d.source.y - d.target.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist === 0) return d.source.x;
        const r = nodeRadius(d.source, minC, maxC) + 12; // 2px gap + 10px arrow body
        return d.source.x - (dx / dist) * r;
      })
      .attr('y2', d => {
        const dx = d.source.x - d.target.x, dy = d.source.y - d.target.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist === 0) return d.source.y;
        const r = nodeRadius(d.source, minC, maxC) + 12;
        return d.source.y - (dy / dist) * r;
      });
  }
  if (nodeElements) {
    nodeElements.attr('transform', d => `translate(${d.x},${d.y})`);
  }
}

// ── Recursive selection ───────────────────────────────────────

function collectDescendants(rootId) {
  if (!state.graph) return new Set();
  const edges = state.graph.edges || [];

  // adj: source -> [{target, names: imported_names}]
  const adj = {};
  edges.forEach(e => {
    if (!adj[e.source]) adj[e.source] = [];
    adj[e.source].push({ target: e.target, names: e.imported_names || [] });
  });

  const isBarrel = id => state.graph.nodes[id]?.tags?.includes('BARREL');

  // BFS. requestedNames = the specific names the PARENT wanted from this node.
  // null means "all" — no filtering applied.
  const visited = new Set();
  const queue = [{ id: rootId, requestedNames: null }];

  while (queue.length) {
    const { id, requestedNames } = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);

    for (const edge of (adj[id] || [])) {
      if (visited.has(edge.target)) continue;

      if (isBarrel(id) && requestedNames && !requestedNames.includes('*')) {
        // Barrel: only follow edges that supply at least one of the requested names
        const edgeNames = edge.names;
        if (edgeNames.includes('*')) {
          // export * from sub — check sub's exports to see if it provides anything needed
          const targetExports = state.graph.nodes[edge.target]?.exports || [];
          if (targetExports.length > 0 && !requestedNames.some(n => targetExports.includes(n))) {
            continue; // sub doesn't export any of what we need
          }
        } else if (edgeNames.length > 0) {
          // Named re-export — check direct overlap
          if (!edgeNames.some(n => requestedNames.includes(n))) continue;
        }
        // Reset after passing through the barrel — don't carry filter further
        queue.push({ id: edge.target, requestedNames: null });
      } else {
        // Non-barrel: follow all edges, but carry edge names as context for the next node
        // so that if the next node is a barrel it can filter properly
        const nextRequested = (edge.names.length > 0 && !edge.names.includes('*'))
          ? edge.names
          : null;
        queue.push({ id: edge.target, requestedNames: nextRequested });
      }
    }
  }
  return visited;
}

function toggleHumanSelectionRecursive(nodeId) {
  if (!state.graph?.nodes[nodeId]) return;
  const node = state.graph.nodes[nodeId];
  const isHumanSelected = node.selection.human;
  const isHumanRoot = state.selectionRoots.has(nodeId);

  // Recursive node (human or AI) but not yet a direct root → promote to direct, don't deselect
  if ((isHumanSelected || node.selection.ai) && !isHumanRoot) {
    state.selectionRoots.add(nodeId);
    node.selection.human = true;
    node.selection.human_root = true;
    scheduleSave();
    updateAllNodeSelections();
    refreshPanel();
    showToast('Promoted to direct selection');
    return;
  }

  // Direct human root → deselect recursively in both directions
  // Unselected node → select recursively in both directions
  const edges = state.graph.edges || [];
  const adjIn = {};
  edges.forEach(e => {
    const src = e.source?.id ?? e.source;
    const tgt = e.target?.id ?? e.target;
    if (!adjIn[tgt]) adjIn[tgt] = [];
    adjIn[tgt].push(src);
  });

  const affected = collectDescendants(nodeId);
  const queue = [nodeId];
  while (queue.length) {
    const id = queue.shift();
    (adjIn[id] || []).forEach(src => {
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
  updateAllNodeSelections();
  refreshPanel();
  showToast(`${willSelect ? 'Selected' : 'Deselected'} ${affected.size} node${affected.size !== 1 ? 's' : ''}`);
}

// ── Layout grouping ───────────────────────────────────────────

function _compassXY(i, n, cx, cy, r) {
  const rad = (i / n) * 2 * Math.PI;
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

function _pathGroup(path, depth) {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts.slice(0, depth).join('/');
}

function _computeImportDepths() {
  if (!state.graph) return {};
  const nodes = state.graph.nodes;
  const edges = state.graph.edges || [];
  const inDegree = {};
  Object.keys(nodes).forEach(id => { inDegree[id] = 0; });
  edges.forEach(e => { if (inDegree[e.target] !== undefined) inDegree[e.target]++; });

  const adj = {};
  Object.keys(nodes).forEach(id => { adj[id] = []; });
  edges.forEach(e => { if (adj[e.source]) adj[e.source].push(e.target); });

  const depth = {};
  const queue = [];
  Object.keys(nodes).forEach(id => {
    if (inDegree[id] === 0) { depth[id] = 0; queue.push(id); }
  });
  while (queue.length) {
    const id = queue.shift();
    (adj[id] || []).forEach(tid => {
      if (depth[tid] === undefined) { depth[tid] = depth[id] + 1; queue.push(tid); }
    });
  }
  Object.keys(nodes).forEach(id => { if (depth[id] === undefined) depth[id] = 0; });
  return depth;
}

// Build a top-down tree layout rooted on ROOT_NODE entry files.
// Rows = import depth from the roots. Within each row, siblings are sorted and
// spread by their file-path so nodes in the same directory cluster together.
// collapseDepth limits directory resolution for the horizontal sort key.
function _computePathTreeLayout(graphNodes, width, height, collapseDepth) {
  const edges = state.graph?.edges || [];

  // ── Find root nodes ───────────────────────────────────────────
  // Prefer ROOT_NODE-tagged files; fall back to nodes with no incoming edges.
  const hasIncoming = new Set(edges.map(e => e.target?.id ?? e.target));
  let rootIds = Object.keys(graphNodes).filter(id => graphNodes[id].tags?.includes('ROOT_NODE'));
  if (!rootIds.length) rootIds = Object.keys(graphNodes).filter(id => !hasIncoming.has(id));
  if (!rootIds.length) rootIds = [Object.keys(graphNodes)[0]]; // last resort

  // ── BFS from roots to assign each node an import-depth level ─
  const levelOf = {};
  const queue = rootIds.map(id => ({ id, depth: 0 }));
  rootIds.forEach(id => { levelOf[id] = 0; });
  const adjOut = {};
  edges.forEach(e => {
    const s = e.source?.id ?? e.source;
    const t = e.target?.id ?? e.target;
    if (!adjOut[s]) adjOut[s] = [];
    adjOut[s].push(t);
  });
  while (queue.length) {
    const { id, depth } = queue.shift();
    (adjOut[id] || []).forEach(tid => {
      if (levelOf[tid] === undefined) {
        levelOf[tid] = depth + 1;
        queue.push({ id: tid, depth: depth + 1 });
      }
    });
  }
  // Nodes unreachable from roots get their own level after everything else
  const maxLevel = Math.max(0, ...Object.values(levelOf));
  Object.keys(graphNodes).forEach(id => {
    if (levelOf[id] === undefined) levelOf[id] = maxLevel + 1;
  });

  // ── Strip common path prefix ──────────────────────────────────
  const nodeList = Object.values(graphNodes);
  const allParts = nodeList.map(n => n.path.replace(/\\/g, '/').split('/'));
  let prefixLen = 0;
  outer: while (true) {
    const seg = allParts[0]?.[prefixLen];
    if (!seg) break;
    for (const p of allParts) { if (p[prefixLen] !== seg) break outer; }
    prefixLen++;
  }

  // ── Build sort key: path prefix up to collapseDepth ──────────
  // Used to order siblings within the same level so directory neighbours cluster.
  const sortKey = (node, ni) => {
    const parts = allParts[ni].slice(prefixLen);
    return parts.slice(0, collapseDepth).join('/');
  };

  // ── Group nodes by level, sorted by path within each level ───
  const levels = {};
  nodeList.forEach((node, ni) => {
    const lv = levelOf[node.id] ?? (maxLevel + 1);
    if (!levels[lv]) levels[lv] = [];
    levels[lv].push({ node, sortKey: sortKey(node, ni) });
  });
  Object.values(levels).forEach(arr => arr.sort((a, b) => a.sortKey.localeCompare(b.sortKey)));

  // ── Assign positions ──────────────────────────────────────────
  // Use nodeSpacing as the minimum gap so rows can exceed the viewport —
  // zoom/pan handles the rest.
  const numLevels = Math.max(...Object.keys(levels).map(Number)) + 1;
  const padY = height * 0.08;
  const vSpacing = nodeSpacing * 1.6;

  const positions = {};
  Object.entries(levels).forEach(([lv, entries]) => {
    const y = padY + Number(lv) * vSpacing;
    const rowW = (entries.length - 1) * nodeSpacing;
    const startX = width / 2 - rowW / 2;
    entries.forEach((entry, i) => {
      const x = entries.length === 1 ? width / 2 : startX + i * nodeSpacing;
      positions[entry.node.id] = { x, y };
    });
  });
  return positions;
}

// Same row-per-depth pyramid as _computePathTreeLayout but sorts siblings
// by connection count — most-connected nodes centred, leaves at the edges.
function _computeDepthTreeLayout(graphNodes, width, height) {
  const edges = state.graph?.edges || [];

  // Root nodes: ROOT_NODE tag first, else no-incoming-edge nodes
  const hasIncoming = new Set(edges.map(e => e.target?.id ?? e.target));
  let rootIds = Object.keys(graphNodes).filter(id => graphNodes[id].tags?.includes('ROOT_NODE'));
  if (!rootIds.length) rootIds = Object.keys(graphNodes).filter(id => !hasIncoming.has(id));
  if (!rootIds.length) rootIds = [Object.keys(graphNodes)[0]];

  // BFS to assign import depth
  const levelOf = {};
  rootIds.forEach(id => { levelOf[id] = 0; });
  const adjOut = {};
  edges.forEach(e => {
    const s = e.source?.id ?? e.source;
    const t = e.target?.id ?? e.target;
    if (!adjOut[s]) adjOut[s] = [];
    adjOut[s].push(t);
  });
  const queue = rootIds.map(id => ({ id, depth: 0 }));
  while (queue.length) {
    const { id, depth } = queue.shift();
    (adjOut[id] || []).forEach(tid => {
      if (levelOf[tid] === undefined) {
        levelOf[tid] = depth + 1;
        queue.push({ id: tid, depth: depth + 1 });
      }
    });
  }
  const maxLevel = Math.max(0, ...Object.values(levelOf));
  Object.keys(graphNodes).forEach(id => {
    if (levelOf[id] === undefined) levelOf[id] = maxLevel + 1;
  });

  // Group by level, sort each level by connection count descending
  const levels = {};
  Object.values(graphNodes).forEach(node => {
    const lv = levelOf[node.id] ?? (maxLevel + 1);
    if (!levels[lv]) levels[lv] = [];
    levels[lv].push(node);
  });
  Object.values(levels).forEach(arr =>
    arr.sort((a, b) => b.connection_count - a.connection_count)
  );

  // Position: interleave sorted nodes outward from centre so highest-degree
  // nodes sit in the middle of each row.
  const numLevels = Math.max(...Object.keys(levels).map(Number)) + 1;
  const padY = height * 0.08;
  const vSpacing = nodeSpacing * 1.6;

  const positions = {};
  Object.entries(levels).forEach(([lv, entries]) => {
    const y = padY + Number(lv) * vSpacing;
    const ordered = [];
    let lo = 0, hi = entries.length - 1, left = true;
    while (lo <= hi) {
      if (left) ordered.push(entries[lo++]);
      else       ordered.push(entries[hi--]);
      left = !left;
    }
    const rowW = (ordered.length - 1) * nodeSpacing;
    const startX = width / 2 - rowW / 2;
    ordered.forEach((node, i) => {
      const x = ordered.length === 1 ? width / 2 : startX + i * nodeSpacing;
      positions[node.id] = { x, y };
    });
  });
  return positions;
}

function applyForces() {
  if (!simulation || !state.graph) return;
  const svgEl = document.getElementById('graph');
  const width = svgEl.clientWidth || 1200;
  const height = svgEl.clientHeight || 800;
  const cx = width / 2, cy = height / 2;

  simulation.force('link')
    .strength(forceParams.linkStrength)
    .distance(forceParams.linkDistance);
  simulation.force('charge').strength(-forceParams.charge);

  simulation.force('groupX', null).force('groupY', null).force('gravity', null);

  // path and depth modes pin nodes with fx/fy; clear them when leaving either.
  if (groupMode !== 'path' && groupMode !== 'depth' && nodeElements) {
    nodeElements.each(function(d) { d.fx = null; d.fy = null; });
  }

  if (groupMode === 'default') {
    // Gentle gravity so weakly-connected nodes don't drift to infinity.
    // Strength is inversely proportional to connection count so hubs are
    // unaffected while isolated leaves get pulled back toward centre.
    simulation.force('gravity',
      d3.forceRadial(0, cx, cy)
        .strength(d => 0.06 / Math.max(1, d.connection_count))
    );
  }

  if (groupMode === 'path') {
    const positions = _computePathTreeLayout(state.graph.nodes, width, height, 10);
    // Pin each node exactly at its tree position so charge/link forces can't
    // fight the layout. fx/fy are cleared when switching to any other mode.
    if (nodeElements) {
      nodeElements.each(function(d) {
        const pos = positions[d.id];
        if (pos) { d.fx = pos.x; d.fy = pos.y; }
      });
    }

  } else if (groupMode === 'tag') {
    const tagSet = new Set();
    Object.values(state.graph.nodes).forEach(n => { if (n.tags?.[0]) tagSet.add(n.tags[0]); });
    const tags = [...tagSet].sort();
    const r = Math.min(width, height) * 0.35;
    const pos = {};
    tags.forEach((t, i) => { pos[t] = _compassXY(i, tags.length, cx, cy, r); });
    simulation
      .force('groupX', d3.forceX(d => { const t = state.graph.nodes[d.id]?.tags?.[0]; return t ? (pos[t]?.x ?? cx) : cx; }).strength(forceParams.clusterStrength))
      .force('groupY', d3.forceY(d => { const t = state.graph.nodes[d.id]?.tags?.[0]; return t ? (pos[t]?.y ?? cy) : cy; }).strength(forceParams.clusterStrength));

  } else if (groupMode === 'depth') {
    // Same pinned pyramid as path mode, but rows = BFS import depth and
    // within each row nodes are sorted by connection count (hubs centre,
    // leaves at the edges) rather than by file path.
    const positions = _computeDepthTreeLayout(state.graph.nodes, width, height);
    if (nodeElements) {
      nodeElements.each(function(d) {
        const pos = positions[d.id];
        if (pos) { d.fx = pos.x; d.fy = pos.y; }
      });
    }
  }

  simulation.alpha(0.4).restart();
}

// ── Heatmap ───────────────────────────────────────────────────

function heatColor(connections, minC, maxC) {
  if (maxC === minC) return '#3b82f6';
  const t = Math.log1p(connections - minC) / Math.log1p(maxC - minC);
  return interpolateHeat(Math.max(0, Math.min(1, t)));
}

function interpolateHeat(t) {
  // blue #3b82f6 → green #22c55e → yellow #eab308 → orange #f97316 → red #ef4444
  const stops = [
    [0.00, [59,  130, 246]],
    [0.25, [34,  197,  94]],
    [0.50, [234, 179,   8]],
    [0.75, [249, 115,  22]],
    [1.00, [239,  68,  68]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (t >= t0 && t <= t1) {
      const f = (t - t0) / (t1 - t0);
      const r = Math.round(c0[0] + f * (c1[0] - c0[0]));
      const gg = Math.round(c0[1] + f * (c1[1] - c0[1]));
      const b = Math.round(c0[2] + f * (c1[2] - c0[2]));
      return `rgb(${r},${gg},${b})`;
    }
  }
  return '#ef4444';
}

function nodeRadius(d, minC, maxC) {
  const base = 5;
  const range = 20;
  if (maxC === minC) return base + range / 2;
  const t = Math.log1p(d.connection_count - minC) / Math.log1p(maxC - minC);
  return base + t * range;
}

// ── Selection updates ─────────────────────────────────────────

function updateNodeSelection(nodeId) {
  if (!nodeElements) return;
  const grp = nodeElements.filter(d => d.id === nodeId);
  if (grp.empty()) return;

  const node = state.graph.nodes[nodeId];
  if (!node) return;

  // Sync the in-memory simulation node
  const simNode = grp.datum();
  simNode.selection = node.selection;

  grp.select('.ring-human-svg')
    .style('display', node.selection?.human ? null : 'none')
    .classed('ring-human-recursive', node.selection?.human && !state.selectionRoots.has(nodeId));
  grp.select('.ring-ai-svg')
    .style('display', node.selection?.ai ? null : 'none')
    .classed('ring-ai-recursive', node.selection?.ai && !state.aiSelectionRoots.has(nodeId));
}

function updateAllNodeSelections() {
  if (!nodeElements || !state.graph) return;
  const anySelected = Object.values(state.graph.nodes).some(n => n.selection?.human || n.selection?.ai);

  nodeElements.each(function(d) {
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

    const { min_connections: minC, max_connections: maxC } = state.graph.metadata;
    const alwaysShow = node.selection?.human || node.selection?.ai;
    const thresholdShow = node.connection_count >= (maxC * 0.2);
    grp.select('.node-label')
      .text(alwaysShow || thresholdShow ? nodeLabel(node.path, node.tags) : '')
      .style('fill', alwaysShow ? '#e2e8f0' : '#8892a4')
      .style('font-size', alwaysShow ? '11px' : (node.connection_count > maxC * 0.5 ? '11px' : '9px'))
      .style('opacity', anySelected && !selected ? '0' : null);
  });

  updateSelectionStats();

  if (linkElements) {
    const hasFocus = state.focusNodeId || state.hoverNodeId;
    if (hasFocus) {
      // focus highlight owns edge visibility — don't touch it here
    } else if (anySelected) {
      linkElements.style('display', d => {
        const src = state.graph.nodes[d.source?.id ?? d.source];
        const tgt = state.graph.nodes[d.target?.id ?? d.target];
        const srcSel = src?.selection?.human || src?.selection?.ai;
        const tgtSel = tgt?.selection?.human || tgt?.selection?.ai;
        return (srcSel && tgtSel) ? null : 'none';
      });
    } else {
      linkElements.style('display', 'none');
    }
  }
}

// ── Focus highlight (left-click: show one-level deps) ─────────

function applyFocusHighlight() {
  if (!nodeElements || !linkElements || !state.graph) return;

  const focusId = state.focusNodeId ?? state.hoverNodeId;

  // Reset all focus rings
  nodeElements.select('.ring-focus-svg').style('display', 'none');
  nodeElements.select('.ring-focus-self-svg').style('display', 'none');

  if (!focusId) {
    // No focus — restore nodes, hide all edges
    nodeElements.each(function() {
      d3.select(this).style('opacity', null);
    });
    if (linkElements) {
      linkElements.style('display', 'none');
    }
    updateAllNodeSelections();
    return;
  }

  // Collect one level in both directions
  const neighbourIds = new Set();
  (state.graph.edges || []).forEach(e => {
    const src = e.source?.id ?? e.source;
    const tgt = e.target?.id ?? e.target;
    if (src === focusId) neighbourIds.add(tgt);
    if (tgt === focusId) neighbourIds.add(src);
  });

  const highlightIds = new Set([focusId, ...neighbourIds]);

  // Show self ring on clicked node, neighbour ring on direct neighbours.
  // Shade everything outside the highlight set.
  nodeElements.each(function(d) {
    const grp = d3.select(this);
    const isHighlighted = highlightIds.has(d.id);

    grp.style('opacity', isHighlighted ? null : 0.15);

    if (d.id === focusId) {
      grp.select('.ring-focus-self-svg').style('display', null);
    } else if (neighbourIds.has(d.id)) {
      grp.select('.ring-focus-svg').style('display', null);
    }
  });

  updateAllNodeSelections(); // apply selection-based ring visibility

  // Force labels visible for the focused node and all direct neighbours
  nodeElements.each(function(d) {
    if (!highlightIds.has(d.id)) return;
    const node = state.graph.nodes[d.id];
    if (!node) return;
    d3.select(this)
      .style('opacity', null)  // ensure highlighted nodes are fully opaque
      .select('.node-label')
        .text(nodeLabel(node.path, node.tags))
        .style('fill', '#e2e8f0')
        .style('font-size', '11px')
        .style('opacity', null);
  });

  linkElements.each(function(d) {
    const srcId = d.source?.id ?? d.source;
    const tgtId = d.target?.id ?? d.target;
    const isFocusEdge = srcId === focusId || tgtId === focusId;
    const typeColor = EDGE_COLORS[edgeType(d.imported_names)];

    if (isFocusEdge) {
      d3.select(this)
        .style('display', null)
        .attr('stroke', typeColor)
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
  const tagLabel = (d.tags || []).join(' · ');
  document.getElementById('tooltip-tags').textContent = [typeLabel, tagLabel].filter(Boolean).join('  ');
  document.getElementById('tooltip-summary').textContent = d.summary || '';
  document.getElementById('tooltip-connections').textContent = `${d.connection_count} connections`;
  tip.classList.add('visible');
  moveTooltip(event);
}

function moveTooltip(event) {
  const tip = document.getElementById('tooltip');
  const x = event.clientX + 14;
  const y = event.clientY - 10;
  const maxX = window.innerWidth - tip.offsetWidth - 20;
  tip.style.left = `${Math.min(x, maxX)}px`;
  tip.style.top = `${y}px`;
}

function hideTooltip() {
  document.getElementById('tooltip').classList.remove('visible');
}

// ── Forces panel ──────────────────────────────────────────────

function _debounce(fn, ms) {
  let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// Which controls are meaningful per grouping mode.
// path/depth pin nodes so physics forces do nothing; tag/default use them.
const _FORCES_VISIBLE = {
  default: { link: true,  distance: true,  charge: true,  cluster: false, spacing: false },
  path:    { link: false, distance: false,  charge: false, cluster: false, spacing: true  },
  tag:     { link: true,  distance: true,   charge: true,  cluster: true,  spacing: false },
  depth:   { link: false, distance: false,  charge: false, cluster: false, spacing: true  },
};

function _updateForcesVisibility(mode) {
  const v = _FORCES_VISIBLE[mode] ?? _FORCES_VISIBLE.default;
  const toggle = (id, show) => document.getElementById(id)?.classList.toggle('hidden', !show);

  toggle('row-link-strength',   v.link);
  toggle('row-link-distance',   v.distance);
  toggle('row-charge',          v.charge);
  toggle('row-cluster-strength',v.cluster);
  toggle('row-node-spacing',    v.spacing);

  // Hide the "Forces" label entirely when no force sliders are visible
  const anyForce = v.link || v.distance || v.charge || v.cluster || v.spacing;
  toggle('forces-section-label', anyForce);
}

function _initForcesPanel() {
  const header = document.getElementById('forces-header');
  const toggle = document.getElementById('forces-toggle');
  const panel  = document.getElementById('forces-panel');
  header.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    toggle.textContent = collapsed ? '+' : '−';
  });

  document.querySelectorAll('.group-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      groupMode = btn.dataset.mode;
      document.querySelectorAll('.group-mode-btn').forEach(b => b.classList.toggle('active', b === btn));
      _updateForcesVisibility(groupMode);
      applyForces();
    });
  });

  const debouncedApply = _debounce(applyForces, 150);

  _updateForcesVisibility(groupMode);

  const spacingSlider = document.getElementById('node-spacing-slider');
  spacingSlider.value = nodeSpacing;
  document.getElementById('node-spacing-val').textContent = nodeSpacing;
  spacingSlider.addEventListener('input', () => {
    nodeSpacing = +spacingSlider.value;
    document.getElementById('node-spacing-val').textContent = nodeSpacing;
    debouncedApply();
  });

  const linkStrSlider = document.getElementById('link-strength-slider');
  linkStrSlider.addEventListener('input', () => {
    forceParams.linkStrength = +linkStrSlider.value;
    document.getElementById('link-strength-val').textContent = forceParams.linkStrength.toFixed(2);
    debouncedApply();
  });

  const linkDistSlider = document.getElementById('link-distance-slider');
  linkDistSlider.addEventListener('input', () => {
    forceParams.linkDistance = +linkDistSlider.value;
    document.getElementById('link-distance-val').textContent = forceParams.linkDistance;
    debouncedApply();
  });

  const chargeSlider = document.getElementById('charge-slider');
  chargeSlider.addEventListener('input', () => {
    forceParams.charge = +chargeSlider.value;
    document.getElementById('charge-val').textContent = forceParams.charge;
    debouncedApply();
  });

  const clusterStrSlider = document.getElementById('cluster-strength-slider');
  clusterStrSlider.addEventListener('input', () => {
    forceParams.clusterStrength = +clusterStrSlider.value;
    document.getElementById('cluster-strength-val').textContent = forceParams.clusterStrength.toFixed(2);
    debouncedApply();
  });
}

document.addEventListener('DOMContentLoaded', _initForcesPanel);
