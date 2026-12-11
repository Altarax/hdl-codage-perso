/* The extension sends parsed data; all source text is inserted as text, never HTML. */
(() => {
  const api = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const keys = ['connections', 'fsm', 'hierarchy', 'signals'];
  const saved = api.getState() || {};
  let model;
  let projectModel;
  let projectFolders = [];
  const expandedFolders = new Set();
  let foldersLoaded = false;
  let selectedPathId = saved.pathId || '';
  let projectStatus = 'idle';
  let connectionRenderKey = '';
  let connectionContextKey = '';
  let fsmRenderKey = '';
  let fsmContextKey = '';
  let activeMachine;
  let activeFsmLayout;
  let selectedState = '';
  let selectedTransition = '';
  let loading = false;
  let alignmentFrame;
  const defaultPrefs = { views: { connections: true, fsm: true, hierarchy: false, signals: true }, activeView: 'connections', layout: 'split', splitRatio: 50, layoutVersion: 2 };
  const normalizePrefs = input => ({ ...defaultPrefs, ...input, views: { ...defaultPrefs.views, ...input?.views }, activeView: keys.includes(input?.activeView) ? input.activeView : 'connections', layout: input?.layoutVersion === defaultPrefs.layoutVersion && input?.layout === 'single' ? 'single' : defaultPrefs.layout, layoutVersion: defaultPrefs.layoutVersion, splitRatio: Number.isFinite(input?.splitRatio) ? Math.max(25, Math.min(75, input.splitRatio)) : 50 });
  let prefs = normalizePrefs(saved.preferences);
  let machineId = saved.machineId || '';
  const zoom = { connections: 1, fsm: 1 };
  const graphs = {};
  const send = message => api.postMessage(message);
  const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };
  const svgEl = (tag, attrs = {}, text) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value)); if (text !== undefined) node.textContent = text; return node; };
  const short = (text, count = 25) => text.length > count ? `${text.slice(0, count - 1)}…` : text;
  const open = location => send({ type: 'open', location });
  function sourceLink(location) {
    const node = el('button', `L. ${location.line + 1}`, 'link source-link');
    node.title = `${decodeURIComponent(location.uri.split('/').pop() || '')}:${location.line + 1}`;
    node.addEventListener('click', () => open(location)); return node;
  }
  const shared = () => prefs.layout === 'split' && document.documentElement.clientWidth >= 960 && keys.filter(key => prefs.views[key]).length > 1;
  const isVisible = key => prefs.views[key] && (shared() || prefs.activeView === key);
  function alignGraphPanels() {
    if (alignmentFrame !== undefined) return;
    alignmentFrame = requestAnimationFrame(() => {
      alignmentFrame = undefined;
      const panels = [$('panel-connections'), $('panel-fsm')];
      const shells = panels.map(panel => panel.querySelector('.graph-shell'));
      if ($('panels').hidden || !shared() || !isVisible('connections') || !isVisible('fsm')) {
        shells.forEach(shell => shell.style.removeProperty('--graph-offset'));
        return;
      }
      // Measure the natural start of each graph, excluding the previous offset.
      // Flex items keep the added margins from collapsing with their controls.
      const previous = shells.map(shell => parseFloat(shell.style.getPropertyValue('--graph-offset')) || 0);
      const starts = shells.map((shell, index) => shell.getBoundingClientRect().top - panels[index].getBoundingClientRect().top - previous[index]);
      const start = Math.max(...starts);
      shells.forEach((shell, index) => {
        const offset = Math.max(0, Math.round((start - starts[index]) * 100) / 100);
        if (Math.abs(offset - previous[index]) > .25) shell.style.setProperty('--graph-offset', `${offset}px`);
      });
    });
  }
  function revealConnections() { if (!$('panels').hidden && isVisible('connections')) $('panel-connections').scrollIntoView({ block: 'start', behavior: 'auto' }); }
  function selectSignal(name) { prefs.activeView = 'connections'; prefs.views.connections = true; applyViews(); revealConnections(); send({ type: 'signal', name }); }
  function updateProjectControls() { $('project-status').closest('.project-controls').hidden = !isVisible('connections') || !['loading', 'paused', 'error'].includes(projectStatus); }
  function setProjectStatus(status, message) {
    projectStatus = status;
    $('project-status').dataset.state = status;
    updateProjectControls();
    $('project-search').disabled = !prefs.views.connections || !model?.architecture;
    $('project-generated').disabled = !prefs.views.connections;
    $('project-cancel').hidden = status !== 'loading';
    $('project-status').textContent = message || (status === 'loading' ? 'Recherche de l’origine…' : status === 'disabled' ? 'Connexions désactivées' : status === 'paused' ? 'Recherche en pause' : 'Origine recherchée automatiquement');
  }
  function save() { api.setState({ machineId, preferences: prefs, pathId: selectedPathId, pathOpen: $('project-path-details').open }); }
  function present(view = prefs.activeView, layout = prefs.layout) {
    if (!keys.includes(view) || !prefs.views[view]) return;
    prefs.activeView = view; prefs.layout = layout;
    applyViews(); renderVisible(); save();
    send({ type: 'presentation', activeView: view, layout, splitRatio: prefs.splitRatio });
  }
  function renderVisible() {
    if (!model) return;
    if (isVisible('connections')) renderConnections();
    if (isVisible('fsm')) renderFsm();
    if (isVisible('hierarchy')) renderHierarchy();
    if (isVisible('signals')) renderSignals();
    renderProject();
  }
  function showFolderBranches() {
    let collapsedDepth;
    for (const [index, row] of Array.from($('folder-list').children).entries()) {
      const { id, label, depth } = projectFolders[index];
      row.hidden = collapsedDepth !== undefined && depth > collapsedDepth;
      if (row.hidden) continue;
      const toggle = row.querySelector('button');
      const expanded = expandedFolders.has(id);
      if (toggle) {
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', (expanded ? 'Replier ' : 'Déplier ') + label);
      }
      collapsedDepth = toggle && !expanded ? depth : undefined;
    }
  }
  function renderFolders(folders, error) {
    const list = $('folder-list');
    if (folders) { projectFolders = folders; foldersLoaded = true; }
    const signature = JSON.stringify(projectFolders.map(folder => [folder.id, folder.label, folder.depth]));
    if (list.dataset.folders !== signature) {
      list.replaceChildren(...projectFolders.map((folder, index) => {
        const row = el('div', undefined, 'folder-row');
        row.style.paddingInlineStart = (4 + 14 * folder.depth) + 'px';
        const hasChildren = projectFolders[index + 1]?.depth > folder.depth;
        if (hasChildren) {
          const toggle = el('button', '›', 'folder-toggle');
          toggle.type = 'button';
          toggle.addEventListener('click', () => {
            if (expandedFolders.has(folder.id)) expandedFolders.delete(folder.id);
            else expandedFolders.add(folder.id);
            showFolderBranches();
          });
          row.append(toggle);
        } else {
          const spacer = el('span', undefined, 'folder-toggle-spacer');
          spacer.setAttribute('aria-hidden', 'true');
          row.append(spacer);
        }
        const label = el('label');
        const input = el('input'); input.type = 'checkbox'; input.dataset.folder = folder.id; input.setAttribute('aria-label', folder.label);
        input.disabled = folder.alwaysIncluded === true;
        if (input.disabled) input.title = 'Toujours inclus';
        label.append(input, el('span', folder.label));
        row.append(label);
        return row;
      }));
      list.dataset.folders = signature;
    }
    showFolderBranches();
    const byId = new Map(projectFolders.map(folder => [folder.id, folder]));
    list.querySelectorAll('[data-folder]').forEach(input => {
      input.checked = byId.get(input.dataset.folder)?.enabled === true;
      input.indeterminate = byId.get(input.dataset.folder)?.mixed === true;
    });
    const enabled = projectFolders.filter(folder => folder.enabled && !folder.mixed).length;
    $('folder-count').textContent = projectFolders.length ? `${enabled} / ${projectFolders.length}` : '';
    $('folder-actions').hidden = !projectFolders.length;
    $('folder-status').hidden = Boolean(projectFolders.length) && !error;
    $('folder-status').textContent = error || (foldersLoaded ? 'Aucun dossier contenant du VHDL.' : 'Détection des dossiers…');
  }
  function changeFolders(updates) {
    updates = updates.filter(update => !projectFolders.find(folder => folder.id === update.id)?.alwaysIncluded);
    if (!updates.length) return;
    const changes = new Map(updates.map(folder => [folder.id, folder.enabled]));
    projectFolders = projectFolders.map(folder => changes.has(folder.id) ? { ...folder, enabled: changes.get(folder.id), mixed: false } : folder);
    renderFolders(projectFolders);
    send({ type: 'folderSelection', folders: updates });
  }
  function applyViews() {
    if (!prefs.views[prefs.activeView]) prefs.activeView = keys.find(key => prefs.views[key]) || 'connections';
    const visible = keys.filter(key => prefs.views[key]);
    const split = shared();
    const shown = keys.filter(isVisible);
    for (const key of keys) {
      document.querySelector(`[data-view="${key}"]`).checked = prefs.views[key];
      const tab = document.querySelector(`[data-tab="${key}"]`);
      tab.hidden = !prefs.views[key]; tab.classList.toggle('active', key === prefs.activeView);
      tab.setAttribute('aria-pressed', String(key === prefs.activeView));
      const panel = document.querySelector(`[data-panel="${key}"]`);
      panel.hidden = !isVisible(key);
      panel.classList.toggle('panel-continued', split && shown.indexOf(key) > 1);
    }
    document.querySelectorAll('[name="layout"]').forEach(input => { input.checked = input.value === prefs.layout; });
    $('panels').classList.toggle('split', split);
    $('panels').classList.toggle('resizable', split && shown.length === 2);
    alignGraphPanels();
    $('panels').style.setProperty('--split-ratio', `${prefs.splitRatio}%`);
    $('panels').style.setProperty('--split-factor', String(prefs.splitRatio / 100));
    $('panel-resizer').hidden = !split || shown.length !== 2;
    $('panel-resizer').setAttribute('aria-valuenow', String(Math.round(prefs.splitRatio)));
    $('connection-expand').hidden = !split; $('fsm-expand').hidden = !split;
    const hasFile = Boolean(model?.architecture);
    $('context-bar').hidden = !hasFile || !isVisible('connections');
    $('folder-scope-bar').hidden = !hasFile || !['connections', 'hierarchy', 'signals'].some(isVisible);
    updateProjectControls();
    if (loading && !hasFile) {
      $('panels').hidden = true; $('empty').hidden = false;
      $('open-file').hidden = true; $('demo').hidden = true;
      $('empty-title').textContent = 'Analyse du fichier actif…';
      $('empty-text').textContent = $('file').textContent;
      return;
    }
    $('panels').hidden = !hasFile || visible.length === 0;
    $('empty').hidden = hasFile && visible.length > 0;
    $('open-file').hidden = Boolean(model?.uri);
    $('demo').hidden = Boolean(model?.uri);
    if (!hasFile) {
      $('empty-title').textContent = model?.notice || 'Ouvre un fichier VHDL.';
      $('empty-text').textContent = model?.uri ? 'Sélectionne un autre fichier contenant une architecture VHDL.' : 'Choisis le fichier contenant l’architecture à explorer.';
    } else if (!visible.length) {
      $('empty-title').textContent = 'Choisis les vues à afficher.';
      $('empty-text').textContent = 'Ouvre le menu Vues pour cocher Connexions, FSM, Hiérarchie ou Ports et signaux.';
    }
    save();
  }
  function options(select, values, selected) {
    const signature = JSON.stringify(values);
    if (select.dataset.options !== signature) {
      select.replaceChildren(...values.map(value => { const option = el('option', value.label); option.value = value.id; return option; }));
      select.dataset.options = signature;
    }
    select.value = selected;
    select.disabled = !values.length;
  }
  function svgRoot(kind, width, height, label) {
    const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'group', 'aria-label': label });
    const defs = svgEl('defs');
    for (const active of [false, true]) {
      const marker = svgEl('marker', { id: `${kind}-${active ? 'active-' : ''}arrow`, class: active ? 'active-marker' : '', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
      marker.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z' })); defs.append(marker);
    }
    if (kind === 'fsm') {
      const marker = defs.lastChild.cloneNode(true);
      marker.setAttribute('id', 'fsm-incoming-arrow');
      marker.setAttribute('class', 'incoming-marker');
      defs.append(marker);
    }
    svg.append(defs);
    graphs[kind] = { svg, width, height }; applyZoom(kind); return svg;
  }
  function applyZoom(kind) {
    const graph = graphs[kind]; if (!graph) return;
    graph.svg.setAttribute('width', graph.width * zoom[kind]); graph.svg.setAttribute('height', graph.height * zoom[kind]);
    document.querySelector(`[data-tools="${kind}"] .zoom-label`).textContent = `${Math.round(zoom[kind] * 100)} %`;
  }
  function zoomGraph(kind, next, anchor) {
    const graph = graphs[kind]; if (!graph) return;
    const canvas = $(kind === 'connections' ? 'connection-graph' : 'fsm-graph');
    const previous = zoom[kind], expanded = canvas.classList.contains('fsm-expanded');
    const rect = canvas.getBoundingClientRect();
    const visibleTop = Math.max(0, -rect.top), visibleBottom = Math.max(visibleTop, Math.min(canvas.clientHeight, window.innerHeight - rect.top));
    const point = anchor || { x: canvas.clientWidth / 2, y: expanded ? (visibleTop + visibleBottom) / 2 : canvas.clientHeight / 2 };
    const world = { x: (canvas.scrollLeft + point.x) / previous, y: (canvas.scrollTop + point.y) / previous };
    zoom[kind] = Math.max(.05, Math.min(4, next)); applyZoom(kind);
    canvas.scrollLeft = world.x * zoom[kind] - point.x;
    if (expanded) window.scrollBy({ top: canvas.getBoundingClientRect().top + world.y * zoom[kind] - rect.top - point.y, behavior: 'instant' });
    else canvas.scrollTop = world.y * zoom[kind] - point.y;
  }
  function clickable(node, location, label, activate = () => open(location)) {
    node.setAttribute('tabindex', '0'); node.setAttribute('role', 'button'); node.setAttribute('aria-label', label);
    node.addEventListener('click', activate);
    node.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(); } });
  }
  function svgNode(svg, x, y, label, location, selected = false, reset = false, width = 180, subtitle = '', activate, height = subtitle ? 78 : 48) {
    const node = svgEl('g', { class: `node ${selected ? 'selected' : ''} ${reset ? 'state reset' : ''}` });
    node.append(svgEl('title', {}, subtitle ? `${label}\n${subtitle}` : label));
    node.append(svgEl('rect', { x: x - width / 2, y: y - height / 2, width, height, rx: reset ? 18 : 6 }));
    const capacity = Math.floor((width - 24) / 8.4);
    const port = /^([a-z][\w]*)\.([a-z][\w]*(?:\([^)]*\))?)$/i.exec(label);
    if (subtitle) {
      if (port && label.length > capacity) {
        node.append(svgEl('text', { x, y: y - 16, 'text-anchor': 'middle' }, short(port[1], capacity)));
        node.append(svgEl('text', { x, y: y + 2, 'text-anchor': 'middle' }, short(port[2], capacity)));
      } else node.append(svgEl('text', { x, y: y - 7, 'text-anchor': 'middle' }, short(label, capacity)));
      node.append(svgEl('text', { x, y: y + 23, 'text-anchor': 'middle', class: 'graph-file' }, short(subtitle.replaceAll('\\', '/').split('/').pop(), capacity)));
    } else if (port && label.length > capacity) {
      node.append(svgEl('text', { x, y: y - 3, 'text-anchor': 'middle' }, short(port[1], capacity)));
      node.append(svgEl('text', { x, y: y + 12, 'text-anchor': 'middle' }, short(port[2], capacity)));
    } else node.append(svgEl('text', { x, y: y + 4, 'text-anchor': 'middle' }, short(label, capacity)));
    clickable(node, location, `${label}${subtitle ? `, ${subtitle}` : ''} : ${activate ? 'examiner les transitions' : 'ouvrir le code'}`, activate); svg.append(node);
    if (reset) svg.append(svgEl('text', { x, y: y - 34, class: 'edge-label', 'text-anchor': 'middle' }, 'reset'));
    return node;
  }
  function emptyGraph(container, title, explanation) {
    if (container.id === 'connection-graph') delete graphs.connections;
    const content = el('div', undefined, 'graph-empty'); content.append(el('strong', title), el('span', explanation)); container.replaceChildren(content);
  }
  function centerConnection() {
    const graph = graphs.connections, canvas = $('connection-graph'); if (!graph?.focus) return;
    canvas.scrollLeft = Math.max(0, graph.focus.x * zoom.connections - canvas.clientWidth / 2);
    canvas.scrollTop = Math.max(0, graph.focus.y * zoom.connections - canvas.clientHeight / 2);
  }
  function activeTrace() {
    if (!projectModel) return undefined;
    const paths = projectModel.paths || [];
    const path = paths.find(item => item.id === selectedPathId) || paths[0];
    if (!path) return undefined;
    selectedPathId = path.id;
    const nodes = new Map(projectModel.nodes.map(node => [node.id, node]));
    return { ...projectModel, path, nodes: path.nodes.map(id => nodes.get(id)).filter(Boolean), edges: path.edges.map(index => projectModel.edges[index]).filter(Boolean) };
  }
  function drawProjectConnections(canvas, data) {
    if (!data.nodes.length) return false;
    const viewport = Math.max(280, Math.round(canvas.getBoundingClientRect().width) - 18);
    const vertical = viewport < 800 || data.nodes.length * 360 > viewport;
    const nodeWidth = Math.min(vertical ? 400 : 320, viewport - 48), gap = vertical ? 144 : nodeWidth + 72;
    const width = viewport;
    const height = vertical ? Math.max(canvas.clientHeight, 144 * data.nodes.length + 18) : Math.max(280, canvas.clientHeight);
    const points = data.nodes.map((node, index) => vertical ? { x: width / 2, y: data.nodes.length === 1 ? height / 2 : 80 + index * gap } : { x: (width - (data.nodes.length - 1) * gap) / 2 + index * gap, y: height / 2 });
    const positions = new Map(data.nodes.map((node, index) => [node.id, points[index]]));
    const svg = svgRoot('connections', width, height, `De la source à ${data.signal}`);
    for (const edge of data.edges) {
      const from = positions.get(edge.from), to = positions.get(edge.to); if (!from || !to) continue;
      const path = vertical ? `M ${from.x} ${from.y + 39} L ${to.x} ${to.y - 39}` : `M ${from.x + nodeWidth / 2} ${from.y} L ${to.x - nodeWidth / 2} ${to.y}`;
      const line = svgEl('path', { d: path, class: `edge-path${edge.uncertain ? ' uncertain' : ''}`, 'marker-end': 'url(#connections-arrow)' });
      line.append(svgEl('title', {}, edge.label)); svg.append(line);
      const hit = svgEl('path', { d: path, class: 'edge-hit' });
      clickable(hit, edge.location, `${edge.label} : ouvrir le raccordement`); svg.append(hit);
    }
    data.nodes.forEach((node, index) => {
      const point = points[index], last = index === data.nodes.length - 1;
      const item = svgNode(svg, point.x, point.y, node.label, node.location, last, false, nodeWidth, node.file);
      if (!index && !last) item.classList.add(data.path.complete ? 'origin' : 'unresolved');
      if (node.detail) item.querySelector('title').textContent += `\n${node.detail}`;
      const role = last && !index && node.sourceKind === 'input' ? 'Source amont non retrouvée' : last ? 'Port sélectionné' : !index ? data.path.complete ? node.sourceKind === 'generator' ? 'Génération' : 'Source' : 'Origine à confirmer' : '';
      if (role) svg.append(svgEl('text', { x: point.x - nodeWidth / 2 + 2, y: point.y - 53, class: 'node-role' }, role));
    });
    graphs.connections.focus = points.at(-1); graphs.connections.project = true;
    canvas.replaceChildren(svg); return true;
  }
  function renderConnections() {
    if (!isVisible('connections')) return;
    const trace = prefs.views.connections ? activeTrace() : undefined;
    const contextKey = `${model.uri}:${model.architecture}:${model.selectedSignal}:${trace?.path.id || ''}`;
    const changed = connectionContextKey !== contextKey;
    const widthKey = Math.round($('connection-graph').getBoundingClientRect().width);
    const renderKey = JSON.stringify([contextKey, trace, projectStatus === 'loading', widthKey, $('connection-graph').clientHeight]);
    if (connectionRenderKey === renderKey && $('connection-graph').firstChild) return;
    connectionRenderKey = renderKey; connectionContextKey = contextKey;
    if (changed) zoom.connections = 1;
    const local = model.connections;
    const drivers = local.connections.filter(edge => edge.to.toLowerCase() === model.selectedSignal.toLowerCase());
    const paths = projectModel?.paths || [];
    const fileCount = trace ? new Set(trace.nodes.map(node => node.file)).size : 0;
    const boundary = trace?.nodes[0];
    const inputBoundary = boundary?.sourceKind === 'input';
    const isolatedSummary = boundary?.sourceKind === 'constant' ? 'Constante locale' : inputBoundary ? 'Source amont non retrouvée' : 'Origine à confirmer';
    $('connection-summary').textContent = trace ? trace.edges.length ? `${trace.nodes.length} étapes · ${fileCount} fichier${fileCount > 1 ? 's' : ''}` : isolatedSummary : projectStatus === 'loading' ? 'Recherche de la source' : 'Source → port sélectionné';
    options($('signal'), model.signals.map(signal => ({ id: signal.name, label: signal.name })), model.selectedSignal);
    const symbol = model.signals.find(signal => signal.name === model.selectedSignal);
    $('signal').title = `${symbol?.name || ''}${symbol?.type ? ` : ${symbol.type}` : ''}`;
    $('path-choice').hidden = paths.length < 2;
    options($('origin-path'), paths.map(path => ({ id: path.id, label: path.label })), selectedPathId);
    $('origin-path').title = trace?.path.label || '';
    const canvas = $('connection-graph');
    if (trace && drawProjectConnections(canvas, trace)) {
      if (changed) requestAnimationFrame(() => { canvas.scrollLeft = 0; canvas.scrollTop = 0; });
    } else if (projectStatus === 'loading') emptyGraph(canvas, 'Recherche de l’origine…', `Remontée des signaux qui pilotent ${model.selectedSignal || 'ce port'}.`);
    else emptyGraph(canvas, projectStatus === 'paused' ? 'Recherche en pause' : 'Origine à retrouver', 'Actualise les connexions pour rechercher la source de ce port.');
    const byId = new Map((trace?.nodes || []).map(node => [node.id, node]));
    $('connection-list').replaceChildren(...(trace?.edges || []).map(edge => {
      const from = byId.get(edge.from), to = byId.get(edge.to), row = el('div', undefined, 'detail-row');
      row.append(el('code', `${from?.label || edge.from} → ${to?.label || edge.to}\n${edge.label}`), sourceLink(edge.location)); return row;
    }));
    if (!trace) $('connection-list').replaceChildren(...drivers.map(edge => { const row = el('div', undefined, 'detail-row'); row.append(el('code', `${edge.from} → ${edge.to}\n${edge.detail}`), sourceLink(edge.location)); return row; }));
    $('connection-details').querySelector('summary').textContent = `Raccordements du trajet (${trace?.edges.length ?? drivers.length})`;
    $('reference-list').replaceChildren(...local.references.map(reference => { const row = el('div', undefined, 'detail-row'); row.append(el('code', reference.text), sourceLink(reference.location)); return row; }));
    $('reference-details').querySelector('summary').textContent = `Références dans le code (${local.references.length})`;
  }
  function updateFsmFocus(previewState = '', previewEdge = '') {
    const edgeKey = selectedTransition || (selectedState ? '' : previewEdge);
    const name = edgeKey ? '' : selectedState || previewState;
    const graph = graphs.fsm?.svg;
    if (!graph) return;
    const route = activeFsmLayout?.routes.find(item => item.key === edgeKey);
    const related = new Set(route ? [route.from, route.to] : name ? [name] : []);
    if (name) for (const connection of activeFsmLayout?.routes ?? []) {
      if (connection.from === name) related.add(connection.to);
      if (connection.to === name) related.add(connection.from);
    }
    $('fsm-graph').classList.toggle('examining', Boolean(name || edgeKey));
    graph.querySelectorAll('[data-state]').forEach(node => {
      const active = node.dataset.state === name || Boolean(route && [route.from, route.to].includes(node.dataset.state));
      node.classList.toggle('selected', active);
      node.classList.toggle('related', related.has(node.dataset.state));
      node.setAttribute('aria-pressed', String(node.dataset.state === selectedState));
    });
    graph.querySelectorAll('.fsm-transition').forEach(group => {
      const active = edgeKey ? group.dataset.edge === edgeKey : Boolean(name && (group.dataset.from === name || group.dataset.to === name));
      const incoming = active && !edgeKey && group.dataset.to === name && group.dataset.from !== name;
      group.classList.toggle('active', active);
      group.classList.toggle('incoming', incoming);
      group.querySelector('.edge-path')?.setAttribute('marker-end', incoming ? 'url(#fsm-incoming-arrow)' : active ? 'url(#fsm-active-arrow)' : 'url(#fsm-arrow)');
      const control = group.querySelector('.edge-hit') ?? group;
      control.setAttribute('aria-pressed', String(group.dataset.edge === selectedTransition));
    });
  }
  function raiseFsmSelection() {
    const layer = graphs.fsm?.svg.querySelector('[data-fsm-edges]');
    // Moving a hovered path can cancel its pending click; only reorder after selection.
    if (layer) layer.querySelectorAll('.fsm-transition.active').forEach(group => layer.append(group));
  }
  function renderFsmSelection() {
    if (!activeMachine) { $('fsm-selection').hidden = true; return; }
    const state = activeMachine.states.find(item => item.name === selectedState);
    const route = activeFsmLayout?.routes.find(item => item.key === selectedTransition);
    $('fsm-selection').hidden = !state && !route;
    const transitions = activeMachine.transitions.map((edge, index) => ({ edge, index })).filter(({ edge }) => route ? edge.from === route.from && edge.to === route.to : !state || edge.from === state.name || edge.to === state.name);
    if (state || route) {
      $('fsm-state-name').textContent = route?.loop ? 'Boucle · ' + route.from : route ? `${route.from} → ${route.to}` : state.name;
      $('fsm-state-summary').textContent = route ? `${transitions.length} condition${transitions.length > 1 ? 's' : ''}` : `${transitions.length} transitions liées`;
    }
    $('fsm-conditions').hidden = !route;
    $('fsm-conditions').replaceChildren(...(route ? transitions.map(({ edge }) => {
      const row = el('div', undefined, 'fsm-condition-row'); row.append(el('code', edge.condition), sourceLink(edge.location)); return row;
    }) : []));
    $('transitions').replaceChildren(...transitions.map(({ edge, index }) => {
      const row = el('tr'); row.append(el('td', `T${index + 1}`), el('td', edge.from), el('td', edge.to), el('td', edge.condition));
      const cell = el('td'); cell.append(sourceLink(edge.location)); row.append(cell); return row;
    }));
    const context = route ? `${route.from} → ${route.to}` : state?.name;
    $('transition-details').querySelector('summary').textContent = context ? `Transitions liées à ${context} (${transitions.length} / ${activeMachine.transitions.length})` : `Transitions et conditions (${transitions.length})`;
  }
  function clearFsmSelection() { selectedState = ''; selectedTransition = ''; updateFsmFocus(); renderFsmSelection(); }
  function selectFsmState(name) {
    selectedState = selectedState === name ? '' : name; selectedTransition = '';
    updateFsmFocus(); raiseFsmSelection(); renderFsmSelection();
  }
  function selectFsmTransition(key) {
    selectedTransition = selectedTransition === key ? '' : key; selectedState = '';
    updateFsmFocus(); raiseFsmSelection(); renderFsmSelection();
  }
  function renderFsm() {
    if (!isVisible('fsm')) return;
    $('fsm-count').textContent = model.fsms.length > 1 ? model.fsms.length : '';
    $('fsm-count').hidden = model.fsms.length < 2;
    const machine = model.fsms.find(item => item.id === machineId) || model.fsms[0];
    $('machine').closest('.selection-row').hidden = !machine;
    document.querySelector('[data-tools="fsm"]').classList.toggle('inactive', !machine);
    machineId = machine?.id || '';
    options($('machine'), model.fsms.map(item => ({ id: item.id, label: item.name })), machineId);
    $('machine').title = machine?.name || '';
    const context = `${model.uri}:${model.architecture}:${machineId}`;
    if (fsmContextKey !== context) { selectedState = ''; selectedTransition = ''; zoom.fsm = 1; }
    fsmContextKey = context;
    if (selectedState && !machine?.states.some(state => state.name === selectedState)) selectedState = '';
    activeMachine = machine;
    const canvas = $('fsm-graph');
    const viewport = Math.max(260, Math.round(canvas.getBoundingClientRect().width) - 12);
    const renderKey = JSON.stringify([context, machine, viewport, window.innerHeight]);
    $('fsm-warning').hidden = !machine?.warnings?.length;
    $('fsm-warning').textContent = machine?.warnings?.join(' ') || '';
    if (fsmRenderKey === renderKey && canvas.firstChild) { updateFsmFocus(); renderFsmSelection(); return; }
    fsmRenderKey = renderKey;
    if (!machine) {
      canvas.classList.remove('fsm-expanded');
      const filename = model.file.split(/[\\/]/).pop() || model.file;
      emptyGraph(canvas, `Aucune FSM reconnue dans ${filename}.`, 'L’analyse porte sur l’architecture active. Pour une FSM dans un sous-module, ouvre son fichier depuis Hiérarchie.');
      delete graphs.fsm; activeFsmLayout = undefined;
      $('fsm-summary').textContent = ''; $('transition-details').hidden = true; $('fsm-selection').hidden = true; return;
    }
    $('transition-details').hidden = false;
    $('fsm-summary').textContent = `${machine.states.length} états · ${machine.transitions.length} transitions`;
    activeFsmLayout = window.VhdlFsmLayout.compute(machine.states, machine.transitions, viewport);
    const layout = activeFsmLayout;
    $('fsm-legend-return').hidden = !layout.routes.some(route => route.backward);
    $('fsm-legend-loop').hidden = !layout.routes.some(route => route.loop);
    if (selectedTransition && !layout.routes.some(route => route.key === selectedTransition)) selectedTransition = '';
    // Fit the height to the diagram so small and large machines both stay readable.
    canvas.classList.add('fsm-expanded');
    const width = Math.max(viewport, layout.width), height = Math.max(300, layout.height);
    const svg = svgRoot('fsm', width, height, `États et transitions de ${machine.signal}`);
    const content = svgEl('g', { transform: `translate(${(width - layout.width) / 2} ${(height - layout.height) / 2})` });
    const edgeLayer = svgEl('g', { 'data-fsm-edges': '' }), nodeLayer = svgEl('g');
    content.append(edgeLayer, nodeLayer); svg.append(content);
    const wireEvents = (control, route) => {
      const label = route.loop ? 'Boucle sur ' + route.from : route.from + ' vers ' + route.to;
      clickable(control, route.location, label + ' : examiner les conditions', () => selectFsmTransition(route.key));
      control.addEventListener('pointerenter', () => updateFsmFocus('', route.key));
      control.addEventListener('pointerleave', () => updateFsmFocus());
      control.addEventListener('focus', () => updateFsmFocus('', route.key));
      control.addEventListener('blur', () => updateFsmFocus());
      control.addEventListener('dblclick', () => open(route.location));
    };
    const loops = new Map(layout.routes.filter(route => route.loop).map(route => [route.from, route]));
    layout.routes.filter(route => !route.loop).forEach(route => {
      const group = svgEl('g', { class: `fsm-transition${route.backward ? ' returning' : ''}`, 'data-from': route.from, 'data-to': route.to, 'data-edge': route.key });
      group.append(svgEl('title', {}, `${route.from} → ${route.to} · ${route.conditions.length} condition(s) · sélectionner pour les lire`));
      group.append(svgEl('path', { d: route.path, class: 'edge-halo' }));
      group.append(svgEl('path', { d: route.path, class: 'edge-path', 'marker-end': 'url(#fsm-arrow)' }));
      const hit = svgEl('path', { d: route.path, class: 'edge-hit' });
      wireEvents(hit, route);
      group.append(hit); edgeLayer.append(group);
    });
    layout.nodes.forEach(item => {
      const state = item.state;
      const loop = loops.get(state.name);
      const node = svgNode(nodeLayer, item.x, item.y, state.name, state.location, false, false, layout.nodeWidth, '', () => selectFsmState(state.name), layout.nodeHeight);
      node.classList.add('state'); node.dataset.state = state.name;
      const text = node.querySelector('text');
      const labelX = item.x - (loop ? 12 : 0);
      if (loop) {
        text.setAttribute('x', labelX);
        text.textContent = short(state.name, Math.floor((layout.nodeWidth - 58) / 8.4));
      }
      if (state.reset) {
        node.classList.add('reset');
        text.setAttribute('y', item.y + 9);
        node.append(svgEl('text', { x: labelX, y: item.y - 12, 'text-anchor': 'middle', class: 'fsm-reset-label' }, 'Reset'));
      }
      node.addEventListener('pointerenter', () => updateFsmFocus(state.name));
      node.addEventListener('pointerleave', () => updateFsmFocus());
      node.addEventListener('focus', () => updateFsmFocus(state.name));
      node.addEventListener('blur', () => updateFsmFocus());
      node.addEventListener('dblclick', () => open(state.location));
      node.querySelector('title').textContent += '\nSélection : transitions liées · double clic : ouvrir le code';
      if (loop) {
        const x = item.x + layout.nodeWidth / 2 - 35, y = item.y - 13;
        const button = svgEl('g', { class: 'fsm-transition fsm-loop', 'data-from': loop.from, 'data-to': loop.to, 'data-edge': loop.key });
        button.append(svgEl('title', {}, 'Boucle sur ' + state.name + ' · afficher les conditions'));
        button.append(svgEl('rect', { x, y, width: 26, height: 26, rx: 7 }));
        button.append(svgEl('text', { x: x + 13, y: y + 18, 'text-anchor': 'middle' }, '↻'));
        wireEvents(button, loop);
        nodeLayer.append(button);
      }
    });
    canvas.replaceChildren(svg); updateFsmFocus(); renderFsmSelection(); save();
  }
  function renderHierarchy() {
    if (!isVisible('hierarchy')) return;
    const children = projectModel?.children || model.hierarchy;
    $('instance-count').textContent = children.length;
    function branch(items) {
      const list = el('ul');
      for (const item of items) {
        const li = el('li');
        const label = el('button', item.label, 'link'); label.addEventListener('click', event => { event.stopPropagation(); open(item.location); });
        const entity = el('span', item.entity, 'entity-name');
        let content;
        if (item.children.length) { const details = el('details'); details.open = true; const summary = el('summary'); summary.append(label, entity); details.append(summary, branch(item.children)); li.append(details); content = summary; }
        else { content = el('div', undefined, 'tree-leaf'); content.append(label, entity); li.append(content); }
        if (item.unresolved) content.append(el('span', 'entité externe', 'badge'));
        if (item.cycle) content.append(el('span', 'récursion', 'badge'));
        if (item.definition) {
          const definition = el('button', 'Ouvrir l’entité', 'link source-link'); definition.addEventListener('click', () => open(item.definition)); content.append(definition);
        }
        if (item.file) li.append(el('span', item.file, 'trace-file'));
        list.append(li);
      }
      return list;
    }
    const content = [];
    if (projectModel) content.push(el('h3', 'Instancié dans'), projectModel.parents.length ? branch(projectModel.parents) : el('p', 'Aucun parent retrouvé dans les fichiers recherchés.', 'hint'), el('h3', 'Sous-instances'));
    content.push(children.length ? branch(children) : el('p', 'Aucune sous-instance dans cette architecture. La recherche des connexions retrouve aussi les fichiers parents.', 'hint'));
    $('hierarchy').replaceChildren(...content);
  }
  function renderProject() {
    const trace = activeTrace();
    if (!trace) { $('project-trace').replaceChildren(el('p', projectStatus === 'loading' ? 'Le trajet apparaîtra à la fin de la recherche.' : 'Aucun trajet disponible pour ce port.', 'hint')); return; }
    const list = el('ol', undefined, 'path-steps');
    trace.nodes.forEach((node, index) => {
      const row = el('li'), title = el('button', node.label, 'link'); title.addEventListener('click', () => open(node.location));
      row.append(title, el('span', node.file, 'trace-file'));
      if (node.detail) row.append(el('code', node.detail, 'path-expression'));
      const edge = trace.edges[index];
      if (edge) { const map = el('div', undefined, 'trace-map'); map.append(el('span', edge.label), sourceLink(edge.location)); row.append(map); }
      list.append(row);
    });
    $('project-trace').replaceChildren(list);
  }
  function renderSignals() {
    if (!isVisible('signals')) return;
    const query = $('symbol-filter').value.toLowerCase().trim();
    const symbols = model.signals.filter(signal => `${signal.name} ${signal.type} ${signal.kind}`.toLowerCase().includes(query));
    $('symbol-count').textContent = symbols.length;
    const kinds = { port: 'port', signal: 'signal', variable: 'variable', constant: 'constante' };
    $('symbols').replaceChildren(...symbols.map(signal => {
      const row = el('tr'); if (signal.name === model.selectedSignal) row.className = 'current';
      row.title = `Double-cliquer pour afficher les connexions de ${signal.name}`;
      row.addEventListener('dblclick', event => { if (event.target.closest('.source-link')) return; event.preventDefault(); selectSignal(signal.name); });
      const name = el('td', undefined, 'name'); const button = el('button', signal.name, 'link');
      button.title = row.title; button.setAttribute('aria-label', `Afficher les connexions de ${signal.name}`);
      // Mouse activation is handled once by the row's double click. Native
      // keyboard and assistive activation of the button still works directly.
      button.addEventListener('click', event => { if (event.detail === 0) selectSignal(signal.name); }); name.append(button);
      row.append(name, el('td', kinds[signal.kind]), el('td', signal.direction || '—', 'direction'), el('td', signal.type, 'type'));
      const code = el('td'); code.append(sourceLink(signal.location)); row.append(code); return row;
    }));
    if (!symbols.length) { const row = el('tr'); const cell = el('td', query ? 'Aucun résultat pour ce filtre.' : 'Aucun port ou signal reconnu.'); cell.colSpan = 5; row.append(cell); $('symbols').append(row); }
  }
  function showFile(file) {
    const parts = (file || '').replaceAll('\\', '/').split('/');
    $('file').textContent = parts.pop() || 'Explorateur VHDL'; $('file').title = file || '';
    $('file-path').textContent = parts.join(' / ') || (file ? 'Fichier actif' : 'Ouvre un fichier VHDL');
    $('file-path').title = file || '';
  }
  function render() {
    showFile(model.file);
    options($('architecture'), model.architectures, model.architecture);
    applyViews();
    renderVisible();
    $('status').textContent = model.architecture ? '' : model.uri ? 'Aucune architecture' : 'Choisir un fichier';
    $('panels').setAttribute('aria-busy', 'false');
  }
  $('refresh').addEventListener('click', () => send({ type: 'refresh' }));
  $('project-search').addEventListener('click', () => send({ type: 'project', includeGenerated: $('project-generated').checked, reload: true }));
  $('project-generated').addEventListener('change', () => { if (model && prefs.views.connections) send({ type: 'project', includeGenerated: $('project-generated').checked, reload: true }); });
  $('project-cancel').addEventListener('click', () => send({ type: 'cancelProject' }));
  $('project-folders').addEventListener('toggle', () => { if ($('project-folders').open) send({ type: 'folders' }); });
  $('folder-list').addEventListener('change', event => {
    const input = event.target.closest('[data-folder]');
    if (input) changeFolders([{ id: input.dataset.folder, enabled: input.checked || projectFolders.some(folder => folder.id === input.dataset.folder && folder.mixed) }]);
  });
  const setAllFolders = enabled => changeFolders(projectFolders.filter(folder => !folder.depth).map(folder => ({ id: folder.id, enabled })));
  $('folders-all').addEventListener('click', () => setAllFolders(true));
  $('folders-none').addEventListener('click', () => setAllFolders(false));
  $('connection-expand').addEventListener('click', () => present('connections', 'single'));
  $('fsm-expand').addEventListener('click', () => present('fsm', 'single'));
  document.querySelectorAll('[data-tab]').forEach(tab => tab.addEventListener('click', () => present(tab.dataset.tab)));
  $('view-tabs').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...$('view-tabs').querySelectorAll('button')].filter(tab => !tab.hidden);
    const index = tabs.indexOf(document.activeElement); if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    tabs[next].focus(); present(tabs[next].dataset.tab);
  });
  document.querySelectorAll('[name="layout"]').forEach(input => input.addEventListener('change', () => { if (input.checked) present(prefs.activeView, input.value); }));
  $('fsm-state-open').addEventListener('click', () => { const at = activeFsmLayout?.routes.find(route => route.key === selectedTransition)?.location || activeMachine?.states.find(item => item.name === selectedState)?.location; if (at) open(at); });
  $('fsm-clear').addEventListener('click', () => { clearFsmSelection(); $('fsm-graph').focus(); });
  $('open-file').addEventListener('click', () => send({ type: 'openFile' }));
  $('demo').addEventListener('click', () => send({ type: 'demo' }));
  $('architecture').addEventListener('change', event => send({ type: 'architecture', id: event.target.value }));
  $('signal').addEventListener('change', event => selectSignal(event.target.value));
  $('origin-path').addEventListener('change', event => { selectedPathId = event.target.value; renderConnections(); renderProject(); save(); });
  $('project-path-details').open = saved.pathOpen === true;
  $('project-path-details').addEventListener('toggle', save);
  window.addEventListener('pointerdown', event => {
    for (const id of ['analysis-options', 'project-folders', 'view-menu']) { const menu = $(id); if (menu.open && !menu.contains(event.target)) menu.open = false; }
  });
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    let closed = false;
    for (const id of ['analysis-options', 'project-folders', 'view-menu']) if ($(id).open) { $(id).open = false; $(id).querySelector('summary').focus(); closed = true; }
    if (!closed && (selectedState || selectedTransition) && isVisible('fsm')) clearFsmSelection();
  });
  $('machine').addEventListener('change', event => { machineId = event.target.value; renderFsm(); });
  $('symbol-filter').addEventListener('input', () => { if (model) renderSignals(); });
  document.querySelectorAll('[data-view]').forEach(input => input.addEventListener('change', () => {
    prefs.views[input.dataset.view] = input.checked;
    if (input.checked) prefs.activeView = input.dataset.view;
    if (input.dataset.view === 'connections') setProjectStatus(input.checked ? 'loading' : 'disabled');
    applyViews();
    renderVisible();
    send({ type: 'views', views: prefs.views, activeView: prefs.activeView });
  }));
  document.querySelectorAll('[data-tools]').forEach(toolbar => toolbar.addEventListener('click', event => {
    const button = event.target.closest('[data-zoom]'); if (!button) return;
    const key = toolbar.dataset.tools;
    if (button.dataset.zoom === 'focus') { centerConnection(); return; }
    if (button.dataset.zoom === 'fit') {
      const graph = graphs[key], canvas = $(key === 'connections' ? 'connection-graph' : 'fsm-graph'); if (!graph) return;
      const heightScale = canvas.classList.contains('fsm-expanded') ? 1 : (canvas.clientHeight - 12) / graph.height;
      zoom[key] = Math.max(.05, Math.min(1, (canvas.clientWidth - 12) / graph.width, heightScale));
      applyZoom(key); canvas.scrollLeft = 0; canvas.scrollTop = 0; return;
    }
    zoomGraph(key, button.dataset.zoom === 'reset' ? 1 : zoom[key] * (button.dataset.zoom === 'in' ? 1.15 : 1 / 1.15));
    if (key === 'connections' && button.dataset.zoom === 'reset') centerConnection();
  }));
  document.querySelectorAll('.graph-canvas').forEach(canvas => {
    canvas.addEventListener('wheel', event => {
      event.preventDefault(); event.stopPropagation();
      if (!event.ctrlKey && !event.metaKey) {
        // A normal wheel gesture always scrolls the page, even over a large graph.
        // Panning inside a graph remains available by dragging or using its scrollbars.
        const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1;
        window.scrollBy({ left: event.deltaX * scale, top: event.deltaY * scale, behavior: 'instant' });
        return;
      }
      const kind = canvas.id === 'connection-graph' ? 'connections' : 'fsm';
      if (!graphs[kind]) return;
      const rect = canvas.getBoundingClientRect();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
      const delta = Math.max(-200, Math.min(200, event.deltaY * scale));
      zoomGraph(kind, zoom[kind] * Math.exp(-delta * .002), { x: event.clientX - rect.left, y: event.clientY - rect.top });
    }, { passive: false });
    let drag;
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('[role="button"]')) return;
      drag = { x: event.clientX, y: event.clientY, left: canvas.scrollLeft, top: canvas.scrollTop };
      canvas.classList.add('dragging'); canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', event => { if (drag) { canvas.scrollLeft = drag.left - event.clientX + drag.x; canvas.scrollTop = drag.top - event.clientY + drag.y; } });
    const stop = () => { drag = undefined; canvas.classList.remove('dragging'); };
    canvas.addEventListener('pointerup', stop); canvas.addEventListener('pointercancel', stop);
  });
  let resizeFrame;
  function scheduleLayout() {
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => { resizeFrame = undefined; applyViews(); renderVisible(); });
  }
  window.addEventListener('resize', scheduleLayout);
  const resizer = $('panel-resizer');
  let resizing = false;
  resizer.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault(); resizing = true; resizer.classList.add('dragging'); resizer.setPointerCapture(event.pointerId);
  });
  resizer.addEventListener('pointermove', event => {
    if (!resizing) return;
    const panels = $('panels'), rect = panels.getBoundingClientRect(), style = getComputedStyle(panels);
    const left = parseFloat(style.paddingLeft), right = parseFloat(style.paddingRight);
    prefs.splitRatio = Math.max(25, Math.min(75, (event.clientX - rect.left - left) / (rect.width - left - right) * 100));
    scheduleLayout();
  });
  const stopResize = () => { if (!resizing) return; resizing = false; resizer.classList.remove('dragging'); present(); };
  resizer.addEventListener('pointerup', stopResize); resizer.addEventListener('pointercancel', stopResize);
  resizer.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    prefs.splitRatio = event.key === 'Home' ? 25 : event.key === 'End' ? 75 : Math.max(25, Math.min(75, prefs.splitRatio + (event.key === 'ArrowRight' ? 2 : -2)));
    present();
  });
  const widths = new Map();
  new ResizeObserver(entries => {
    for (const entry of entries) {
      const width = Math.round(entry.contentRect.width);
      if (!model || width < 1 || widths.get(entry.target.id) === width) continue;
      widths.set(entry.target.id, width);
      if (entry.target.id === 'connection-graph') renderConnections(); else renderFsm();
    }
  }).observe($('connection-graph'));
  const fsmResize = new ResizeObserver(entries => {
    const width = Math.round(entries[0].contentRect.width);
    if (model && width > 0 && widths.get('fsm-graph') !== width) { widths.set('fsm-graph', width); renderFsm(); }
  });
  fsmResize.observe($('fsm-graph'));
  const graphHeaders = new ResizeObserver(alignGraphPanels);
  for (const panel of [$('panel-connections'), $('panel-fsm')]) {
    for (const child of panel.children) {
      if (child.classList.contains('graph-shell')) break;
      graphHeaders.observe(child);
    }
  }
  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.type === 'loading') {
      loading = true;
      if (model?.uri !== message.uri) { model = undefined; projectModel = undefined; }
      if (message.preferences) prefs = normalizePrefs(message.preferences);
      showFile(message.file);
      $('status').textContent = 'Analyse du fichier actif…'; $('panels').setAttribute('aria-busy', 'true');
      if (!model) options($('architecture'), [], '');
      applyViews();
    }
    else if (message?.type === 'model') {
      loading = false; model = message.data; prefs = normalizePrefs(message.preferences);
      $('project-generated').checked = message.includeGenerated === true;
      if (projectModel && (projectModel.uri !== model.uri || projectModel.architecture !== model.architecture || projectModel.signal !== model.selectedSignal)) projectModel = undefined;
      setProjectStatus(message.projectStatus || 'idle');
      $('error').hidden = true; render();
    }
    else if (message?.type === 'revealConnections') revealConnections();
    else if (message?.type === 'preferences') { prefs = normalizePrefs(message.preferences); applyViews(); renderVisible(); }
    else if (message?.type === 'folders') renderFolders(message.folders, message.error);
    else if (message?.type === 'projectReset') {
      projectModel = undefined; connectionRenderKey = '';
      setProjectStatus(prefs.views.connections ? 'loading' : 'disabled');
      if (model) { if (prefs.views.connections) renderConnections(); renderProject(); if (prefs.views.hierarchy) renderHierarchy(); }
    }
    else if (message?.type === 'projectProgress' && prefs.views.connections) {
      const wasLoading = projectStatus === 'loading';
      setProjectStatus('loading', message.message);
      if (!wasLoading && model) { renderConnections(); renderProject(); }
    }
    else if (message?.type === 'projectError') { setProjectStatus(prefs.views.connections ? message.projectStatus || 'error' : 'disabled', prefs.views.connections ? message.message : undefined); if (model && prefs.views.connections) { renderConnections(); renderProject(); } }
    else if (message?.type === 'project' && prefs.views.connections && model && message.data.uri === model.uri && message.data.architecture === model.architecture && message.data.signal === model.selectedSignal) {
      projectModel = message.data;
      setProjectStatus('ready', projectModel.paths?.length > 1 ? `${projectModel.paths.length} origines possibles · un trajet affiché` : 'Trajet vers le port sélectionné');
      if (prefs.views.connections) renderConnections();
      renderProject(); if (prefs.views.hierarchy) renderHierarchy();
    }
    else if (message?.type === 'error') {
      loading = false; applyViews(); $('error').textContent = message.message; $('error').hidden = false;
      $('status').textContent = 'Analyse interrompue'; $('panels').setAttribute('aria-busy', 'false');
    }
  });
  send({ type: 'ready' });
})();
