import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_GRAPH_PATH = path.resolve(__dirname, '../data/london_graph.json');

export const PROJECTION = {
  lon0: -0.105,
  lat0: 51.515,
  cos51_5: Math.cos((51.5 * Math.PI) / 180),
  k: 10000,
};

export function projectLatLon(lat, lon) {
  return {
    x: Number(((lon - PROJECTION.lon0) * PROJECTION.cos51_5 * PROJECTION.k).toFixed(2)),
    y: Number(((PROJECTION.lat0 - lat) * PROJECTION.k).toFixed(2)),
  };
}

export function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Interpolate Thames latitude at a given longitude along the main west-to-east stem
 * (up to Canary Wharf / Limehouse longitude).
 */
export function getThamesLatAtLon(thamesPoints, lon) {
  // Use the monotonic west-to-east central stem points (before the Isle of Dogs south loop)
  const stem = [];
  for (let i = 0; i < thamesPoints.length; i++) {
    const pt = thamesPoints[i];
    if (stem.length === 0 || pt.lon >= stem[stem.length - 1].lon) {
      stem.push(pt);
    } else {
      break;
    }
  }
  if (lon <= stem[0].lon) return stem[0].lat;
  for (let i = 0; i < stem.length - 1; i++) {
    const a = stem[i];
    const b = stem[i + 1];
    if (lon >= a.lon && lon <= b.lon) {
      const t = (lon - a.lon) / (b.lon - a.lon || 1e-9);
      return a.lat + t * (b.lat - a.lat);
    }
  }
  return stem[stem.length - 1].lat;
}

export class CityGraph {
  constructor(presetData, geography) {
    this.preset = presetData.preset;
    this.nodes = presetData.nodes;
    this.edges = presetData.edges;
    this.districts = presetData.districts;
    this.geography = geography;

    this.nodeById = new Map();
    this.nodeIndexById = new Map();
    this.adj = new Map(); // nodeId -> [{ to, transport, id }]
    this.adjByTransport = {
      taxi: new Map(),
      bus: new Map(),
      underground: new Map(),
    };
    this.districtNodes = new Map();
    this.edgeById = new Map();

    this.nodes.forEach((n, idx) => {
      this.nodeById.set(n.id, n);
      this.nodeIndexById.set(n.id, idx);
      this.adj.set(n.id, []);
      this.adjByTransport.taxi.set(n.id, []);
      this.adjByTransport.bus.set(n.id, []);
      this.adjByTransport.underground.set(n.id, []);
      if (!this.districtNodes.has(n.district)) {
        this.districtNodes.set(n.district, []);
      }
      this.districtNodes.get(n.district).push(n.id);
    });

    this.edges.forEach((e) => {
      this.edgeById.set(e.id, e);
      this.adj.get(e.from).push({ to: e.to, transport: e.transport, id: e.id });
      this.adj.get(e.to).push({ to: e.from, transport: e.transport, id: e.id });
      this.adjByTransport[e.transport].get(e.from).push(e.to);
      this.adjByTransport[e.transport].get(e.to).push(e.from);
    });

    this.distMatrix = this._computeAllPairs();
  }

  _computeAllPairs() {
    const matrix = new Map();
    for (const n of this.nodes) {
      matrix.set(n.id, this.bfsDistances(n.id));
    }
    return matrix;
  }

  bfsDistances(startId, blockedEdges = null) {
    const dist = new Map();
    for (const n of this.nodes) dist.set(n.id, Infinity);
    dist.set(startId, 0);
    const queue = [startId];
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      const d = dist.get(curr);
      for (const edge of this.adj.get(curr) || []) {
        if (blockedEdges && blockedEdges.has(edge.id)) continue;
        if (dist.get(edge.to) === Infinity) {
          dist.set(edge.to, d + 1);
          queue.push(edge.to);
        }
      }
    }
    return dist;
  }

  distance(aId, bId) {
    return this.distMatrix.get(aId)?.get(bId) ?? Infinity;
  }

  neighbors(nodeId, transport = null) {
    if (transport) {
      return this.adjByTransport[transport]?.get(nodeId) || [];
    }
    return this.adj.get(nodeId) || [];
  }

  /** Unique adjacent station IDs regardless of transport type */
  uniqueNeighbors(nodeId) {
    const seen = new Set();
    for (const e of this.adj.get(nodeId) || []) {
      seen.add(e.to);
    }
    return Array.from(seen);
  }

  /** Number of unique stations reachable within 2 hops (including start) */
  twoHopReachCount(nodeId) {
    const dMap = this.distMatrix.get(nodeId);
    let count = 0;
    for (const d of dMap.values()) {
      if (d <= 2) count++;
    }
    return count;
  }

  /** Adjacent districts (sharing an edge or within 1 hop) */
  districtAdjacency() {
    const dAdj = new Map();
    for (const d of this.districts) dAdj.set(d, new Set());
    for (const e of this.edges) {
      const da = this.nodeById.get(e.from).district;
      const db = this.nodeById.get(e.to).district;
      if (da !== db) {
        dAdj.get(da).add(db);
        dAdj.get(db).add(da);
      }
    }
    return dAdj;
  }
}

export function validatePreset(presetData) {
  const errors = [];
  const { preset, nodes, edges } = presetData;
  const g = new CityGraph(presetData, null);

  if (preset === 'central44' && nodes.length !== 44) {
    errors.push(`central44 must have 44 nodes, got ${nodes.length}`);
  }
  if (preset === 'extended60' && nodes.length !== 60) {
    errors.push(`extended60 must have 60 nodes, got ${nodes.length}`);
  }

  // Check connectivity
  const startId = nodes[0].id;
  const dists = g.bfsDistances(startId);
  for (const n of nodes) {
    if (!Number.isFinite(dists.get(n.id))) {
      errors.push(`Node ${n.id} is disconnected from ${startId}`);
    }
  }

  // Check taxi degrees (2..5) & no isolated nodes
  let busNodes = 0;
  let totalMultiEdges = 0;
  let totalSimpleDegree = 0;

  for (const n of nodes) {
    const taxiDeg = g.neighbors(n.id, 'taxi').length;
    const busDeg = g.neighbors(n.id, 'bus').length;
    const ugDeg = g.neighbors(n.id, 'underground').length;
    const allDeg = g.neighbors(n.id).length;

    if (allDeg === 0) errors.push(`Node ${n.id} is isolated`);
    if (taxiDeg < 2 || taxiDeg > 5) {
      errors.push(`Node ${n.id} taxi degree ${taxiDeg} outside [2, 5]`);
    }
    if (busDeg > 0) busNodes++;
    if (busDeg > 3) {
      errors.push(`Node ${n.id} bus degree ${busDeg} exceeds 3`);
    }
    if (n.isUnderground) {
      if (ugDeg < 2 || ugDeg > 4) {
        errors.push(`UG node ${n.id} underground degree ${ugDeg} outside [2, 4]`);
      }
    } else if (ugDeg > 0) {
      errors.push(`Non-UG node ${n.id} has underground edges`);
    }

    totalMultiEdges += allDeg;
    totalSimpleDegree += g.uniqueNeighbors(n.id).length;
  }

  const busPct = busNodes / nodes.length;
  if (busPct < 0.6) {
    errors.push(`Bus coverage ${(busPct * 100).toFixed(1)}% < 60%`);
  }

  // Check UG subgraph connectivity
  const ugNodes = nodes.filter((n) => n.isUnderground);
  if (ugNodes.length > 0) {
    const ugVisited = new Set([ugNodes[0].id]);
    const q = [ugNodes[0].id];
    while (q.length > 0) {
      const cur = q.shift();
      for (const nxt of g.neighbors(cur, 'underground')) {
        if (!ugVisited.has(nxt)) {
          ugVisited.add(nxt);
          q.push(nxt);
        }
      }
    }
    if (ugVisited.size !== ugNodes.length) {
      errors.push(`UG subgraph disconnected: ${ugVisited.size}/${ugNodes.length} reachable`);
    }
  }

  // Hop diameter
  let maxDist = 0;
  for (const a of nodes) {
    for (const b of nodes) {
      const d = g.distance(a.id, b.id);
      if (d > maxDist) maxDist = d;
    }
  }
  if (maxDist < 4 || maxDist > 6) {
    errors.push(`Hop-diameter ${maxDist} outside [4, 6]`);
  }

  const meanSimpleDegree = totalSimpleDegree / nodes.length;
  const meanMultiDegree = totalMultiEdges / nodes.length;
  if (meanSimpleDegree < 4 || meanSimpleDegree > 6) {
    errors.push(`Mean simple degree ${meanSimpleDegree.toFixed(2)} outside [4, 6]`);
  }

  return {
    ok: errors.length === 0,
    errors,
    stats: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      ugCount: ugNodes.length,
      districtCount: presetData.districts.length,
      diameter: maxDist,
      meanSimpleDegree: Number(meanSimpleDegree.toFixed(2)),
      meanMultiDegree: Number(meanMultiDegree.toFixed(2)),
      busCoverage: Number((busPct * 100).toFixed(1)),
    },
  };
}

export function runSpatialAssertions(graphData) {
  const errors = [];
  const c44 = graphData.presets.central44.nodes;
  const e60 = graphData.presets.extended60.nodes;
  const thames = graphData.geography.thames;

  const byName = (arr, name) => arr.find((n) => n.name === name);

  // Central 44 northernmost & southernmost
  const cMaxLat = c44.reduce((a, b) => (b.lat > a.lat ? b : a));
  const cMinLat = c44.reduce((a, b) => (b.lat < a.lat ? b : a));
  if (cMaxLat.name !== 'Camden Town') {
    errors.push(`Central northernmost expected Camden Town, got ${cMaxLat.name}`);
  }
  if (cMinLat.name !== 'South Kensington') {
    errors.push(`Central southernmost expected South Kensington, got ${cMinLat.name}`);
  }

  // Easternmost
  const cMaxLon = c44.reduce((a, b) => (b.lon > a.lon ? b : a));
  if (cMaxLon.name !== 'North Greenwich') {
    errors.push(`Central easternmost expected North Greenwich, got ${cMaxLon.name}`);
  }
  const eNorthBankMaxLon = e60
    .filter((n) => !n.southOfThames)
    .reduce((a, b) => (b.lon > a.lon ? b : a));
  if (eNorthBankMaxLon.name !== 'Stratford') {
    errors.push(`Extended north-of-Thames easternmost expected Stratford, got ${eNorthBankMaxLon.name}`);
  }

  // Westernmost
  const cMinLon = c44.reduce((a, b) => (b.lon < a.lon ? b : a));
  const eMinLon = e60.reduce((a, b) => (b.lon < a.lon ? b : a));
  if (cMinLon.name !== 'High Street Kensington') {
    errors.push(`Central westernmost expected High Street Kensington, got ${cMinLon.name}`);
  }
  if (eMinLon.name !== 'Notting Hill Gate') {
    errors.push(`Extended westernmost expected Notting Hill Gate, got ${eMinLon.name}`);
  }

  // Relative positions
  const waterloo = byName(e60, 'Waterloo');
  const westminster = byName(e60, 'Westminster');
  if (!(waterloo.lon > westminster.lon)) {
    errors.push('Waterloo must be east of Westminster');
  }
  // Note: In real London geography, Westminster (51.5008) is slightly south of Waterloo (51.5036)
  // because the Thames curves northward past Westminster Bridge, while Waterloo lies south of the river curve.
  const kx = byName(e60, "King's Cross St Pancras");
  const holborn = byName(e60, 'Holborn');
  if (!(kx.lat > holborn.lat)) {
    errors.push("King's Cross St Pancras must be north of Holborn");
  }
  const londonBridge = byName(e60, 'London Bridge');
  const bank = byName(e60, 'Bank');
  if (!(londonBridge.lat < bank.lat)) {
    errors.push('London Bridge must be south of Bank');
  }

  // South Bank vs City of London relative to Thames polyline
  for (const n of e60) {
    const tLat = getThamesLatAtLon(thames, n.lon);
    if (n.district === 'South Bank' && !(n.lat < tLat)) {
      errors.push(`South Bank station ${n.name} (${n.lat}) is not south of Thames (${tLat.toFixed(4)})`);
    }
    if (n.district === 'City of London' && !(n.lat > tLat)) {
      errors.push(`City station ${n.name} (${n.lat}) is not north of Thames (${tLat.toFixed(4)})`);
    }
  }

  return { ok: errors.length === 0, errors };
}

let cachedData = null;
const cachedGraphs = new Map();

export function loadGraphData(filePath = DEFAULT_GRAPH_PATH) {
  if (!cachedData || filePath !== DEFAULT_GRAPH_PATH) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (filePath === DEFAULT_GRAPH_PATH) cachedData = parsed;
    return parsed;
  }
  return cachedData;
}

export function getCityGraph(preset = 'central44', filePath = DEFAULT_GRAPH_PATH) {
  const key = `${filePath}:${preset}`;
  if (cachedGraphs.has(key)) return cachedGraphs.get(key);
  const data = loadGraphData(filePath);
  const presetData = data.presets[preset];
  if (!presetData) throw new Error(`Unknown map preset: ${preset}`);
  const graph = new CityGraph(presetData, data.geography);
  cachedGraphs.set(key, graph);
  return graph;
}

export function validateAllGraphs(filePath = DEFAULT_GRAPH_PATH) {
  const data = loadGraphData(filePath);
  const results = {
    central44: validatePreset(data.presets.central44),
    extended60: validatePreset(data.presets.extended60),
    spatial: runSpatialAssertions(data),
  };
  results.ok = results.central44.ok && results.extended60.ok && results.spatial.ok;
  return results;
}
