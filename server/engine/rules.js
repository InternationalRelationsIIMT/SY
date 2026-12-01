import { SeededRNG } from './rng.js';
import { getCityGraph } from './graph.js';
import {
  TEAM_CODENAMES,
  TEAM_PALETTE,
  ROLES_ORDER,
  PHASE_DURATIONS_SEC,
  TOTAL_ROUNDS,
  DEFAULT_TEAM_TICKETS,
  getConstantsForTeamCount,
  defaultVisibilityForTeams,
  defaultPresetForTeams,
} from './config.js';
import { computeForwardBelief, formatCaseBoard } from './belief.js';
import {
  buildVerifiedClue,
  buildUnverifiedTip,
  evaluateInvestigateProbe,
  selectPublicClueTier,
} from './clues.js';
import {
  scoreCapturePoints,
  scorePrediction,
  computeProximityBonuses,
  rankTeams,
} from './scoring.js';
import {
  appendEvent,
  drawPopupCategory,
  generateDisruption,
  buildRoundPopup,
} from './events.js';
import {
  selectTeamStartPositions,
  chooseMrXStart,
  chooseMrXRelocation,
  getMrXLegalMoves,
  chooseMrXMove,
} from './mrx.js';

export const PHASES = {
  LOBBY: 'LOBBY',
  BRIEF: 'BRIEF',
  PLAN: 'PLAN',
  LOCK_RESOLVE: 'LOCK_RESOLVE',
  MRX_MOVES: 'MRX_MOVES',
  REPORT: 'REPORT',
  GAME_OVER: 'GAME_OVER',
};

export function createRoomState({
  roomCode,
  seed = Date.now(),
  teamCount = 10,
  maxTeamSize = 6,
  difficulty = 'normal',
  preset = null,
  visibility = null,
  transferTickets = false,
  advanceEarlyOnAllLocked = false,
  speedMultiplier = 1,
  smallTestMode = false,
  skipEventLog = false,
}) {
  const clampedTeams = Math.max(2, Math.min(12, Number(teamCount) || 10));
  const clampedSize = Math.max(1, Math.min(6, Number(maxTeamSize) || 6));
  const chosenPreset = preset || defaultPresetForTeams(clampedTeams);
  const chosenVis = visibility || defaultVisibilityForTeams(clampedTeams);
  const constants = getConstantsForTeamCount(clampedTeams);

  const teams = [];
  for (let i = 0; i < clampedTeams; i++) {
    const pal = TEAM_PALETTE[i % TEAM_PALETTE.length];
    teams.push({
      id: `team_${i + 1}`,
      number: i + 1,
      name: TEAM_CODENAMES[i] || `Team ${i + 1}`,
      color: pal.color,
      colorName: pal.name,
      shape: pal.shape,
      members: [],
      stationId: null,
      trail: [],
      tickets: { ...DEFAULT_TEAM_TICKETS },
      score: 0,
      ready: false,
      stats: {
        captures: 0,
        assists: 0,
        assistPoints: 0,
        proximityPoints: 0,
        proximityRounds: 0,
        predictionPoints: 0,
        predictionCount: 0,
        predictionSkillSum: 0,
        avgPredictionSkill: 0,
        movesCount: 0,
      },
      // Private per-team data
      verifiedClues: [],
      privateIntel: [],
      investigateCache: {},
      caseBoard: { mode: 'none', candidates: null, heatmap: null },
      votes: {}, // playerId -> { move, support, prediction }
      lockedPlan: null,
      prediction: null,
      notes: {}, // stationId -> text
      pins: [], // stationId[]
      chat: [], // { id, senderName, text, ts }
      activeAssistsFrom: [], // { fromTeamId, expiresRound }
    });
  }

  const state = {
    version: 1,
    roomCode,
    seed,
    rngState: new SeededRNG(seed).toJSON(),
    config: {
      teamCount: clampedTeams,
      maxTeamSize: clampedSize,
      difficulty,
      preset: chosenPreset,
      visibility: chosenVis,
      transferTickets: Boolean(transferTickets),
      advanceEarlyOnAllLocked: Boolean(advanceEarlyOnAllLocked),
      speedMultiplier: speedMultiplier === 10 ? 10 : 1,
      smallTestMode: Boolean(smallTestMode),
      skipEventLog: Boolean(skipEventLog),
    },
    constants,
    phase: PHASES.LOBBY,
    round: 0,
    totalRounds: TOTAL_ROUNDS,
    phaseEndsAt: null,
    matchStartedAt: null,
    paused: false,
    pauseRemainingMs: null,
    pauseCount: 0,

    teams,
    players: {}, // playerId -> { id, name, teamId, isBot, connected, lastSeen, pingMs }

    // Public game state
    initialTeamPositions: [],
    captures: 0,
    escapesRemaining: 2,
    publicMoves: [], // { round, stepIndex, transport, blockedEdges, occupiedBeforeMrX, occupiedAfterMrX, wasCaptureEscape, captureTeams }
    sightings: [], // { round, stepIndex, stationId, stationName, district, reliability: 'verified', staleByMoves: 1 }
    publicClues: [],
    currentPopup: null,
    currentDisruption: null,
    disruptionsHistory: [],
    recentPopupCategories: [],
    scheduledSightingRounds: new Set(),
    midpointAlertFired: false,
    highAlertActive: false,
    finalFiveMinutesActive: false,
    winner: null, // { winnerType: 'detectives'|'mrx', winningTeamIds, headlineTeamId, bestTeamId, summary }
    hostAuditLog: [], // { ts, action, detail }
    hostLookedAtMrX: false,

    // Tamper-evident event log
    eventLog: [],

    // PRIVATE SERVER-ONLY MR. X STATE (never serialized to public/team views before GAME_OVER)
    _privateMrX: {
      canary: `CANARY_MRX_${roomCode}_${seed}`,
      stationId: null,
      tickets: { ...constants.mrxTickets },
      pathHistory: [], // stationId at step 0, 1, ...
      relocations: [], // { stepIndex, teamPositions, minDist }
      decisionLog: [], // { round, chosen, topCandidates, features, elapsedMs }
      lastCaptureRound: null,
      mrxDistrictAtRoundStart: null,
    },
  };

  if (!state.config.skipEventLog) {
    appendEvent(state.eventLog, 'ROOM_CREATED', {
      roomCode,
      preset: chosenPreset,
      teamCount: clampedTeams,
      difficulty,
    });
  }

  return state;
}

export function getRng(state) {
  return SeededRNG.fromJSON(state.rngState);
}

export function saveRng(state, rng) {
  state.rngState = rng.toJSON();
}

export function assignTeamRoles(team, round) {
  const members = team.members;
  if (members.length === 0) return {};
  const assignments = {};
  const offset = Math.max(0, round - 1);
  if (members.length >= 6) {
    for (let i = 0; i < 5; i++) {
      const m = members[(i + offset) % members.length];
      assignments[m] = [ROLES_ORDER[i]];
    }
    for (let i = 5; i < members.length; i++) {
      const m = members[(i + offset) % members.length];
      assignments[m] = ['Observer'];
    }
  } else {
    members.forEach((m) => (assignments[m] = []));
    ROLES_ORDER.forEach((role, idx) => {
      const m = members[(idx + offset) % members.length];
      assignments[m].push(role);
    });
  }
  return assignments;
}

export function getCaptainId(team, round) {
  const roles = assignTeamRoles(team, round);
  for (const [pid, list] of Object.entries(roles)) {
    if (list.includes('Captain')) return pid;
  }
  return team.members[0] || null;
}

export function getPhaseDurationMs(state, phase) {
  const baseSec = PHASE_DURATIONS_SEC[phase] || 10;
  return Math.round((baseSec * 1000) / (state.config.speedMultiplier || 1));
}

export function canStartMatch(state) {
  if (state.phase !== PHASES.LOBBY) return { ok: false, reason: 'Match already started' };
  if (state.config.smallTestMode) return { ok: true };
  const activeTeams = state.teams.filter((t) => t.members.length > 0);
  if (activeTeams.length < 2) {
    return { ok: false, reason: 'Need at least 2 populated teams (or enable Small Test Mode)' };
  }
  const emptyTeams = state.teams.filter((t) => t.members.length === 0);
  if (emptyTeams.length > 0) {
    return { ok: false, reason: `${emptyTeams.length} team(s) have no players` };
  }
  return { ok: true };
}

export function startMatch(state, now = Date.now(), { skipCaseBoard = false } = {}) {
  const check = canStartMatch(state);
  if (!check.ok) throw new Error(check.reason);

  const graph = getCityGraph(state.config.preset);
  const rng = getRng(state);

  // If smallTestMode, ensure teams without members still work or drop empty? Keep configured teams so bots/test works cleanly.
  const starts = selectTeamStartPositions(graph, state.teams.length, rng);
  state.initialTeamPositions = starts.slice();
  state.teams.forEach((team, idx) => {
    team.stationId = starts[idx];
    team.trail = [starts[idx]];
    team.tickets = { ...DEFAULT_TEAM_TICKETS };
    team.score = 0;
    team.verifiedClues = [];
    team.privateIntel = [];
    team.investigateCache = {};
    team.lockedPlan = null;
    team.votes = {};
    team.prediction = null;
  });

  const mrxStart = chooseMrXStart(graph, starts, rng, state.constants);
  state._privateMrX.stationId = mrxStart;
  state._privateMrX.tickets = { ...state.constants.mrxTickets };
  state._privateMrX.pathHistory = [mrxStart];
  state._privateMrX.mrxDistrictAtRoundStart = graph.nodeById.get(mrxStart).district;

  state.round = 1;
  state.captures = 0;
  state.escapesRemaining = 2;
  state.matchStartedAt = now;
  state.phase = PHASES.BRIEF;
  state.phaseEndsAt = now + getPhaseDurationMs(state, PHASES.BRIEF);
  state.scheduledSightingRounds = new Set(state.constants.sightingRounds || [3, 6, 9]);

  // Initial belief for Case Boards
  if (!skipCaseBoard) updateAllTeamCaseBoards(state, graph);

  // Round 1 opening briefing popup (no category repeat)
  const tier = selectPublicClueTier(1, state.constants, false);
  const clue = buildVerifiedClue(graph, {
    trueStationId: mrxStart,
    stepIndex: 0,
    round: 1,
    requestedTier: tier,
    highAlert: false,
    rng,
  });
  state.publicClues.push({
    id: clue.id,
    round: 1,
    stepIndex: 0,
    tier: clue.tier,
    reliability: clue.reliability,
    confidence: clue.confidence,
    districts: clue.districts,
    label: clue.label,
    summary: clue.summary,
  });
  state.teams.forEach((t) => {
    t.verifiedClues.push({ stepIndex: 0, candidateStations: clue.candidateStations });
  });
  if (!skipCaseBoard) updateAllTeamCaseBoards(state, graph);

  const cat = drawPopupCategory(state.recentPopupCategories, rng, 1);
  state.recentPopupCategories.push(cat);
  state.currentPopup = buildRoundPopup({
    round: 1,
    category: cat === 'transport_disruption' || cat === 'unverified_tip' ? 'police_radio' : cat,
    clue,
    disruption: null,
    highAlert: false,
    finalFiveMinutes: false,
  });

  saveRng(state, rng);
  state.version++;

  if (!state.config.skipEventLog) {
    appendEvent(
      state.eventLog,
      'MATCH_STARTED',
      {
        preset: state.config.preset,
        teamStarts: state.teams.map((t) => ({ teamId: t.id, stationId: t.stationId })),
        mrxStartDistrict: graph.nodeById.get(mrxStart).district,
      },
      now
    );
  }

  return state;
}

function updateAllTeamCaseBoards(state, graph) {
  for (const team of state.teams) {
    const belief = computeForwardBelief(graph, {
      initialTeamPositions: state.initialTeamPositions,
      publicMoves: state.publicMoves,
      sightings: state.sightings,
      verifiedClues: team.verifiedClues,
      relocations: state._privateMrX.relocations,
    });
    team.caseBoard = formatCaseBoard(belief, state.config.difficulty);
  }
}

export function getLegalTeamMoves(graph, team, disruption) {
  const blockedId = disruption?.kind === 'closed_link' ? disruption.edgeId : null;
  const moves = [{ type: 'HOLD', to: team.stationId, transport: null, cost: 0 }];
  for (const e of graph.neighbors(team.stationId)) {
    if (blockedId && e.id === blockedId) continue;
    const surcharge = disruption?.kind === 'surcharge' && disruption.transport === e.transport ? 1 : 0;
    const cost = 1 + surcharge;
    if ((team.tickets[e.transport] || 0) >= cost) {
      const node = graph.nodeById.get(e.to);
      moves.push({
        type: 'MOVE',
        to: e.to,
        toName: node.name,
        transport: e.transport,
        cost,
        edgeId: e.id,
      });
    }
  }
  return moves;
}

export function validateTeamMove(graph, team, move, disruption) {
  if (!move || move.type === 'HOLD') {
    return { type: 'HOLD', to: team.stationId, transport: null, cost: 0 };
  }
  const legal = getLegalTeamMoves(graph, team, disruption);
  const found = legal.find(
    (m) => m.type === 'MOVE' && m.to === move.to && m.transport === move.transport
  );
  return found || { type: 'HOLD', to: team.stationId, transport: null, cost: 0 };
}

export function castTeamVote(state, teamId, playerId, { move, support, prediction }) {
  if (state.phase !== PHASES.PLAN) return { ok: false, reason: 'Not in PLAN phase' };
  const team = state.teams.find((t) => t.id === teamId);
  if (!team) return { ok: false, reason: 'Team not found' };
  if (!team.members.includes(playerId)) return { ok: false, reason: 'Not on this team' };

  const prev = team.votes[playerId] || {};
  team.votes[playerId] = {
    move: move !== undefined ? move : prev.move || { type: 'HOLD' },
    support: support !== undefined ? support : prev.support || null,
    prediction: prediction !== undefined ? prediction : prev.prediction || null,
    ts: Date.now(),
  };

  if (prediction) {
    team.prediction = prediction;
  }
  state.version++;
  return { ok: true };
}

export function getTopVotedPlan(graph, team, disruption) {
  const counts = new Map();
  let bestKey = null;
  let bestCount = -1;
  let bestPlan = { move: { type: 'HOLD' }, support: null };

  for (const v of Object.values(team.votes)) {
    const move = validateTeamMove(graph, team, v.move, disruption);
    const key = `${move.type}:${move.to}:${move.transport || ''}:${v.support?.type || ''}:${v.support?.district || v.support?.targetTeamId || ''}`;
    const nextC = (counts.get(key) || 0) + 1;
    counts.set(key, nextC);
    if (nextC > bestCount) {
      bestCount = nextC;
      bestPlan = { move, support: v.support || null };
      bestKey = key;
    }
  }
  return bestPlan;
}

export function lockTeamPlan(state, teamId, playerId, plan, { forceAuto = false } = {}) {
  if (state.phase !== PHASES.PLAN && state.phase !== PHASES.LOCK_RESOLVE) {
    return { ok: false, reason: 'Cannot lock outside PLAN phase' };
  }
  const team = state.teams.find((t) => t.id === teamId);
  if (!team) return { ok: false, reason: 'Team not found' };
  const graph = getCityGraph(state.config.preset);

  if (!forceAuto && playerId) {
    const captainId = getCaptainId(team, state.round);
    // Allow captain to lock, or any member if captain is absent/disconnected
    const captainOnline = captainId && state.players[captainId]?.connected;
    if (captainId && captainId !== playerId && captainOnline && !state.players[playerId]?.isBot) {
      return { ok: false, reason: 'Only the round Captain can lock the team plan' };
    }
  }

  const validMove = validateTeamMove(graph, team, plan?.move, state.currentDisruption);
  let validSupport = null;
  if (plan?.support && plan.support.type) {
    const st = plan.support;
    if (st.type === 'INVESTIGATE' && (team.tickets.probe || 0) >= 1 && graph.districts.includes(st.district)) {
      validSupport = { type: 'INVESTIGATE', district: st.district };
    } else if (st.type === 'SURVEILLANCE' && (team.tickets.surveillance || 0) >= 1) {
      validSupport = { type: 'SURVEILLANCE' };
    } else if (
      st.type === 'COORDINATE' &&
      (team.tickets.coordinate || 0) >= 1 &&
      state.teams.some((other) => other.id === st.targetTeamId && other.id !== team.id)
    ) {
      validSupport = { type: 'COORDINATE', targetTeamId: st.targetTeamId, clueId: st.clueId || null };
    }
  }

  team.lockedPlan = {
    move: validMove,
    support: validSupport,
    prediction: plan?.prediction || team.prediction || null,
    lockedAt: Date.now(),
  };
  if (team.lockedPlan.prediction) {
    team.prediction = team.lockedPlan.prediction;
  }
  state.version++;
  return { ok: true, lockedPlan: team.lockedPlan };
}

export function autoLockRemainingTeams(state) {
  const graph = getCityGraph(state.config.preset);
  for (const team of state.teams) {
    if (!team.lockedPlan) {
      const top = getTopVotedPlan(graph, team, state.currentDisruption);
      lockTeamPlan(state, team.id, null, { ...top, prediction: team.prediction }, { forceAuto: true });
    }
  }
}

export function allTeamsLocked(state) {
  return state.teams.every((t) => Boolean(t.lockedPlan));
}

function handleCapture(state, graph, rng, capturingTeamIds, reason, now) {
  state.captures += 1;
  state.escapesRemaining = Math.max(0, 2 - state.captures);
  const isFinal = state.captures >= 3;

  const { base, finalBonus, total } = scoreCapturePoints(capturingTeamIds.length, isFinal);
  const captureSet = new Set(capturingTeamIds);

  const assistAwards = [];
  for (const team of state.teams) {
    if (captureSet.has(team.id)) {
      team.score += total;
      team.stats.captures += 1;
      // Check active coordinate assists into this capturing team
      for (const link of team.activeAssistsFrom) {
        if (state.round <= link.expiresRound) {
          const ally = state.teams.find((t) => t.id === link.fromTeamId);
          if (ally && ally.stats.assists < 3) {
            ally.stats.assists += 1;
            ally.stats.assistPoints += 5;
            ally.score += 5;
            assistAwards.push({ allyTeamId: ally.id, forTeamId: team.id, points: 5 });
          }
        }
      }
      team.activeAssistsFrom = [];
    }
  }

  const capturedStation = state._privateMrX.stationId;
  const capturedNode = graph.nodeById.get(capturedStation);

  if (!state.config.skipEventLog) {
    appendEvent(
      state.eventLog,
      'CAPTURE',
      {
        round: state.round,
        captureNumber: state.captures,
        isFinal,
        reason,
        stationId: capturedStation,
        stationName: capturedNode.name,
        capturingTeamIds,
        pointsPerTeam: total,
        base,
        finalBonus,
        assistAwards,
      },
      now
    );
  }

  if (isFinal) {
    const ranked = rankTeams(state.teams);
    // Headline winner: highest leaderboard score among co-capturing teams
    const coWinners = ranked.filter((t) => captureSet.has(t.id));
    const headlineWinner = coWinners[0] || ranked[0];

    state.phase = PHASES.GAME_OVER;
    state.phaseEndsAt = null;
    state.winner = {
      winnerType: 'detectives',
      winningTeamIds: capturingTeamIds,
      headlineTeamId: headlineWinner.id,
      bestTeamId: ranked[0].id,
      finalStationId: capturedStation,
      finalStationName: capturedNode.name,
      summary: `Target intercepted 3/3 times at ${capturedNode.name}. ${headlineWinner.name} leads the winning coalition.`,
    };
    state.currentPopup = {
      id: `popup_capture_final_r${state.round}`,
      round: state.round,
      category: 'capture_alert',
      headline: 'TARGET INTERCEPTED — CAPTURE 3/3',
      body: `Visual contact confirmed at ${capturedNode.name}. Mr. X is in custody.`,
      mapHighlight: [capturedNode.district],
      reliability: 'verified',
      captureSequence: {
        captureNumber: 3,
        isFinal: true,
        stationId: capturedStation,
        stationName: capturedNode.name,
        capturingTeamIds,
      },
      minShowMs: 3000,
      durationMs: 10000,
    };
    return { isFinal: true, capturedStation };
  }

  // Capture 1 or 2 -> Mr. X escapes (relocates)
  const teamPositions = state.teams.map((t) => t.stationId);
  const newStation = chooseMrXRelocation(
    graph,
    teamPositions,
    rng,
    state.constants,
    state._privateMrX.pathHistory
  );
  const stepIndex = state.publicMoves.length + 1;
  const relocMinDist = Math.min(...teamPositions.map((tp) => graph.distance(newStation, tp)));

  state._privateMrX.stationId = newStation;
  state._privateMrX.pathHistory.push(newStation);
  state._privateMrX.lastCaptureRound = state.round;
  state._privateMrX.relocations.push({
    stepIndex: stepIndex - 1,
    teamPositions: teamPositions.slice(),
    minDist: relocMinDist,
  });

  // Schedule sighting 2 rounds after capture
  state.scheduledSightingRounds.add(state.round + (state.constants.captureSightingDelay || 2));

  state.publicMoves.push({
    round: state.round,
    stepIndex,
    transport: 'escape',
    wasCaptureEscape: true,
    relocMinDist,
    captureTeams: capturingTeamIds,
    occupiedBeforeMrX: teamPositions.slice(),
    occupiedAfterMrX: teamPositions.slice(),
    blockedEdges: [],
  });

  state.currentPopup = {
    id: `popup_capture_${state.captures}_r${state.round}`,
    round: state.round,
    category: 'capture_alert',
    headline: `TARGET INTERCEPTED — CAPTURE ${state.captures}/3`,
    body: `Contact confirmed at ${capturedNode.name}. Subject deployed emergency escape protocol (${state.escapesRemaining} ${state.escapesRemaining === 1 ? 'escape' : 'escapes'} remaining).`,
    mapHighlight: [capturedNode.district],
    reliability: 'verified',
    captureSequence: {
      captureNumber: state.captures,
      isFinal: false,
      stationId: capturedStation,
      stationName: capturedNode.name,
      capturingTeamIds,
      escapesRemaining: state.escapesRemaining,
    },
    minShowMs: 3000,
    durationMs: 9000,
  };

  return { isFinal: false, capturedStation, relocatedTo: newStation };
}

/**
 * Compute AI move context cleanly so it can be run in worker_threads without mutating state.
 */
export function buildMrXDecisionInput(state) {
  return {
    preset: state.config.preset,
    difficulty: state.config.difficulty,
    mrxStation: state._privateMrX.stationId,
    mrxTickets: { ...state._privateMrX.tickets },
    mrxHistory: state._privateMrX.pathHistory.slice(),
    teams: state.teams.map((t) => ({
      id: t.id,
      stationId: t.stationId,
      tickets: { ...t.tickets },
      verifiedClues: t.verifiedClues.slice(),
    })),
    escapesRemaining: state.escapesRemaining,
    disruption: state.currentDisruption,
    constants: state.constants,
    initialTeamPositions: state.initialTeamPositions.slice(),
    publicMoves: state.publicMoves.slice(),
    sightings: state.sightings.slice(),
    relocations: state._privateMrX.relocations.slice(),
  };
}

/**
 * Resolve the entire round strictly in the order of Section 2.3.
 * Accepts optional precomputed `mrxMoveDecision` (from worker_threads).
 */
export function resolveRound(
  state,
  { mrxMoveDecision = null, now = Date.now(), baselineRandomMrX = false, skipCaseBoard = false } = {}
) {
  const graph = getCityGraph(state.config.preset);
  const rng = getRng(state);
  const mrx = state._privateMrX;

  // Snapshot START-OF-ROUND state for support actions and predictions
  const roundStartStep = mrx.pathHistory.length - 1;
  const roundStartStation = mrx.stationId;
  const roundStartDistrict = graph.nodeById.get(roundStartStation).district;
  mrx.mrxDistrictAtRoundStart = roundStartDistrict;

  // (1) Validate all locked plans
  autoLockRemainingTeams(state);

  // (2) Compute support-action results from state at START of round
  for (const team of state.teams) {
    const sup = team.lockedPlan?.support;
    if (!sup) continue;

    if (sup.type === 'INVESTIGATE' && (team.tickets.probe || 0) >= 1) {
      const cacheKey = `${state.round}:${sup.district}`;
      let res = team.investigateCache[cacheKey];
      if (!res) {
        res = evaluateInvestigateProbe(
          graph,
          mrx.pathHistory,
          sup.district,
          state.constants.probeWindowMoves || 2
        );
        team.investigateCache[cacheKey] = res;
      }
      team.tickets.probe -= 1;
      team.privateIntel.push({
        id: `probe_r${state.round}_${team.id}`,
        round: state.round,
        type: 'INVESTIGATE',
        reliability: 'verified',
        summary: res.summary,
        district: sup.district,
        found: res.found,
      });
      if (res.candidateStations) {
        team.verifiedClues.push({
          stepIndex: roundStartStep,
          candidateStations: res.candidateStations,
        });
      }
    } else if (sup.type === 'SURVEILLANCE' && (team.tickets.surveillance || 0) >= 1) {
      team.tickets.surveillance -= 1;
      const tier = state.highAlertActive ? 'T3' : rng.chance(0.45) ? 'T3' : 'T2';
      const clue = buildVerifiedClue(graph, {
        trueStationId: roundStartStation,
        stepIndex: roundStartStep,
        round: state.round,
        requestedTier: tier,
        highAlert: state.highAlertActive,
        rng,
      });
      team.verifiedClues.push({
        stepIndex: roundStartStep,
        candidateStations: clue.candidateStations,
      });
      team.privateIntel.push({
        id: clue.id,
        round: state.round,
        type: 'SURVEILLANCE',
        tier: clue.tier,
        reliability: 'verified',
        districts: clue.districts,
        summary: `[Start of Round ${state.round}] ${clue.summary}`,
      });
    } else if (sup.type === 'COORDINATE' && (team.tickets.coordinate || 0) >= 1) {
      const ally = state.teams.find((t) => t.id === sup.targetTeamId && t.id !== team.id);
      if (ally) {
        team.tickets.coordinate -= 1;
        // Share the most recent verified private clue (or a fresh start-of-round T2 clue if none yet)
        const latestVerified = team.verifiedClues[team.verifiedClues.length - 1];
        if (latestVerified) {
          ally.verifiedClues.push({
            stepIndex: latestVerified.stepIndex,
            candidateStations: latestVerified.candidateStations.slice(),
          });
        }
        const sharedIntel =
          team.privateIntel.filter((p) => p.reliability === 'verified').slice(-1)[0] || null;
        ally.privateIntel.push({
          id: `coord_r${state.round}_${team.id}_to_${ally.id}`,
          round: state.round,
          type: 'COORDINATE',
          fromTeamName: team.name,
          reliability: 'verified',
          summary: sharedIntel
            ? `Intel shared by ${team.name}: ${sharedIntel.summary}`
            : `Intel packet shared by ${team.name} for Round ${state.round}.`,
        });
        ally.activeAssistsFrom.push({
          fromTeamId: team.id,
          expiresRound: state.round + 2,
        });
      }
    }
  }

  // (3) Apply all team moves simultaneously
  const blockedEdges =
    state.currentDisruption?.kind === 'closed_link' ? [state.currentDisruption.edgeId] : [];
  for (const team of state.teams) {
    const move = validateTeamMove(graph, team, team.lockedPlan?.move, state.currentDisruption);
    if (move.type === 'MOVE') {
      team.tickets[move.transport] = Math.max(0, (team.tickets[move.transport] || 0) - move.cost);
      if (state.config.transferTickets) {
        mrx.tickets[move.transport] = (mrx.tickets[move.transport] || 0) + move.cost;
      }
      team.stationId = move.to;
      team.trail.push(move.to);
      if (team.trail.length > 6) team.trail.shift();
      team.stats.movesCount += 1;
    }
  }

  const occupiedAfterTeamMoves = state.teams.map((t) => t.stationId);

  // (4) Capture check
  const capturingTeams = state.teams
    .filter((t) => t.stationId === mrx.stationId)
    .map((t) => t.id);

  let captureResult = null;
  if (capturingTeams.length > 0) {
    captureResult = handleCapture(state, graph, rng, capturingTeams, 'direct_intercept', now);
    if (captureResult.isFinal) {
      // Evaluate predictions for the round before finishing
      evaluateRoundPredictions(state, graph, roundStartDistrict);
      saveRng(state, rng);
      state.version++;
      return state;
    }
  } else {
    // (5) Mr. X moves using the AI (unless captured above)
    // Filter out any move that would land on a team or is illegal
    let decision = mrxMoveDecision;
    const legalNow = getMrXLegalMoves(
      graph,
      mrx.stationId,
      mrx.tickets,
      occupiedAfterTeamMoves,
      state.currentDisruption
    );

    let chosen = null;
    if (decision && decision.chosen) {
      chosen =
        legalNow.find(
          (m) => m.to === decision.chosen.to && m.transport === decision.chosen.transport
        ) || null;
    }
    if (!chosen) {
      const aiInput = buildMrXDecisionInput(state);
      decision = chooseMrXMove(graph, aiInput, rng, { baselineRandom: baselineRandomMrX });
      chosen = decision.chosen;
    }

    if (!chosen) {
      // Cornered Mr. X! Counts as capture credited to team(s) adjacent (1 hop) to him
      const adjTeams = state.teams
        .filter((t) => graph.distance(t.stationId, mrx.stationId) === 1)
        .map((t) => t.id);
      const credited = adjTeams.length > 0 ? adjTeams : [state.teams[0].id];
      captureResult = handleCapture(state, graph, rng, credited, 'cornered', now);
      if (captureResult.isFinal) {
        evaluateRoundPredictions(state, graph, roundStartDistrict);
        saveRng(state, rng);
        state.version++;
        return state;
      }
    } else {
      // Apply Mr. X legal move
      mrx.tickets[chosen.transport] = Math.max(0, (mrx.tickets[chosen.transport] || 0) - chosen.cost);
      const fromStation = mrx.stationId;
      mrx.stationId = chosen.to;
      mrx.pathHistory.push(chosen.to);
      const stepIndex = state.publicMoves.length + 1;

      state.publicMoves.push({
        round: state.round,
        stepIndex,
        transport: chosen.transport, // Public ticket log: taxi, bus, underground, or black
        wasCaptureEscape: false,
        occupiedBeforeMrX: occupiedAfterTeamMoves.slice(),
        occupiedAfterMrX: occupiedAfterTeamMoves.slice(),
        blockedEdges,
      });

      mrx.decisionLog.push({
        round: state.round,
        stepIndex,
        from: fromStation,
        to: chosen.to,
        transport: chosen.transport,
        topCandidates: decision?.topCandidates || [],
        features: decision?.features || [],
        elapsedMs: decision?.elapsedMs || 0,
      });

      if (!state.config.skipEventLog) {
        appendEvent(
          state.eventLog,
          'MRX_MOVED',
          {
            round: state.round,
            stepIndex,
            transport: chosen.transport, // Never log destination in public event payload; keep private replay separately
          },
          now
        );
      }
    }
  }

  // (6) Generate clues & sightings from the true state
  const currentStep = mrx.pathHistory.length - 1;
  const isMidpoint = state.round === (state.constants.midpointSightingRound || 5);
  const shouldSight =
    state.scheduledSightingRounds.has(state.round) || (isMidpoint && !state.midpointAlertFired);

  if (isMidpoint) {
    state.midpointAlertFired = true;
  }

  if (shouldSight && currentStep >= 1) {
    // Sighting ("Last Known Position"): ALWAYS Mr. X's station as it was ONE MOVE EARLIER
    const staleStep = currentStep - 1;
    const staleStationId = mrx.pathHistory[staleStep];
    const staleNode = graph.nodeById.get(staleStationId);
    const sighting = {
      id: `sight_r${state.round}_s${staleStep}`,
      round: state.round,
      stepIndex: staleStep,
      stationId: staleStationId,
      stationName: staleNode.name,
      district: staleNode.district,
      reliability: 'verified',
      staleByMoves: 1,
      ts: now,
    };
    state.sightings.push(sighting);
    if (!state.config.skipEventLog) appendEvent(state.eventLog, 'SIGHTING_PUBLISHED', sighting, now);
  }

  // High alert at 30:00 (Round 8+ of 10)
  if (state.round >= 7) {
    state.highAlertActive = true;
  }
  if (state.round >= 9) {
    state.finalFiveMinutesActive = true;
  }

  // (7) Evaluate Predictions, Proximity Bonuses, Case Boards
  evaluateRoundPredictions(state, graph, roundStartDistrict);

  if (!captureResult) {
    const proxAwards = computeProximityBonuses(state.teams, mrx.stationId, graph);
    for (const award of proxAwards) {
      const team = state.teams.find((t) => t.id === award.teamId);
      if (team) {
        team.score += award.points;
        team.stats.proximityPoints += award.points;
        team.stats.proximityRounds += 1;
      }
    }
  }

  if (!skipCaseBoard) updateAllTeamCaseBoards(state, graph);

  // Clear per-round votes and locked plans for next round
  for (const team of state.teams) {
    team.votes = {};
    team.lockedPlan = null;
    team.prediction = null;
  }

  // (8) Test end condition (survived all 10 rounds)
  if (state.round >= state.totalRounds && state.captures < 3) {
    const ranked = rankTeams(state.teams);
    const mrxFinalNode = graph.nodeById.get(mrx.stationId);
    state.phase = PHASES.GAME_OVER;
    state.phaseEndsAt = null;
    state.winner = {
      winnerType: 'mrx',
      winningTeamIds: [],
      headlineTeamId: null,
      bestTeamId: ranked[0].id,
      finalStationId: mrx.stationId,
      finalStationName: mrxFinalNode.name,
      summary: `Mr. X evaded full custody across all 10 rounds (final position: ${mrxFinalNode.name}). Best detective team: ${ranked[0].name}.`,
    };
    if (!state.config.skipEventLog) {
      appendEvent(
        state.eventLog,
        'MRX_SURVIVED',
        { round: state.round, bestTeamId: ranked[0].id, captures: state.captures },
        now
      );
    }
    saveRng(state, rng);
    state.version++;
    return state;
  }

  // Transition to REPORT phase (and prepare round+1 popup if needed on BRIEF)
  const reportEvery = state.constants.reportClueEveryRounds || 1;
  const emitEscapeClue = Boolean(captureResult && !captureResult.isFinal && state.constants.clueOnEscape);
  if ((!captureResult || emitEscapeClue) && state.round % reportEvery === 0) {
    const reportTier = selectPublicClueTier(state.round, state.constants, state.highAlertActive);
    const clue = buildVerifiedClue(graph, {
      trueStationId: mrx.stationId,
      stepIndex: currentStep,
      round: state.round,
      requestedTier: reportTier,
      highAlert: state.highAlertActive,
      rng,
    });
    state.publicClues.push({
      id: clue.id,
      round: state.round,
      stepIndex: currentStep,
      tier: clue.tier,
      reliability: clue.reliability,
      confidence: clue.confidence,
      districts: clue.districts,
      label: clue.label,
      summary: clue.summary,
    });
    for (const t of state.teams) {
      t.verifiedClues.push({
        stepIndex: currentStep,
        candidateStations: clue.candidateStations,
      });
    }
    if (!skipCaseBoard) updateAllTeamCaseBoards(state, graph);
  }

  saveRng(state, rng);
  state.version++;
  return state;
}

function evaluateRoundPredictions(state, graph, trueDistrict) {
  for (const team of state.teams) {
    if (!team.prediction) continue;
    const res = scorePrediction(team.prediction, trueDistrict, graph.districts);
    team.score += res.points;
    team.stats.predictionPoints += res.points;
    team.stats.predictionCount += 1;
    team.stats.predictionSkillSum += res.skill;
    team.stats.avgPredictionSkill = Number(
      (team.stats.predictionSkillSum / team.stats.predictionCount).toFixed(4)
    );
    team.privateIntel.push({
      id: `pred_r${state.round}_${team.id}`,
      round: state.round,
      type: 'PREDICT',
      reliability: 'verified',
      summary: `Forecast scored ${res.points >= 0 ? '+' : ''}${res.points} pts (skill ${res.skill.toFixed(2)}, true district: ${trueDistrict}).`,
    });
  }
}

/**
 * Advance to the next round's BRIEF phase, generating the next round's narrative popup & disruption.
 */
export function advanceToNextRoundBrief(state, now = Date.now(), { skipCaseBoard = false } = {}) {
  if (state.phase === PHASES.GAME_OVER) return state;
  const graph = getCityGraph(state.config.preset);
  const rng = getRng(state);

  state.round += 1;
  state.currentDisruption = null;

  // +1 Surveillance at rounds 4 and 7
  if (state.round === 4 || state.round === 7) {
    for (const team of state.teams) {
      team.tickets.surveillance += 1;
    }
  }

  // High Alert at round 8 (30:00 mark), Final 5 Minutes at round 9 (35:00+ mark)
  if (state.round >= 8) state.highAlertActive = true;
  if (state.round >= 9) state.finalFiveMinutesActive = true;

  const currentStep = state._privateMrX.pathHistory.length - 1;
  const category = drawPopupCategory(state.recentPopupCategories, rng, state.round);
  state.recentPopupCategories.push(category);

  let clue = null;
  let disruption = null;

  if (category === 'transport_disruption') {
    disruption = generateDisruption(graph, state.round, rng);
    state.currentDisruption = disruption;
    state.disruptionsHistory.push(disruption);
  } else if (category === 'unverified_tip') {
    const pTrue = state.constants.p_true?.[state.config.difficulty] ?? 0.55;
    clue = buildUnverifiedTip(graph, {
      trueStationId: state._privateMrX.stationId,
      stepIndex: currentStep,
      round: state.round,
      difficulty: state.config.difficulty,
      pTrue,
      rng,
    });
    state.publicClues.push({
      id: clue.id,
      round: state.round,
      stepIndex: currentStep,
      tier: clue.tier,
      reliability: 'unverified',
      confidence: clue.confidence,
      districts: clue.districts,
      label: clue.label,
      summary: clue.summary,
    });
  } else {
    const tier = selectPublicClueTier(state.round, state.constants, state.highAlertActive);
    clue = buildVerifiedClue(graph, {
      trueStationId: state._privateMrX.stationId,
      stepIndex: currentStep,
      round: state.round,
      requestedTier: tier,
      highAlert: state.highAlertActive,
      rng,
    });
    state.publicClues.push({
      id: clue.id,
      round: state.round,
      stepIndex: currentStep,
      tier: clue.tier,
      reliability: 'verified',
      confidence: clue.confidence,
      districts: clue.districts,
      label: clue.label,
      summary: clue.summary,
    });
    for (const t of state.teams) {
      t.verifiedClues.push({
        stepIndex: currentStep,
        candidateStations: clue.candidateStations,
      });
    }
    if (!skipCaseBoard) updateAllTeamCaseBoards(state, graph);
  }

  state.currentPopup = buildRoundPopup({
    round: state.round,
    category,
    clue,
    disruption,
    highAlert: state.highAlertActive,
    finalFiveMinutes: state.finalFiveMinutesActive && state.round === 10,
  });

  state.phase = PHASES.BRIEF;
  state.phaseEndsAt = now + getPhaseDurationMs(state, PHASES.BRIEF);

  saveRng(state, rng);
  state.version++;
  return state;
}

// =========================================================================
// FOUR SEPARATE ALLOW-LIST SERIALIZERS (Section 13)
// Never leak _privateMrX before GAME_OVER!
// =========================================================================

export function serializePublicState(state, { observerTeamId = null, forceShowAllTeams = false } = {}) {
  const graph = getCityGraph(state.config.preset);
  const observerTeam = observerTeamId ? state.teams.find((t) => t.id === observerTeamId) : null;
  const visMode = forceShowAllTeams ? 'all' : state.config.visibility;

  const ranked = rankTeams(state.teams);
  const rankById = new Map(ranked.map((t, idx) => [t.id, idx + 1]));

  const teamsPublic = state.teams.map((t) => {
    let stationVisible = true;
    if (
      visMode === 'within2' &&
      observerTeam &&
      t.id !== observerTeam.id &&
      observerTeam.stationId &&
      t.stationId &&
      state.phase !== PHASES.GAME_OVER
    ) {
      stationVisible = graph.distance(observerTeam.stationId, t.stationId) <= 2;
    }

    return {
      id: t.id,
      number: t.number,
      name: t.name,
      color: t.color,
      colorName: t.colorName,
      shape: t.shape,
      memberCount: t.members.length,
      members: t.members.map((pid) => ({
        id: pid,
        name: state.players[pid]?.name || pid,
        connected: Boolean(state.players[pid]?.connected),
        isBot: Boolean(state.players[pid]?.isBot),
      })),
      roles: assignTeamRoles(t, Math.max(1, state.round)),
      stationId: stationVisible ? t.stationId : null,
      trail: stationVisible ? t.trail.slice() : [],
      stationHidden: !stationVisible,
      score: t.score,
      rank: rankById.get(t.id),
      ready: t.ready,
      locked: Boolean(t.lockedPlan),
      stats: { ...t.stats },
    };
  });

  const payload = {
    version: state.version,
    roomCode: state.roomCode,
    config: { ...state.config },
    phase: state.phase,
    round: state.round,
    totalRounds: state.totalRounds,
    phaseEndsAt: state.phaseEndsAt,
    matchStartedAt: state.matchStartedAt,
    paused: state.paused,
    captures: state.captures,
    escapesRemaining: state.escapesRemaining,
    highAlertActive: state.highAlertActive,
    finalFiveMinutesActive: state.finalFiveMinutesActive,
    currentDisruption: state.currentDisruption,
    currentPopup: state.currentPopup,
    publicMoves: state.publicMoves.map((m) => ({
      round: m.round,
      stepIndex: m.stepIndex,
      transport: m.transport,
      wasCaptureEscape: Boolean(m.wasCaptureEscape),
      captureTeams: m.captureTeams || [],
    })),
    sightings: state.sightings.slice(),
    publicClues: state.publicClues.slice(),
    teams: teamsPublic,
    playerCount: Object.keys(state.players).length,
    winner: state.winner,
    hostLookedAtMrX: state.hostLookedAtMrX,
  };

  if (state.phase === PHASES.GAME_OVER) {
    payload.replay = serializeReplay(state);
  }

  return payload;
}

export function serializeTeamState(state, teamId, playerId = null) {
  const pub = serializePublicState(state, { observerTeamId: teamId });
  const team = state.teams.find((t) => t.id === teamId);
  if (!team) return { ...pub, myTeam: null };

  const graph = getCityGraph(state.config.preset);
  const legalMoves =
    team.stationId && state.phase !== PHASES.LOBBY
      ? getLegalTeamMoves(graph, team, state.currentDisruption)
      : [];

  return {
    ...pub,
    myPlayerId: playerId,
    myTeam: {
      id: team.id,
      number: team.number,
      name: team.name,
      color: team.color,
      shape: team.shape,
      stationId: team.stationId,
      tickets: { ...team.tickets },
      score: team.score,
      stats: { ...team.stats },
      roles: assignTeamRoles(team, Math.max(1, state.round)),
      captainId: getCaptainId(team, Math.max(1, state.round)),
      caseBoard: team.caseBoard,
      privateIntel: team.privateIntel.slice(-40),
      votes: { ...team.votes },
      lockedPlan: team.lockedPlan,
      prediction: team.prediction,
      notes: { ...team.notes },
      pins: team.pins.slice(),
      chat: team.chat.slice(-60),
      legalMoves,
    },
  };
}

export function serializeHostState(state, { revealMrX = false } = {}) {
  const pub = serializePublicState(state, { forceShowAllTeams: true });
  const playersHealth = Object.values(state.players).map((p) => ({
    id: p.id,
    name: p.name,
    teamId: p.teamId,
    isBot: p.isBot,
    connected: p.connected,
    pingMs: p.pingMs ?? null,
    lastSeen: p.lastSeen,
  }));

  const hostView = {
    ...pub,
    playersHealth,
    hostAuditLog: state.hostAuditLog.slice(-50),
    eventCount: state.eventLog.length,
  };

  if (revealMrX) {
    hostView.mrxPrivate = {
      stationId: state._privateMrX.stationId,
      tickets: { ...state._privateMrX.tickets },
      pathHistory: state._privateMrX.pathHistory.slice(),
      decisionLog: state._privateMrX.decisionLog.slice(-10),
    };
  }

  return hostView;
}

export function serializeReplay(state) {
  if (state.phase !== PHASES.GAME_OVER) {
    return { available: false };
  }
  return {
    available: true,
    mrxPathHistory: state._privateMrX.pathHistory.slice(),
    mrxDecisionLog: state._privateMrX.decisionLog.slice(),
    publicMoves: state.publicMoves.slice(),
    sightings: state.sightings.slice(),
    disruptions: state.disruptionsHistory.slice(),
    eventCount: state.eventLog.length,
    lastEventHash: state.eventLog[state.eventLog.length - 1]?.hash || null,
  };
}
