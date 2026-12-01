/**
 * Scoring engine: captures, assists, proximity cap, and proper Brier prediction scoring.
 */

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function scoreCapturePoints(kTeams, isFinalCapture) {
  const k = Math.max(1, kTeams);
  const base = Math.round(20 / Math.sqrt(k));
  const finalBonus = isFinalCapture ? Math.round(40 / Math.sqrt(k)) : 0;
  return { base, finalBonus, total: base + finalBonus };
}

/**
 * Evaluate Brier-based district prediction score.
 * @param {Object<string, number>} distributionPct Map of district -> percentage (0..100, summing to ~100)
 * @param {string} trueDistrict Mr. X's true district at START of the round
 * @param {string[]} allDistricts List of D districts in active preset
 */
export function scorePrediction(distributionPct, trueDistrict, allDistricts) {
  const D = allDistricts.length;
  if (!distributionPct || D <= 1) {
    return { brierScore: 1, skill: 0, points: 0 };
  }

  let totalPct = 0;
  for (const d of allDistricts) {
    const val = Number(distributionPct[d] ?? 0);
    if (Number.isFinite(val) && val > 0) totalPct += val;
  }

  // Normalize probabilities so they strictly sum to 1
  const probs = {};
  if (totalPct <= 0) {
    for (const d of allDistricts) probs[d] = 1 / D;
  } else {
    for (const d of allDistricts) {
      const val = Number(distributionPct[d] ?? 0);
      probs[d] = Number.isFinite(val) && val > 0 ? val / totalPct : 0;
    }
  }

  let bs = 0;
  for (const d of allDistricts) {
    const o = d === trueDistrict ? 1 : 0;
    const diff = probs[d] - o;
    bs += diff * diff;
  }

  const baselineBs = (D - 1) / D;
  const skill = 1 - bs / baselineBs;
  const points = Math.round(10 * clamp(skill, -0.2, 1));

  return {
    brierScore: Number(bs.toFixed(4)),
    skill: Number(skill.toFixed(4)),
    points,
  };
}

/**
 * Compute proximity bonuses for the round:
 * Up to 3 closest teams strictly within 2 hops (dist in {1, 2}, or <=2 after non-capture)
 * get +3 each round (ties at the 3rd-closest boundary share), capped at 15 total per team.
 */
export function computeProximityBonuses(teams, mrxStationId, graph) {
  const eligible = [];
  for (const team of teams) {
    const d = graph.distance(team.stationId, mrxStationId);
    if (d <= 2 && d > 0) {
      eligible.push({ team, dist: d });
    }
  }
  eligible.sort((a, b) => a.dist - b.dist);

  const awarded = [];
  if (eligible.length === 0) return awarded;

  const cutoffDist = eligible.length <= 3 ? eligible[eligible.length - 1].dist : eligible[2].dist;
  for (const item of eligible) {
    if (item.dist <= cutoffDist) {
      const currentTotal = item.team.stats.proximityPoints || 0;
      const room = Math.max(0, 15 - currentTotal);
      const pts = Math.min(3, room);
      if (pts > 0) {
        awarded.push({ teamId: item.team.id, points: pts, dist: item.dist });
      }
    }
  }
  return awarded;
}

/**
 * Rank teams for leaderboard: points desc, captures desc, assists desc, avg prediction skill desc.
 */
export function rankTeams(teams) {
  return teams
    .slice()
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if ((b.stats.captures || 0) !== (a.stats.captures || 0)) {
        return (b.stats.captures || 0) - (a.stats.captures || 0);
      }
      if ((b.stats.assists || 0) !== (a.stats.assists || 0)) {
        return (b.stats.assists || 0) - (a.stats.assists || 0);
      }
      return (b.stats.avgPredictionSkill || 0) - (a.stats.avgPredictionSkill || 0);
    });
}
