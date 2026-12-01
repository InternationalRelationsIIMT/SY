const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, parent = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  if (parent) parent.appendChild(node);
  return node;
}

// Monotone chain convex hull for district shaded regions
function convexHull(pts) {
  if (pts.length <= 2) return pts.slice();
  const sorted = pts.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function expandPolygon(pts, pad = 28) {
  if (pts.length === 0) return [];
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  if (pts.length === 1) {
    return [
      { x: cx - pad, y: cy - pad },
      { x: cx + pad, y: cy - pad },
      { x: cx + pad, y: cy + pad },
      { x: cx - pad, y: cy + pad },
    ];
  }
  if (pts.length === 2) {
    const dx = pts[1].x - pts[0].x;
    const dy = pts[1].y - pts[0].y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * pad;
    const ny = (dx / len) * pad;
    const ux = (dx / len) * pad;
    const uy = (dy / len) * pad;
    return [
      { x: pts[0].x - ux + nx, y: pts[0].y - uy + ny },
      { x: pts[1].x + ux + nx, y: pts[1].y + uy + ny },
      { x: pts[1].x + ux - nx, y: pts[1].y + uy - ny },
      { x: pts[0].x - ux - nx, y: pts[0].y - uy - ny },
    ];
  }
  return pts.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x + (dx / len) * pad, y: p.y + (dy / len) * pad };
  });
}

function smoothClosedPath(pts) {
  if (pts.length < 3) return '';
  let d = '';
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const mid1 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    const mid2 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    if (i === 0) d += `M ${mid1.x.toFixed(1)} ${mid1.y.toFixed(1)} `;
    d += `Q ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} ${mid2.x.toFixed(1)} ${mid2.y.toFixed(1)} `;
  }
  return d + 'Z';
}

function smoothOpenPath(pts) {
  if (pts.length < 2) return '';
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} `;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    d += `Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)} `;
  }
  const last = pts[pts.length - 1];
  d += `L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function drawShapePath(shape, r) {
  switch (shape) {
    case 'square':
      return `M ${-r} ${-r} L ${r} ${-r} L ${r} ${r} L ${-r} ${r} Z`;
    case 'triangle':
      return `M 0 ${-r * 1.15} L ${r * 1.05} ${r * 0.9} L ${-r * 1.05} ${r * 0.9} Z`;
    case 'diamond':
      return `M 0 ${-r * 1.2} L ${r * 1.05} 0 L 0 ${r * 1.2} L ${-r * 1.05} 0 Z`;
    case 'pentagon':
    case 'hexagon':
    case 'octagon': {
      const sides = shape === 'pentagon' ? 5 : shape === 'hexagon' ? 6 : 8;
      let d = '';
      for (let i = 0; i < sides; i++) {
        const ang = (i * 2 * Math.PI) / sides - Math.PI / 2;
        const px = Math.cos(ang) * r * 1.08;
        const py = Math.sin(ang) * r * 1.08;
        d += `${i === 0 ? 'M' : 'L'} ${px.toFixed(1)} ${py.toFixed(1)} `;
      }
      return d + 'Z';
    }
    case 'star': {
      let d = '';
      for (let i = 0; i < 10; i++) {
        const ang = (i * Math.PI) / 5 - Math.PI / 2;
        const rad = i % 2 === 0 ? r * 1.2 : r * 0.55;
        const px = Math.cos(ang) * rad;
        const py = Math.sin(ang) * rad;
        d += `${i === 0 ? 'M' : 'L'} ${px.toFixed(1)} ${py.toFixed(1)} `;
      }
      return d + 'Z';
    }
    case 'cross': {
      const t = r * 0.42;
      return `M ${-t} ${-r} L ${t} ${-r} L ${t} ${-t} L ${r} ${-t} L ${r} ${t} L ${t} ${t} L ${t} ${r} L ${-t} ${r} L ${-t} ${t} L ${-r} ${t} L ${-r} ${-t} L ${-t} ${-t} Z`;
    }
    case 'chevron':
      return `M 0 ${-r * 1.1} L ${r * 1.05} ${r * 0.35} L ${r * 0.5} ${r * 0.95} L 0 ${r * 0.2} L ${-r * 0.5} ${r * 0.95} L ${-r * 1.05} ${r * 0.35} Z`;
    case 'shield':
      return `M ${-r * 0.95} ${-r} L ${r * 0.95} ${-r} L ${r * 0.95} ${r * 0.1} Q 0 ${r * 1.3} ${-r * 0.95} ${r * 0.1} Z`;
    default:
      return null;
  }
}

export class LondonMap {
  constructor(container, { onStationSelect = null, onStationHover = null, onTogglePin = null } = {}) {
    this.container = container;
    this.onStationSelect = onStationSelect;
    this.onStationHover = onStationHover;
    this.onTogglePin = onTogglePin;

    this.graph = null;
    this.filterTransport = 'all';
    this.selectedStationId = null;
    this.fannedClusterStationId = null;

    this.svg = el('svg', {
      width: '100%',
      height: '100%',
      'aria-label': 'Interactive operational map of London',
      role: 'img',
    });
    this.svg.style.display = 'block';
    this.svg.style.touchAction = 'none';
    this.container.appendChild(this.svg);

    this.viewBox = { x: -620, y: -380, w: 1320, h: 780 };
    this.baseViewBox = { ...this.viewBox };
    this._applyViewBox();

    // Layers
    this.layerDistricts = el('g', { class: 'layer-districts' }, this.svg);
    this.layerGeography = el('g', { class: 'layer-geography' }, this.svg);
    this.layerEdges = el('g', { class: 'layer-edges' }, this.svg);
    this.layerCaseBoard = el('g', { class: 'layer-caseboard' }, this.svg);
    this.layerTrails = el('g', { class: 'layer-trails' }, this.svg);
    this.layerStations = el('g', { class: 'layer-stations' }, this.svg);
    this.layerSightings = el('g', { class: 'layer-sightings' }, this.svg);
    this.layerReplay = el('g', { class: 'layer-replay' }, this.svg);
    this.layerTeams = el('g', { class: 'layer-teams' }, this.svg);

    this._setupPanZoom();
  }

  _applyViewBox() {
    const { x, y, w, h } = this.viewBox;
    this.svg.setAttribute('viewBox', `${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}`);
  }

  _setupPanZoom() {
    let dragging = false;
    let startPt = null;
    let startVB = null;

    this.svg.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-station-id]') || e.target.closest('[data-cluster-id]')) return;
      dragging = true;
      startPt = { x: e.clientX, y: e.clientY };
      startVB = { ...this.viewBox };
      this.svg.setPointerCapture(e.pointerId);
    });

    this.svg.addEventListener('pointermove', (e) => {
      if (!dragging || !startPt) return;
      const rect = this.svg.getBoundingClientRect();
      const scaleX = startVB.w / (rect.width || 1);
      const scaleY = startVB.h / (rect.height || 1);
      this.viewBox.x = startVB.x - (e.clientX - startPt.x) * scaleX;
      this.viewBox.y = startVB.y - (e.clientY - startPt.y) * scaleY;
      this._applyViewBox();
    });

    const endDrag = (e) => {
      if (dragging) {
        dragging = false;
        try {
          this.svg.releasePointerCapture(e.pointerId);
        } catch {}
      }
    };
    this.svg.addEventListener('pointerup', endDrag);
    this.svg.addEventListener('pointercancel', endDrag);

    this.svg.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY > 0 ? 1.12 : 0.89;
        this.zoomBy(factor, e.clientX, e.clientY);
      },
      { passive: false }
    );
  }

  zoomBy(factor, clientX = null, clientY = null) {
    const newW = Math.max(380, Math.min(2200, this.viewBox.w * factor));
    const ratio = newW / this.viewBox.w;
    const newH = this.viewBox.h * ratio;

    let rx = 0.5;
    let ry = 0.5;
    if (clientX !== null && clientY !== null) {
      const rect = this.svg.getBoundingClientRect();
      rx = (clientX - rect.left) / (rect.width || 1);
      ry = (clientY - rect.top) / (rect.height || 1);
    }
    this.viewBox.x += (this.viewBox.w - newW) * rx;
    this.viewBox.y += (this.viewBox.h - newH) * ry;
    this.viewBox.w = newW;
    this.viewBox.h = newH;
    this._applyViewBox();
  }

  resetZoom() {
    this.viewBox = { ...this.baseViewBox };
    this._applyViewBox();
  }

  setTransportFilter(filter) {
    this.filterTransport = filter;
    this._renderEdges();
  }

  setGraph(graphData) {
    this.graph = graphData;
    this.nodeById = new Map(graphData.nodes.map((n) => [n.id, n]));

    // Fit baseViewBox tightly around graph nodes
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of graphData.nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const pad = 95;
    this.baseViewBox = {
      x: minX - pad,
      y: minY - pad,
      w: maxX - minX + pad * 2,
      h: maxY - minY + pad * 2,
    };
    this.viewBox = { ...this.baseViewBox };
    this._applyViewBox();

    this._renderStaticBase();
    this._renderEdges();
  }

  _renderStaticBase() {
    if (!this.graph) return;
    this.layerDistricts.innerHTML = '';
    this.layerGeography.innerHTML = '';

    // 1. Districts (convex hull + padding)
    const byDistrict = new Map();
    for (const n of this.graph.nodes) {
      if (!byDistrict.has(n.district)) byDistrict.set(n.district, []);
      byDistrict.get(n.district).push({ x: n.x, y: n.y });
    }

    for (const [district, pts] of byDistrict.entries()) {
      const hull = expandPolygon(convexHull(pts), 34);
      const dPath = smoothClosedPath(hull);
      const grp = el('g', { 'data-district': district }, this.layerDistricts);
      el(
        'path',
        {
          d: dPath,
          fill: 'rgba(30, 42, 58, 0.28)',
          stroke: 'rgba(143, 161, 181, 0.14)',
          'stroke-width': 1,
        },
        grp
      );
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      const lbl = el(
        'text',
        {
          x: cx.toFixed(1),
          y: (cy - 14).toFixed(1),
          fill: 'rgba(143, 161, 181, 0.45)',
          'font-size': '10',
          'font-weight': '600',
          'letter-spacing': '0.12em',
          'text-anchor': 'middle',
          style: 'font-variant: small-caps; pointer-events: none;',
        },
        grp
      );
      lbl.textContent = district.toLowerCase();
    }

    // 2. Parks (Hyde Park & Regent's Park)
    const parks = this.graph.geography?.parks;
    if (parks?.hydePark) {
      el(
        'path',
        {
          d: smoothClosedPath(parks.hydePark),
          fill: 'rgba(16, 85, 62, 0.22)',
          stroke: 'rgba(16, 185, 129, 0.2)',
          'stroke-width': 1,
        },
        this.layerGeography
      );
      const hx = parks.hydePark.reduce((s, p) => s + p.x, 0) / parks.hydePark.length;
      const hy = parks.hydePark.reduce((s, p) => s + p.y, 0) / parks.hydePark.length;
      const t = el(
        'text',
        {
          x: hx.toFixed(1),
          y: hy.toFixed(1),
          fill: 'rgba(110, 200, 160, 0.45)',
          'font-size': '9',
          'text-anchor': 'middle',
          style: 'pointer-events: none;',
        },
        this.layerGeography
      );
      t.textContent = 'Hyde Park';
    }
    if (parks?.regentsPark) {
      el(
        'path',
        {
          d: smoothClosedPath(parks.regentsPark),
          fill: 'rgba(16, 85, 62, 0.22)',
          stroke: 'rgba(16, 185, 129, 0.2)',
          'stroke-width': 1,
        },
        this.layerGeography
      );
      const rx = parks.regentsPark.reduce((s, p) => s + p.x, 0) / parks.regentsPark.length;
      const ry = parks.regentsPark.reduce((s, p) => s + p.y, 0) / parks.regentsPark.length;
      const t = el(
        'text',
        {
          x: rx.toFixed(1),
          y: ry.toFixed(1),
          fill: 'rgba(110, 200, 160, 0.45)',
          'font-size': '9',
          'text-anchor': 'middle',
          style: 'pointer-events: none;',
        },
        this.layerGeography
      );
      t.textContent = "Regent's Park";
    }

    // 3. River Thames
    const thames = this.graph.geography?.thames;
    if (thames && thames.length > 2) {
      const thamesPath = smoothOpenPath(thames);
      el(
        'path',
        {
          d: thamesPath,
          fill: 'none',
          stroke: 'rgba(30, 82, 138, 0.45)',
          'stroke-width': 22,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
        this.layerGeography
      );
      el(
        'path',
        {
          d: thamesPath,
          fill: 'none',
          stroke: 'rgba(77, 163, 255, 0.22)',
          'stroke-width': 8,
          'stroke-linecap': 'round',
        },
        this.layerGeography
      );
      const mid = thames[Math.floor(thames.length * 0.42)];
      const lbl = el(
        'text',
        {
          x: mid.x.toFixed(1),
          y: (mid.y + 3).toFixed(1),
          fill: 'rgba(143, 195, 255, 0.55)',
          'font-size': '9',
          'letter-spacing': '0.24em',
          'text-anchor': 'middle',
          style: 'pointer-events: none;',
        },
        this.layerGeography
      );
      lbl.textContent = 'RIVER THAMES';
    }
  }

  _renderEdges(disruption = null) {
    if (!this.graph) return;
    this.layerEdges.innerHTML = '';
    const closedEdgeId = disruption?.kind === 'closed_link' ? disruption.edgeId : null;

    const order = { taxi: 1, bus: 2, underground: 3 };
    const sorted = this.graph.edges.slice().sort((a, b) => order[a.transport] - order[b.transport]);

    for (const edge of sorted) {
      if (this.filterTransport !== 'all' && edge.transport !== this.filterTransport) continue;
      const a = this.nodeById.get(edge.from);
      const b = this.nodeById.get(edge.to);
      if (!a || !b) continue;

      const isClosed = closedEdgeId === edge.id;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      // Offset parallel multi-edges slightly so Taxi/Bus/UG between the same pair stay readable
      const offset = edge.transport === 'taxi' ? -2.2 : edge.transport === 'bus' ? 2.2 : 0;
      const ox = (-dy / len) * offset;
      const oy = (dx / len) * offset;

      const x1 = (a.x + ox).toFixed(1);
      const y1 = (a.y + oy).toFixed(1);
      const x2 = (b.x + ox).toFixed(1);
      const y2 = (b.y + oy).toFixed(1);

      if (edge.transport === 'underground') {
        el(
          'line',
          {
            x1,
            y1,
            x2,
            y2,
            stroke: isClosed ? '#D64550' : '#4DA3FF',
            'stroke-width': 4.4,
            'stroke-opacity': isClosed ? 0.85 : 0.72,
            'stroke-linecap': 'round',
            'stroke-dasharray': isClosed ? '5 4' : null,
          },
          this.layerEdges
        );
        el(
          'line',
          {
            x1,
            y1,
            x2,
            y2,
            stroke: '#0A1428',
            'stroke-width': 1.5,
            'stroke-linecap': 'round',
          },
          this.layerEdges
        );
      } else if (edge.transport === 'bus') {
        el(
          'line',
          {
            x1,
            y1,
            x2,
            y2,
            stroke: isClosed ? '#D64550' : '#E05252',
            'stroke-width': 2.0,
            'stroke-opacity': 0.72,
            'stroke-dasharray': '6 4',
            'stroke-linecap': 'round',
          },
          this.layerEdges
        );
      } else {
        el(
          'line',
          {
            x1,
            y1,
            x2,
            y2,
            stroke: isClosed ? '#D64550' : '#EAB308',
            'stroke-width': 1.35,
            'stroke-opacity': 0.56,
            'stroke-dasharray': isClosed ? '3 3' : null,
          },
          this.layerEdges
        );
      }
    }
  }

  renderState(state, { myTeam = null, legalMoves = [], selectedMove = null, replayStep = null } = {}) {
    if (!this.graph) return;
    this._renderEdges(state.currentDisruption);

    // Highlight districts from active popup / recent clue
    const highlightedDistricts = new Set(state.currentPopup?.mapHighlight || []);
    for (const g of this.layerDistricts.querySelectorAll('[data-district]')) {
      const d = g.getAttribute('data-district');
      const pathEl = g.querySelector('path');
      if (highlightedDistricts.has(d)) {
        pathEl.setAttribute('fill', 'rgba(242, 169, 59, 0.14)');
        pathEl.setAttribute('stroke', 'rgba(242, 169, 59, 0.55)');
        pathEl.setAttribute('stroke-width', '1.6');
      } else {
        pathEl.setAttribute('fill', 'rgba(30, 42, 58, 0.28)');
        pathEl.setAttribute('stroke', 'rgba(143, 161, 181, 0.14)');
        pathEl.setAttribute('stroke-width', '1');
      }
    }

    // Case Board overlay
    this.layerCaseBoard.innerHTML = '';
    const cb = myTeam?.caseBoard;
    if (cb && cb.mode === 'heatmap' && cb.heatmap) {
      const maxP = cb.maxProb || 0.1;
      for (const [sid, prob] of Object.entries(cb.heatmap)) {
        const node = this.nodeById.get(sid);
        if (!node) continue;
        const norm = Math.min(1, prob / maxP);
        el(
          'circle',
          {
            cx: node.x,
            cy: node.y,
            r: (14 + norm * 14).toFixed(1),
            fill: `rgba(242, 169, 59, ${(0.14 + norm * 0.34).toFixed(2)})`,
            stroke: 'rgba(242, 169, 59, 0.7)',
            'stroke-width': 1.2,
          },
          this.layerCaseBoard
        );
      }
    } else if (cb && cb.mode === 'candidates' && Array.isArray(cb.candidates)) {
      for (const sid of cb.candidates) {
        const node = this.nodeById.get(sid);
        if (!node) continue;
        el(
          'circle',
          {
            cx: node.x,
            cy: node.y,
            r: 14,
            fill: 'rgba(242, 169, 59, 0.08)',
            stroke: 'rgba(242, 169, 59, 0.75)',
            'stroke-width': 1.6,
            'stroke-dasharray': '3 2',
          },
          this.layerCaseBoard
        );
      }
    }

    // Legal move map
    const legalByStation = new Map();
    for (const mv of legalMoves) {
      if (mv.type === 'MOVE') {
        if (!legalByStation.has(mv.to)) legalByStation.set(mv.to, []);
        legalByStation.get(mv.to).push(mv);
      }
    }
    const pinsSet = new Set(myTeam?.pins || []);
    const notesObj = myTeam?.notes || {};

    // Render stations
    this.layerStations.innerHTML = '';
    for (const n of this.graph.nodes) {
      const isLegal = legalByStation.has(n.id);
      const isSelected = selectedMove?.to === n.id || this.selectedStationId === n.id;
      const isPinned = pinsSet.has(n.id);
      const hasNote = Boolean(notesObj[n.id]);

      const grp = el(
        'g',
        {
          transform: `translate(${n.x}, ${n.y})`,
          'data-station-id': n.id,
          style: 'cursor: pointer;',
        },
        this.layerStations
      );

      if (isLegal) {
        el(
          'circle',
          {
            r: 15,
            fill: 'rgba(77, 163, 255, 0.14)',
            stroke: '#4DA3FF',
            'stroke-width': isSelected ? 2.6 : 1.5,
          },
          grp
        );
      }

      if (n.isUnderground) {
        el(
          'circle',
          {
            r: 7.5,
            fill: '#0A1428',
            stroke: '#4DA3FF',
            'stroke-width': 2.2,
          },
          grp
        );
        el('circle', { r: 2.8, fill: '#F3EFE6' }, grp);
      } else {
        el(
          'circle',
          {
            r: 5.5,
            fill: '#12161C',
            stroke: '#F3EFE6',
            'stroke-width': 1.6,
          },
          grp
        );
      }

      if (isPinned || hasNote) {
        el(
          'polygon',
          {
            points: '7,-12 13,-12 10,-5',
            fill: '#F2A93B',
            stroke: '#0A1428',
            'stroke-width': 0.8,
          },
          grp
        );
      }

      const label = el(
        'text',
        {
          x: 0,
          y: 16,
          fill: isLegal ? '#F3EFE6' : 'rgba(243, 239, 230, 0.78)',
          'font-size': n.isUnderground ? '9.5' : '8.5',
          'font-weight': n.isUnderground ? '600' : '400',
          'text-anchor': 'middle',
          style: 'pointer-events: none; paint-order: stroke; stroke: #0A1428; stroke-width: 3px;',
        },
        grp
      );
      label.textContent = n.name;

      grp.addEventListener('click', (e) => {
        e.stopPropagation();
        this.selectedStationId = n.id;
        if (this.onStationSelect) this.onStationSelect(n, legalByStation.get(n.id) || []);
      });
      grp.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (this.onTogglePin) this.onTogglePin(n.id);
      });
      grp.addEventListener('mouseenter', (e) => {
        if (this.onStationHover) this.onStationHover(n, e, legalByStation.get(n.id) || []);
      });
      grp.addEventListener('mouseleave', () => {
        if (this.onStationHover) this.onStationHover(null);
      });
    }

    // Sightings ("Last Known Position" — always stale by 1 move)
    this.layerSightings.innerHTML = '';
    if (state.sightings && state.sightings.length > 0) {
      const latest = state.sightings[state.sightings.length - 1];
      const sn = this.nodeById.get(latest.stationId);
      if (sn) {
        const g = el('g', { transform: `translate(${sn.x}, ${sn.y})` }, this.layerSightings);
        el(
          'circle',
          {
            r: 19,
            fill: 'none',
            stroke: '#F2A93B',
            'stroke-width': 2,
            'stroke-dasharray': '4 3',
          },
          g
        );
        const tag = el(
          'text',
          {
            x: 0,
            y: -22,
            fill: '#F2A93B',
            'font-size': '9.5',
            'font-weight': '700',
            'text-anchor': 'middle',
            style: 'paint-order: stroke; stroke: #0A1428; stroke-width: 3px;',
          },
          g
        );
        tag.textContent = `LAST SEEN (R${latest.round})`;
      }
    }

    // Team trails & markers (clustered when 2+ teams share a station)
    this.layerTrails.innerHTML = '';
    this.layerTeams.innerHTML = '';
    const teamsAtStation = new Map();

    for (const t of state.teams || []) {
      if (!t.stationId) continue;
      if (t.trail && t.trail.length > 1) {
        const pts = t.trail.map((id) => this.nodeById.get(id)).filter(Boolean);
        if (pts.length > 1) {
          el(
            'path',
            {
              d: smoothOpenPath(pts),
              fill: 'none',
              stroke: t.color,
              'stroke-width': 2,
              'stroke-opacity': 0.35,
              'stroke-dasharray': '3 3',
            },
            this.layerTrails
          );
        }
      }
      if (!teamsAtStation.has(t.stationId)) teamsAtStation.set(t.stationId, []);
      teamsAtStation.get(t.stationId).push(t);
    }

    for (const [stationId, tList] of teamsAtStation.entries()) {
      const n = this.nodeById.get(stationId);
      if (!n) continue;
      if (tList.length === 1) {
        this._drawTeamToken(tList[0], n.x, n.y - 10, myTeam?.id === tList[0].id);
      } else if (this.fannedClusterStationId === stationId) {
        // Fan out into ring with names
        const rad = 26;
        tList.forEach((t, idx) => {
          const ang = (idx * 2 * Math.PI) / tList.length - Math.PI / 2;
          const tx = n.x + Math.cos(ang) * rad;
          const ty = n.y + Math.sin(ang) * rad;
          el(
            'line',
            { x1: n.x, y1: n.y, x2: tx, y2: ty, stroke: 'rgba(243,239,230,0.45)', 'stroke-width': 1 },
            this.layerTeams
          );
          this._drawTeamToken(t, tx, ty, myTeam?.id === t.id, t.name);
        });
      } else {
        // Clustered badge
        const cg = el(
          'g',
          {
            transform: `translate(${n.x}, ${n.y - 14})`,
            'data-cluster-id': stationId,
            style: 'cursor: pointer;',
          },
          this.layerTeams
        );
        el(
          'circle',
          { r: 12, fill: '#1E2A3A', stroke: '#F3EFE6', 'stroke-width': 2 },
          cg
        );
        const cnt = el(
          'text',
          {
            x: 0,
            y: 4,
            fill: '#F3EFE6',
            'font-size': '11',
            'font-weight': '700',
            'text-anchor': 'middle',
          },
          cg
        );
        cnt.textContent = String(tList.length);
        cg.addEventListener('click', (e) => {
          e.stopPropagation();
          this.fannedClusterStationId = this.fannedClusterStationId === stationId ? null : stationId;
          this.renderState(state, { myTeam, legalMoves, selectedMove, replayStep });
        });
      }
    }

    // Host private Mr. X overlay (ONLY present if host explicitly toggled reveal!)
    if (state.mrxPrivate?.stationId) {
      const mn = this.nodeById.get(state.mrxPrivate.stationId);
      if (mn) {
        const mg = el('g', { transform: `translate(${mn.x}, ${mn.y})` }, this.layerTeams);
        el(
          'circle',
          { r: 16, fill: 'rgba(214, 69, 80, 0.25)', stroke: '#D64550', 'stroke-width': 2.5 },
          mg
        );
        const mt = el(
          'text',
          { x: 0, y: 4, fill: '#fff', 'font-size': '10', 'font-weight': '700', 'text-anchor': 'middle' },
          mg
        );
        mt.textContent = 'X';
      }
    }

    // Post-game Replay path (ONLY when GAME_OVER and replay is provided)
    this.layerReplay.innerHTML = '';
    if (state.phase === 'GAME_OVER' && state.replay?.available && Array.isArray(state.replay.mrxPathHistory)) {
      const pathIds =
        replayStep !== null
          ? state.replay.mrxPathHistory.slice(0, replayStep + 1)
          : state.replay.mrxPathHistory;
      const pts = pathIds.map((id) => this.nodeById.get(id)).filter(Boolean);
      if (pts.length > 1) {
        el(
          'path',
          {
            d: smoothOpenPath(pts),
            fill: 'none',
            stroke: '#D64550',
            'stroke-width': 3.2,
            'stroke-linecap': 'round',
          },
          this.layerReplay
        );
      }
      pts.forEach((pt, idx) => {
        const g = el('g', { transform: `translate(${pt.x}, ${pt.y})` }, this.layerReplay);
        el(
          'circle',
          {
            r: idx === pts.length - 1 ? 11 : 7,
            fill: '#D64550',
            stroke: '#F3EFE6',
            'stroke-width': 1.5,
          },
          g
        );
        const tx = el(
          'text',
          { x: 0, y: 3.5, fill: '#fff', 'font-size': '8.5', 'font-weight': '700', 'text-anchor': 'middle' },
          g
        );
        tx.textContent = idx === 0 ? 'S' : String(idx);
      });
    }
  }

  _drawTeamToken(team, x, y, isOwn = false, showName = null) {
    const g = el('g', { transform: `translate(${x}, ${y})` }, this.layerTeams);
    if (isOwn) {
      el(
        'circle',
        { r: 15, fill: 'none', stroke: '#F3EFE6', 'stroke-width': 1.5, 'stroke-dasharray': '3 2' },
        g
      );
    }
    const r = 10.5;
    const p = drawShapePath(team.shape, r);
    if (p) {
      el(
        'path',
        { d: p, fill: team.color, stroke: '#0A1428', 'stroke-width': 1.8 },
        g
      );
    } else {
      el(
        'circle',
        { r, fill: team.color, stroke: '#0A1428', 'stroke-width': 1.8 },
        g
      );
    }
    const txt = el(
      'text',
      {
        x: 0,
        y: 3.5,
        fill: '#0A1428',
        'font-size': '9.5',
        'font-weight': '800',
        'text-anchor': 'middle',
        style: 'pointer-events: none;',
      },
      g
    );
    txt.textContent = String(team.number);

    if (showName) {
      const nl = el(
        'text',
        {
          x: 0,
          y: -14,
          fill: '#F3EFE6',
          'font-size': '8.5',
          'font-weight': '600',
          'text-anchor': 'middle',
          style: 'paint-order: stroke; stroke: #0A1428; stroke-width: 3px;',
        },
        g
      );
      nl.textContent = showName;
    }
  }
}
