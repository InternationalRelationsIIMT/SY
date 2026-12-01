/**
 * Optional, strictly bounded Anthropic Claude integration using built-in fetch (no SDK).
 * - Never receives Mr. X's true station, other teams' private data, or chat.
 * - 3-second timeout with deterministic fallback.
 * - Rejects narrator output mentioning any district, station, or number not in the payload.
 */

const DEFAULT_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5';
const TIMEOUT_MS = 3000;

function extractJson(text) {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

export function validateNarratorOutput(parsed, allowedDistricts, allGraphDistricts, allGraphStationNames) {
  if (!parsed || typeof parsed !== 'object') return false;
  const { headline, body } = parsed;
  if (typeof headline !== 'string' || typeof body !== 'string') return false;
  if (headline.length < 4 || headline.length > 80) return false;
  if (body.length < 10 || body.length > 260) return false;

  const combined = `${headline} ${body}`;
  const combinedLower = combined.toLowerCase();
  const allowedLower = new Set((allowedDistricts || []).map((d) => d.toLowerCase()));

  // Reject any unlisted district
  for (const d of allGraphDistricts) {
    const dl = d.toLowerCase();
    if (combinedLower.includes(dl) && !allowedLower.has(dl)) {
      return false;
    }
  }

  // Reject any station name (stations are never named in narrator popups unless exact match in district name)
  for (const st of allGraphStationNames) {
    const sl = st.toLowerCase();
    if (combinedLower.includes(sl) && !allowedLower.has(sl)) {
      return false;
    }
  }

  // Reject any digits/numbers not in payload
  if (/\d/.test(combined)) {
    return false;
  }

  return true;
}

export async function narratePopupWithClaude(payload, graph, fallbackPopup) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fallbackPopup;

  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const promptPayload = {
      category: payload.category,
      tier: payload.tier || 'T2',
      districts: payload.districts || [],
      reliability: payload.reliability || 'verified',
      tone: payload.tone || 'restrained noir police intelligence',
    };

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 180,
        system:
          'You write brief Scotland Yard radio dispatch bulletins. Output ONLY JSON {"headline":"...","body":"..."}. Never invent numbers, station names, or districts outside the provided districts array. Keep headline <= 65 chars and body <= 200 chars.',
        messages: [
          {
            role: 'user',
            content: JSON.stringify(promptPayload),
          },
        ],
      }),
    });

    if (!res.ok) return fallbackPopup;
    const data = await res.json();
    const text = data?.content?.[0]?.text || '';
    const parsed = extractJson(text);

    const allStations = graph.nodes.map((n) => n.name);
    if (!validateNarratorOutput(parsed, promptPayload.districts, graph.districts, allStations)) {
      return fallbackPopup;
    }

    return {
      ...fallbackPopup,
      headline: parsed.headline.trim(),
      body: parsed.body.trim(),
    };
  } catch {
    return fallbackPopup;
  } finally {
    clearTimeout(timer);
  }
}

export async function adviseMrXMoveWithClaude(topCandidates) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey || !Array.isArray(topCandidates) || topCandidates.length === 0) {
    return null;
  }

  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const candidatesView = topCandidates.slice(0, 4).map((c) => ({
      id: c.id,
      transport: c.transport,
      score: c.score,
    }));

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 60,
        system: 'Pick one tactical move id from the provided candidates. Output ONLY JSON {"id":"..."}.',
        messages: [{ role: 'user', content: JSON.stringify(candidatesView) }],
      }),
    });

    if (!res.ok) return null;
    const data = await res.json();
    const parsed = extractJson(data?.content?.[0]?.text || '');
    if (!parsed || typeof parsed.id !== 'string') return null;

    const valid = topCandidates.find((c) => c.id === parsed.id);
    return valid ? valid.id : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
