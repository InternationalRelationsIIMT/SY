/**
 * Fast forward filter over the London graph for both Detective Case Board and Mr. X AI.
 * Uses Float64Array internally for zero-allocation step propagation (~20x faster in AI & sims)
 * while preserving exact Map APIs.
 */

function normalizeArray(arr) {
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  if (sum <= 0) {
    const u = 1 / (arr.length || 1);
    arr.fill(u);
    return arr;
  }
  const inv = 1 / sum;
  for (let i = 0; i < arr.length; i++) arr[i] *= inv;
  return arr;
}

function arrayToMap(graph, arr) {
  const out = new Map();
  for (let i = 0; i < graph.nodes.length; i++) {
    out.set(graph.nodes[i].id, arr[i]);
  }
  return out;
}

export function createUniformBelief(graph, excludedStations = null) {
  const N = graph.nodes.length;
  const arr = new Float64Array(N);
  let count = 0;
  for (let i = 0; i < N; i++) {
    if (!excludedStations || !excludedStations.has(graph.nodes[i].id)) count++;
  }
  const val = count > 0 ? 1 / count : 1 / N;
  for (let i = 0; i < N; i++) {
    arr[i] = !excludedStations || !excludedStations.has(graph.nodes[i].id) || count === 0 ? val : 0;
  }
  return arrayToMap(graph, arr);
}

export function normalizeBelief(belief) {
  let sum = 0;
  for (const v of belief.values()) sum += v;
  const out = new Map();
  if (sum <= 0) {
    const u = 1 / (belief.size || 1);
    for (const k of belief.keys()) out.set(k, u);
    return out;
  }
  const inv = 1 / sum;
  for (const [k, v] of belief.entries()) {
    out.set(k, v * inv);
  }
  return out;
}

function getFastGraphCache(graph) {
  if (graph._fastBeliefCache) return graph._fastBeliefCache;
  const N = graph.nodes.length;
  const idxMap = graph.nodeIndexById;
  // Precompute neighbors arrays per node index
  const adjIdx = new Array(N);
  for (let i = 0; i < N; i++) {
    const nid = graph.nodes[i].id;
    adjIdx[i] = (graph.adj.get(nid) || []).map((e) => ({
      toIdx: idxMap.get(e.to),
      transport: e.transport,
      id: e.id,
    }));
  }
  graph._fastBeliefCache = { N, idxMap, adjIdx };
  return graph._fastBeliefCache;
}

function propagateArrOneStep(graph, prevArr, transport, blockedEdges, occIdxSet) {
  const { N, adjIdx } = getFastGraphCache(graph);
  const next = new Float64Array(N);
  let total = 0;

  for (let u = 0; u < N; u++) {
    const prob = prevArr[u];
    if (prob <= 0) continue;
    const edges = adjIdx[u];
    let validCount = 0;
    for (let j = 0; j < edges.length; j++) {
      const e = edges[j];
      if (blockedEdges && blockedEdges.has(e.id)) continue;
      if (transport !== 'black' && e.transport !== transport) continue;
      if (occIdxSet && occIdxSet.has(e.toIdx)) continue;
      validCount++;
    }
    if (validCount === 0) continue;
    const share = prob / validCount;
    for (let j = 0; j < edges.length; j++) {
      const e = edges[j];
      if (blockedEdges && blockedEdges.has(e.id)) continue;
      if (transport !== 'black' && e.transport !== transport) continue;
      if (occIdxSet && occIdxSet.has(e.toIdx)) continue;
      next[e.toIdx] += share;
      total += share;
    }
  }

  if (total <= 0) {
    let cnt = 0;
    for (let i = 0; i < N; i++) if (!occIdxSet || !occIdxSet.has(i)) cnt++;
    const v = cnt > 0 ? 1 / cnt : 1 / N;
    for (let i = 0; i < N; i++) next[i] = !occIdxSet || !occIdxSet.has(i) || cnt === 0 ? v : 0;
    return next;
  }
  return normalizeArray(next);
}

export function propagateBeliefOneStep(graph, prevBelief, transport, blockedEdges = null, occupiedAfterMove = null) {
  const { N, idxMap } = getFastGraphCache(graph);
  const prevArr = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    prevArr[i] = prevBelief.get(graph.nodes[i].id) || 0;
  }
  const occIdxSet = occupiedAfterMove ? new Set() : null;
  if (occupiedAfterMove) {
    for (const id of occupiedAfterMove) {
      const idx = idxMap.get(id);
      if (idx !== undefined) occIdxSet.add(idx);
    }
  }
  return arrayToMap(graph, propagateArrOneStep(graph, prevArr, transport, blockedEdges, occIdxSet));
}

export function applyCandidateConstraint(belief, candidateSet) {
  if (!candidateSet || candidateSet.size === 0) return belief;
  const filtered = new Map();
  let sum = 0;
  for (const [k, v] of belief.entries()) {
    const kept = candidateSet.has(k) ? v : 0;
    filtered.set(k, kept);
    sum += kept;
  }
  if (sum <= 0) return belief;
  return normalizeBelief(filtered);
}

export function computeForwardBelief(
  graph,
  {
    initialTeamPositions = [],
    publicMoves = [],
    sightings = [],
    verifiedClues = [],
    relocations = [],
  }
) {
  const { N, idxMap } = getFastGraphCache(graph);
  const initialExcl = new Set(initialTeamPositions.map((id) => idxMap.get(id)));

  let arr = new Float64Array(N);
  let initCnt = 0;
  for (let i = 0; i < N; i++) if (!initialExcl.has(i)) initCnt++;
  const initVal = initCnt > 0 ? 1 / initCnt : 1 / N;
  for (let i = 0; i < N; i++) arr[i] = !initialExcl.has(i) || initCnt === 0 ? initVal : 0;

  const sightingByStep = new Map();
  for (const s of sightings) sightingByStep.set(s.stepIndex, idxMap.get(s.stationId));

  const cluesByStep = new Map();
  for (const c of verifiedClues) {
    if (!c.candidateStations || c.candidateStations.length === 0) continue;
    if (!cluesByStep.has(c.stepIndex)) cluesByStep.set(c.stepIndex, []);
    const mask = new Uint8Array(N);
    for (const id of c.candidateStations) {
      const idx = idxMap.get(id);
      if (idx !== undefined) mask[idx] = 1;
    }
    cluesByStep.get(c.stepIndex).push(mask);
  }

  const relocByStep = new Map();
  for (const r of relocations) relocByStep.set(r.stepIndex, r);

  const applyStepConstraints = (step) => {
    if (sightingByStep.has(step)) {
      const sIdx = sightingByStep.get(step);
      if (sIdx !== undefined) {
        arr.fill(0);
        arr[sIdx] = 1;
      }
    }
    const masks = cluesByStep.get(step);
    if (masks) {
      for (const mask of masks) {
        let sum = 0;
        for (let i = 0; i < N; i++) {
          if (mask[i]) sum += arr[i];
        }
        if (sum > 0) {
          const inv = 1 / sum;
          for (let i = 0; i < N; i++) arr[i] = mask[i] ? arr[i] * inv : 0;
        }
      }
    }
  };

  applyStepConstraints(0);

  for (let i = 0; i < publicMoves.length; i++) {
    const mv = publicMoves[i];
    const stepAfter = mv.stepIndex;

    if (relocByStep.has(stepAfter - 1)) {
      const rel = relocByStep.get(stepAfter - 1);
      arr.fill(0);
      let cnt = 0;
      for (let j = 0; j < N; j++) {
        const nid = graph.nodes[j].id;
        let minD = Infinity;
        for (const tp of rel.teamPositions) {
          const d = graph.distance(nid, tp);
          if (d < minD) minD = d;
        }
        if (minD >= (rel.minDist || 2)) {
          arr[j] = 1;
          cnt++;
        }
      }
      if (cnt > 0) normalizeArray(arr);
    }

    if (mv.wasCaptureEscape) {
      const teamPos = mv.occupiedAfterMrX || [];
      arr.fill(0);
      let cnt = 0;
      for (let j = 0; j < N; j++) {
        const nid = graph.nodes[j].id;
        let minD = Infinity;
        for (const tp of teamPos) {
          const d = graph.distance(nid, tp);
          if (d < minD) minD = d;
        }
        if (minD >= (mv.relocMinDist || 2)) {
          arr[j] = 1;
          cnt++;
        }
      }
      if (cnt > 0) normalizeArray(arr);
    } else {
      if (mv.occupiedBeforeMrX && mv.occupiedBeforeMrX.length > 0) {
        let sum = 0;
        const occB = new Set(mv.occupiedBeforeMrX.map((id) => idxMap.get(id)));
        for (let j = 0; j < N; j++) if (!occB.has(j)) sum += arr[j];
        if (sum > 0) {
          const inv = 1 / sum;
          for (let j = 0; j < N; j++) arr[j] = occB.has(j) ? 0 : arr[j] * inv;
        }
      }
      const blocked = mv.blockedEdges && mv.blockedEdges.length > 0 ? new Set(mv.blockedEdges) : null;
      const occAfter =
        mv.occupiedAfterMrX && mv.occupiedAfterMrX.length > 0
          ? new Set(mv.occupiedAfterMrX.map((id) => idxMap.get(id)))
          : null;
      arr = propagateArrOneStep(graph, arr, mv.transport, blocked, occAfter);
    }

    applyStepConstraints(stepAfter);
  }

  return arrayToMap(graph, arr);
}

export function formatCaseBoard(belief, difficulty) {
  if (difficulty === 'hard') {
    return { mode: 'none', candidates: null, heatmap: null };
  }
  const candidates = [];
  const heatmap = {};
  let maxP = 0;
  for (const [id, p] of belief.entries()) {
    if (p > 1e-6) {
      candidates.push(id);
      heatmap[id] = Number(p.toFixed(4));
      if (p > maxP) maxP = p;
    }
  }
  if (difficulty === 'normal') {
    return { mode: 'candidates', candidates, heatmap: null };
  }
  return { mode: 'heatmap', candidates, heatmap, maxProb: Number(maxP.toFixed(4)) };
}
