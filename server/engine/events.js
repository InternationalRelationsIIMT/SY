import crypto from 'crypto';

export const POPUP_CATEGORIES = [
  'police_radio',
  'eyewitness_report',
  'cctv_intelligence',
  'transport_disruption',
  'suspicious_activity',
  'police_alert',
  'unverified_tip',
  'emergency_intelligence',
];

const CATEGORY_WEIGHTS = {
  police_radio: 16,
  eyewitness_report: 15,
  cctv_intelligence: 16,
  transport_disruption: 14,
  suspicious_activity: 13,
  police_alert: 10,
  unverified_tip: 12,
  emergency_intelligence: 8,
};

export function hashEventRecord(seq, ts, prevHash, type, payload) {
  const canonical = JSON.stringify({ seq, ts, prevHash, type, payload });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function appendEvent(log, type, payload, ts = Date.now()) {
  const seq = log.length + 1;
  const prevHash = log.length > 0 ? log[log.length - 1].hash : '0'.repeat(64);
  const hash = hashEventRecord(seq, ts, prevHash, type, payload);
  const entry = { seq, ts, type, payload, prevHash, hash };
  log.push(entry);
  return entry;
}

export function verifyEventLog(log) {
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
    const expectedPrev = i > 0 ? log[i - 1].hash : '0'.repeat(64);
    if (e.prevHash !== expectedPrev) {
      return { ok: false, failedSeq: e.seq, reason: 'prevHash mismatch' };
    }
    const expectedHash = hashEventRecord(e.seq, e.ts, e.prevHash, e.type, e.payload);
    if (e.hash !== expectedHash) {
      return { ok: false, failedSeq: e.seq, reason: 'hash mismatch' };
    }
  }
  return { ok: true, count: log.length };
}

/**
 * Pick next popup category using a weighted bag with no repeat within the last 3 events.
 */
export function drawPopupCategory(recentCategories, rng, round) {
  const forbidden = new Set(recentCategories.slice(-3));
  const pool = POPUP_CATEGORIES.filter((c) => !forbidden.has(c));
  const candidates = pool.length > 0 ? pool : POPUP_CATEGORIES;

  // Weight adjustments by round context
  let total = 0;
  const weighted = candidates.map((cat) => {
    let w = CATEGORY_WEIGHTS[cat] || 10;
    if (round === 1 && cat === 'transport_disruption') w = 4;
    if (round >= 8 && cat === 'emergency_intelligence') w += 8;
    total += w;
    return { cat, w };
  });

  let r = rng.next() * total;
  for (const item of weighted) {
    r -= item.w;
    if (r <= 0) return item.cat;
  }
  return weighted[weighted.length - 1].cat;
}

/**
 * Generate a transport disruption affecting all units including Mr. X for one round.
 */
export function generateDisruption(graph, round, rng) {
  const mode = rng.chance(0.55) ? 'closed_link' : 'surcharge';
  if (mode === 'closed_link') {
    const edge = rng.pick(graph.edges);
    const fromNode = graph.nodeById.get(edge.from);
    const toNode = graph.nodeById.get(edge.to);
    return {
      round,
      kind: 'closed_link',
      edgeId: edge.id,
      transport: edge.transport,
      fromName: fromNode.name,
      toName: toNode.name,
      districts: Array.from(new Set([fromNode.district, toNode.district])),
      description: `${edge.transport.toUpperCase()} link closed between ${fromNode.name} and ${toNode.name} for Round ${round}.`,
    };
  }
  const transport = rng.pick(['taxi', 'bus', 'underground']);
  return {
    round,
    kind: 'surcharge',
    transport,
    extraCost: 1,
    districts: [],
    description: `Network surge: ${transport.toUpperCase()} travel costs +1 ticket for Round ${round} (all units).`,
  };
}

/**
 * Build deterministic fallback popup payload (used directly or if Claude narration is disabled/unavailable).
 */
export function buildRoundPopup({
  round,
  category,
  clue,
  disruption,
  highAlert,
  finalFiveMinutes,
}) {
  if (finalFiveMinutes) {
    return {
      id: `popup_r${round}_final5`,
      round,
      category: 'final_five_minutes',
      headline: 'FINAL FIVE MINUTES — CITYWIDE LOCKDOWN',
      body: clue
        ? `${clue.summary} All units maintain maximum intercept readiness.`
        : 'Final five minutes remaining. Precision sweeps active across Greater London.',
      mapHighlight: clue?.districts || [],
      reliability: clue?.reliability || 'verified',
      minShowMs: 2500,
      durationMs: 7000,
    };
  }

  if (category === 'transport_disruption' && disruption) {
    return {
      id: `popup_r${round}_disrupt`,
      round,
      category: 'transport_disruption',
      headline: 'METROPOLITAN TRANSIT DISRUPTION',
      body: disruption.description,
      mapHighlight: disruption.districts || [],
      reliability: 'verified',
      disruption,
      minShowMs: 2500,
      durationMs: 7500,
    };
  }

  if (category === 'unverified_tip' && clue) {
    return {
      id: `popup_r${round}_tip`,
      round,
      category: 'unverified_tip',
      headline: 'UNVERIFIED FIELD REPORT',
      body: `${clue.summary} Treat with caution — source not corroborated.`,
      mapHighlight: clue.districts || [],
      reliability: 'unverified',
      minShowMs: 2500,
      durationMs: 7000,
    };
  }

  const headlines = {
    police_radio: 'SCOTLAND YARD DISPATCH',
    eyewitness_report: 'VERIFIED EYEWITNESS CORROBORATION',
    cctv_intelligence: 'CCTV CORRIDOR INTERCEPT',
    suspicious_activity: 'SUSPICIOUS TRANSIT PATTERN',
    police_alert: highAlert ? 'HIGH ALERT — PRECISION SWEEP' : 'METROPOLITAN POLICE ALERT',
    emergency_intelligence: 'EMERGENCY INTELLIGENCE BULLETIN',
  };

  return {
    id: `popup_r${round}_${category}`,
    round,
    category,
    headline: headlines[category] || 'INTELLIGENCE BRIEFING',
    body: clue
      ? clue.summary
      : `Round ${round} surveillance sweep active across central sectors.`,
    mapHighlight: clue?.districts || [],
    reliability: clue?.reliability || 'verified',
    minShowMs: 2500,
    durationMs: 7000,
  };
}
