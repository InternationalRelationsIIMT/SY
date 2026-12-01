/**
 * Clue generation engine for SCOTLAND YARD – THE MR. X PROTOCOL.
 * Verified clues ALWAYS include Mr. X's true station inside the candidate set S.
 * Unverified tips are true with probability p_true and ALWAYS flagged unverified.
 */

export function generateRegionDistricts(graph, centerDistrict, count, rng) {
  const dAdj = graph.districtAdjacency();
  const chosen = [centerDistrict];
  const visited = new Set([centerDistrict]);
  let frontier = Array.from(dAdj.get(centerDistrict) || []);

  while (chosen.length < count && frontier.length > 0) {
    const idx = rng ? rng.int(0, frontier.length - 1) : 0;
    const nextD = frontier.splice(idx, 1)[0];
    if (!visited.has(nextD)) {
      visited.add(nextD);
      chosen.push(nextD);
      for (const nb of dAdj.get(nextD) || []) {
        if (!visited.has(nb)) frontier.push(nb);
      }
    }
  }

  // Fallback if graph district adjacency is exhausted
  if (chosen.length < count) {
    for (const d of graph.districts) {
      if (!visited.has(d)) {
        chosen.push(d);
        visited.add(d);
        if (chosen.length >= count) break;
      }
    }
  }
  return chosen;
}

export function elevateTierForHighAlert(tier) {
  if (tier === 'T1') return 'T2';
  if (tier === 'T2') return 'T3';
  if (tier === 'T3') return 'T3';
  return tier;
}

/**
 * Build a verified clue at a specific stepIndex from the true Mr. X station.
 */
export function buildVerifiedClue(graph, {
  trueStationId,
  stepIndex,
  round,
  requestedTier = 'T2',
  highAlert = false,
  teamStationId = null,
  proximityHops = 2,
  rng,
}) {
  const trueNode = graph.nodeById.get(trueStationId);
  const tier = highAlert ? elevateTierForHighAlert(requestedTier) : requestedTier;

  if (tier === 'T1') {
    const south = Boolean(trueNode.southOfThames);
    const label = south ? 'South of the Thames' : 'North of the Thames';
    const candidateStations = graph.nodes
      .filter((n) => Boolean(n.southOfThames) === south)
      .map((n) => n.id);
    const districts = Array.from(
      new Set(graph.nodes.filter((n) => Boolean(n.southOfThames) === south).map((n) => n.district))
    );
    return {
      id: `clue_r${round}_s${stepIndex}_t1_${rng ? rng.int(1000, 9999) : 1}`,
      round,
      stepIndex,
      tier: 'T1',
      reliability: 'verified',
      confidence: 0.96,
      districts,
      candidateStations,
      label,
      summary: `Confirmed intercept places the subject ${label.toLowerCase()}.`,
    };
  }

  if (tier === 'T2') {
    const districtCount = highAlert ? 2 : rng ? rng.int(2, 3) : 2;
    const districts = generateRegionDistricts(graph, trueNode.district, districtCount, rng);
    const dSet = new Set(districts);
    const candidateStations = graph.nodes
      .filter((n) => dSet.has(n.district))
      .map((n) => n.id);
    return {
      id: `clue_r${round}_s${stepIndex}_t2_${rng ? rng.int(1000, 9999) : 2}`,
      round,
      stepIndex,
      tier: 'T2',
      reliability: 'verified',
      confidence: 0.98,
      districts,
      candidateStations,
      label: districts.join(' · '),
      summary: `Verified surveillance narrows activity to ${districts.join(', ')}.`,
    };
  }

  if (tier === 'T3') {
    const districts = [trueNode.district];
    const candidateStations = graph.districtNodes.get(trueNode.district) || [trueStationId];
    return {
      id: `clue_r${round}_s${stepIndex}_t3_${rng ? rng.int(1000, 9999) : 3}`,
      round,
      stepIndex,
      tier: 'T3',
      reliability: 'verified',
      confidence: 0.99,
      districts,
      candidateStations: candidateStations.slice(),
      label: trueNode.district,
      summary: `Verified district sweep confirms subject presence in ${trueNode.district}.`,
    };
  }

  if (tier === 'T4' && teamStationId) {
    const h = highAlert ? Math.max(1, proximityHops) : proximityHops;
    const dist = graph.distance(teamStationId, trueStationId);
    const within = dist <= h;
    const candidateStations = graph.nodes
      .filter((n) => (within ? graph.distance(teamStationId, n.id) <= h : graph.distance(teamStationId, n.id) > h))
      .map((n) => n.id);
    const teamNode = graph.nodeById.get(teamStationId);
    const districts = within
      ? Array.from(new Set(candidateStations.map((id) => graph.nodeById.get(id).district)))
      : [teamNode.district];
    return {
      id: `clue_r${round}_s${stepIndex}_t4_${rng ? rng.int(1000, 9999) : 4}`,
      round,
      stepIndex,
      tier: 'T4',
      reliability: 'verified',
      confidence: 0.97,
      districts,
      candidateStations,
      within,
      hops: h,
      label: within ? `Within ${h} hops of ${teamNode.name}` : `Beyond ${h} hops from ${teamNode.name}`,
      summary: within
        ? `Proximity sweep: Subject IS within ${h} hops of ${teamNode.name}.`
        : `Proximity sweep: Subject is NOT within ${h} hops of ${teamNode.name}.`,
    };
  }

  // Fallback to T2
  return buildVerifiedClue(graph, {
    trueStationId,
    stepIndex,
    round,
    requestedTier: 'T2',
    highAlert,
    rng,
  });
}

/**
 * Build an unverified tip (true with probability pTrue, otherwise points to a plausible decoy district).
 * ALWAYS marked reliability: 'unverified'.
 */
export function buildUnverifiedTip(graph, {
  trueStationId,
  stepIndex,
  round,
  difficulty = 'normal',
  pTrue = 0.55,
  rng,
}) {
  const trueNode = graph.nodeById.get(trueStationId);
  const isActuallyTrue = rng ? rng.chance(pTrue) : false;

  let districts;
  if (isActuallyTrue) {
    districts = generateRegionDistricts(graph, trueNode.district, 2, rng);
  } else {
    const otherDistricts = graph.districts.filter((d) => d !== trueNode.district);
    const decoyCenter = rng ? rng.pick(otherDistricts) : otherDistricts[0];
    districts = generateRegionDistricts(graph, decoyCenter, 2, rng);
  }

  return {
    id: `tip_r${round}_s${stepIndex}_${rng ? rng.int(1000, 9999) : 9}`,
    round,
    stepIndex,
    tier: 'T2',
    reliability: 'unverified',
    confidence: Number(pTrue.toFixed(2)),
    districts,
    candidateStations: null, // Never fed into verified belief filter
    label: districts.join(' · '),
    summary: `Unverified informant tip reports possible sighting near ${districts.join(' or ')}.`,
  };
}

/**
 * Deterministic Probe / Investigate check:
 * "Was Mr. X in district D within the last `windowMoves` moves?"
 */
export function evaluateInvestigateProbe(graph, mrxPathHistory, district, windowMoves = 2) {
  // mrxPathHistory[0] is start, mrxPathHistory[step] is position after move `step`
  const startIdx = Math.max(0, mrxPathHistory.length - 1 - windowMoves);
  let found = false;
  for (let i = startIdx; i < mrxPathHistory.length; i++) {
    const stationId = mrxPathHistory[i];
    const node = graph.nodeById.get(stationId);
    if (node && node.district === district) {
      found = true;
      break;
    }
  }
  const currentStep = mrxPathHistory.length - 1;
  // If NOT found in last 2 moves, Mr. X is definitely NOT in `district` at currentStep!
  const candidateStations = found
    ? null
    : graph.nodes.filter((n) => n.district !== district).map((n) => n.id);

  return {
    district,
    windowMoves,
    found,
    stepIndex: currentStep,
    reliability: 'verified',
    confidence: 1.0,
    candidateStations,
    summary: found
      ? `Probe confirmed: Subject entered ${district} within the last ${windowMoves} moves.`
      : `Probe negative: Subject was NOT in ${district} within the last ${windowMoves} moves.`,
  };
}

/**
 * Choose public round clue tier based on preset, team count, and round escalation.
 */
export function selectPublicClueTier(round, constants, highAlert) {
  const bias = constants?.tierPrecisionBias || 0;
  let base = 'T1';
  if (bias >= 3) {
    base = 'T3';
  } else if (bias === 2) {
    base = round >= 3 ? 'T3' : 'T2';
  } else if (bias === 1) {
    base = round >= 6 ? 'T3' : 'T2';
  } else if (bias === 0) {
    base = round >= 6 ? 'T2' : 'T1';
  } else {
    // bias <= -1 (large team counts): stay at T1 until round 8
    base = round >= 8 ? 'T2' : 'T1';
  }
  return highAlert ? elevateTierForHighAlert(base) : base;
}
