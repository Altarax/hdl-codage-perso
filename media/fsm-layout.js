/* Deterministic FSM layout: readable nodes and separate orthogonal routing lanes. */
(() => {
  const NODE_GAP = 14;
  const LANE_GAP = 18;
  const keyFor = (from, to) => JSON.stringify([from, to]);

  function laneIn(buckets, bucket, start, end) {
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    const lanes = buckets.get(bucket), a = Math.min(start, end), b = Math.max(start, end);
    let lane = lanes.findIndex(intervals => intervals.every(([left, right]) => b < left || a > right));
    if (lane < 0) { lane = lanes.length; lanes.push([]); }
    lanes[lane].push([a, b]); return lane;
  }

  function roundedPath(input, radius = 9) {
    const points = [];
    for (const point of input) {
      const previous = points.at(-1);
      if (previous && previous.x === point.x && previous.y === point.y) continue;
      const before = points.at(-2);
      if (before && ((before.x === previous.x && previous.x === point.x) || (before.y === previous.y && previous.y === point.y))) points.pop();
      points.push(point);
    }
    if (points.length < 2) return '';
    let path = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i - 1], b = points[i], c = points[i + 1];
      const ab = Math.hypot(b.x - a.x, b.y - a.y), bc = Math.hypot(c.x - b.x, c.y - b.y);
      const r = Math.min(radius, ab / 2, bc / 2);
      const first = { x: b.x - (b.x - a.x) / ab * r, y: b.y - (b.y - a.y) / ab * r };
      const last = { x: b.x + (c.x - b.x) / bc * r, y: b.y + (c.y - b.y) / bc * r };
      path += ` L ${first.x} ${first.y} Q ${b.x} ${b.y} ${last.x} ${last.y}`;
    }
    return path + ` L ${points.at(-1).x} ${points.at(-1).y}`;
  }

  function flowOrder(states, edges) {
    const index = new Map(states.map((state, i) => [state.name, i]));
    const outgoing = new Map(states.map(state => [state.name, []]));
    for (const edge of edges) if (edge.from !== edge.to) outgoing.get(edge.from)?.push(edge.to);
    const seen = new Set(), ordered = [];
    for (const seed of [...states.filter(state => state.reset), ...states]) {
      if (seen.has(seed.name)) continue;
      const queue = [seed.name]; seen.add(seed.name);
      for (let i = 0; i < queue.length; i++) {
        const name = queue[i]; ordered.push(states[index.get(name)]);
        const neighbors = [...new Set(outgoing.get(name))].sort((a, b) => index.get(a) - index.get(b));
        for (const next of neighbors) if (!seen.has(next) && index.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    return ordered;
  }

  function arrange(states, edges, columns, baseWidth, dense, serpentine) {
    const rows = Math.ceil(states.length / columns);
    const cells = new Map(states.map((state, order) => {
      const row = Math.floor(order / columns), slot = order % columns;
      return [state.name, { state, order, row, col: serpentine && row % 2 ? columns - slot - 1 : slot }];
    }));
    const ports = new Map(), vertical = new Map(), horizontal = new Map();
    function port(name, side) {
      const key = JSON.stringify([name, side]);
      if (!ports.has(key)) ports.set(key, []);
      const entry = { name, side, index: ports.get(key).length };
      ports.get(key).push(entry); return entry;
    }
    const plans = edges.map(edge => {
      const from = cells.get(edge.from), to = cells.get(edge.to);
      const plan = { ...edge, fromCell: from, toCell: to };
      if (from.row === to.row && Math.abs(from.col - to.col) === 1) {
        const right = to.col > from.col;
        plan.type = 'horizontal'; plan.fromPort = port(edge.from, right ? 'right' : 'left'); plan.toPort = port(edge.to, right ? 'left' : 'right');
        plan.vBucket = Math.max(from.col, to.col);
        plan.vLane = laneIn(vertical, plan.vBucket, from.row - .3, from.row + .3);
      } else if (from.col === to.col && Math.abs(from.row - to.row) === 1) {
        const down = to.row > from.row;
        plan.type = 'vertical'; plan.fromPort = port(edge.from, down ? 'bottom' : 'top'); plan.toPort = port(edge.to, down ? 'top' : 'bottom');
        plan.hBucket = Math.max(from.row, to.row);
        plan.hLane = laneIn(horizontal, plan.hBucket, from.col - .3, from.col + .3);
      } else {
        const backward = to.order <= from.order;
        const right = to.col > from.col || (to.col === from.col && !backward);
        plan.type = 'routed';
        plan.fromPort = port(edge.from, right ? 'right' : 'left');
        plan.toPort = port(edge.to, backward ? 'bottom' : 'top');
        plan.vBucket = from.col + Number(right);
        plan.hBucket = to.row + Number(plan.toPort.side === 'bottom');
        plan.vLane = laneIn(vertical, plan.vBucket, from.row, plan.hBucket - .5);
        plan.hLane = laneIn(horizontal, plan.hBucket, plan.vBucket - .5, to.col);
      }
      return plan;
    });
    let nodeWidth = baseWidth, nodeHeight = 60;
    for (const group of ports.values()) {
      const size = Math.max(0, group.length - 1) * NODE_GAP + 40;
      if (['top', 'bottom'].includes(group[0].side)) nodeWidth = Math.max(nodeWidth, size);
      else nodeHeight = Math.max(nodeHeight, size);
    }
    const vGaps = Array.from({ length: columns + 1 }, (_, col) => Math.max(col === 0 || col === columns ? 28 : dense ? 114 : 86, 28 + (vertical.get(col)?.length || 0) * LANE_GAP));
    const hGaps = Array.from({ length: rows + 1 }, (_, row) => Math.max(row === 0 || row === rows ? 30 : dense ? 106 : 82, 30 + (horizontal.get(row)?.length || 0) * LANE_GAP));
    const xCenters = [], yCenters = [], vStarts = [0], hStarts = [0];
    let width = vGaps[0], height = hGaps[0];
    for (let col = 0; col < columns; col++) { xCenters.push(width + nodeWidth / 2); width += nodeWidth; vStarts.push(width); width += vGaps[col + 1]; }
    for (let row = 0; row < rows; row++) { yCenters.push(height + nodeHeight / 2); height += nodeHeight; hStarts.push(height); height += hGaps[row + 1]; }
    const pointFor = entry => {
      const cell = cells.get(entry.name), group = ports.get(JSON.stringify([entry.name, entry.side]));
      const shift = (entry.index - (group.length - 1) / 2) * NODE_GAP;
      const x = xCenters[cell.col], y = yCenters[cell.row];
      return entry.side === 'top' ? { x: x + shift, y: y - nodeHeight / 2 } : entry.side === 'bottom' ? { x: x + shift, y: y + nodeHeight / 2 } : entry.side === 'left' ? { x: x - nodeWidth / 2, y: y + shift } : { x: x + nodeWidth / 2, y: y + shift };
    };
    const laneX = plan => vStarts[plan.vBucket] + vGaps[plan.vBucket] / 2 + (plan.vLane - ((vertical.get(plan.vBucket)?.length || 1) - 1) / 2) * LANE_GAP;
    const laneY = plan => hStarts[plan.hBucket] + hGaps[plan.hBucket] / 2 + (plan.hLane - ((horizontal.get(plan.hBucket)?.length || 1) - 1) / 2) * LANE_GAP;
    const routes = plans.map(plan => {
      const from = pointFor(plan.fromPort), to = pointFor(plan.toPort);
      const points = plan.type === 'horizontal' ? [from, { x: laneX(plan), y: from.y }, { x: laneX(plan), y: to.y }, to]
        : plan.type === 'vertical' ? [from, { x: from.x, y: laneY(plan) }, { x: to.x, y: laneY(plan) }, to]
          : [from, { x: laneX(plan), y: from.y }, { x: laneX(plan), y: laneY(plan) }, { x: to.x, y: laneY(plan) }, to];
      return { key: plan.key, from: plan.from, to: plan.to, conditions: plan.conditions, indices: plan.indices, transitions: plan.transitions,
        location: plan.location, path: roundedPath(points), points };
    });
    const nodes = states.map(state => {
      const cell = cells.get(state.name);
      return { state, x: xCenters[cell.col], y: yCenters[cell.row] };
    });
    return { width, height, nodeWidth, nodeHeight, nodes, routes, dense, columns, rows };
  }

  function layoutScore(layout) {
    let length = 0, crossings = 0;
    const horizontal = [], vertical = [];
    for (const route of layout.routes) {
      for (let i = 1; i < route.points.length; i++) {
        const a = route.points[i - 1], b = route.points[i];
        length += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
        if (a.x === b.x && a.y !== b.y) vertical.push({ route, x: a.x, low: Math.min(a.y, b.y), high: Math.max(a.y, b.y) });
        if (a.y === b.y && a.x !== b.x) horizontal.push({ route, y: a.y, low: Math.min(a.x, b.x), high: Math.max(a.x, b.x) });
      }
    }
    for (const v of vertical) for (const h of horizontal) {
      if (v.route !== h.route && v.x > h.low && v.x < h.high && h.y > v.low && h.y < v.high) crossings++;
    }
    return crossings * 520 + length + layout.height * .25;
  }

  function compute(states, transitions, viewportWidth) {
    const names = new Set(states.map(state => state.name)), bundles = new Map();
    transitions.forEach((transition, index) => {
      if (!names.has(transition.from) || !names.has(transition.to)) return;
      const key = keyFor(transition.from, transition.to);
      if (!bundles.has(key)) bundles.set(key, { key, from: transition.from, to: transition.to, location: transition.location, conditions: [], indices: [], transitions: [] });
      const edge = bundles.get(key); edge.conditions.push(transition.condition); edge.indices.push(index); edge.transitions.push(transition);
    });
    const edges = [...bundles.values()].filter(edge => edge.from !== edge.to);
    const loops = [...bundles.values()].filter(edge => edge.from === edge.to).map(edge => ({ ...edge, loop: true }));
    const degree = new Map(states.map(state => [state.name, 0]));
    for (const edge of edges) { degree.set(edge.from, degree.get(edge.from) + 1); degree.set(edge.to, degree.get(edge.to) + 1); }
    const maxDegree = Math.max(0, ...degree.values());
    const dense = states.length > 5 || maxDegree > 4 || edges.length > states.length * 1.6;
    const baseWidth = Math.max(154, Math.min(320, Math.max(0, ...states.map(state => state.name.length)) * 8.5 + (loops.length ? 58 : 36)));
    const order = flowOrder(states, edges), gap = dense ? 114 : 86;
    let columns = Math.max(1, Math.min(states.length || 1, 4, Math.floor((viewportWidth - 70 + gap) / (baseWidth + gap))));
    let result = arrange(order, edges, columns, baseWidth, dense, true);
    while (columns > 1 && result.width > viewportWidth + 24) result = arrange(order, edges, --columns, baseWidth, dense, true);
    // Keep dense machines responsive. For smaller graphs, choose the order that
    // shortens routes and removes crossings while keeping the reset at the front.
    if (columns > 1 && states.length <= 18 && edges.length <= 55) {
      let bestScore = layoutScore(result);
      for (const serpentine of [true, false]) {
        let candidateOrder = order.slice();
        let score = Infinity;
        const consider = nextOrder => {
          const layout = arrange(nextOrder, edges, columns, baseWidth, dense, serpentine);
          if (layout.width > viewportWidth + 24) return;
          const nextScore = layoutScore(layout);
          if (nextScore < score) { score = nextScore; candidateOrder = nextOrder; }
          if (nextScore < bestScore) { bestScore = nextScore; result = layout; }
        };
        consider(candidateOrder);
        for (let i = order[0]?.reset ? 2 : 1; i + 1 < order.length; i++) {
          if (candidateOrder[i].reset || candidateOrder[i + 1].reset) continue;
          const nextOrder = candidateOrder.slice();
          [nextOrder[i], nextOrder[i + 1]] = [nextOrder[i + 1], nextOrder[i]];
          consider(nextOrder);
        }
      }
    }
    const flowIndex = new Map(order.map((state, index) => [state.name, index]));
    for (const route of result.routes) route.backward = flowIndex.get(route.to) < flowIndex.get(route.from);
    result.routes.push(...loops);
    return result;
  }

  window.VhdlFsmLayout = { compute, keyFor };
})();
