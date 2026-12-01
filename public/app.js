import { LondonMap, drawShapePath } from './map.js';
import { SoundEngine } from './audio.js';

const sound = new SoundEngine();

const appState = {
  ws: null,
  token: null,
  playerId: null,
  teamId: null,
  roomCode: null,
  serverOffsetMs: 0,
  pingMs: null,
  graphData: null,
  loadedPreset: null,
  serverState: null,
  lastPopupId: null,
  lastCaptureCount: 0,
  selectedStationId: null,
  replayStep: null,
  replayPlaying: false,
  openingShown: false,
  modalType: null, // 'rules' | 'predict' | 'popup' | 'gameover' | 'pin'
  predictionDraft: {},
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatMMSS(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function teamIconSvg(shape, color, num, size = 20) {
  const p = drawShapePath(shape, 9);
  const inner = p
    ? `<path d="${p}" fill="${color}" stroke="#0A1428" stroke-width="1.5"/>`
    : `<circle r="9" fill="${color}" stroke="#0A1428" stroke-width="1.5"/>`;
  return `<svg width="${size}" height="${size}" viewBox="-12 -12 24 24" aria-hidden="true">${inner}<text x="0" y="3.5" text-anchor="middle" font-size="9" font-weight="800" fill="#0A1428">${num}</text></svg>`;
}

const map = new LondonMap($('mapContainer'), {
  onStationSelect: (node, legalAtStation) => {
    appState.selectedStationId = node.id;
    if (legalAtStation.length > 0) {
      const mv = legalAtStation[0];
      const sel = $('moveSelect');
      const val = `${mv.to}:${mv.transport}`;
      if (Array.from(sel.options).some((o) => o.value === val)) {
        sel.value = val;
      }
    }
    render();
  },
  onStationHover: (node, evt, legalAtStation) => {
    const tip = $('mapTooltip');
    if (!node) {
      tip.classList.add('hidden');
      return;
    }
    const notes = appState.serverState?.myTeam?.notes || {};
    const note = notes[node.id] ? `<div style="color:var(--accent-amber); margin-top:4px;">Note: ${escapeHtml(notes[node.id])}</div>` : '';
    const legalStr =
      legalAtStation.length > 0
        ? `<div style="color:var(--accent-blue); margin-top:4px;">Legal: ${legalAtStation.map((m) => m.transport.toUpperCase()).join(', ')}</div>`
        : '';
    tip.innerHTML = `
      <div style="font-weight:600;">${escapeHtml(node.name)} ${node.isUnderground ? '· UG' : ''}</div>
      <div style="color:var(--text-steel); font-size:11px;">${escapeHtml(node.district)}</div>
      ${legalStr}
      ${note}
    `;
    const rect = $('mapContainer').getBoundingClientRect();
    tip.style.left = `${Math.min(rect.width - 230, evt.clientX - rect.left + 14)}px`;
    tip.style.top = `${Math.min(rect.height - 90, evt.clientY - rect.top + 14)}px`;
    tip.classList.remove('hidden');
  },
  onTogglePin: (stationId) => {
    openPinModal(stationId);
  },
});

async function ensureGraphLoaded(preset) {
  if (appState.loadedPreset === preset && appState.graphData) return;
  const res = await fetch(`/api/graph/${preset}`);
  if (!res.ok) return;
  appState.graphData = await res.json();
  appState.loadedPreset = preset;
  map.setGraph(appState.graphData);
}

async function fetchActiveRooms() {
  try {
    const res = await fetch('/api/info');
    if (!res.ok) return;
    const info = await res.json();
    const listEl = $('activeRoomsList');
    if (!info.rooms || info.rooms.length === 0) {
      listEl.textContent = 'No active rooms yet. Ask your host to create a room at /host.';
      return;
    }
    listEl.innerHTML = info.rooms
      .map(
        (r) =>
          `<button type="button" class="btn btn-ghost" data-pick-room="${escapeHtml(r.roomCode)}" style="justify-content:space-between; width:100%;">
            <span class="mono" style="font-weight:600;">${escapeHtml(r.roomCode)}</span>
            <span>${escapeHtml(r.phase)} · ${r.playerCount} detectives · ${r.teamCount} teams</span>
          </button>`
      )
      .join('');
    listEl.querySelectorAll('[data-pick-room]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('roomCodeInput').value = btn.getAttribute('data-pick-room');
      });
    });
  } catch {}
}

function connectWs(onOpenCallback = null) {
  if (appState.ws && (appState.ws.readyState === WebSocket.OPEN || appState.ws.readyState === WebSocket.CONNECTING)) {
    if (appState.ws.readyState === WebSocket.OPEN && onOpenCallback) onOpenCallback();
    return;
  }

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}`);
  appState.ws = ws;

  ws.addEventListener('open', () => {
    $('reconnectBanner').classList.add('hidden');
    if (appState.token && appState.roomCode) {
      sendWs({ type: 'join_room', roomCode: appState.roomCode, token: appState.token });
    } else if (onOpenCallback) {
      onOpenCallback();
    }
  });

  ws.addEventListener('message', async (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.type === 'pong') {
      const rtt = Date.now() - msg.clientTs;
      appState.pingMs = rtt;
      appState.serverOffsetMs = msg.serverNow + rtt / 2 - Date.now();
      $('pingIndicator').textContent = `${rtt} ms`;
      return;
    }

    if (msg.type === 'error') {
      showToast('Command Notice', msg.message, 'unverified');
      return;
    }

    if (msg.type === 'joined') {
      appState.token = msg.token;
      appState.playerId = msg.playerId;
      appState.teamId = msg.teamId;
      appState.roomCode = msg.roomCode;
      return;
    }

    if (msg.type === 'state_full') {
      if (typeof msg.serverNow === 'number') {
        appState.serverOffsetMs = msg.serverNow - Date.now();
      }
      const prevPhase = appState.serverState?.phase;
      appState.serverState = msg.state;
      await ensureGraphLoaded(msg.state.config.preset);

      if (prevPhase && prevPhase !== 'LOBBY' && msg.state.phase === 'LOBBY') {
        appState.openingShown = false;
        appState.lastCaptureCount = 0;
        appState.lastPopupId = null;
        appState.replayStep = null;
        if (appState.modalType) closeModal();
      }
      if (prevPhase === 'LOBBY' && msg.state.phase !== 'LOBBY' && !appState.openingShown) {
        appState.openingShown = true;
        showOpeningSequence();
      }
      if (msg.state.captures > appState.lastCaptureCount) {
        appState.lastCaptureCount = msg.state.captures;
        sound.playCaptureSiren();
      }
      if (msg.state.phase === 'GAME_OVER' && prevPhase !== 'GAME_OVER') {
        sound.playVictory();
        appState.replayStep = (msg.state.replay?.mrxPathHistory?.length || 1) - 1;
        openGameOverModal();
      }

      handlePopupTransitions(prevPhase, msg.state);
      render();
    }
  });

  ws.addEventListener('close', () => {
    if (appState.roomCode) {
      $('reconnectBanner').classList.remove('hidden');
      setTimeout(() => connectWs(), 1500);
    }
  });
}

function sendWs(obj) {
  if (appState.ws && appState.ws.readyState === WebSocket.OPEN) {
    appState.ws.send(JSON.stringify(obj));
  }
}

setInterval(() => {
  if (appState.ws && appState.ws.readyState === WebSocket.OPEN) {
    sendWs({ type: 'ping', ts: Date.now(), rtt: appState.pingMs });
  }
}, 5000);

function handlePopupTransitions(prevPhase, st) {
  const popup = st.currentPopup;
  if (st.phase === 'GAME_OVER') {
    if (popup) appState.lastPopupId = popup.id;
    return;
  }
  if (!popup || popup.id === appState.lastPopupId) {
    if (st.phase === 'PLAN' && appState.modalType === 'popup') {
      closeModal(); // Popups NEVER block PLAN time
    }
    return;
  }
  appState.lastPopupId = popup.id;
  sound.playRadioStatic();

  if (st.phase === 'BRIEF' || popup.category === 'capture_alert') {
    openPopupModal(popup);
  } else if (st.phase === 'PLAN') {
    showToast(popup.headline, popup.body, popup.reliability);
  }
}

function showToast(title, body, reliability = 'verified') {
  const stack = $('toastStack');
  const card = document.createElement('div');
  card.className = 'toast-card';
  const relLabel = reliability === 'unverified' ? 'UNVERIFIED' : 'VERIFIED';
  card.innerHTML = `
    <div style="font-size:11px; color:${reliability === 'unverified' ? 'var(--accent-amber)' : 'var(--accent-blue)'}; font-weight:700;">${relLabel} · LIVE INTEL</div>
    <div style="font-weight:600; margin:2px 0;">${escapeHtml(title)}</div>
    <div style="font-size:12px; color:var(--text-steel);">${escapeHtml(body)}</div>
  `;
  stack.appendChild(card);
  setTimeout(() => card.remove(), 7500);
}

function showOpeningSequence() {
  openModal(
    'opening',
    `
      <div style="text-align:center; padding:18px 8px;">
        <div style="font-size:12px; letter-spacing:0.14em; color:var(--accent-amber); margin-bottom:10px;">PROTOCOL INITIATED</div>
        <h2 class="display-title" style="margin:0 0 10px; font-size:28px;">SCOTLAND YARD HAS ACTIVATED.</h2>
        <p id="openingSub" style="color:var(--text-steel); font-size:15px; margin:0 0 18px;">MR. X IS ON THE MOVE.</p>
        <button id="btnCloseOpening" class="btn btn-primary">Enter Operations Map</button>
      </div>
    `
  );
  $('btnCloseOpening')?.addEventListener('click', closeModal);
  setTimeout(() => {
    if (appState.modalType === 'opening') closeModal();
  }, 4500);
}

function openPopupModal(popup) {
  const isUnverified = popup.reliability === 'unverified';
  const isCapture = popup.category === 'capture_alert';
  const badgeColor = isCapture
    ? 'var(--accent-crimson)'
    : isUnverified
    ? 'var(--accent-amber)'
    : 'var(--accent-blue)';
  const relText = isUnverified ? 'UNVERIFIED REPORT' : 'VERIFIED INTELLIGENCE';

  openModal(
    'popup',
    `
      <div>
        <div style="font-size:11px; font-weight:700; letter-spacing:0.08em; color:${badgeColor}; margin-bottom:6px;">
          ${relText} · ROUND ${popup.round}
        </div>
        <h2 class="display-title" style="margin:0 0 10px; font-size:24px;">${escapeHtml(popup.headline)}</h2>
        <p style="font-size:14px; line-height:1.6; color:var(--text-ivory); margin:0 0 14px;">${escapeHtml(popup.body)}</p>
        ${
          popup.mapHighlight?.length
            ? `<div style="font-size:12px; color:var(--text-steel); margin-bottom:16px;">Sector focus: ${escapeHtml(popup.mapHighlight.join(' · '))}</div>`
            : ''
        }
        <div style="display:flex; justify-content:flex-end;">
          <button id="btnDismissPopup" class="btn btn-primary" disabled>Wait 2.5s...</button>
        </div>
      </div>
    `
  );

  const btn = $('btnDismissPopup');
  setTimeout(() => {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Acknowledge';
      btn.addEventListener('click', closeModal);
    }
  }, popup.minShowMs || 2500);
}

function openRulesModal() {
  openModal(
    'rules',
    `
      <div>
        <h2 class="display-title" style="margin:0 0 12px; font-size:24px;">Operational Rules & Protocol</h2>
        <div style="display:flex; flex-direction:column; gap:10px; font-size:13px; color:var(--text-steel); line-height:1.6;">
          <p style="margin:0;"><strong style="color:var(--text-ivory);">Objective:</strong> All human teams are detectives hunting an AI-controlled Mr. X across 10 rounds (40:00). Mr. X has <strong>two escapes</strong>. Capturing him the <strong>third time</strong> wins immediately. If Mr. X survives Round 10, the AI wins and the highest-scoring team is honoured as Best Team.</p>
          <p style="margin:0;"><strong style="color:var(--text-ivory);">Simultaneous Arrivals & Cornering:</strong> Teams move simultaneously and may share stations. Every team arriving on Mr. X's station earns a co-capture with shared points (<span class="mono">round(20 / sqrt(k))</span>, plus <span class="mono">round(40 / sqrt(k))</span> on the 3rd capture). Co-winners on Capture 3 share victory; the higher leaderboard team takes headline honours. If Mr. X has no legal move, he is cornered and adjacent teams receive capture credit.</p>
          <p style="margin:0;"><strong style="color:var(--text-ivory);">Support Actions:</strong> One per round — <strong>Investigate</strong> (Probe token: verified YES/NO on whether Mr. X visited district D in the last 2 moves), <strong>Surveillance</strong> (verified region clue), or <strong>Coordinate</strong> (share private intel with an ally for +5 Assist points if they capture within 2 rounds).</p>
          <p style="margin:0;"><strong style="color:var(--text-ivory);">Sightings & Clues:</strong> Sightings at Rounds 3, 6, 9, Midpoint (20:00), and +2 rounds after captures reveal Mr. X's position <strong>one move earlier</strong>. Unverified tips are always marked UNVERIFIED.</p>
          <p style="margin:0;"><strong style="color:var(--text-ivory);">Predict District:</strong> Free once per round. Allocate 100% across districts for Mr. X's location at the start of the round. Scored with a proper Brier rule so honest calibrated forecasts earn up to +10 pts while random or flat guesses average <= 0.</p>
        </div>
        <div style="display:flex; justify-content:flex-end; margin-top:16px;">
          <button id="btnCloseRules" class="btn btn-primary">Close</button>
        </div>
      </div>
    `
  );
  $('btnCloseRules')?.addEventListener('click', closeModal);
}

function openPredictModal() {
  const st = appState.serverState;
  const districts = appState.graphData?.districts || [];
  if (!st || districts.length === 0) return;

  if (Object.keys(appState.predictionDraft).length !== districts.length) {
    const base = Math.floor(100 / districts.length);
    let rem = 100 - base * districts.length;
    districts.forEach((d) => {
      appState.predictionDraft[d] = base + (rem-- > 0 ? 1 : 0);
    });
  }

  const renderRows = () =>
    districts
      .map(
        (d) => `
      <div style="display:grid; grid-template-columns:140px 1fr 48px; align-items:center; gap:10px;">
        <span style="font-size:12px;">${escapeHtml(d)}</span>
        <input type="range" min="0" max="100" value="${appState.predictionDraft[d] || 0}" data-pred-d="${escapeHtml(d)}" />
        <span class="mono" data-pred-val="${escapeHtml(d)}" style="font-size:12px; text-align:right;">${appState.predictionDraft[d] || 0}%</span>
      </div>
    `
      )
      .join('');

  openModal(
    'predict',
    `
      <div>
        <h2 class="display-title" style="margin:0 0 6px; font-size:22px;">District Prediction (Round ${st.round})</h2>
        <p style="margin:0 0 12px; font-size:12px; color:var(--text-steel);">
          Forecast Mr. X's district at the START of Round ${st.round}. Must sum to 100% (proper Brier scoring rule).
        </p>
        <div id="predSliders" style="display:flex; flex-direction:column; gap:7px; max-height:48vh; overflow-y:auto; padding-right:6px;">
          ${renderRows()}
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:14px; padding-top:12px; border-top:1px solid var(--border-hairline);">
          <span class="mono" style="font-size:13px;">Total: <strong id="predTotal">100</strong>%</span>
          <div style="display:flex; gap:8px;">
            <button id="btnNormPred" type="button" class="btn">Balance to 100%</button>
            <button id="btnCancelPred" type="button" class="btn btn-ghost">Cancel</button>
            <button id="btnSavePred" type="button" class="btn btn-primary">Attach Prediction</button>
          </div>
        </div>
      </div>
    `
  );

  const updateSum = () => {
    const total = districts.reduce((s, d) => s + (appState.predictionDraft[d] || 0), 0);
    $('predTotal').textContent = String(total);
  };
  updateSum();

  $('predSliders').querySelectorAll('input[type="range"]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const d = inp.getAttribute('data-pred-d');
      appState.predictionDraft[d] = Number(inp.value);
      const valEl = $('predSliders').querySelector(`[data-pred-val="${CSS.escape(d)}"]`);
      if (valEl) valEl.textContent = `${inp.value}%`;
      updateSum();
    });
  });

  $('btnNormPred').addEventListener('click', () => {
    const sum = districts.reduce((s, d) => s + (appState.predictionDraft[d] || 0), 0);
    if (sum <= 0) {
      const each = Math.floor(100 / districts.length);
      let rem = 100 - each * districts.length;
      districts.forEach((d) => (appState.predictionDraft[d] = each + (rem-- > 0 ? 1 : 0)));
    } else {
      let running = 0;
      districts.forEach((d, i) => {
        if (i === districts.length - 1) {
          appState.predictionDraft[d] = Math.max(0, 100 - running);
        } else {
          const val = Math.round(((appState.predictionDraft[d] || 0) / sum) * 100);
          appState.predictionDraft[d] = val;
          running += val;
        }
      });
    }
    openPredictModal();
  });

  $('btnCancelPred').addEventListener('click', closeModal);
  $('btnSavePred').addEventListener('click', () => {
    sendWs({ type: 'cast_vote', prediction: { ...appState.predictionDraft } });
    closeModal();
    showToast('Prediction Attached', 'Your district forecast will score on round resolution.', 'verified');
  });
}

function openPinModal(stationId) {
  const node = appState.graphData?.nodes?.find((n) => n.id === stationId);
  const existingNote = appState.serverState?.myTeam?.notes?.[stationId] || '';
  if (!node) return;
  openModal(
    'pin',
    `
      <div>
        <h2 class="display-title" style="margin:0 0 6px; font-size:20px;">Pin & Case Note — ${escapeHtml(node.name)}</h2>
        <p style="margin:0 0 12px; font-size:12px; color:var(--text-steel);">${escapeHtml(node.district)} · Private to your team</p>
        <input id="pinNoteInput" class="input" maxlength="140" value="${escapeHtml(existingNote)}" placeholder="Add tactical note (optional)..." />
        <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">
          <button id="btnCancelPin" class="btn btn-ghost">Cancel</button>
          <button id="btnSavePin" class="btn btn-amber">Toggle Pin & Save Note</button>
        </div>
      </div>
    `
  );
  $('btnCancelPin').addEventListener('click', closeModal);
  $('btnSavePin').addEventListener('click', () => {
    sendWs({ type: 'update_pin', stationId, note: $('pinNoteInput').value });
    closeModal();
  });
}

function openGameOverModal() {
  const st = appState.serverState;
  if (!st || !st.winner) return;
  const w = st.winner;
  const ranked = st.teams.slice().sort((a, b) => a.rank - b.rank);
  const topPred = st.teams.slice().sort((a, b) => (b.stats.avgPredictionSkill || 0) - (a.stats.avgPredictionSkill || 0))[0];
  const maxStep = (st.replay?.mrxPathHistory?.length || 1) - 1;

  openModal(
    'gameover',
    `
      <div>
        <div style="font-size:11px; letter-spacing:0.12em; color:${w.winnerType === 'detectives' ? 'var(--accent-blue)' : 'var(--accent-crimson)'}; font-weight:700;">
          ${w.winnerType === 'detectives' ? 'OPERATION SUCCESSFUL' : 'SUBJECT EVADED CUSTODY'}
        </div>
        <h2 class="display-title" style="margin:4px 0 8px; font-size:26px;">
          ${w.winnerType === 'detectives' ? 'Detectives Win — Mr. X Captured 3/3' : 'Mr. X Survived All 10 Rounds'}
        </h2>
        <p style="font-size:13px; color:var(--text-steel); margin:0 0 12px;">${escapeHtml(w.summary)}</p>
        ${
          st.hostLookedAtMrX
            ? `<div style="padding:8px 10px; border:1px solid var(--accent-amber); border-radius:6px; font-size:12px; color:var(--accent-amber); margin-bottom:12px;">Audit Notice: Host viewed private Mr. X position during this match.</div>`
            : ''
        }
        <div style="display:flex; gap:12px; flex-wrap:wrap; margin-bottom:12px; font-size:12px;">
          <div>Best Strategist: <strong>${escapeHtml(ranked[0]?.name)}</strong> (${ranked[0]?.score} pts)</div>
          <div>Most Accurate Predictor: <strong>${escapeHtml(topPred?.name)}</strong> (${(topPred?.stats?.avgPredictionSkill || 0).toFixed(2)} skill)</div>
        </div>
        <div style="max-height:190px; overflow-y:auto; border:1px solid var(--border-hairline); border-radius:6px; padding:8px; margin-bottom:14px;">
          ${ranked
            .map(
              (t) => `
            <div style="display:grid; grid-template-columns:28px 1fr 70px 70px; font-size:12px; padding:4px 2px;">
              <span class="mono">#${t.rank}</span>
              <span>${escapeHtml(t.name)}</span>
              <span class="mono">${t.score} pts</span>
              <span class="mono">${t.stats.captures} cap</span>
            </div>
          `
            )
            .join('')}
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:6px;">
            <span style="font-size:12px; color:var(--text-steel);">Replay Mr. X Path:</span>
            <button id="btnRepPrev" class="btn">Prev</button>
            <span id="repStepLbl" class="mono" style="font-size:12px;">Step ${appState.replayStep ?? maxStep}/${maxStep}</span>
            <button id="btnRepNext" class="btn">Next</button>
          </div>
          <button id="btnCloseOver" class="btn btn-primary">Inspect Map & Replay</button>
        </div>
      </div>
    `
  );

  $('btnRepPrev')?.addEventListener('click', () => {
    appState.replayStep = Math.max(0, (appState.replayStep ?? maxStep) - 1);
    $('repStepLbl').textContent = `Step ${appState.replayStep}/${maxStep}`;
    render();
  });
  $('btnRepNext')?.addEventListener('click', () => {
    appState.replayStep = Math.min(maxStep, (appState.replayStep ?? maxStep) + 1);
    $('repStepLbl').textContent = `Step ${appState.replayStep}/${maxStep}`;
    render();
  });
  $('btnCloseOver')?.addEventListener('click', closeModal);
}

function openModal(type, html) {
  appState.modalType = type;
  $('modalCard').innerHTML = html;
  $('modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  appState.modalType = null;
  $('modalBackdrop').classList.add('hidden');
}

function render() {
  const st = appState.serverState;
  if (!st) return;

  if (st.phase === 'LOBBY') {
    $('lobbyView').classList.remove('hidden');
    $('gameView').classList.add('hidden');
    $('lobbyTagline').textContent = `${st.playerCount} detectives. One elusive target. Three captures. Forty minutes.`;
    $('lobbyRoomMeta').textContent = `Room ${st.roomCode} · ${st.config.teamCount} teams · ${st.config.difficulty.toUpperCase()} · ${st.config.preset}`;
    if (appState.teamId) $('btnReadyToggle').classList.remove('hidden');

    const myT = st.teams.find((t) => t.id === appState.teamId);
    $('btnReadyToggle').textContent = myT?.ready ? 'Team Ready (Click to Unready)' : 'Mark Team Ready';

    $('lobbyTeamsGrid').innerHTML = st.teams
      .map((t) => {
        const isMine = t.id === appState.teamId;
        const membersHtml = t.members.length
          ? t.members.map((m) => `<div style="font-size:12px;">${escapeHtml(m.name)} ${m.isBot ? '(Bot)' : ''}</div>`).join('')
          : '<div style="font-size:12px; color:var(--text-steel);">Open slot</div>';
        return `
          <div class="team-card ${isMine ? 'mine' : ''}">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <div style="display:flex; align-items:center; gap:8px;">
                ${teamIconSvg(t.shape, t.color, t.number, 22)}
                <strong>${escapeHtml(t.name)}</strong>
              </div>
              <span class="mono" style="font-size:11px; color:${t.ready ? 'var(--accent-emerald)' : 'var(--text-steel)'};">${t.ready ? 'READY' : `${t.memberCount}/${st.config.maxTeamSize}`}</span>
            </div>
            <div>${membersHtml}</div>
            ${
              !isMine && appState.playerId && t.memberCount < st.config.maxTeamSize
                ? `<button type="button" class="btn btn-ghost" data-join-team="${t.id}" style="min-height:30px; font-size:12px;">Switch to ${escapeHtml(t.name)}</button>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    $('lobbyTeamsGrid').querySelectorAll('[data-join-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sendWs({ type: 'switch_team', teamId: btn.getAttribute('data-join-team') });
      });
    });
    return;
  }

  // Active Game View
  $('lobbyView').classList.add('hidden');
  $('gameView').classList.remove('hidden');

  $('topPhaseBadge').textContent = st.paused ? 'PAUSED' : st.phase.replace('_', ' ');
  $('topRoomTag').textContent = `Room ${st.roomCode}`;
  $('topRound').textContent = `R${st.round}/${st.totalRounds}`;
  $('topCaptures').textContent = `Captures ${st.captures}/3`;
  $('topEscapes').textContent =
    st.escapesRemaining === 0 ? 'LAST LIFE' : `${st.escapesRemaining} ${st.escapesRemaining === 1 ? 'Escape' : 'Escapes'}`;
  $('topEscapes').style.color = st.escapesRemaining === 0 ? 'var(--accent-crimson)' : 'var(--accent-amber)';

  const myTeam = st.myTeam;
  if (myTeam) {
    const stNode = appState.graphData?.nodes?.find((n) => n.id === myTeam.stationId);
    $('myTeamHeader').innerHTML = `
      ${teamIconSvg(myTeam.shape, myTeam.color, myTeam.number, 28)}
      <div>
        <div style="font-weight:700; font-size:15px;">${escapeHtml(myTeam.name)}</div>
        <div style="font-size:11px; color:var(--text-steel);">${myTeam.score} pts</div>
      </div>
    `;
    $('myStationReadout').textContent = stNode
      ? `Position: ${stNode.name} (${stNode.district})`
      : 'Position: Unassigned';

    $('rolesRoundNum').textContent = String(st.round);
    const teamPub = st.teams.find((t) => t.id === myTeam.id);
    const memberNames = Object.fromEntries((teamPub?.members || []).map((m) => [m.id, m.name]));
    $('myTeamRoles').innerHTML = Object.entries(myTeam.roles || {})
      .map(
        ([pid, rList]) =>
          `<div><strong>${escapeHtml(memberNames[pid] || pid)}</strong>: <span style="color:var(--text-steel);">${escapeHtml(rList.join(', '))}</span></div>`
      )
      .join('');

    const tk = myTeam.tickets;
    $('myTicketsGrid').innerHTML = [
      ['Taxi', tk.taxi],
      ['Bus', tk.bus],
      ['UG', tk.underground],
      ['Probe', tk.probe],
      ['Surv', tk.surveillance],
      ['Coord', tk.coordinate],
    ]
      .map(
        ([label, val]) =>
          `<div class="ticket-cell"><span class="t-name">${label}</span><span class="t-val">${val}</span></div>`
      )
      .join('');
  }

  // Standings (compact 10-row)
  const ranked = st.teams.slice().sort((a, b) => a.rank - b.rank);
  $('leaderboardList').innerHTML = ranked
    .map(
      (t) => `
      <div class="lb-row ${t.id === myTeam?.id ? 'own' : ''}">
        <span class="mono" style="color:var(--text-steel);">#${t.rank}</span>
        ${teamIconSvg(t.shape, t.color, t.number, 18)}
        <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(t.name)}</span>
        <span class="mono" style="font-weight:600;">${t.score}</span>
      </div>
    `
    )
    .join('');

  // Mr. X public ticket log
  $('ticketLogList').innerHTML =
    st.publicMoves.length === 0
      ? '<span style="color:var(--text-steel);">No moves logged yet.</span>'
      : st.publicMoves
          .map((m) => {
            const c =
              m.transport === 'taxi'
                ? '#EAB308'
                : m.transport === 'bus'
                ? '#E05252'
                : m.transport === 'underground'
                ? '#4DA3FF'
                : m.transport === 'escape'
                ? '#D64550'
                : '#F3EFE6';
            return `<span class="mono" style="padding:3px 6px; border:1px solid ${c}; border-radius:4px; color:${c};">R${m.round} ${m.transport.toUpperCase()}</span>`;
          })
          .join('');

  // Intel Feed (disruptions, sightings, private intel, public clues)
  const items = [];
  if (st.currentDisruption) {
    items.push({
      cls: 'alert',
      meta: `DISRUPTION · ROUND ${st.round}`,
      text: st.currentDisruption.description,
    });
  }
  for (const s of st.sightings.slice().reverse()) {
    items.push({
      cls: '',
      meta: `<span class="rel-verified">VERIFIED SIGHTING</span> · R${s.round} (1 move prior)`,
      text: `${s.stationName} (${s.district})`,
    });
  }
  for (const pi of (myTeam?.privateIntel || []).slice().reverse()) {
    items.push({
      cls: '',
      meta: `<span class="rel-verified">TEAM ${escapeHtml(pi.type)}</span> · R${pi.round}`,
      text: pi.summary,
    });
  }
  for (const pc of st.publicClues.slice().reverse()) {
    const isUnv = pc.reliability === 'unverified';
    items.push({
      cls: isUnv ? 'unverified' : '',
      meta: `<span class="${isUnv ? 'rel-unverified' : 'rel-verified'}">${isUnv ? 'UNVERIFIED TIP' : 'VERIFIED'}</span> · ${pc.tier} · R${pc.round}`,
      text: pc.summary,
    });
  }
  $('intelFeedList').innerHTML = items
    .slice(0, 20)
    .map(
      (it) => `
      <div class="intel-item ${it.cls}">
        <div class="intel-meta">${it.meta}</div>
        <div>${escapeHtml(it.text)}</div>
      </div>
    `
    )
    .join('');

  // Chat
  const chatEl = $('chatMessages');
  chatEl.innerHTML = (myTeam?.chat || [])
    .map(
      (c) =>
        `<div><strong style="color:var(--accent-blue);">${escapeHtml(c.senderName)}:</strong> ${escapeHtml(c.text)}</div>`
    )
    .join('');
  chatEl.scrollTop = chatEl.scrollHeight;

  // Bottom dock controls
  const moveSel = $('moveSelect');
  const prevMoveVal = moveSel.value;
  const legal = myTeam?.legalMoves || [];
  moveSel.innerHTML = legal
    .map((m) =>
      m.type === 'HOLD'
        ? `<option value="HOLD">HOLD (Stay · 0 tickets)</option>`
        : `<option value="${m.to}:${m.transport}">${escapeHtml(m.toName)} via ${m.transport.toUpperCase()} (${m.cost} tkt)</option>`
    )
    .join('');
  if (Array.from(moveSel.options).some((o) => o.value === prevMoveVal)) {
    moveSel.value = prevMoveVal;
  }

  const supSel = $('supportSelect');
  const prevSupVal = supSel.value;
  const supOpts = ['<option value="">No Support Action</option>'];
  if ((myTeam?.tickets?.surveillance || 0) > 0) {
    supOpts.push(`<option value="SURVEILLANCE">Surveillance Sweep (1 token)</option>`);
  }
  if ((myTeam?.tickets?.probe || 0) > 0) {
    for (const d of appState.graphData?.districts || []) {
      supOpts.push(`<option value="INVESTIGATE:${escapeHtml(d)}">Probe: ${escapeHtml(d)}</option>`);
    }
  }
  if ((myTeam?.tickets?.coordinate || 0) > 0) {
    for (const other of st.teams.filter((t) => t.id !== myTeam.id)) {
      supOpts.push(`<option value="COORDINATE:${other.id}">Coordinate w/ ${escapeHtml(other.name)}</option>`);
    }
  }
  supSel.innerHTML = supOpts.join('');
  if (Array.from(supSel.options).some((o) => o.value === prevSupVal)) {
    supSel.value = prevSupVal;
  }

  const inPlan = st.phase === 'PLAN' && !st.paused;
  const isLocked = Boolean(myTeam?.lockedPlan);
  $('btnVotePlan').disabled = !inPlan || isLocked;
  $('btnLockPlan').disabled = !inPlan || isLocked;
  $('btnLockPlan').textContent = isLocked ? 'Plan Locked' : 'Lock In';
  $('voteStatusText').textContent = isLocked
    ? 'Team plan locked for resolution'
    : `${Object.keys(myTeam?.votes || {}).length} vote(s) cast`;

  // Parse selected move for map highlight
  let selectedMoveObj = null;
  if (moveSel.value && moveSel.value !== 'HOLD') {
    const [to] = moveSel.value.split(':');
    selectedMoveObj = { to };
  }

  map.renderState(st, {
    myTeam,
    legalMoves: legal,
    selectedMove: selectedMoveObj,
    replayStep: appState.replayStep,
  });
}

function getSelectedDockPlan() {
  const mvVal = $('moveSelect').value;
  let move = { type: 'HOLD' };
  if (mvVal && mvVal !== 'HOLD') {
    const [to, transport] = mvVal.split(':');
    move = { type: 'MOVE', to, transport };
  }
  const supVal = $('supportSelect').value;
  let support = null;
  if (supVal === 'SURVEILLANCE') {
    support = { type: 'SURVEILLANCE' };
  } else if (supVal.startsWith('INVESTIGATE:')) {
    support = { type: 'INVESTIGATE', district: supVal.slice('INVESTIGATE:'.length) };
  } else if (supVal.startsWith('COORDINATE:')) {
    support = { type: 'COORDINATE', targetTeamId: supVal.slice('COORDINATE:'.length) };
  }
  return { move, support };
}

// Authoritative countdown ticker
setInterval(() => {
  const st = appState.serverState;
  if (!st || st.phase === 'LOBBY' || st.phase === 'GAME_OVER') return;
  const now = Date.now() + appState.serverOffsetMs;
  if (st.phaseEndsAt && !st.paused) {
    $('phaseTimer').textContent = formatMMSS(st.phaseEndsAt - now);
  }
  if (st.matchStartedAt) {
    const totalMatchMs = (40 * 60 * 1000) / (st.config.speedMultiplier || 1);
    const remMatch = Math.max(0, st.matchStartedAt + totalMatchMs - now);
    $('matchTimer').textContent = formatMMSS(remMatch);
    if (st.finalFiveMinutesActive) $('matchTimer').classList.add('final-five');
    else $('matchTimer').classList.remove('final-five');
  }
}, 200);

// Event Listeners
$('joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const roomCode = $('roomCodeInput').value.trim().toUpperCase();
  const playerName = $('playerNameInput').value.trim();
  if (!roomCode || !playerName) return;
  connectWs(() => {
    sendWs({ type: 'join_room', roomCode, playerName });
  });
});

$('btnReadyToggle').addEventListener('click', () => sendWs({ type: 'toggle_ready' }));
$('btnShowRulesLobby').addEventListener('click', openRulesModal);
$('btnRulesGame').addEventListener('click', openRulesModal);
$('btnOpenPredict').addEventListener('click', openPredictModal);

$('btnPinSelected').addEventListener('click', () => {
  const sid = appState.selectedStationId || appState.serverState?.myTeam?.stationId;
  if (sid) openPinModal(sid);
});

$('btnVotePlan').addEventListener('click', () => {
  const plan = getSelectedDockPlan();
  sendWs({ type: 'cast_vote', ...plan });
  sound.playNotification();
});

$('btnLockPlan').addEventListener('click', () => {
  const plan = getSelectedDockPlan();
  sendWs({ type: 'lock_plan', ...plan });
  sound.playMoveConfirm();
});

$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chatInput').value.trim();
  if (!text) return;
  sendWs({ type: 'team_chat', text });
  $('chatInput').value = '';
});

$('btnMuteAudio').addEventListener('click', () => {
  const nextMuted = !sound.muted;
  sound.setMuted(nextMuted);
  $('btnMuteAudio').textContent = nextMuted ? 'Audio: Muted' : 'Audio: On';
});

$('btnLowFx').addEventListener('click', () => {
  document.body.classList.toggle('low-fx');
  const low = document.body.classList.contains('low-fx');
  $('btnLowFx').textContent = low ? 'FX: Low' : 'FX: Normal';
});

document.querySelectorAll('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    map.setTransportFilter(btn.getAttribute('data-filter'));
  });
});

$('btnZoomIn').addEventListener('click', () => map.zoomBy(0.82));
$('btnZoomOut').addEventListener('click', () => map.zoomBy(1.2));
$('btnZoomReset').addEventListener('click', () => map.resetZoom());

// Mobile sheet tabs
$('tabMap').addEventListener('click', () => {
  $('leftSidebar').classList.remove('mobile-open');
  $('rightSidebar').classList.remove('mobile-open');
});
$('tabTeam').addEventListener('click', () => {
  $('leftSidebar').classList.add('mobile-open');
  $('rightSidebar').classList.remove('mobile-open');
});
$('tabIntel').addEventListener('click', () => {
  $('rightSidebar').classList.add('mobile-open');
  $('leftSidebar').classList.remove('mobile-open');
});

fetchActiveRooms();
setInterval(fetchActiveRooms, 6000);
