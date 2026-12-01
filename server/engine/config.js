import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const TUNED_CONSTANTS_PATH = path.resolve(__dirname, '../data/tuned_constants.json');

export const TEAM_CODENAMES = [
  'Alpha',
  'Bravo',
  'Charlie',
  'Delta',
  'Echo',
  'Foxtrot',
  'Golf',
  'Hotel',
  'India',
  'Juliet',
  'Kilo',
  'Lima',
];

export const TEAM_PALETTE = [
  { name: 'Amber', color: '#E69F00', shape: 'circle' },
  { name: 'Sky', color: '#56B4E9', shape: 'square' },
  { name: 'Emerald', color: '#009E73', shape: 'triangle' },
  { name: 'Gold', color: '#F0E442', shape: 'diamond' },
  { name: 'Cobalt', color: '#0072B2', shape: 'pentagon' },
  { name: 'Vermilion', color: '#D55E00', shape: 'hexagon' },
  { name: 'Orchid', color: '#CC79A7', shape: 'star' },
  { name: 'Teal', color: '#8DD3C7', shape: 'cross' },
  { name: 'Lavender', color: '#B39DDB', shape: 'octagon' },
  { name: 'Bronze', color: '#A1887F', shape: 'chevron' },
  { name: 'Lime', color: '#A3E635', shape: 'ring' },
  { name: 'Coral', color: '#FB7185', shape: 'shield' },
];

export const ROLES_ORDER = [
  'Captain',
  'Navigator',
  'Intelligence Analyst',
  'Strategist',
  'Operations Officer',
];

export const PHASE_DURATIONS_SEC = {
  BRIEF: 10,
  PLAN: 170, // 2:50
  LOCK_RESOLVE: 15,
  MRX_MOVES: 20,
  REPORT: 25,
};

export const TOTAL_ROUNDS = 10;

export const DEFAULT_TEAM_TICKETS = {
  taxi: 12,
  bus: 8,
  underground: 4,
  surveillance: 3,
  probe: 6,
  coordinate: 2,
};

export const BASE_TUNED_CONSTANTS = {
  2: {
    preset: 'central44',
    sightingRounds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    midpointSightingRound: 5,
    captureSightingDelay: 1,
    tierPrecisionBias: 3,
    clueOnEscape: true,
    reportClueEveryRounds: 1,
    probeWindowMoves: 3,
    avoidScale: { easy: 0.0, normal: 0.0, hard: 0.1 },
    riskScale: { easy: 0.1, normal: 0.9, hard: 1.4 },
    pressureTauBoost: { easy: 0.9, normal: 1.1, hard: 0 },
    p_true: { easy: 0.78, normal: 0.62, hard: 0.45 },
    d_start: { target: 2, min: 2, minCandidates: 6 },
    d_reloc: { target: 2, min: 2, minCandidates: 6 },
    mrxTickets: { taxi: 12, bus: 0, underground: 0, black: 0 },
    reachFloor: { easy: 0.0, normal: 0.68, hard: 0.85 },
    tau: { easy: 3.5, normal: 0.55, hard: 0.25 },
    weights: { A: 1.8, B: 0.15, C: 0.2, D: 0.15, E: 0.1, F: 0.1, G: 0.15 },
  },
  4: {
    preset: 'central44',
    sightingRounds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    midpointSightingRound: 5,
    captureSightingDelay: 1,
    tierPrecisionBias: 2,
    clueOnEscape: true,
    reportClueEveryRounds: 1,
    probeWindowMoves: 2,
    avoidScale: { easy: 0.0, normal: 0.04, hard: 0.28 },
    riskScale: { easy: 0.15, normal: 0.9, hard: 1.25 },
    pressureTauBoost: { easy: 0.5, normal: 0.9, hard: 0 },
    p_true: { easy: 0.74, normal: 0.58, hard: 0.40 },
    d_start: { target: 3, min: 2, minCandidates: 6 },
    d_reloc: { target: 2, min: 2, minCandidates: 6 },
    mrxTickets: { taxi: 12, bus: 2, underground: 0, black: 0 },
    reachFloor: { easy: 0.0, normal: 0.75, hard: 0.82 },
    tau: { easy: 3.0, normal: 0.40, hard: 0.28 },
    weights: { A: 2.0, B: 0.2, C: 0.25, D: 0.2, E: 0.15, F: 0.1, G: 0.2 },
  },
  6: {
    preset: 'central44',
    sightingRounds: [2, 4, 6, 8],
    midpointSightingRound: 5,
    captureSightingDelay: 1,
    tierPrecisionBias: 1,
    clueOnEscape: true,
    reportClueEveryRounds: 1,
    probeWindowMoves: 2,
    avoidScale: { easy: 0.0, normal: 0.08, hard: 0.45 },
    riskScale: { easy: 0.25, normal: 0.9, hard: 1.2 },
    pressureTauBoost: { easy: 0.3, normal: 0.8, hard: 0 },
    p_true: { easy: 0.70, normal: 0.55, hard: 0.40 },
    d_start: { target: 3, min: 2, minCandidates: 6 },
    d_reloc: { target: 2, min: 2, minCandidates: 6 },
    mrxTickets: { taxi: 13, bus: 5, underground: 1, black: 1 },
    reachFloor: { easy: 0.02, normal: 0.72, hard: 0.78 },
    tau: { easy: 2.2, normal: 0.36, hard: 0.22 },
    weights: { A: 2.5, B: 0.3, C: 0.35, D: 0.25, E: 0.2, F: 0.15, G: 0.3 },
  },
  8: {
    preset: 'extended60',
    sightingRounds: [2, 4, 6, 8],
    midpointSightingRound: 5,
    captureSightingDelay: 1,
    tierPrecisionBias: 0,
    clueOnEscape: true,
    reportClueEveryRounds: 1,
    probeWindowMoves: 2,
    avoidScale: { easy: 0.0, normal: 0.14, hard: 0.55 },
    riskScale: { easy: 0.3, normal: 0.9, hard: 1.15 },
    pressureTauBoost: { easy: 0.2, normal: 0.75, hard: 0 },
    p_true: { easy: 0.68, normal: 0.53, hard: 0.38 },
    d_start: { target: 4, min: 3, minCandidates: 6 },
    d_reloc: { target: 3, min: 2, minCandidates: 6 },
    mrxTickets: { taxi: 14, bus: 7, underground: 2, black: 1 },
    reachFloor: { easy: 0.04, normal: 0.70, hard: 0.76 },
    tau: { easy: 2.0, normal: 0.35, hard: 0.22 },
    weights: { A: 3.0, B: 0.5, C: 0.6, D: 0.4, E: 0.3, F: 0.2, G: 0.5 },
  },
  10: {
    preset: 'extended60',
    sightingRounds: [2, 5, 8],
    midpointSightingRound: 5,
    captureSightingDelay: 1,
    tierPrecisionBias: 0,
    clueOnEscape: true,
    reportClueEveryRounds: 1,
    probeWindowMoves: 2,
    avoidScale: { easy: 0.0, normal: 0.85, hard: 1.35 },
    riskScale: { easy: 0.45, normal: 0.95, hard: 1.25 },
    pressureTauBoost: { easy: 0.0, normal: 0.0, hard: 0 },
    p_true: { easy: 0.66, normal: 0.50, hard: 0.36 },
    d_start: { target: 4, min: 3, minCandidates: 6 },
    d_reloc: { target: 3, min: 2, minCandidates: 6 },
    mrxTickets: { taxi: 15, bus: 9, underground: 3, black: 2 },
    reachFloor: { easy: 0.08, normal: 0.45, hard: 0.65 },
    tau: { easy: 1.5, normal: 0.24, hard: 0.08 },
    weights: { A: 7.2, B: 1.1, C: 1.3, D: 0.9, E: 0.8, F: 0.25, G: 0.9 },
  },
  12: {
    preset: 'extended60',
    sightingRounds: [2, 5, 8],
    midpointSightingRound: 5,
    captureSightingDelay: 1,
    tierPrecisionBias: -1,
    clueOnEscape: true,
    reportClueEveryRounds: 2,
    probeWindowMoves: 2,
    avoidScale: { easy: 0.0, normal: 1.85, hard: 2.2 },
    riskScale: { easy: 0.5, normal: 1.2, hard: 1.5 },
    pressureTauBoost: { easy: 0.0, normal: 0.45, hard: 0 },
    p_true: { easy: 0.65, normal: 0.48, hard: 0.35 },
    d_start: { target: 4, min: 3, minCandidates: 6 },
    d_reloc: { target: 3, min: 2, minCandidates: 6 },
    mrxTickets: { taxi: 16, bus: 12, underground: 6, black: 4 },
    reachFloor: { easy: 0.1, normal: 0.65, hard: 0.82 },
    tau: { easy: 1.4, normal: 0.09, hard: 0.05 },
    weights: { A: 10.5, B: 1.6, C: 1.8, D: 1.2, E: 1.0, F: 0.25, G: 1.4 },
  },
};

let loadedTuned = null;

export function getTunedConstantsTable() {
  if (loadedTuned) return loadedTuned;
  try {
    if (fs.existsSync(TUNED_CONSTANTS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(TUNED_CONSTANTS_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        loadedTuned = parsed;
        return loadedTuned;
      }
    }
  } catch {
    // Fallback to BASE_TUNED_CONSTANTS
  }
  return BASE_TUNED_CONSTANTS;
}

export function reloadTunedConstants() {
  loadedTuned = null;
  return getTunedConstantsTable();
}

export function getConstantsForTeamCount(teamCount) {
  const table = getTunedConstantsTable();
  const keys = Object.keys(table)
    .map(Number)
    .filter((n) => !Number.isNaN(n))
    .sort((a, b) => a - b);
  let best = keys[0];
  let bestDiff = Math.abs(teamCount - best);
  for (const k of keys) {
    const diff = Math.abs(teamCount - k);
    if (diff < bestDiff) {
      best = k;
      bestDiff = diff;
    }
  }
  const entry = table[best] || BASE_TUNED_CONSTANTS[10];
  return JSON.parse(JSON.stringify(entry));
}

export function defaultVisibilityForTeams(teamCount) {
  return teamCount <= 6 ? 'all' : 'within2';
}

export function defaultPresetForTeams(teamCount) {
  return teamCount <= 6 ? 'central44' : 'extended60';
}
