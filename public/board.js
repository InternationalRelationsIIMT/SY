import { LondonMap, drawShapePath } from './map.js';

const $ = (id) => document.getElementById(id);
const map = new LondonMap($('bMapContainer'));

const board = {
  ws: null,
  state: null,
  graphLoadedPreset: null,
  serverOffsetMs: 0,
};

function teamBadge(t) {
  const p = drawShapePath(t.shape, 9);
  const inner = p
    ? `<path d="${p}" fill="${t.color}" stroke="#0A1428" stroke-width="1.5"/>`
    : `<circle r="9" fill="${t.color}" stroke="#0A1428" stroke-width="1.5"/>`;
  return `<svg width="24" height="24" viewBox="-12 -12 24 24">${inner}<text x="0" y="3.5" text-anchor="middle" font-size="9" font-weight="800" fill="#0A1428">${t.number}</text></svg>`;
}

function formatMMSS(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

async function attachRoom(code) {
  if (board.ws) board.ws.close();
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}`);
  board.ws = ws;

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'join_board', roomCode: code }));
  });

  ws.addEventListener('message', async (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.type === 'state_full') {
      if (typeof msg.serverNow === 'number') board.serverOffsetMs = msg.serverNow - Date.now();
      board.state = msg.state;
      if (board.graphLoadedPreset !== msg.state.config.preset) {
        const res = await fetch(`/api/graph/${msg.state.config.preset}`);
        if (res.ok) {
          map.setGraph(await res.json());
          board.graphLoadedPreset = msg.state.config.preset;
        }
      }
      renderBoard();
    }
  });
}

function renderBoard() {
  const st = board.state;
  if (!st) return;
  $('bRoomBadge').textContent = `ROOM ${st.roomCode}`;
  $('bPhase').textContent = st.paused ? 'PAUSED' : st.phase.replace('_', ' ');
  $('bRound').textContent = `R${st.round}/${st.totalRounds}`;
  $('bCaptures').textContent = `CAPTURES ${st.captures}/3`;
  $('bEscapes').textContent = st.escapesRemaining === 0 ? 'LAST LIFE' : `${st.escapesRemaining} ESCAPES`;

  const ranked = st.teams.slice().sort((a, b) => a.rank - b.rank);
  $('bScoreboard').innerHTML = ranked
    .map(
      (t) => `
      <div style="display:grid; grid-template-columns:30px 26px 1fr auto; align-items:center; gap:8px; padding:6px 8px; background:rgba(30,42,58,0.45); border-radius:6px; font-size:15px;">
        <span class="mono" style="color:var(--text-steel);">#${t.rank}</span>
        ${teamBadge(t)}
        <span style="font-weight:600;">${t.name}</span>
        <span class="mono" style="font-weight:700;">${t.score}</span>
      </div>
    `
    )
    .join('');

  $('bTicketLog').innerHTML = st.publicMoves
    .map(
      (m) =>
        `<span class="mono" style="padding:3px 8px; border:1px solid var(--border-strong); border-radius:4px;">R${m.round} ${m.transport.toUpperCase()}</span>`
    )
    .join('');

  $('bSightings').innerHTML = st.sightings
    .slice()
    .reverse()
    .map(
      (s) =>
        `<div class="intel-item"><span class="rel-verified">VERIFIED · R${s.round}</span> — ${s.stationName} (${s.district})</div>`
    )
    .join('');

  if (st.currentPopup && (st.phase === 'BRIEF' || st.currentPopup.category === 'capture_alert')) {
    $('bPopupBanner').classList.remove('hidden');
    $('bPopMeta').textContent = `${st.currentPopup.reliability === 'unverified' ? 'UNVERIFIED' : 'VERIFIED'} · ROUND ${st.currentPopup.round}`;
    $('bPopTitle').textContent = st.currentPopup.headline;
    $('bPopBody').textContent = st.currentPopup.body;
  } else {
    $('bPopupBanner').classList.add('hidden');
  }

  map.renderState(st);
}

setInterval(() => {
  const st = board.state;
  if (!st || !st.matchStartedAt) return;
  const now = Date.now() + board.serverOffsetMs;
  const totalMs = (40 * 60 * 1000) / (st.config.speedMultiplier || 1);
  $('bMatchClock').textContent = formatMMSS(st.matchStartedAt + totalMs - now);
}, 250);

$('bConnectBtn').addEventListener('click', () => {
  const c = $('bRoomInput').value.trim().toUpperCase();
  if (c) attachRoom(c);
});

const params = new URLSearchParams(location.search);
const initialRoom = params.get('room');
if (initialRoom) {
  $('bRoomInput').value = initialRoom.toUpperCase();
  attachRoom(initialRoom.toUpperCase());
} else {
  fetch('/api/info')
    .then((r) => r.json())
    .then((info) => {
      if (info.rooms?.length > 0) {
        $('bRoomInput').value = info.rooms[0].roomCode;
        attachRoom(info.rooms[0].roomCode);
      }
    })
    .catch(() => {});
}
