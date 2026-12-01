import { computeForwardBelief, propagateBeliefOneStep, normalizeBelief } from './belief.js';

/**
 * Select team start stations via maximin hop distance, ensuring every team's
 * two-hop reach is within 15% of the group median.
 */
export function selectTeamStartPositions(graph, teamCount, rng) {
  const reaches = graph.nodes.map((n) => ({
    id: n.id,
    reach: graph.twoHopReachCount(n.id),
  }));
  reaches.sort((a, b) => a.reach - b.reach);
  const medianReach = reaches[Math.floor(reaches.length / 2)].reach;
  const minR = medianReach * 0.85;
  const maxR = medianReach * 1.15;

  let pool = reaches.filter((r) => r.reach >= minR && r.reach <= maxR).map((r) => r.id);
  if (pool.length < teamCount) {
    // Expand band around the densest 15% window that fits teamCount
    let bestWindow = pool;
    for (const anchor of reaches) {
      const lo = anchor.reach * 0.85;
      const hi = anchor.reach * 1.15;
      const w = reaches.filter((r) => r.reach >= lo && r.reach <= hi).map((r) => r.id);
      if (w.length > bestWindow.length) bestWindow = w;
    }
    pool = bestWindow.length >= teamCount ? bestWindow : graph.nodes.map((n) => n.id);
  }

  const chosen = [];
  const first = rng.pick(pool);
  chosen.push(first);

  while (chosen.length < teamCount) {
    let bestDist = -1;
    let bestCands = [];
    for (const cid of pool) {
      if (chosen.includes(cid)) continue;
      let minD = Infinity;
      for (const s of chosen) {
        const d = graph.distance(cid, s);
        if (d < minD) minD = d;
      }
      if (minD > bestDist) {
        bestDist = minD;
        bestCands = [cid];
      } else if (minD === bestDist) {
        bestCands.push(cid);
      }
    }
    if (bestCands.length === 0) break;
    chosen.push(rng.pick(bestCands));
  }

  return rng.shuffle(chosen);
}

/**
 * Choose Mr. X hidden start station at largest feasible min distance (target 4, min 3)
 * with at least 6 candidate stations; lowers distance automatically if needed.
 */
export function chooseMrXStart(graph, teamStarts, rng, constants) {
  const target = constants?.d_start?.target ?? 4;
  const minCandidates = constants?.d_start?.minCandidates ?? 6;
  const occupied = new Set(teamStarts);

  for (let dReq = target; dReq >= 1; dReq--) {
    const cands = [];
    for (const n of graph.nodes) {
      let minD = Infinity;
      let maxD = 0;
      for (const ts of teamStarts) {
        const d = graph.distance(n.id, ts);
        if (d < minD) minD = d;
        if (d > maxD) maxD = d;
      }
      if (minD >= dReq) {
        const nbs = graph.uniqueNeighbors(n.id).filter((u) => !occupied.has(u));
        const safeNbs = nbs.filter((u) => teamStarts.every((ts) => graph.distance(u, ts) >= 2)).length;
        const safe3Nbs = nbs.filter((u) => teamStarts.every((ts) => graph.distance(u, ts) >= 3)).length;
        let teamsAt2 = 0;
        for (let ti = 0; ti < teamStarts.length; ti++) {
          if (graph.distance(n.id, teamStarts[ti]) <= 2) teamsAt2++;
        }
        const isSmall = teamStarts.length <= 2;
        const ugBonus = teamStarts.length >= 10 && n.isUnderground ? 2.2 : 0;
        const score = isSmall
          ? -maxD * 2.0 + nbs.length * 0.25 + safeNbs * 0.35
          : minD * 3.5 +
            safe3Nbs * (teamStarts.length >= 8 ? 3.2 : 0.8) +
            safeNbs * 2.5 +
            nbs.length * 0.7 -
            (teamStarts.length >= 8 ? teamsAt2 * 1.6 : 0) +
            ugBonus;
        cands.push({
          id: n.id,
          minD,
          deg: nbs.length,
          safeNbs,
          score,
        });
      }
    }
    if (cands.length >= minCandidates || (dReq <= 2 && cands.length > 0) || dReq === 1) {
      const exact = cands.filter((c) => c.minD === dReq);
      const chosenPool = exact.length >= Math.min(4, minCandidates) ? exact : cands;
      chosenPool.sort((a, b) => b.score - a.score);
      const frac = teamStarts.length >= 10 ? 0.25 : 0.5;
      const topPool = chosenPool.slice(0, Math.min(chosenPool.length, Math.max(4, Math.ceil(chosenPool.length * frac))));
      return rng.pick(topPool).id;
    }
  }
  return graph.nodes[0].id;
}

/**
 * Choose Mr. X escape relocation after capture 1 or 2.
 * Target d_reloc.target hops (minimum 2) from every team with >= 6 candidates; never within 1 hop if avoidable.
 */
export function chooseMrXRelocation(graph, teamPositions, rng, constants, recentStations = []) {
  const target = constants?.d_reloc?.target ?? 3;
  const minCandidates = constants?.d_reloc?.minCandidates ?? 6;
  const occupied = new Set(teamPositions);
  const recentSet = new Set(recentStations.slice(-3));

  for (let dReq = target; dReq >= 1; dReq--) {
    const cands = [];
    for (const n of graph.nodes) {
      if (occupied.has(n.id)) continue;
      let minD = Infinity;
      let maxD = 0;
      for (const tp of teamPositions) {
        const d = graph.distance(n.id, tp);
        if (d < minD) minD = d;
        if (d > maxD) maxD = d;
      }
      if (minD >= dReq) {
        const onwardNbs = graph.uniqueNeighbors(n.id).filter((nb) => !occupied.has(nb));
        const mob = onwardNbs.length;
        const safeMob = onwardNbs.filter((nb) => teamPositions.every((tp) => graph.distance(nb, tp) >= 2)).length;
        const penalty = recentSet.has(n.id) ? -2 : 0;
        const isSmall = teamPositions.length <= 2;
        const distFit = -Math.abs(minD - dReq) * 3 - (isSmall ? maxD * 2.0 : 0);
        const ugBonus = teamPositions.length >= 10 && n.isUnderground ? 1.5 : 0;
        const mobScore = isSmall ? mob * 0.25 : mob * 0.65 + safeMob * 1.6 + ugBonus;
        cands.push({ id: n.id, minD, score: distFit + mobScore + penalty });
      }
    }
    if (cands.length >= minCandidates || (dReq <= 2 && cands.length > 0) || dReq === 1) {
      const exact = cands.filter((c) => c.minD === dReq);
      const pool = teamPositions.length <= 2 && exact.length >= Math.min(4, cands.length) ? exact : cands;
      pool.sort((a, b) => b.score - a.score);
      const top = pool.slice(0, Math.min(pool.length, Math.max(4, minCandidates)));
      return rng.pick(top).id;
    }
  }
  const fallback = graph.nodes.filter((n) => !occupied.has(n.id));
  return (fallback.length ? rng.pick(fallback) : graph.nodes[0]).id;
}

export function getTeamReachableStations(graph, team, disruption) {
  const blockedId = disruption?.kind === 'closed_link' ? disruption.edgeId : null;
  const reach = new Set();
  reach.add(team.stationId); // HOLD
  for (const e of graph.neighbors(team.stationId)) {
    if (blockedId && e.id === blockedId) continue;
    const cost = 1 + (disruption?.kind === 'surcharge' && disruption.transport === e.transport ? 1 : 0);
    if ((team.tickets[e.transport] || 0) >= cost) {
      reach.add(e.to);
    }
  }
  return reach;
}

export function getMrXLegalMoves(graph, mrxStation, mrxTickets, teamPositions, disruption) {
  const occupied = new Set(teamPositions);
  const blockedId = disruption?.kind === 'closed_link' ? disruption.edgeId : null;
  const moves = [];
  const seenKey = new Set();

  for (const e of graph.neighbors(mrxStation)) {
    if (blockedId && e.id === blockedId) continue;
    if (occupied.has(e.to)) continue;

    // Standard ticket move
    const cost = 1 + (disruption?.kind === 'surcharge' && disruption.transport === e.transport ? 1 : 0);
    if ((mrxTickets[e.transport] || 0) >= cost) {
      const k = `${e.to}:${e.transport}`;
      if (!seenKey.has(k)) {
        seenKey.add(k);
        moves.push({ to: e.to, transport: e.transport, cost, edgeId: e.id });
      }
    }

    // Black ticket move (hides transport; valid on any single-hop non-closed link)
    if ((mrxTickets.black || 0) >= 1) {
      const k = `${e.to}:black`;
      if (!seenKey.has(k)) {
        seenKey.add(k);
        moves.push({ to: e.to, transport: 'black', cost: 1, edgeId: e.id, underlyingTransport: e.transport });
      }
    }
  }
  return moves;
}

function clueSignature(clues) {
  if (!clues || clues.length === 0) return '';
  let sig = `${clues.length}`;
  for (let i = 0; i < clues.length; i++) {
    const c = clues[i];
    sig += `|${c.stepIndex}:${c.candidateStations ? c.candidateStations.length : 0}`;
  }
  return sig;
}

function buildDetectiveBeliefsForAI(graph, context) {
  const {
    difficulty,
    teams,
    initialTeamPositions,
    publicMoves,
    sightings,
    relocations,
  } = context;

  const publicBelief = computeForwardBelief(graph, {
    initialTeamPositions,
    publicMoves,
    sightings,
    verifiedClues: [],
    relocations,
  });

  if (difficulty === 'easy') {
    return teams.map(() => publicBelief);
  }

  if (difficulty === 'hard') {
    const allVerified = [];
    const seenSig = new Set();
    for (const t of teams) {
      for (const c of t.verifiedClues || []) {
        const key = `${c.stepIndex}:${c.candidateStations?.length || 0}:${c.candidateStations?.[0] || ''}`;
        if (!seenSig.has(key)) {
          seenSig.add(key);
          allVerified.push(c);
        }
      }
    }
    const worstCaseBelief = computeForwardBelief(graph, {
      initialTeamPositions,
      publicMoves,
      sightings,
      verifiedClues: allVerified,
      relocations,
    });
    return teams.map(() => worstCaseBelief);
  }

  // Normal: cache by clue signature so teams sharing identical clues don't recompute
  const beliefCache = new Map();
  return teams.map((t) => {
    if (!t.verifiedClues || t.verifiedClues.length === 0) return publicBelief;
    const sig = clueSignature(t.verifiedClues);
    if (beliefCache.has(sig)) return beliefCache.get(sig);

    const tb = computeForwardBelief(graph, {
      initialTeamPositions,
      publicMoves,
      sightings,
      verifiedClues: t.verifiedClues,
      relocations,
    });
    const blended = new Map();
    for (const n of graph.nodes) {
      blended.set(n.id, 0.7 * (tb.get(n.id) || 0) + 0.3 * (publicBelief.get(n.id) || 0));
    }
    const norm = normalizeBelief(blended);
    beliefCache.set(sig, norm);
    return norm;
  });
}

function computeOnePlyRisk(targetStation, teamReachSets, teamBeliefs, postBelief, difficulty, constants) {
  let prodSafe = 1;
  let sumNormBelief = 0;
  let reachCount = 0;

  let postMax = 0;
  if (postBelief) {
    for (const v of postBelief.values()) {
      if (v > postMax) postMax = v;
    }
  }
  const postNorm = postBelief && postMax > 0 ? (postBelief.get(targetStation) || 0) / postMax : 0;
  const defaultFloor = difficulty === 'hard' ? 0.50 : difficulty === 'normal' ? 0.36 : 0.08;
  const reachFloor = constants?.reachFloor?.[difficulty] ?? defaultFloor;

  for (let i = 0; i < teamReachSets.length; i++) {
    const reach = teamReachSets[i].has(targetStation) ? 1 : 0;
    if (reach) reachCount++;
    const bMap = teamBeliefs[i];
    let maxB = 0;
    for (const v of bMap.values()) {
      if (v > maxB) maxB = v;
    }
    const rawB = bMap.get(targetStation) || 0;
    const preNorm = maxB > 0 ? rawB / maxB : 0;
    const effNorm = difficulty === 'easy' ? preNorm : Math.max(preNorm, postNorm);
    sumNormBelief += effNorm;
    const degFactor = teamReachSets.length >= 8 ? Math.min(1.25, 4.5 / Math.max(3, teamReachSets[i].size)) : 1.0;
    const baseFloor = reachFloor * degFactor;
    const r_i = reach * Math.min(0.99, baseFloor + (1 - baseFloor) * effNorm);
    prodSafe *= 1 - r_i;
  }

  const R = 1 - prodSafe;
  const meanBelief = teamBeliefs.length > 0 ? sumNormBelief / teamBeliefs.length : 0;
  return { R, meanBelief, reachCount };
}

function getTeamTopReplies(graph, team, belief, disruption, maxReplies = 3) {
  const reach = Array.from(getTeamReachableStations(graph, team, disruption));
  const hot = [];
  for (const [cand, p] of belief.entries()) {
    if (p > 1e-4) hot.push({ cand, p });
  }
  hot.sort((a, b) => b.p - a.p);
  const topHot = hot.slice(0, 14);

  const scored = reach.map((st) => {
    let score = (belief.get(st) || 0) * 10;
    let bestFuture = 0;
    for (let i = 0; i < topHot.length; i++) {
      const h = topHot[i];
      const d = graph.distance(st, h.cand);
      const val = h.p / (1 + d);
      if (val > bestFuture) bestFuture = val;
    }
    score += bestFuture;
    return { st, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxReplies).map((x) => x.st);
}

/**
 * Main Mr. X move decision function.
 * Can run inside worker_threads or directly in synchronous simulations.
 */
export function chooseMrXMove(graph, state, rng, options = {}) {
  const startMs = Date.now();
  const {
    mrxStation,
    mrxTickets,
    mrxHistory,
    teams,
    difficulty = 'normal',
    escapesRemaining = 2,
    disruption = null,
    constants,
    initialTeamPositions,
    publicMoves,
    sightings,
    relocations,
  } = state;

  const teamPositions = teams.map((t) => t.stationId);
  const legalMoves = getMrXLegalMoves(graph, mrxStation, mrxTickets, teamPositions, disruption);

  if (legalMoves.length === 0) {
    return {
      chosen: null,
      cornered: true,
      topCandidates: [],
      features: [],
      elapsedMs: Date.now() - startMs,
    };
  }

  if (options.baselineRandom) {
    const nonBlack = legalMoves.filter((m) => m.transport !== 'black');
    const pool = nonBlack.length > 0 ? nonBlack : legalMoves;
    const chosen = rng.pick(pool);
    return {
      chosen,
      cornered: false,
      topCandidates: pool.slice(0, 4).map((m, idx) => ({ id: `${idx}`, ...m, score: 0 })),
      features: [],
      elapsedMs: Date.now() - startMs,
    };
  }

  const weights = constants?.weights || { A: 5.5, B: 1.6, C: 2.2, D: 1.3, E: 1.1, F: 0.4, G: 1.5 };
  const tauMap = constants?.tau || { easy: 0.9, normal: 0.45, hard: 0.15 };
  let tau = tauMap[difficulty] ?? 0.45;
  if (escapesRemaining === 1 && difficulty === 'easy') {
    tau *= 1.25;
  } else if (escapesRemaining === 0 && difficulty !== 'hard') {
    const escTauMult = constants?.escapeTauMult?.[difficulty] ?? (difficulty === 'easy' ? 1.5 : 1.0);
    tau *= escTauMult;
  } else if (escapesRemaining === 1 && difficulty === 'normal') {
    const esc1TauMult = constants?.escape1TauMult?.normal ?? 1.0;
    tau *= esc1TauMult;
  }
  if (difficulty !== 'hard') {
    let closeTeams = 0;
    for (let i = 0; i < teamPositions.length; i++) {
      if (graph.distance(mrxStation, teamPositions[i]) <= 2) closeTeams++;
    }
    const pBoost = constants?.pressureTauBoost?.[difficulty] ?? 0;
    if (closeTeams >= 2 && pBoost > 0) {
      tau *= 1 + pBoost * Math.min(3, closeTeams - 1);
    }
  }

  const depth = difficulty === 'easy' ? 1 : difficulty === 'normal' ? 2 : 3;

  const teamBeliefs = buildDetectiveBeliefsForAI(graph, {
    difficulty,
    teams,
    initialTeamPositions,
    publicMoves,
    sightings,
    relocations,
  });

  const teamReachSets = teams.map((t) => getTeamReachableStations(graph, t, disruption));

  let teamReplyLists = null;
  let nextTeamSets = null;
  if (depth >= 2) {
    teamReplyLists = teams.map((t, i) => getTeamTopReplies(graph, t, teamBeliefs[i], disruption, 3));
    nextTeamSets = teamReplyLists.map((replies) => {
      const s = new Set();
      for (const r of replies) {
        s.add(r);
        for (const nb of graph.uniqueNeighbors(r)) s.add(nb);
      }
      return s;
    });
  }

  // Recent visits map
  const recentSet = new Map();
  const histLen = mrxHistory.length;
  for (let offset = 1; offset <= 3; offset++) {
    const idx = histLen - 1 - offset;
    if (idx >= 0) {
      recentSet.set(mrxHistory[idx], Math.max(recentSet.get(mrxHistory[idx]) || 0, 1 / offset));
    }
  }

  // Post-move belief propagation cache by transport to estimate leakage and post-move capture risk
  const basePublicBelief = teamBeliefs[0];
  const nextBeliefByTransport = new Map();
  const supportSizeByTransport = new Map();
  const occSet = new Set(teamPositions);
  const blockedSet = disruption?.kind === 'closed_link' ? new Set([disruption.edgeId]) : null;
  for (const tr of ['taxi', 'bus', 'underground', 'black']) {
    const pb = propagateBeliefOneStep(graph, basePublicBelief, tr, blockedSet, occSet);
    nextBeliefByTransport.set(tr, pb);
    let sup = 0;
    for (const p of pb.values()) if (p > 1e-5) sup++;
    supportSizeByTransport.set(tr, sup);
  }

  const scoredMoves = legalMoves.map((mv, idx) => {
    const postBelief = nextBeliefByTransport.get(mv.transport);
    const { R, meanBelief, reachCount } = computeOnePlyRisk(
      mv.to,
      teamReachSets,
      teamBeliefs,
      postBelief,
      difficulty,
      constants
    );

    // Remaining tickets after executing mv
    const remBlk = Math.max(0, (mrxTickets.black || 0) - (mv.transport === 'black' ? mv.cost : 0));
    const remTaxi = Math.max(0, (mrxTickets.taxi || 0) - (mv.transport === 'taxi' ? mv.cost : 0));
    const remBus = Math.max(0, (mrxTickets.bus || 0) - (mv.transport === 'bus' ? mv.cost : 0));
    const remUg = Math.max(0, (mrxTickets.underground || 0) - (mv.transport === 'underground' ? mv.cost : 0));
    const hasBlk = remBlk >= 1;

    // Ticket-legal onward neighbors not currently occupied by any team
    const onwardSet = new Set();
    for (const e of graph.neighbors(mv.to)) {
      if (blockedSet && blockedSet.has(e.id)) continue;
      if (occSet.has(e.to)) continue;
      const tRem = e.transport === 'taxi' ? remTaxi : e.transport === 'bus' ? remBus : remUg;
      if (tRem >= 1 || hasBlk) onwardSet.add(e.to);
    }
    const onward = Array.from(onwardSet);

    let safeOnward = 0;
    let safe2Count = 0;
    for (const u of onward) {
      let adjToTeam = false;
      for (let ti = 0; ti < teamReachSets.length; ti++) {
        if (teamReachSets[ti].has(u)) {
          adjToTeam = true;
          break;
        }
      }
      if (!adjToTeam) {
        safeOnward++;
        if (depth >= 2 && teams.length >= 6) {
          let uSafe = 0;
          const uNbs = graph.uniqueNeighbors(u);
          for (let k = 0; k < uNbs.length; k++) {
            const w = uNbs[k];
            if (occSet.has(w)) continue;
            let wReach = false;
            for (let ti = 0; ti < teamReachSets.length; ti++) {
              if (teamReachSets[ti].has(w)) {
                wReach = true;
                break;
              }
            }
            if (!wReach) uSafe++;
          }
          if (uSafe >= 2) safe2Count++;
        }
      }
    }

    let mobility;
    if (onward.length === 0) {
      mobility = -0.8;
    } else {
      const ratioSafe = safeOnward / Math.max(3, onward.length);
      const rawSafe = Math.min(4, safeOnward) / 4;
      const degTerm = teams.length >= 8 ? (onward.length >= 5 ? 0.35 : onward.length <= 2 ? -0.65 : 0) : 0;
      mobility = 0.45 * ratioSafe + 0.55 * rawSafe + 0.14 * Math.min(4, safe2Count) + degTerm;
    }

    // Recent visits penalty
    const recentVisits = recentSet.get(mv.to) || 0;

    // Expected clue leakage
    const supportSize = supportSizeByTransport.get(mv.transport) || 1;
    const concentration = postBelief.get(mv.to) || 0;
    const expectedLeakage = concentration * 3.5 + 1 / Math.max(1, supportSize);

    // Scarcity cost of the ticket used
    const rem = Math.max(1, mrxTickets[mv.transport] || 1);
    let scarcityCost = 1 / rem;
    if (mv.transport === 'black') {
      const nonBlackPost = nextBeliefByTransport.get(mv.underlyingTransport);
      const nonBlackConcentration = nonBlackPost?.get(mv.to) || 0;
      const nonBlackSupport = supportSizeByTransport.get(mv.underlyingTransport) || 1;
      const deceptionGain = Math.max(0, nonBlackConcentration - concentration) +
        (supportSize > nonBlackSupport * 1.4 ? 0.25 : 0);
      scarcityCost = 1.2 / rem - deceptionGain * 3.2;
    } else if (mv.transport === 'underground') {
      scarcityCost = (teams.length >= 10 ? 0.3 : 0.55) / rem;
    }

    // Lookahead term (depth 2-3)
    let lookahead = 0;
    if (depth >= 2 && onward.length > 0) {
      let bestOnwardVal = -Infinity;
      let safeNextCount = 0;
      for (const u of onward) {
        let hits = 0;
        for (let ti = 0; ti < teamReplyLists.length; ti++) {
          if (teamReplyLists[ti].includes(u)) hits += 0.8;
          else if (nextTeamSets[ti].has(u)) hits += 0.3;
        }
        if (hits < 0.3) safeNextCount++;
        let onwardScore = -hits;
        if (depth >= 3) {
          const uDeg = graph.uniqueNeighbors(u).length;
          onwardScore += 0.2 * Math.min(5, uDeg);
        }
        if (onwardScore > bestOnwardVal) bestOnwardVal = onwardScore;
      }
      const trapPenalty = safeNextCount === 0 ? (depth >= 3 ? -0.9 : -0.4) : 0.2 * Math.min(3, safeNextCount);
      lookahead = (Number.isFinite(bestOnwardVal) ? bestOnwardVal : 0) + trapPenalty;
    }

    // Strong safety margin against 1-hop capture and dead-end traps in normal/hard
    const defaultAvoid = teams.length <= 2 ? 0.0 : teams.length <= 4 ? 0.3 : 1.0;
    const rawAvoid = constants?.avoidScale;
    let avoidScale =
      typeof rawAvoid === 'object' && rawAvoid !== null
        ? (rawAvoid[difficulty] ?? defaultAvoid)
        : (rawAvoid ?? defaultAvoid);
    if (escapesRemaining <= 1 && difficulty !== 'hard') {
      const eMult =
        escapesRemaining === 0
          ? (constants?.escapeAvoidMult?.[difficulty] ?? 1.0)
          : (constants?.escape1AvoidMult?.[difficulty] ?? 1.0);
      avoidScale *= eMult;
    }

    let reachPenalty = 0;
    if (avoidScale > 0) {
      const culDeSacPen = teams.length >= 8 && onward.length <= 2 ? 3.2 : 0;
      const trapPen =
        (onward.length > 0
          ? safeOnward === 0
            ? difficulty === 'hard'
              ? 8.4
              : 7.4
            : safeOnward === 1
              ? difficulty === 'hard'
                ? 4.6
                : 4.0
              : safeOnward === 2
                ? difficulty === 'hard'
                  ? 2.0
                  : 1.6
                : safeOnward === 3
                  ? 0.45
                  : 0
          : 7.4) + culDeSacPen;
      const safe2Pen =
        teams.length >= 10 && safeOnward > 0 && safe2Count === 0
          ? difficulty === 'hard'
            ? 2.6
            : 2.2
          : 0;
      const immediatePen =
        reachCount > 0
          ? (difficulty === 'hard' ? 10.5 : 9.5) + reachCount * (difficulty === 'hard' ? 2.8 : 2.4)
          : 0;
      reachPenalty = avoidScale * (immediatePen + trapPen + safe2Pen);
    }

    let rScale = constants?.riskScale?.[difficulty] ?? (difficulty === 'easy' ? 0.5 : 1.0);
    if (escapesRemaining === 0 && difficulty !== 'hard') {
      rScale *= constants?.escapeRiskMult?.[difficulty] ?? 1.0;
    } else if (escapesRemaining === 1 && difficulty === 'normal') {
      rScale *= constants?.escape1RiskMult?.normal ?? 1.0;
    }
    const hScale = difficulty === 'easy' ? 0.45 : 1.0;
    const score =
      -weights.A * rScale * R -
      reachPenalty +
      weights.B * hScale * mobility -
      weights.C * hScale * meanBelief -
      weights.D * hScale * recentVisits -
      weights.E * hScale * expectedLeakage -
      weights.F * scarcityCost +
      weights.G * hScale * lookahead;

    return {
      id: `m_${idx}`,
      ...mv,
      score: Number(score.toFixed(4)),
      features: {
        R: Number(R.toFixed(3)),
        mobility: Number(mobility.toFixed(3)),
        meanBelief: Number(meanBelief.toFixed(3)),
        recentVisits: Number(recentVisits.toFixed(2)),
        expectedLeakage: Number(expectedLeakage.toFixed(3)),
        scarcityCost: Number(scarcityCost.toFixed(3)),
        lookahead: Number(lookahead.toFixed(3)),
      },
    };
  });

  scoredMoves.sort((a, b) => b.score - a.score);

  // Softmax sampling over scores / tau
  const maxS = scoredMoves[0].score;
  const exps = scoredMoves.map((m) => Math.exp(Math.max(-30, (m.score - maxS) / Math.max(0.03, tau))));
  const sumExp = exps.reduce((acc, v) => acc + v, 0);
  let r = rng.next() * sumExp;
  let chosen = scoredMoves[0];
  for (let i = 0; i < scoredMoves.length; i++) {
    r -= exps[i];
    if (r <= 0) {
      chosen = scoredMoves[i];
      break;
    }
  }

  return {
    chosen,
    cornered: false,
    topCandidates: scoredMoves.slice(0, 4).map((m) => ({
      id: m.id,
      to: m.to,
      transport: m.transport,
      score: m.score,
    })),
    features: scoredMoves.slice(0, 5),
    elapsedMs: Date.now() - startMs,
  };
}
