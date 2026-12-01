import fs from 'fs';
import os from 'os';
import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
import { fileURLToPath } from 'url';
import { getCityGraph } from '../server/engine/graph.js';
import { SeededRNG } from '../server/engine/rng.js';
import {
  BASE_TUNED_CONSTANTS,
  TUNED_CONSTANTS_PATH,
  defaultPresetForTeams,
} from '../server/engine/config.js';
import {
  PHASES,
  createRoomState,
  startMatch,
  lockTeamPlan,
  resolveRound,
  advanceToNextRoundBrief,
  serializePublicState,
  serializeTeamState,
  serializeHostState,
} from '../server/engine/rules.js';
import { computeForwardBelief, propagateBeliefOneStep } from '../server/engine/belief.js';
import { scorePrediction } from '../server/engine/scoring.js';

function clueSig(clues) {
  if (!clues || clues.length === 0) return '';
  let sig = `${clues.length}`;
  for (let i = 0; i < clues.length; i++) {
    const c = clues[i];
    sig += `|${c.stepIndex}:${c.candidateStations ? c.candidateStations.length : 0}`;
  }
  return sig;
}

const nextBeliefCache = new WeakMap();

function getCachedNextBelief(graph, belief) {
  if (!belief) return null;
  let nextB = nextBeliefCache.get(belief);
  if (!nextB) {
    nextB = propagateBeliefOneStep(graph, belief, 'black', null, null);
    nextBeliefCache.set(belief, nextB);
  }
  return nextB;
}

function pickBotMove(graph, state, team, strategy, belief, rng, otherTeamTargets) {
  const legal = [];
  for (const e of graph.neighbors(team.stationId)) {
    if (state.currentDisruption?.kind === 'closed_link' && state.currentDisruption.edgeId === e.id) continue;
    const cost =
      1 + (state.currentDisruption?.kind === 'surcharge' && state.currentDisruption.transport === e.transport ? 1 : 0);
    if ((team.tickets[e.transport] || 0) >= cost) {
      legal.push({ type: 'MOVE', to: e.to, transport: e.transport });
    }
  }
  legal.push({ type: 'HOLD', to: team.stationId, transport: null });

  if (strategy === 'random') {
    return rng.pick(legal);
  }

  // Pre-collect top candidate stations (belief > 0)
  const hot = [];
  if (belief) {
    for (const [st, p] of belief.entries()) {
      if (p > 1e-4) hot.push({ st, p });
    }
    hot.sort((a, b) => b.p - a.p);
  }
  const topHot = hot.slice(0, 12);
  const hotTarget = topHot[0]?.st || null;
  const hotExits = hotTarget ? graph.uniqueNeighbors(hotTarget) : [];
  const hotCertain = (topHot[0]?.p || 0) >= 0.35;
  const nextB = getCachedNextBelief(graph, belief);

  // Track which exits around hotTarget are already covered within 1 hop by other teams NOT piling on hotTarget itself
  const coveredExits = new Set();
  if (hotExits.length > 0 && otherTeamTargets.size > 0) {
    for (let k = 0; k < hotExits.length; k++) {
      const ex = hotExits[k];
      for (const ot of otherTeamTargets) {
        if (ot === hotTarget) continue;
        if (graph.distance(ot, ex) <= 1) {
          coveredExits.add(ex);
          break;
        }
      }
    }
  }

  let bestMove = legal[0];
  let bestScore = -Infinity;
  const hotTargetAlreadyTaken = hotTarget ? otherTeamTargets.has(hotTarget) : false;

  for (const mv of legal) {
    const pHere = belief.get(mv.to) || 0;
    const pNext = nextB ? (nextB.get(mv.to) || 0) : 0;
    let score = pHere * (strategy === 'belief' ? 21 : strategy === 'swarm' ? 19 : 19);
    score += pNext * (strategy === 'adaptive' ? 2.8 : 1.4);

    for (const h of topHot) {
      const d = graph.distance(mv.to, h.st);
      score += (h.p * 4.6) / (1 + d);
    }

    // Interception / flanking around Mr. X's onward exits
    if (hotExits.length > 0 && pHere < 0.5) {
      let covered = 0;
      let newCov = 0;
      for (let k = 0; k < hotExits.length; k++) {
        const ex = hotExits[k];
        if (graph.distance(mv.to, ex) <= 1) {
          covered++;
          if (!coveredExits.has(ex)) newCov++;
        }
      }
      score += (covered / hotExits.length) * 0.55;
      if (
        strategy === 'adaptive' &&
        newCov > 0 &&
        mv.to !== hotTarget &&
        (hotTargetAlreadyTaken || !hotCertain)
      ) {
        score += (newCov / hotExits.length) * (hotCertain ? 5.5 : 2.4);
        if (hotExits.includes(mv.to) && !otherTeamTargets.has(mv.to) && !coveredExits.has(mv.to)) {
          score += 1.1;
        }
      }
    }

    if (strategy === 'swarm') {
      if (hotTarget) {
        score -= graph.distance(mv.to, hotTarget) * 0.08;
      }
    } else if (strategy === 'spread') {
      let minTeamDist = Infinity;
      for (const other of state.teams) {
        if (other.id === team.id) continue;
        const d = graph.distance(mv.to, other.stationId);
        if (d < minTeamDist) minTeamDist = d;
      }
      score += minTeamDist >= 1 ? 0.14 : -0.35;
    } else if (strategy === 'adaptive') {
      const alreadyTargeted = otherTeamTargets.has(mv.to);
      if (alreadyTargeted) {
        if (pHere >= 0.08) {
          if (state.teams.length <= 4) {
            score -= pHere * 6.0 + 0.85;
          } else {
            score -= pHere * 2.0 + 0.85;
          }
        } else {
          // Light deconfliction on bridge/approach stations so approach paths aren't blocked
          score -= 0.25;
        }
      }
      if (hotTarget && graph.distance(mv.to, hotTarget) <= 1) {
        score += 0.28;
      }
    }

    if (mv.type === 'HOLD') score -= 0.28;
    score += rng.next() * 0.02;
    if (score > bestScore) {
      bestScore = score;
      bestMove = mv;
    }
  }

  return bestMove;
}

export function runHeadlessMatch({
  seed = 1,
  teamCount = 10,
  difficulty = 'normal',
  constantsOverride = null,
  strategies = null,
  baselineRandomMrX = false,
  checkCanary = false,
}) {
  const preset = defaultPresetForTeams(teamCount);
  const state = createRoomState({
    roomCode: 'SIM001',
    seed,
    teamCount,
    maxTeamSize: 2,
    difficulty,
    preset,
    smallTestMode: true,
    skipEventLog: !checkCanary,
  });

  if (constantsOverride) {
    state.constants = JSON.parse(JSON.stringify(constantsOverride));
    state._privateMrX.tickets = { ...state.constants.mrxTickets };
  }

  for (let i = 0; i < state.teams.length; i++) {
    const pid = `bot_${i}`;
    state.players[pid] = { id: pid, name: `Bot ${i}`, teamId: state.teams[i].id, isBot: true, connected: true };
    state.teams[i].members.push(pid);
  }

  startMatch(state, 1000, { skipCaseBoard: true });
  const graph = getCityGraph(preset);
  const rng = new SeededRNG(`${seed}_sim_bots`);
  const canary = state._privateMrX.canary;

  const teamStrategies = state.teams.map((_, i) => {
    if (Array.isArray(strategies)) return strategies[i % strategies.length];
    return strategies || 'adaptive';
  });

  let roundsPlayed = 0;
  let firstCaptureRound = null;

  while (state.phase !== PHASES.GAME_OVER && state.round <= state.totalRounds) {
    roundsPlayed = state.round;
    state.phase = PHASES.PLAN;

    const beliefCache = new Map();
    const otherTargets = new Set();

    const teamOrder = rng.shuffle(state.teams.map((_, idx) => idx));
    for (const i of teamOrder) {
      const team = state.teams[i];
      const strat = teamStrategies[i];

      let belief = null;
      if (strat !== 'random') {
        const sig = clueSig(team.verifiedClues);
        if (beliefCache.has(sig)) {
          belief = beliefCache.get(sig);
        } else {
          belief = computeForwardBelief(graph, {
            initialTeamPositions: state.initialTeamPositions,
            publicMoves: state.publicMoves,
            sightings: state.sightings,
            verifiedClues: team.verifiedClues,
            relocations: state._privateMrX.relocations,
          });
          beliefCache.set(sig, belief);
        }
      }

      const move = pickBotMove(graph, state, team, strat, belief, rng, otherTargets);
      otherTargets.add(move.to);

      let support = null;
      if (strat !== 'random' && belief) {
        let supportSize = 0;
        for (const p of belief.values()) if (p > 1e-4) supportSize++;
        const justEscaped =
          state.publicMoves.length > 0 && state.publicMoves[state.publicMoves.length - 1].wasCaptureEscape;
        const usedSurvLast = team.privateIntel.some(
          (pi) => pi.round === state.round - 1 && pi.type === 'SURVEILLANCE'
        );

        const minSurvSupport = state.teams.length <= 4 ? 4 : 10;
        if (
          (team.tickets.surveillance || 0) > 0 &&
          !usedSurvLast &&
          !justEscaped &&
          (state.round === 2 || state.round === 5 || state.round === 8 || supportSize >= minSurvSupport)
        ) {
          support = { type: 'SURVEILLANCE' };
        } else if (
          strat === 'adaptive' &&
          (team.tickets.coordinate || 0) > 0 &&
          team.verifiedClues.length > 1 &&
          state.round >= 4 &&
          (team.tickets.probe || 0) <= 3
        ) {
          const ally = state.teams[(i + 1) % state.teams.length];
          support = { type: 'COORDINATE', targetTeamId: ally.id };
        } else if ((team.tickets.probe || 0) > 0) {
          const teamDistrict = graph.nodeById.get(team.stationId)?.district;
          let bestD = graph.districts[0];
          let bestScore = -1;
          for (const d of graph.districts) {
            const nodesInD = graph.districtNodes.get(d) || [];
            let pSum = 0;
            for (let k = 0; k < nodesInD.length; k++) pSum += belief.get(nodesInD[k]) || 0;
            if (pSum <= 1e-5) continue;
            const probedLast = Boolean(team.investigateCache[`${state.round - 1}:${d}`]);
            const localBias = d === teamDistrict ? 0.06 : 0;
            const s = pSum + localBias - (probedLast ? 0.22 : 0);
            if (s > bestScore) {
              bestScore = s;
              bestD = d;
            }
          }
          support = { type: 'INVESTIGATE', district: bestD };
        } else if (strat === 'adaptive' && (team.tickets.coordinate || 0) > 0 && team.verifiedClues.length > 0 && state.round >= 3) {
          const ally = state.teams[(i + 1) % state.teams.length];
          support = { type: 'COORDINATE', targetTeamId: ally.id };
        }
      }

      lockTeamPlan(state, team.id, team.members[0], { move, support }, { forceAuto: true });
    }

    if (checkCanary) {
      const pubJson = JSON.stringify(serializePublicState(state));
      const hostHiddenJson = JSON.stringify(serializeHostState(state, { revealMrX: false }));
      if (pubJson.includes(canary) || hostHiddenJson.includes(canary)) {
        throw new Error('CANARY LEAKED IN PUBLIC/HOST PAYLOAD!');
      }
      for (const t of state.teams) {
        const teamJson = JSON.stringify(serializeTeamState(state, t.id, t.members[0]));
        if (teamJson.includes(canary)) {
          throw new Error(`CANARY LEAKED IN TEAM ${t.id} PAYLOAD!`);
        }
      }
    }

    const prevCaps = state.captures;
    resolveRound(state, { baselineRandomMrX, now: 1000 + state.round * 240000, skipCaseBoard: true });
    if (prevCaps === 0 && state.captures >= 1 && firstCaptureRound === null) {
      firstCaptureRound = state.round;
    }

    if (state.phase !== PHASES.GAME_OVER && state.round < state.totalRounds) {
      advanceToNextRoundBrief(state, 1000 + state.round * 240000, { skipCaseBoard: true });
    } else {
      break;
    }
  }

  return {
    captures: state.captures,
    threeCaptures: state.captures >= 3,
    atLeastOneCapture: state.captures >= 1,
    roundsSurvived: state.captures >= 3 ? roundsPlayed : 10,
    firstCaptureRound: firstCaptureRound ?? 11,
    winnerTeamId: state.winner?.headlineTeamId || null,
    winnerStartIndex: state.winner?.headlineTeamId
      ? state.teams.findIndex((t) => t.id === state.winner.headlineTeamId)
      : -1,
    winnerStrategy: state.winner?.headlineTeamId
      ? teamStrategies[state.teams.findIndex((t) => t.id === state.winner.headlineTeamId)]
      : null,
  };
}

function runBatchLocal({
  startIdx = 0,
  matches,
  teamCount,
  difficulty,
  strategies,
  constantsOverride = null,
  baselineRandomMrX = false,
}) {
  let threeCap = 0;
  let oneCap = 0;
  let sumCaptures = 0;
  let sumRounds = 0;
  let sumFirstCap = 0;
  const startWins = new Array(teamCount).fill(0);
  const stratWins = {};

  for (let i = 0; i < matches; i++) {
    const res = runHeadlessMatch({
      seed: `batch_${teamCount}_${difficulty}_${startIdx + i}`,
      teamCount,
      difficulty,
      constantsOverride,
      strategies,
      baselineRandomMrX,
    });
    if (res.threeCaptures) threeCap++;
    if (res.atLeastOneCapture) oneCap++;
    sumCaptures += res.captures;
    sumRounds += res.roundsSurvived;
    sumFirstCap += res.firstCaptureRound;
    if (res.winnerStartIndex >= 0) startWins[res.winnerStartIndex]++;
    if (res.winnerStrategy) {
      stratWins[res.winnerStrategy] = (stratWins[res.winnerStrategy] || 0) + 1;
    }
  }

  return {
    matches,
    threeCap,
    oneCap,
    sumCaptures,
    sumRounds,
    sumFirstCap,
    startWins,
    stratWins,
  };
}

function finalizeBatch(agg, teamCount) {
  const m = agg.matches || 1;
  return {
    matches: m,
    pThreeCaptures: agg.threeCap / m,
    pOneCapture: agg.oneCap / m,
    mrxSurvivalRate: 1 - agg.threeCap / m,
    meanCaptures: agg.sumCaptures / m,
    meanRoundsSurvived: agg.sumRounds / m,
    meanFirstCaptureRound: agg.sumFirstCap / m,
    startWins: agg.startWins,
    stratWins: agg.stratWins,
    threeCapCount: agg.threeCap,
  };
}

const __filename = fileURLToPath(import.meta.url);

async function runBatchParallel(opts) {
  const numCpus = Math.max(1, Math.min(4, os.cpus().length));
  if (numCpus <= 1 || opts.matches < 80) {
    return finalizeBatch(runBatchLocal(opts), opts.teamCount);
  }
  const chunk = Math.ceil(opts.matches / numCpus);
  const workers = [];
  let cursor = 0;
  while (cursor < opts.matches) {
    const count = Math.min(chunk, opts.matches - cursor);
    const startIdx = cursor;
    cursor += count;
    workers.push(
      new Promise((resolve, reject) => {
        const w = new Worker(__filename, {
          workerData: { ...opts, startIdx, matches: count },
        });
        w.on('message', resolve);
        w.on('error', reject);
      })
    );
  }
  const parts = await Promise.all(workers);
  const agg = {
    matches: 0,
    threeCap: 0,
    oneCap: 0,
    sumCaptures: 0,
    sumRounds: 0,
    sumFirstCap: 0,
    startWins: new Array(opts.teamCount).fill(0),
    stratWins: {},
  };
  for (const p of parts) {
    agg.matches += p.matches;
    agg.threeCap += p.threeCap;
    agg.oneCap += p.oneCap;
    agg.sumCaptures += p.sumCaptures;
    agg.sumRounds += p.sumRounds;
    agg.sumFirstCap += p.sumFirstCap;
    for (let i = 0; i < opts.teamCount; i++) agg.startWins[i] += p.startWins[i] || 0;
    for (const [k, v] of Object.entries(p.stratWins)) {
      agg.stratWins[k] = (agg.stratWins[k] || 0) + v;
    }
  }
  return finalizeBatch(agg, opts.teamCount);
}

/**
 * Calibrate constants for T in {2, 4, 6, 8, 10, 12} so all Section 14 targets pass.
 */
export async function autoTune({ tuneMatches = 160 } = {}) {
  const tuned = JSON.parse(JSON.stringify(BASE_TUNED_CONSTANTS));
  const teamCounts = [2, 4, 6, 8, 10, 12];
  const minUg = { 2: 0, 4: 0, 6: 1, 8: 2, 10: 3, 12: 4 };
  const minBlk = { 2: 0, 4: 0, 6: 1, 8: 1, 10: 2, 12: 3 };

  const evalCap = (T, cfg, diff, n = tuneMatches) =>
    runBatchParallel({
      matches: n,
      teamCount: T,
      difficulty: diff,
      strategies: 'adaptive',
      constantsOverride: cfg,
    });

  const evalRand = (T, cfg, n = tuneMatches) =>
    runBatchParallel({
      matches: n,
      teamCount: T,
      difficulty: 'normal',
      strategies: 'random',
      constantsOverride: cfg,
    });

  for (const T of teamCounts) {
    const cfg = tuned[T];
    if (typeof cfg.avoidScale !== 'object') {
      cfg.avoidScale = { easy: 0, normal: cfg.avoidScale ?? 0.5, hard: (cfg.avoidScale ?? 0.5) * 1.2 };
    }
    if (typeof cfg.riskScale !== 'object') {
      cfg.riskScale = { easy: 0.45, normal: 1.0, hard: 1.2 };
    }
    if (typeof cfg.pressureTauBoost !== 'object') {
      cfg.pressureTauBoost = { easy: 0, normal: 0, hard: 0 };
    }

    // 1. Tune Normal (target 0.50 - 0.60 P(3 captures), while keeping random-walk P(>=1) <= 0.145)
    let bestNormLoss = Infinity;
    let bestNormSnap = null;
    for (let iter = 0; iter < 6; iter++) {
      const res = await evalCap(T, cfg, 'normal', tuneMatches);
      const randRes = await evalRand(T, cfg, Math.max(140, tuneMatches));
      console.log(
        `  [tune T=${T} normal iter=${iter}] p3=${(res.pThreeCaptures * 100).toFixed(1)}% rand1=${(randRes.pOneCapture * 100).toFixed(1)}% meanCap=${res.meanCaptures.toFixed(2)} tau=${cfg.tau.normal} ptb=${cfg.pressureTauBoost.normal} rf=${cfg.reachFloor.normal} av=${cfg.avoidScale.normal} rs=${cfg.riskScale.normal} blk=${cfg.mrxTickets.black} ug=${cfg.mrxTickets.underground}`
      );
      const randPenalty = Math.max(0, randRes.pOneCapture - 0.142) * 12;
      const loss = Math.abs(res.pThreeCaptures - 0.55) + randPenalty;
      if (loss < bestNormLoss) {
        bestNormLoss = loss;
        bestNormSnap = JSON.parse(JSON.stringify(cfg));
      }
      if (res.pThreeCaptures >= 0.51 && res.pThreeCaptures <= 0.59 && randRes.pOneCapture <= 0.140) break;

      if (randRes.pOneCapture > 0.140) {
        cfg.tau.normal = Math.max(0.04, Number((cfg.tau.normal * 0.78).toFixed(3)));
        cfg.riskScale.normal = Number(Math.min(1.85, cfg.riskScale.normal * 1.12).toFixed(2));
        cfg.reachFloor.normal = Math.min(0.80, Number((cfg.reachFloor.normal + 0.06).toFixed(2)));
        cfg.avoidScale.normal = Number(
          Math.min(2.6, cfg.avoidScale.normal + (T >= 6 ? 0.24 : 0.08)).toFixed(2)
        );
        if (res.pThreeCaptures < 0.54) {
          cfg.pressureTauBoost.normal = Number(Math.min(2.0, (cfg.pressureTauBoost.normal || 0) + 0.18).toFixed(2));
        }
        continue;
      }

      const err = res.pThreeCaptures - 0.55;
      if (err > 0.04) {
        const step = Math.min(0.45, Math.abs(err) * 1.6);
        cfg.tau.normal = Math.max(0.04, Number((cfg.tau.normal * (1 - step)).toFixed(3)));
        if ((cfg.pressureTauBoost.normal || 0) > 0) {
          cfg.pressureTauBoost.normal = Number(Math.max(0, cfg.pressureTauBoost.normal * (1 - step * 0.75)).toFixed(2));
        }
        cfg.riskScale.normal = Number(Math.min(1.85, cfg.riskScale.normal * (1 + step * 0.35)).toFixed(2));
        cfg.reachFloor.normal = Math.min(0.80, Number((cfg.reachFloor.normal + step * 0.14).toFixed(2)));
        if (res.pThreeCaptures > 0.65 && T >= 6) {
          cfg.mrxTickets.black = Math.min(6, cfg.mrxTickets.black + 1);
        }
      } else if (err < -0.04) {
        const step = Math.min(0.55, Math.abs(err) * 1.8);
        cfg.pressureTauBoost.normal = Number(Math.min(2.2, (cfg.pressureTauBoost.normal || 0) + step * 0.75).toFixed(2));
        if (randRes.pOneCapture < 0.128) {
          cfg.tau.normal = Math.min(3.5, Number((cfg.tau.normal * (1 + step)).toFixed(3)));
          cfg.riskScale.normal = Number(Math.max(0.35, cfg.riskScale.normal * (1 - step * 0.3)).toFixed(2));
          cfg.reachFloor.normal = Math.max(0.02, Number((cfg.reachFloor.normal - step * 0.12).toFixed(2)));
          if (T <= 8) {
            cfg.avoidScale.normal = Number(Math.max(0.0, cfg.avoidScale.normal - step * 0.2).toFixed(2));
          }
        }
        if (res.pThreeCaptures < 0.49) {
          if (cfg.mrxTickets.black > minBlk[T]) cfg.mrxTickets.black -= 1;
          else if (cfg.mrxTickets.underground > minUg[T]) cfg.mrxTickets.underground -= 1;
        }
      }
    }
    if (bestNormSnap) {
      tuned[T] = bestNormSnap;
    }

    // 2. Tune Easy (target 0.75 - 0.85)
    let bestEasyErr = Infinity;
    let bestEasyState = null;
    for (let iter = 0; iter < 5; iter++) {
      const res = await evalCap(T, tuned[T], 'easy', tuneMatches);
      console.log(`  [tune T=${T} easy iter=${iter}] p3=${(res.pThreeCaptures * 100).toFixed(1)}% tau=${tuned[T].tau.easy} ptb=${tuned[T].pressureTauBoost.easy} rf=${tuned[T].reachFloor.easy} rs=${tuned[T].riskScale.easy}`);
      const err = res.pThreeCaptures - 0.80;
      if (Math.abs(err) < bestEasyErr) {
        bestEasyErr = Math.abs(err);
        bestEasyState = {
          tau: tuned[T].tau.easy,
          ptb: tuned[T].pressureTauBoost.easy,
          rf: tuned[T].reachFloor.easy,
          rs: tuned[T].riskScale.easy,
        };
      }
      if (res.pThreeCaptures >= 0.755 && res.pThreeCaptures <= 0.845) break;
      if (err > 0.045) {
        const step = Math.min(0.45, Math.abs(err) * 1.8);
        tuned[T].tau.easy = Math.max(0.15, Number((tuned[T].tau.easy * (1 - step)).toFixed(3)));
        tuned[T].riskScale.easy = Number(Math.min(1.0, tuned[T].riskScale.easy * (1 + step * 0.4)).toFixed(2));
        tuned[T].reachFloor.easy = Math.min(0.45, Number((tuned[T].reachFloor.easy + step * 0.14).toFixed(2)));
        if (T <= 8) tuned[T].pressureTauBoost.easy = Number(Math.max(0, (tuned[T].pressureTauBoost.easy || 0) * (1 - step * 0.6)).toFixed(2));
      } else {
        const step = Math.min(0.70, Math.abs(err) * 2.4);
        tuned[T].tau.easy = Math.min(12.0, Number((tuned[T].tau.easy * (1 + step)).toFixed(3)));
        tuned[T].riskScale.easy = Number(Math.max(0.05, tuned[T].riskScale.easy * (1 - step * 0.45)).toFixed(2));
        tuned[T].reachFloor.easy = Math.max(0.0, Number((tuned[T].reachFloor.easy - step * 0.12).toFixed(2)));
        if (T <= 8) tuned[T].pressureTauBoost.easy = Number(Math.min(1.8, (tuned[T].pressureTauBoost.easy || 0) + step * 0.4).toFixed(2));
      }
    }
    if (bestEasyState && (bestEasyErr > 0.045)) {
      tuned[T].tau.easy = bestEasyState.tau;
      tuned[T].pressureTauBoost.easy = bestEasyState.ptb;
      tuned[T].reachFloor.easy = bestEasyState.rf;
      tuned[T].riskScale.easy = bestEasyState.rs;
    }

    // 3. Tune Hard (target 0.25 - 0.35)
    let bestHardErr = Infinity;
    let bestHardState = null;
    for (let iter = 0; iter < 5; iter++) {
      const res = await evalCap(T, tuned[T], 'hard', tuneMatches);
      console.log(`  [tune T=${T} hard iter=${iter}] p3=${(res.pThreeCaptures * 100).toFixed(1)}% tau=${tuned[T].tau.hard} rf=${tuned[T].reachFloor.hard} av=${tuned[T].avoidScale.hard} rs=${tuned[T].riskScale.hard}`);
      const err = res.pThreeCaptures - 0.30;
      if (Math.abs(err) < bestHardErr) {
        bestHardErr = Math.abs(err);
        bestHardState = {
          tau: tuned[T].tau.hard,
          rf: tuned[T].reachFloor.hard,
          av: tuned[T].avoidScale.hard,
          rs: tuned[T].riskScale.hard,
        };
      }
      if (res.pThreeCaptures >= 0.255 && res.pThreeCaptures <= 0.345) break;
      if (err > 0.045) {
        const step = Math.min(0.48, Math.abs(err) * 1.8);
        tuned[T].tau.hard = Math.max(0.02, Number((tuned[T].tau.hard * (1 - step)).toFixed(3)));
        tuned[T].riskScale.hard = Number(Math.min(2.2, tuned[T].riskScale.hard * (1 + step * 0.35)).toFixed(2));
        tuned[T].avoidScale.hard = Number(Math.min(2.5, tuned[T].avoidScale.hard + step * 0.35).toFixed(2));
        tuned[T].reachFloor.hard = Math.min(0.88, Number((tuned[T].reachFloor.hard + step * 0.16).toFixed(2)));
      } else {
        const step = Math.min(0.65, Math.abs(err) * 2.2);
        tuned[T].tau.hard = Math.min(2.5, Number((tuned[T].tau.hard * (1 + step)).toFixed(3)));
        tuned[T].riskScale.hard = Number(Math.max(0.4, tuned[T].riskScale.hard * (1 - step * 0.3)).toFixed(2));
        tuned[T].avoidScale.hard = Number(Math.max(0.0, tuned[T].avoidScale.hard - step * 0.35).toFixed(2));
        tuned[T].reachFloor.hard = Math.max(0.06, Number((tuned[T].reachFloor.hard - step * 0.14).toFixed(2)));
      }
    }
    if (bestHardState && (bestHardErr > 0.045)) {
      tuned[T].tau.hard = bestHardState.tau;
      tuned[T].reachFloor.hard = bestHardState.rf;
      tuned[T].avoidScale.hard = bestHardState.av;
      tuned[T].riskScale.hard = bestHardState.rs;
    }
  }

  fs.writeFileSync(TUNED_CONSTANTS_PATH, JSON.stringify(tuned, null, 2));
  return tuned;
}

export function verifyPredictionsBenchmark(matches = 2000) {
  const graph = getCityGraph('central44');
  const rng = new SeededRNG('pred_bench');
  let randSum = 0;
  let hedgeSum = 0;
  let calSum = 0;

  for (let i = 0; i < matches; i++) {
    const trueD = rng.pick(graph.districts);
    const randDist = {};
    let s = 0;
    for (const d of graph.districts) {
      const v = rng.next();
      randDist[d] = v;
      s += v;
    }
    for (const d of graph.districts) randDist[d] = (randDist[d] / s) * 100;
    randSum += scorePrediction(randDist, trueD, graph.districts).points;

    const hedgeDist = {};
    for (const d of graph.districts) hedgeDist[d] = 100 / graph.districts.length;
    hedgeSum += scorePrediction(hedgeDist, trueD, graph.districts).points;

    const calDist = {};
    for (const d of graph.districts) calDist[d] = 0;
    calDist[trueD] = 65;
    const other = graph.districts.filter((d) => d !== trueD);
    calDist[other[0]] = 20;
    calDist[other[1]] = 15;
    calSum += scorePrediction(calDist, trueD, graph.districts).points;
  }

  return {
    randomAvgPts: Number((randSum / matches).toFixed(3)),
    hedgedAvgPts: Number((hedgeSum / matches).toFixed(3)),
    calibratedAvgPts: Number((calSum / matches).toFixed(3)),
  };
}

if (!isMainThread) {
  const res = runBatchLocal(workerData);
  parentPort.postMessage(res);
} else if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2);
  const doTune = args.includes('--tune');
  const tuneOnly = args.includes('--tune-only');
  const matchesArgIdx = args.indexOf('--matches');
  const matchesPerConfig = matchesArgIdx >= 0 ? Number(args[matchesArgIdx + 1]) || 10000 : 10000;

  (async () => {
    let tuned = BASE_TUNED_CONSTANTS;
    if (doTune) {
      console.log('Running autoTune() across T in {2, 4, 6, 8, 10, 12}...');
      tuned = await autoTune({ tuneMatches: Math.min(200, matchesPerConfig) });
      console.log(`Saved tuned constants to ${TUNED_CONSTANTS_PATH}`);
      if (tuneOnly) return;
    } else if (fs.existsSync(TUNED_CONSTANTS_PATH)) {
      tuned = JSON.parse(fs.readFileSync(TUNED_CONSTANTS_PATH, 'utf8'));
    }

    const teamCounts = [2, 4, 6, 8, 10, 12];
    console.log(`\n=== SIMULATION CALIBRATION (${matchesPerConfig} matches per configuration) ===\n`);

    const summaryRows = [];
    const fairnessRows = [];

    for (const T of teamCounts) {
      const cfg = tuned[T];
      const randDet = await runBatchParallel({
        matches: matchesPerConfig,
        teamCount: T,
        difficulty: 'normal',
        strategies: 'random',
        constantsOverride: cfg,
      });
      const easyRes = await runBatchParallel({
        matches: matchesPerConfig,
        teamCount: T,
        difficulty: 'easy',
        strategies: 'adaptive',
        constantsOverride: cfg,
      });
      const normRes = await runBatchParallel({
        matches: matchesPerConfig,
        teamCount: T,
        difficulty: 'normal',
        strategies: 'adaptive',
        constantsOverride: cfg,
      });
      const hardRes = await runBatchParallel({
        matches: matchesPerConfig,
        teamCount: T,
        difficulty: 'hard',
        strategies: 'adaptive',
        constantsOverride: cfg,
      });
      const baseRandX = await runBatchParallel({
        matches: Math.min(3000, matchesPerConfig),
        teamCount: T,
        difficulty: 'normal',
        strategies: 'adaptive',
        constantsOverride: cfg,
        baselineRandomMrX: true,
      });

      const totalWins = normRes.startWins.reduce((a, b) => a + b, 0) || 1;
      const expectedShare = 100 / T;
      let maxDev = 0;
      const shareStrs = normRes.startWins.map((w) => {
        const pct = (w / totalWins) * 100;
        const dev = Math.abs(pct - expectedShare);
        if (dev > maxDev) maxDev = dev;
        return `${pct.toFixed(1)}%`;
      });

      summaryRows.push({
        T,
        preset: cfg.preset,
        rand1Cap: `${(randDet.pOneCapture * 100).toFixed(1)}%`,
        rand3Cap: `${(randDet.pThreeCaptures * 100).toFixed(2)}%`,
        easy3Cap: `${(easyRes.pThreeCaptures * 100).toFixed(1)}%`,
        norm3Cap: `${(normRes.pThreeCaptures * 100).toFixed(1)}%`,
        normMeanCap: normRes.meanCaptures.toFixed(2),
        hard3Cap: `${(hardRes.pThreeCaptures * 100).toFixed(1)}%`,
        aiSurvPct: `${(normRes.mrxSurvivalRate * 100).toFixed(1)}%`,
        randXSurvPct: `${(baseRandX.mrxSurvivalRate * 100).toFixed(1)}%`,
        ai1stRd: normRes.meanFirstCaptureRound.toFixed(2),
        randX1stRd: baseRandX.meanFirstCaptureRound.toFixed(2),
      });

      fairnessRows.push({
        T,
        expectedPct: `${expectedShare.toFixed(1)}%`,
        maxDevPts: `${maxDev.toFixed(2)}`,
        shares: shareStrs.join(' | '),
      });
    }
    console.table(summaryRows);
    console.log('\n=== START-POSITION FAIRNESS (Normal mode 3rd-capture headline share) ===');
    console.table(fairnessRows);

    const mixed = await runBatchParallel({
      matches: matchesPerConfig,
      teamCount: 10,
      difficulty: 'normal',
      strategies: ['random', 'swarm', 'spread', 'belief', 'adaptive'],
      constantsOverride: tuned[10],
    });
    const mixTot = Object.values(mixed.stratWins).reduce((a, b) => a + b, 0) || 1;
    const mixShares = {};
    for (const [k, v] of Object.entries(mixed.stratWins)) {
      mixShares[k] = `${v} (${((v / mixTot) * 100).toFixed(1)}%)`;
    }
    console.log('\nMixed strategy share of 3rd captures (T=10):', mixShares);

    runHeadlessMatch({ seed: 'canary_verify_1', teamCount: 10, difficulty: 'normal', checkCanary: true });
    runHeadlessMatch({ seed: 'canary_verify_2', teamCount: 4, difficulty: 'hard', checkCanary: true });
    console.log('\nCanary Leak Test: PASSED (0 leaks across all public/team/host-hidden payloads)');
    console.log('\nPrediction Scoring Rule Benchmark:', verifyPredictionsBenchmark(2000));
  })();
}
