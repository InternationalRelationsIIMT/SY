import http from 'http';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';

import { validateAllGraphs, getCityGraph } from './engine/graph.js';
import {
  PHASES,
  createRoomState,
  startMatch,
  castTeamVote,
  lockTeamPlan,
  allTeamsLocked,
  autoLockRemainingTeams,
  buildMrXDecisionInput,
  resolveRound,
  advanceToNextRoundBrief,
  getPhaseDurationMs,
  serializePublicState,
  serializeTeamState,
  serializeHostState,
  serializeReplay,
} from './engine/rules.js';
import { appendEvent } from './engine/events.js';
import { computeForwardBelief } from './engine/belief.js';
import { SeededRNG } from './engine/rng.js';
import { MrXWorkerRunner } from './worker.js';
import { narratePopupWithClaude, adviseMrXMoveWithClaude } from './claude.js';
import { RoomStore } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

const UNAMBIGUOUS_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function generateRoomCode() {
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += UNAMBIGUOUS_ALPHABET[bytes[i] % UNAMBIGUOUS_ALPHABET.length];
  }
  return code;
}

function getLanIPv4() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function timingSafeEqualsStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function setSecurityHeaders(res) {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
}

function sendJson(res, status, data) {
  setSecurityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req, maxBytes = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const str = Buffer.concat(chunks).toString('utf8');
        resolve(str ? JSON.parse(str) : {});
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function createGameServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  let boundPort = port;
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const configuredHostPin = options.hostPin ?? process.env.HOST_PIN ?? '';
  const allowedOriginsRaw = options.allowedOrigins ?? process.env.ALLOWED_ORIGINS ?? '';
  const allowedOrigins = allowedOriginsRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const maxPlayers = Number(options.maxPlayers ?? process.env.MAX_PLAYERS ?? 60);
  const maxRooms = Number(options.maxRooms ?? process.env.MAX_ROOMS ?? 3);
  const dataDir = options.dataDir ?? process.env.DATA_DIR ?? './data';
  const trustProxy = String(options.trustProxy ?? process.env.TRUST_PROXY ?? 'false') === 'true';
  const maxConnPerIp = Number(options.maxConnPerIp ?? process.env.MAX_CONNECTIONS_PER_IP ?? 80);
  const lockGraceMs = Number(options.lockGraceMs ?? 400);

  if (nodeEnv === 'production' && !configuredHostPin) {
    throw new Error('FATAL: HOST_PIN is mandatory when NODE_ENV=production');
  }

  // Startup graph validation
  const graphCheck = validateAllGraphs();
  if (!graphCheck.ok) {
    throw new Error(`Graph validation failed: ${JSON.stringify(graphCheck)}`);
  }

  const store = new RoomStore(dataDir);
  const worker = new MrXWorkerRunner();
  const rooms = new Map(); // roomCode -> roomState
  const roomBroadcastQueue = new Set();
  const socketsByIp = new Map(); // ip -> count
  const joinThrottleByIp = new Map(); // ip -> { count, resetAt }
  const playerTokens = new Map(); // token -> { roomCode, playerId }

  let claimedDevPinHash = null; // Used ONLY if development mode has empty HOST_PIN and host sets one

  const verifyHostPin = (pin) => {
    if (configuredHostPin) {
      return timingSafeEqualsStr(String(pin || ''), configuredHostPin);
    }
    if (claimedDevPinHash) {
      const h = crypto.createHash('sha256').update(String(pin || '')).digest('hex');
      return timingSafeEqualsStr(h, claimedDevPinHash);
    }
    // In dev mode before any PIN is claimed, allow empty/dev access or setting PIN
    return nodeEnv !== 'production';
  };

  // Restore persisted rooms from disk
  for (const restored of store.loadAllRooms()) {
    rooms.set(restored.roomCode, restored);
    for (const [pid, p] of Object.entries(restored.players || {})) {
      if (p.token) {
        playerTokens.set(p.token, { roomCode: restored.roomCode, playerId: pid });
      }
    }
  }

  const clients = new Set(); // { ws, ip, role: 'player'|'host'|'board'|null, roomCode, playerId, teamId, revealMrX, rateTokens, lastRateRefill, lastSentVersion }

  const countTotalPlayers = (room) =>
    Object.values(room.players).filter((p) => !p.isBot || p.connected).length;

  const scheduleBroadcast = (roomCode) => {
    roomBroadcastQueue.add(roomCode);
  };

  const sendWs = (client, obj) => {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    try {
      client.ws.send(JSON.stringify(obj));
    } catch {
      // Ignore closed socket errors
    }
  };

  const flushBroadcasts = () => {
    if (roomBroadcastQueue.size === 0) return;
    const codes = Array.from(roomBroadcastQueue);
    roomBroadcastQueue.clear();

    for (const code of codes) {
      const room = rooms.get(code);
      if (!room) continue;
      for (const client of clients) {
        if (client.roomCode !== code) continue;
        if (client.lastSentVersion === room.version) continue;

        let statePayload;
        if (client.role === 'host') {
          statePayload = serializeHostState(room, { revealMrX: Boolean(client.revealMrX) });
        } else if (client.role === 'board') {
          statePayload = serializePublicState(room, { forceShowAllTeams: true });
        } else if (client.role === 'player' && client.teamId) {
          statePayload = serializeTeamState(room, client.teamId, client.playerId);
        } else {
          statePayload = serializePublicState(room);
        }

        sendWs(client, {
          type: 'state_full',
          serverNow: Date.now(),
          state: statePayload,
        });
        client.lastSentVersion = room.version;
      }
    }
  };

  // Coalesce broadcasts to at most 10 updates per second (every 100ms)
  const broadcastInterval = setInterval(flushBroadcasts, 100);

  // Bot planning helper for test mode
  const runBotsForRoom = (room) => {
    if (room.phase !== PHASES.PLAN) return;
    const graph = getCityGraph(room.config.preset);
    const rng = new SeededRNG(`${room.seed}_bots_r${room.round}`);

    for (const team of room.teams) {
      const botMembers = team.members.filter((pid) => room.players[pid]?.isBot);
      if (botMembers.length === 0) continue;
      // Only act if team isn't locked yet and has at least one bot
      if (team.lockedPlan) continue;

      // Belief-driven bot choice
      const belief = computeForwardBelief(graph, {
        initialTeamPositions: room.initialTeamPositions,
        publicMoves: room.publicMoves,
        sightings: room.sightings,
        verifiedClues: team.verifiedClues,
        relocations: room._privateMrX.relocations,
      });

      const legal = [];
      for (const e of graph.neighbors(team.stationId)) {
        if (room.currentDisruption?.kind === 'closed_link' && room.currentDisruption.edgeId === e.id) {
          continue;
        }
        const cost =
          1 + (room.currentDisruption?.kind === 'surcharge' && room.currentDisruption.transport === e.transport ? 1 : 0);
        if ((team.tickets[e.transport] || 0) >= cost) {
          legal.push({ type: 'MOVE', to: e.to, transport: e.transport });
        }
      }
      legal.push({ type: 'HOLD', to: team.stationId, transport: null });

      let bestMove = legal[0];
      let bestScore = -Infinity;
      for (const mv of legal) {
        let s = (belief.get(mv.to) || 0) * 12;
        for (const [st, p] of belief.entries()) {
          if (p <= 0) continue;
          const d = graph.distance(mv.to, st);
          s += p / (1 + d);
        }
        s += rng.next() * 0.05;
        if (s > bestScore) {
          bestScore = s;
          bestMove = mv;
        }
      }

      // Optional support action
      let support = null;
      if ((team.tickets.surveillance || 0) > 0 && room.round % 3 === 1) {
        support = { type: 'SURVEILLANCE' };
      } else if ((team.tickets.probe || 0) > 0 && room.round % 2 === 0) {
        // Probe highest-belief district
        let topD = graph.districts[0];
        let topP = -1;
        for (const d of graph.districts) {
          const sumD = (graph.districtNodes.get(d) || []).reduce((a, id) => a + (belief.get(id) || 0), 0);
          if (sumD > topP) {
            topP = sumD;
            topD = d;
          }
        }
        support = { type: 'INVESTIGATE', district: topD };
      }

      // Prediction (normalized district belief)
      const pred = {};
      let sumB = 0;
      for (const d of graph.districts) {
        const val = (graph.districtNodes.get(d) || []).reduce((a, id) => a + (belief.get(id) || 0), 0);
        pred[d] = val;
        sumB += val;
      }
      for (const d of graph.districts) {
        pred[d] = sumB > 0 ? Math.round((pred[d] / sumB) * 100) : Math.round(100 / graph.districts.length);
      }

      const botId = botMembers[0];
      castTeamVote(room, team.id, botId, { move: bestMove, support, prediction: pred });
      // Lock if all members are bots (or if captain is a bot)
      const allBots = team.members.every((pid) => room.players[pid]?.isBot);
      if (allBots) {
        lockTeamPlan(room, team.id, botId, { move: bestMove, support, prediction: pred }, { forceAuto: true });
      }
    }
    room.version++;
    scheduleBroadcast(room.roomCode);
  };

  // Phase progression lock to prevent re-entrant async transitions
  const transitioningRooms = new Set();

  const advancePhase = async (room) => {
    if (transitioningRooms.has(room.roomCode)) return;
    transitioningRooms.add(room.roomCode);
    const now = Date.now();
    try {
      if (room.phase === PHASES.BRIEF) {
        room.phase = PHASES.PLAN;
        room.phaseEndsAt = now + getPhaseDurationMs(room, PHASES.PLAN);
        room.version++;
        runBotsForRoom(room);
        store.saveSnapshot(room);
        scheduleBroadcast(room.roomCode);
      } else if (room.phase === PHASES.PLAN) {
        autoLockRemainingTeams(room);
        room.phase = PHASES.LOCK_RESOLVE;
        room.phaseEndsAt = now + getPhaseDurationMs(room, PHASES.LOCK_RESOLVE);
        room.version++;
        store.saveSnapshot(room);
        scheduleBroadcast(room.roomCode);
      } else if (room.phase === PHASES.LOCK_RESOLVE) {
        // Move to MRX_MOVES and compute AI move in worker_threads
        room.phase = PHASES.MRX_MOVES;
        room.phaseEndsAt = now + getPhaseDurationMs(room, PHASES.MRX_MOVES);
        room.version++;
        scheduleBroadcast(room.roomCode);

        const aiInput = buildMrXDecisionInput(room);
        const { result, rngState } = await worker.decide(aiInput, room.rngState, { budgetMs: 800 });
        if (rngState) room.rngState = rngState;

        // Optional Claude adviser on Hard difficulty
        if (
          room.config.difficulty === 'hard' &&
          result?.topCandidates?.length > 1 &&
          process.env.ANTHROPIC_API_KEY
        ) {
          const advisedId = await adviseMrXMoveWithClaude(result.topCandidates);
          if (advisedId) {
            const pick = result.topCandidates.find((c) => c.id === advisedId);
            if (pick) result.chosen = pick;
          }
        }

        room._pendingMrXDecision = result;
        store.saveSnapshot(room);
      } else if (room.phase === PHASES.MRX_MOVES) {
        const decision = room._pendingMrXDecision || null;
        delete room._pendingMrXDecision;

        resolveRound(room, { mrxMoveDecision: decision, now: Date.now() });

        if (room.phase !== PHASES.GAME_OVER) {
          room.phase = PHASES.REPORT;
          room.phaseEndsAt = Date.now() + getPhaseDurationMs(room, PHASES.REPORT);
        }
        room.version++;
        store.saveSnapshot(room);
        scheduleBroadcast(room.roomCode);
      } else if (room.phase === PHASES.REPORT) {
        advanceToNextRoundBrief(room, Date.now());
        // Optional Claude narration for the new round popup
        if (room.currentPopup && process.env.ANTHROPIC_API_KEY) {
          const graph = getCityGraph(room.config.preset);
          room.currentPopup = await narratePopupWithClaude(
            {
              category: room.currentPopup.category,
              tier: 'T2',
              districts: room.currentPopup.mapHighlight,
              reliability: room.currentPopup.reliability,
            },
            graph,
            room.currentPopup
          );
        }
        room.version++;
        store.saveSnapshot(room);
        scheduleBroadcast(room.roomCode);
      }
    } finally {
      transitioningRooms.delete(room.roomCode);
    }
  };

  // Authoritative server clock & tick drift metrics
  let lastTickAt = Date.now();
  let lastTickDriftMs = 0;

  const clockInterval = setInterval(() => {
    const now = Date.now();
    const elapsed = now - lastTickAt;
    lastTickDriftMs = Math.max(0, elapsed - 200);
    lastTickAt = now;

    for (const room of rooms.values()) {
      if (room.paused || room.phase === PHASES.LOBBY || room.phase === PHASES.GAME_OVER) continue;
      if (!room.phaseEndsAt) continue;

      const effectiveDeadline =
        room.phase === PHASES.PLAN ? room.phaseEndsAt + lockGraceMs : room.phaseEndsAt;

      if (now >= effectiveDeadline) {
        advancePhase(room).catch((err) => console.error('Phase advance error:', err));
      }
    }
  }, 200);

  // Heartbeat every 5s
  const heartbeatInterval = setInterval(() => {
    for (const client of clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.isAlive === false) {
        client.ws.terminate();
        continue;
      }
      client.isAlive = false;
      client.ws.ping();
    }
  }, 5000);

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    if (req.method === 'GET' && pathname === '/healthz') {
      return sendJson(res, 200, {
        ok: true,
        uptimeSec: Math.round(process.uptime()),
        rooms: rooms.size,
        sockets: clients.size,
        memoryMB: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      });
    }

    if (req.method === 'GET' && pathname === '/metrics') {
      return sendJson(res, 200, {
        rooms: rooms.size,
        sockets: clients.size,
        tickDriftMs: lastTickDriftMs,
        lastAiDecisionMs: worker.lastDecisionMs,
        memoryMB: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      });
    }

    if (req.method === 'GET' && pathname === '/api/info') {
      const lanIp = getLanIPv4();
      const roomList = Array.from(rooms.values()).map((r) => ({
        roomCode: r.roomCode,
        phase: r.phase,
        round: r.round,
        teamCount: r.config.teamCount,
        preset: r.config.preset,
        difficulty: r.config.difficulty,
        playerCount: Object.keys(r.players).length,
      }));
      return sendJson(res, 200, {
        lanUrl: `http://${lanIp}:${boundPort}`,
        maxPlayers,
        maxRooms,
        pinConfigured: Boolean(configuredHostPin || claimedDevPinHash),
        production: nodeEnv === 'production',
        rooms: roomList,
      });
    }

    if (req.method === 'GET' && pathname.startsWith('/api/graph/')) {
      const preset = pathname.slice('/api/graph/'.length);
      if (preset !== 'central44' && preset !== 'extended60') {
        return sendJson(res, 404, { error: 'Unknown preset' });
      }
      const graph = getCityGraph(preset);
      return sendJson(res, 200, {
        preset: graph.preset,
        districts: graph.districts,
        nodes: graph.nodes,
        edges: graph.edges,
        geography: graph.geography,
      });
    }

    if (req.method === 'POST' && pathname === '/api/host/claim-pin') {
      if (nodeEnv === 'production' || configuredHostPin || claimedDevPinHash) {
        return sendJson(res, 403, { error: 'Host PIN already configured' });
      }
      try {
        const body = await readJsonBody(req);
        if (!body.pin || String(body.pin).length < 4) {
          return sendJson(res, 400, { error: 'PIN must be at least 4 characters' });
        }
        claimedDevPinHash = crypto.createHash('sha256').update(String(body.pin)).digest('hex');
        return sendJson(res, 200, { ok: true });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/rooms') {
      try {
        const body = await readJsonBody(req);
        if (!verifyHostPin(body.pin)) {
          return sendJson(res, 401, { error: 'Invalid Host PIN' });
        }
        if (rooms.size >= maxRooms) {
          return sendJson(res, 409, { error: `Maximum ${maxRooms} active rooms reached` });
        }
        let code = generateRoomCode();
        while (rooms.has(code)) code = generateRoomCode();

        const room = createRoomState({
          roomCode: code,
          seed: body.seed || Date.now(),
          teamCount: body.teamCount ?? 10,
          maxTeamSize: body.maxTeamSize ?? 6,
          difficulty: body.difficulty || 'normal',
          preset: body.preset || null,
          visibility: body.visibility || null,
          transferTickets: Boolean(body.transferTickets),
          advanceEarlyOnAllLocked: Boolean(body.advanceEarlyOnAllLocked),
          speedMultiplier: Number(body.speedMultiplier) === 10 ? 10 : 1,
          smallTestMode: Boolean(body.smallTestMode),
        });
        rooms.set(code, room);
        store.saveSnapshot(room);
        return sendJson(res, 201, { roomCode: code, state: serializeHostState(room) });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    // Forbidden direct Mr. X endpoint check (always denied)
    if (pathname.includes('mrx') || pathname.includes('private')) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }

    // Static file serving from public/ (no directory listing)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: 'Method not allowed' });
    }

    let relPath = pathname === '/' ? '/index.html' : pathname;
    if (relPath === '/host') relPath = '/host.html';
    if (relPath === '/board') relPath = '/board.html';

    const resolved = path.resolve(PUBLIC_DIR, '.' + relPath);
    if (!resolved.startsWith(PUBLIC_DIR + path.sep)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }

    if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
      return sendJson(res, 404, { error: 'Not found' });
    }

    const ext = path.extname(resolved);
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    setSecurityHeaders(res);
    res.writeHead(200, { 'Content-Type': mime });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(resolved).pipe(res);
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 8192, // 8 KB max message
  });

  server.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin;
    if (allowedOrigins.length > 0) {
      if (!origin || !allowedOrigins.includes(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const ip = getClientIp(req, trustProxy);
    const curCount = socketsByIp.get(ip) || 0;
    if (curCount >= maxConnPerIp) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, ip);
    });
  });

  wss.on('connection', (ws, req, ip) => {
    socketsByIp.set(ip, (socketsByIp.get(ip) || 0) + 1);
    const client = {
      ws,
      ip,
      isAlive: true,
      role: null,
      roomCode: null,
      playerId: null,
      teamId: null,
      revealMrX: false,
      rateTokens: 30, // burst 30
      lastRateRefill: Date.now(),
      lastSentVersion: -1,
    };
    clients.add(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (raw) => {
      // Rate limit: 10 msg/sec, burst 30
      const now = Date.now();
      const elapsedSec = (now - client.lastRateRefill) / 1000;
      client.rateTokens = Math.min(30, client.rateTokens + elapsedSec * 10);
      client.lastRateRefill = now;
      if (client.rateTokens < 1) {
        return sendWs(client, { type: 'error', code: 'RATE_LIMIT', message: 'Rate limit exceeded' });
      }
      client.rateTokens -= 1;

      if (raw.length > 8192) {
        return sendWs(client, { type: 'error', code: 'PAYLOAD_TOO_LARGE', message: 'Max 8 KB exceeded' });
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return sendWs(client, { type: 'error', code: 'INVALID_JSON', message: 'Malformed JSON' });
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
        return sendWs(client, { type: 'error', code: 'INVALID_SCHEMA', message: 'Missing message type' });
      }

      handleWsMessage(client, msg).catch((err) => {
        sendWs(client, { type: 'error', code: 'SERVER_ERROR', message: err.message });
      });
    });

    ws.on('close', () => {
      clients.delete(client);
      const c = (socketsByIp.get(ip) || 1) - 1;
      if (c <= 0) socketsByIp.delete(ip);
      else socketsByIp.set(ip, c);

      if (client.roomCode && client.playerId) {
        const room = rooms.get(client.roomCode);
        if (room && room.players[client.playerId]) {
          room.players[client.playerId].connected = false;
          room.players[client.playerId].lastSeen = Date.now();
          room.version++;
          scheduleBroadcast(room.roomCode);
        }
      }
    });
  });

  const handleWsMessage = async (client, msg) => {
    const now = Date.now();

    // Explicit security rejection for any unauthorized attempt to query Mr. X state
    if (
      msg.type === 'get_mrx_position' ||
      msg.type === 'debug_mrx' ||
      msg.type === 'reveal_mrx_player'
    ) {
      return sendWs(client, { type: 'error', code: 'FORBIDDEN', message: 'Access denied' });
    }

    if (msg.type === 'ping') {
      const room = client.roomCode ? rooms.get(client.roomCode) : null;
      if (room && client.playerId && room.players[client.playerId] && typeof msg.rtt === 'number') {
        room.players[client.playerId].pingMs = Math.max(0, Math.min(9999, Math.round(msg.rtt)));
        room.players[client.playerId].lastSeen = now;
      }
      return sendWs(client, { type: 'pong', clientTs: msg.ts, serverNow: now });
    }

    // Join or reconnect as player
    if (msg.type === 'join_room') {
      // Join throttling per IP (high default 120/min to support 60-player classroom NAT)
      const maxJoinsPerMin = Number(options.maxJoinsPerMin ?? 120);
      const th = joinThrottleByIp.get(client.ip) || { count: 0, resetAt: now + 60000 };
      if (now > th.resetAt) {
        th.count = 0;
        th.resetAt = now + 60000;
      }
      th.count += 1;
      joinThrottleByIp.set(client.ip, th);
      if (th.count > maxJoinsPerMin) {
        return sendWs(client, { type: 'error', code: 'JOIN_THROTTLED', message: 'Too many join attempts' });
      }

      const code = String(msg.roomCode || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        return sendWs(client, { type: 'error', code: 'ROOM_NOT_FOUND', message: 'Room code not found' });
      }

      // Token reconnect
      if (msg.token && playerTokens.has(msg.token)) {
        const meta = playerTokens.get(msg.token);
        if (meta.roomCode === code && room.players[meta.playerId]) {
          const player = room.players[meta.playerId];
          player.connected = true;
          player.lastSeen = now;
          client.role = 'player';
          client.roomCode = code;
          client.playerId = player.id;
          client.teamId = player.teamId;
          client.lastSentVersion = -1;
          sendWs(client, {
            type: 'joined',
            playerId: player.id,
            teamId: player.teamId,
            token: msg.token,
            roomCode: code,
          });
          room.version++;
          scheduleBroadcast(code);
          return;
        }
      }

      const name = String(msg.playerName || '').trim().slice(0, 24);
      if (!name) {
        return sendWs(client, { type: 'error', code: 'INVALID_NAME', message: 'Player name is required' });
      }

      if (Object.keys(room.players).length >= maxPlayers) {
        return sendWs(client, { type: 'error', code: 'ROOM_FULL', message: 'Maximum players reached' });
      }

      // Assign to requested team or auto-balance to smallest team
      let targetTeam = msg.teamId ? room.teams.find((t) => t.id === msg.teamId) : null;
      if (targetTeam && targetTeam.members.length >= room.config.maxTeamSize) {
        return sendWs(client, { type: 'error', code: 'TEAM_FULL', message: 'Selected team is full' });
      }
      if (!targetTeam) {
        const eligible = room.teams
          .filter((t) => t.members.length < room.config.maxTeamSize)
          .sort((a, b) => a.members.length - b.members.length);
        targetTeam = eligible[0];
      }
      if (!targetTeam) {
        return sendWs(client, { type: 'error', code: 'ALL_TEAMS_FULL', message: 'All teams are full' });
      }

      const playerId = `p_${crypto.randomBytes(6).toString('hex')}`;
      const token = crypto.randomBytes(24).toString('hex');
      room.players[playerId] = {
        id: playerId,
        name,
        teamId: targetTeam.id,
        token,
        isBot: false,
        connected: true,
        lastSeen: now,
        pingMs: 0,
      };
      targetTeam.members.push(playerId);
      playerTokens.set(token, { roomCode: code, playerId });

      client.role = 'player';
      client.roomCode = code;
      client.playerId = playerId;
      client.teamId = targetTeam.id;
      client.lastSentVersion = -1;

      sendWs(client, {
        type: 'joined',
        playerId,
        teamId: targetTeam.id,
        token,
        roomCode: code,
      });
      room.version++;
      store.saveSnapshot(room);
      scheduleBroadcast(code);
      return;
    }

    if (msg.type === 'join_board') {
      const code = String(msg.roomCode || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        return sendWs(client, { type: 'error', code: 'ROOM_NOT_FOUND', message: 'Room code not found' });
      }
      client.role = 'board';
      client.roomCode = code;
      client.lastSentVersion = -1;
      sendWs(client, {
        type: 'state_full',
        serverNow: now,
        state: serializePublicState(room, { forceShowAllTeams: true }),
      });
      client.lastSentVersion = room.version;
      return;
    }

    if (msg.type === 'join_host') {
      if (!verifyHostPin(msg.pin)) {
        return sendWs(client, { type: 'error', code: 'INVALID_PIN', message: 'Invalid Host PIN' });
      }
      const code = String(msg.roomCode || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        return sendWs(client, { type: 'error', code: 'ROOM_NOT_FOUND', message: 'Room code not found' });
      }
      client.role = 'host';
      client.roomCode = code;
      client.revealMrX = false;
      client.lastSentVersion = -1;
      sendWs(client, {
        type: 'state_full',
        serverNow: now,
        state: serializeHostState(room, { revealMrX: false }),
      });
      client.lastSentVersion = room.version;
      return;
    }

    // Require active room for remaining commands
    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    if (!room) {
      return sendWs(client, { type: 'error', code: 'NOT_IN_ROOM', message: 'Join a room first' });
    }

    // Player actions
    if (client.role === 'player') {
      const team = room.teams.find((t) => t.id === client.teamId);
      if (!team) return;

      if (msg.type === 'switch_team') {
        if (room.phase !== PHASES.LOBBY) {
          return sendWs(client, { type: 'error', code: 'LOCKED', message: 'Cannot switch teams mid-match' });
        }
        const dest = room.teams.find((t) => t.id === msg.teamId);
        if (!dest || dest.members.length >= room.config.maxTeamSize) {
          return sendWs(client, { type: 'error', code: 'TEAM_FULL', message: 'Target team unavailable' });
        }
        team.members = team.members.filter((id) => id !== client.playerId);
        dest.members.push(client.playerId);
        room.players[client.playerId].teamId = dest.id;
        client.teamId = dest.id;
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'toggle_ready') {
        if (room.phase !== PHASES.LOBBY) return;
        team.ready = !team.ready;
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'cast_vote') {
        const res = castTeamVote(room, team.id, client.playerId, {
          move: msg.move,
          support: msg.support,
          prediction: msg.prediction,
        });
        if (!res.ok) {
          return sendWs(client, { type: 'error', code: 'VOTE_REJECTED', message: res.reason });
        }
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'lock_plan') {
        const res = lockTeamPlan(room, team.id, client.playerId, {
          move: msg.move,
          support: msg.support,
          prediction: msg.prediction,
        });
        if (!res.ok) {
          return sendWs(client, { type: 'error', code: 'LOCK_REJECTED', message: res.reason });
        }
        if (room.config.advanceEarlyOnAllLocked && allTeamsLocked(room) && room.phase === PHASES.PLAN) {
          await advancePhase(room);
        } else {
          scheduleBroadcast(room.roomCode);
        }
        return;
      }

      if (msg.type === 'team_chat') {
        const text = String(msg.text || '').trim().slice(0, 240);
        if (!text) return;
        const sender = room.players[client.playerId]?.name || 'Detective';
        team.chat.push({
          id: `c_${now}_${Math.random().toString(36).slice(2, 6)}`,
          senderName: sender,
          text,
          ts: now,
        });
        if (team.chat.length > 80) team.chat.shift();
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'update_pin') {
        const stationId = String(msg.stationId || '');
        const graph = getCityGraph(room.config.preset);
        if (!graph.nodeById.has(stationId)) return;
        const idx = team.pins.indexOf(stationId);
        if (idx >= 0) team.pins.splice(idx, 1);
        else if (team.pins.length < 30) team.pins.push(stationId);
        if (typeof msg.note === 'string') {
          const clean = msg.note.trim().slice(0, 140);
          if (clean) team.notes[stationId] = clean;
          else delete team.notes[stationId];
        }
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'get_replay') {
        if (room.phase !== PHASES.GAME_OVER) {
          return sendWs(client, { type: 'error', code: 'FORBIDDEN', message: 'Replay unavailable until match ends' });
        }
        return sendWs(client, { type: 'replay_data', replay: serializeReplay(room) });
      }
    }

    // Host actions
    if (client.role === 'host') {
      if (msg.type === 'host_update_config') {
        if (room.phase !== PHASES.LOBBY) {
          return sendWs(client, { type: 'error', code: 'LOCKED', message: 'Cannot change setup after start' });
        }
        const newCount = msg.teamCount ? Math.max(2, Math.min(12, Number(msg.teamCount))) : room.config.teamCount;
        const rebuilt = createRoomState({
          roomCode: room.roomCode,
          seed: room.seed,
          teamCount: newCount,
          maxTeamSize: msg.maxTeamSize ?? room.config.maxTeamSize,
          difficulty: msg.difficulty || room.config.difficulty,
          preset: msg.preset || null,
          visibility: msg.visibility || null,
          transferTickets: msg.transferTickets ?? room.config.transferTickets,
          advanceEarlyOnAllLocked: msg.advanceEarlyOnAllLocked ?? room.config.advanceEarlyOnAllLocked,
          speedMultiplier: Number(msg.speedMultiplier) === 10 ? 10 : 1,
          smallTestMode: msg.smallTestMode ?? room.config.smallTestMode,
        });
        // Preserve existing non-bot players balanced into teams
        const existingPlayers = Object.values(room.players).filter((p) => !p.isBot);
        existingPlayers.forEach((p, idx) => {
          const t = rebuilt.teams[idx % rebuilt.teams.length];
          p.teamId = t.id;
          rebuilt.players[p.id] = p;
          t.members.push(p.id);
        });
        rooms.set(room.roomCode, rebuilt);
        store.saveSnapshot(rebuilt);
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_add_bots') {
        if (room.phase !== PHASES.LOBBY) return;
        const perTeam = Math.max(1, Math.min(2, Number(msg.botsPerTeam) || 1));
        for (const t of room.teams) {
          while (t.members.length < Math.min(perTeam, room.config.maxTeamSize)) {
            if (Object.keys(room.players).length >= maxPlayers) break;
            const botId = `bot_${t.number}_${t.members.length + 1}`;
            room.players[botId] = {
              id: botId,
              name: `${t.name} Agent`,
              teamId: t.id,
              isBot: true,
              connected: true,
              lastSeen: now,
              pingMs: 1,
            };
            t.members.push(botId);
            t.ready = true;
          }
        }
        room.version++;
        store.saveSnapshot(room);
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_auto_balance') {
        if (room.phase !== PHASES.LOBBY) return;
        const pids = Object.keys(room.players);
        room.teams.forEach((t) => (t.members = []));
        pids.forEach((pid, idx) => {
          const t = room.teams[idx % room.teams.length];
          t.members.push(pid);
          room.players[pid].teamId = t.id;
        });
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_random_assign') {
        if (room.phase !== PHASES.LOBBY) return;
        const rng = new SeededRNG(Date.now());
        const pids = rng.shuffle(Object.keys(room.players));
        room.teams.forEach((t) => (t.members = []));
        pids.forEach((pid, idx) => {
          const t = room.teams[idx % room.teams.length];
          t.members.push(pid);
          room.players[pid].teamId = t.id;
        });
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_kick_player') {
        const pid = String(msg.playerId || '');
        const p = room.players[pid];
        if (!p) return;
        const t = room.teams.find((x) => x.id === p.teamId);
        if (t) t.members = t.members.filter((m) => m !== pid);
        if (p.token) playerTokens.delete(p.token);
        delete room.players[pid];
        for (const c of clients) {
          if (c.playerId === pid) {
            sendWs(c, { type: 'kicked', message: 'Removed by host' });
            c.ws.close();
          }
        }
        room.hostAuditLog.push({ ts: now, action: 'KICK_PLAYER', detail: p.name });
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_start_match') {
        try {
          startMatch(room, now);
          store.saveSnapshot(room);
          scheduleBroadcast(room.roomCode);
        } catch (err) {
          sendWs(client, { type: 'error', code: 'START_FAILED', message: err.message });
        }
        return;
      }

      if (msg.type === 'host_toggle_pause') {
        if (room.phase === PHASES.LOBBY || room.phase === PHASES.GAME_OVER) return;
        if (!room.paused) {
          room.paused = true;
          room.pauseRemainingMs = Math.max(0, (room.phaseEndsAt || now) - now);
          room.pauseCount += 1;
          room.hostAuditLog.push({ ts: now, action: 'PAUSE', detail: `Paused in ${room.phase} R${room.round}` });
          appendEvent(room.eventLog, 'HOST_PAUSE', { round: room.round, phase: room.phase }, now);
        } else {
          room.paused = false;
          room.phaseEndsAt = now + (room.pauseRemainingMs ?? 10000);
          room.pauseRemainingMs = null;
          room.hostAuditLog.push({ ts: now, action: 'RESUME', detail: `Resumed in ${room.phase} R${room.round}` });
          appendEvent(room.eventLog, 'HOST_RESUME', { round: room.round, phase: room.phase }, now);
        }
        room.version++;
        store.saveSnapshot(room);
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_set_speed') {
        room.config.speedMultiplier = Number(msg.speedMultiplier) === 10 ? 10 : 1;
        if (room.phaseEndsAt && !room.paused) {
          const rem = Math.max(500, room.phaseEndsAt - now);
          room.phaseEndsAt =
            now + (room.config.speedMultiplier === 10 ? Math.min(rem, getPhaseDurationMs(room, room.phase)) : rem);
        }
        room.hostAuditLog.push({ ts: now, action: 'SET_SPEED', detail: `${room.config.speedMultiplier}x` });
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_toggle_mrx_view') {
        client.revealMrX = Boolean(msg.reveal);
        if (client.revealMrX) {
          room.hostLookedAtMrX = true;
          room.hostAuditLog.push({
            ts: now,
            action: 'HOST_VIEWED_MRX',
            detail: `Round ${room.round} ${room.phase}`,
          });
          appendEvent(room.eventLog, 'HOST_VIEWED_MRX', { round: room.round, phase: room.phase }, now);
        }
        client.lastSentVersion = -1;
        room.version++;
        scheduleBroadcast(room.roomCode);
        return;
      }

      if (msg.type === 'host_restart_match') {
        const fresh = createRoomState({
          roomCode: room.roomCode,
          seed: Date.now(),
          teamCount: room.config.teamCount,
          maxTeamSize: room.config.maxTeamSize,
          difficulty: room.config.difficulty,
          preset: room.config.preset,
          visibility: room.config.visibility,
          transferTickets: room.config.transferTickets,
          advanceEarlyOnAllLocked: room.config.advanceEarlyOnAllLocked,
          speedMultiplier: room.config.speedMultiplier,
          smallTestMode: room.config.smallTestMode,
        });
        for (const [pid, p] of Object.entries(room.players)) {
          const t = fresh.teams.find((x) => x.id === p.teamId) || fresh.teams[0];
          fresh.players[pid] = { ...p, teamId: t.id };
          t.members.push(pid);
        }
        rooms.set(room.roomCode, fresh);
        store.saveSnapshot(fresh);
        scheduleBroadcast(room.roomCode);
        return;
      }
    }
  };

  return {
    server,
    wss,
    rooms,
    worker,
    store,
    listen: (listenPort = port) =>
      new Promise((resolve) => {
        server.listen(listenPort, '0.0.0.0', () => {
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
          boundPort = actualPort;
          const lanIp = getLanIPv4();
          console.log(`SCOTLAND YARD – THE MR. X PROTOCOL listening on 0.0.0.0:${actualPort}`);
          console.log(`Players on the same Wi-Fi open: http://${lanIp}:${actualPort}`);
          console.log(`Host console: http://${lanIp}:${actualPort}/host`);
          console.log(`Projector board: http://${lanIp}:${actualPort}/board`);
          resolve({ port: actualPort, lanIp });
        });
      }),
    close: async () => {
      clearInterval(broadcastInterval);
      clearInterval(clockInterval);
      clearInterval(heartbeatInterval);
      for (const c of clients) {
        try {
          c.ws.terminate();
        } catch {}
      }
      worker.close();
      await new Promise((resolve) => wss.close(() => resolve()));
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

// Start server automatically if executed directly as main module
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const srv = createGameServer();
  srv.listen();
}
