import { LondonMap } from './map.js';

const $ = (id) => document.getElementById(id);

const hostState = {
  ws: null,
  pin: '',
  roomCode: '',
  revealMrX: false,
  serverState: null,
  graphData: null,
  loadedPreset: null,
};

const map = new LondonMap($('hostMapBox'));

async function loadInfo() {
  try {
    const res = await fetch('/api/info');
    const info = await res.json();
    $('lanBanner').textContent = `Players on the same Wi-Fi open: ${info.lanUrl}  ·  Active rooms: ${info.rooms.length}/${info.maxRooms}`;
    if (!info.pinConfigured && !info.production) {
      $('btnClaimPin').classList.remove('hidden');
    } else {
      $('btnClaimPin').classList.add('hidden');
    }
    if (info.rooms.length > 0 && !$('attachRoomInput').value) {
      $('attachRoomInput').value = info.rooms[0].roomCode;
    }
  } catch {}
}

async function ensureGraph(preset) {
  if (hostState.loadedPreset === preset && hostState.graphData) return;
  const res = await fetch(`/api/graph/${preset}`);
  if (!res.ok) return;
  hostState.graphData = await res.json();
  hostState.loadedPreset = preset;
  map.setGraph(hostState.graphData);
}

function connectHostWs(roomCode) {
  if (hostState.ws) hostState.ws.close();
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}`);
  hostState.ws = ws;
  hostState.roomCode = roomCode;

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'join_host', roomCode, pin: hostState.pin }));
  });

  ws.addEventListener('message', async (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.type === 'error') {
      $('hostErrorMsg').textContent = msg.message;
      return;
    }
    if (msg.type === 'state_full') {
      $('hostErrorMsg').textContent = '';
      hostState.serverState = msg.state;
      await ensureGraph(msg.state.config.preset);
      renderHost();
    }
  });
}

function sendHost(obj) {
  if (hostState.ws && hostState.ws.readyState === WebSocket.OPEN) {
    hostState.ws.send(JSON.stringify(obj));
  }
}

function renderHost() {
  const st = hostState.serverState;
  if (!st) return;
  $('hostRoomPanel').classList.remove('hidden');
  $('hRoomCode').textContent = st.roomCode;
  $('hPhase').textContent = st.paused ? 'PAUSED' : st.phase;
  $('hStatsLine').textContent = `R${st.round}/${st.totalRounds} · Cap ${st.captures}/3 · Escapes ${st.escapesRemaining} · ${st.config.speedMultiplier}x`;
  $('boardLink').href = `/board?room=${encodeURIComponent(st.roomCode)}`;

  const nodeNames = Object.fromEntries((hostState.graphData?.nodes || []).map((n) => [n.id, n.name]));
  const healthById = {};
  for (const p of st.playersHealth || []) {
    if (!healthById[p.teamId]) healthById[p.teamId] = [];
    healthById[p.teamId].push(p);
  }

  $('hHealthBody').innerHTML = st.teams
    .map((t) => {
      const players = (healthById[t.id] || [])
        .map((p) => {
          const status = p.isBot ? 'BOT' : p.connected ? `${p.pingMs ?? 0}ms` : 'OFFLINE';
          const kickBtn = p.isBot
            ? ''
            : ` <button type="button" data-kick="${p.id}" style="background:none;border:none;color:var(--accent-crimson);cursor:pointer;font-size:11px;">[kick]</button>`;
          return `<span>${p.name} (${status})${kickBtn}</span>`;
        })
        .join(' · ');
      return `
        <tr style="border-bottom:1px solid var(--border-hairline);">
          <td style="padding:6px; font-weight:600; color:${t.color};">${t.number}. ${t.name}</td>
          <td style="padding:6px;">${nodeNames[t.stationId] || '—'}</td>
          <td style="padding:6px;" class="mono">${t.score}</td>
          <td style="padding:6px;" class="mono">${t.locked ? 'YES' : 'NO'}</td>
          <td style="padding:6px;">${players || '—'}</td>
        </tr>
      `;
    })
    .join('');

  $('hHealthBody').querySelectorAll('[data-kick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      sendHost({ type: 'host_kick_player', playerId: btn.getAttribute('data-kick') });
    });
  });

  if (st.mrxPrivate) {
    const mName = nodeNames[st.mrxPrivate.stationId] || st.mrxPrivate.stationId;
    const tk = st.mrxPrivate.tickets;
    $('hMrXBox').innerHTML = `
      <div style="color:var(--accent-crimson); font-weight:700;">TRUE POSITION: ${mName}</div>
      <div class="mono" style="margin-top:4px;">Tickets — Taxi:${tk.taxi} Bus:${tk.bus} UG:${tk.underground} Black:${tk.black}</div>
      <div class="mono" style="margin-top:4px;">Path: ${st.mrxPrivate.pathHistory.map((id) => nodeNames[id] || id).join(' → ')}</div>
    `;
  } else {
    $('hMrXBox').textContent =
      'Hidden by default. Revealing Mr. X permanently records an audit entry shown on the final results screen.';
  }

  $('hAuditList').innerHTML = (st.hostAuditLog || [])
    .slice()
    .reverse()
    .map((a) => `<div>${new Date(a.ts).toLocaleTimeString()} · ${a.action} · ${a.detail}</div>`)
    .join('');

  map.renderState(st);
}

$('btnClaimPin').addEventListener('click', async () => {
  const pin = $('hostPinInput').value.trim();
  const res = await fetch('/api/host/claim-pin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  const data = await res.json();
  if (!res.ok) $('hostErrorMsg').textContent = data.error;
  else {
    $('hostErrorMsg').textContent = 'Dev PIN claimed.';
    loadInfo();
  }
});

$('btnCreateRoom').addEventListener('click', async () => {
  hostState.pin = $('hostPinInput').value;
  const res = await fetch('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pin: hostState.pin,
      teamCount: Number($('cfgTeamCount').value),
      maxTeamSize: Number($('cfgTeamSize').value),
      difficulty: $('cfgDifficulty').value,
      speedMultiplier: Number($('cfgSpeed').value),
      smallTestMode: $('cfgSmallTest').checked,
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    $('hostErrorMsg').textContent = data.error;
    return;
  }
  $('attachRoomInput').value = data.roomCode;
  connectHostWs(data.roomCode);
  loadInfo();
});

$('btnAttachRoom').addEventListener('click', () => {
  hostState.pin = $('hostPinInput').value;
  const code = $('attachRoomInput').value.trim().toUpperCase();
  if (code) connectHostWs(code);
});

$('btnAddBots').addEventListener('click', () => sendHost({ type: 'host_add_bots', botsPerTeam: 2 }));
$('btnAutoBalance').addEventListener('click', () => sendHost({ type: 'host_auto_balance' }));
$('btnRandomAssign').addEventListener('click', () => sendHost({ type: 'host_random_assign' }));
$('btnStartMatch').addEventListener('click', () => sendHost({ type: 'host_start_match' }));
$('btnPauseMatch').addEventListener('click', () => sendHost({ type: 'host_toggle_pause' }));
$('btnToggleSpeed').addEventListener('click', () => {
  const next = hostState.serverState?.config?.speedMultiplier === 10 ? 1 : 10;
  sendHost({ type: 'host_set_speed', speedMultiplier: next });
});
$('btnRestartMatch').addEventListener('click', () => sendHost({ type: 'host_restart_match' }));
$('btnRevealMrX').addEventListener('click', () => {
  hostState.revealMrX = !hostState.revealMrX;
  sendHost({ type: 'host_toggle_mrx_view', reveal: hostState.revealMrX });
});

loadInfo();
