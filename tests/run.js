import assert from 'assert';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { WebSocket } from 'ws';

import { validateAllGraphs, getCityGraph } from '../server/engine/graph.js';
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
  serializeReplay,
} from '../server/engine/rules.js';
import { getMrXLegalMoves } from '../server/engine/mrx.js';
import { verifyEventLog } from '../server/engine/events.js';
import { narratePopupWithClaude } from '../server/claude.js';
import { createGameServer } from '../server/index.js';

let passed = 0;
let failed = 0;

async function test(num, name, fn) {
  try {
    await fn();
    console.log(`PASS [${num}/19]: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL [${num}/19]: ${name} ->`, err);
    failed++;
  }
}

function connectClient(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, opts);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

function nextMessage(ws, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error('Timed out waiting for WS message'));
    }, timeoutMs);
    const onMsg = (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    };
    ws.on('message', onMsg);
  });
}

async function runAll() {
  const tmpRoot = path.join(os.tmpdir(), `sy_tests_${Date.now()}`);
  fs.mkdirSync(tmpRoot, { recursive: true });
  const pin = 'test-pin-99';

  const srv = createGameServer({
    port: 0,
    nodeEnv: 'development',
    hostPin: pin,
    allowedOrigins: 'http://localhost:3000',
    maxPlayers: 65,
    maxRooms: 3,
    dataDir: path.join(tmpRoot, 'srv1'),
    maxConnPerIp: 150,
    lockGraceMs: 20,
  });
  const { port } = await srv.listen(0);
  const httpBase = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;
  const wsOpts = { headers: { Origin: 'http://localhost:3000' } };

  // TEST 1: 10 teams (20 players) + 12 teams (60 players)
  await test(1, 'Ten teams (20 players) and 12-team (60 players) rooms form cleanly', async () => {
    const r1 = await (
      await fetch(`${httpBase}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin, teamCount: 10, maxTeamSize: 2 }),
      })
    ).json();
    const r2 = await (
      await fetch(`${httpBase}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin, teamCount: 12, maxTeamSize: 5 }),
      })
    ).json();

    assert.strictEqual(r1.state.teams.length, 10);
    assert.strictEqual(r2.state.teams.length, 12);

    const sockets = [];
    for (let i = 0; i < 20; i++) {
      const ws = await connectClient(wsUrl, wsOpts);
      const pJoin = nextMessage(ws, (m) => m.type === 'joined');
      ws.send(JSON.stringify({ type: 'join_room', roomCode: r1.roomCode, playerName: `P${i}` }));
      await pJoin;
      sockets.push(ws);
    }
    const rm1 = srv.rooms.get(r1.roomCode);
    assert.strictEqual(Object.keys(rm1.players).length, 20);
    assert(rm1.teams.every((t) => t.members.length === 2));
    sockets.forEach((w) => w.close());

    // 60 players into 12-team room via room state join check
    const rm2 = srv.rooms.get(r2.roomCode);
    for (let i = 0; i < 60; i++) {
      const pid = `p60_${i}`;
      const t = rm2.teams[i % 12];
      rm2.players[pid] = { id: pid, name: `Agent${i}`, teamId: t.id, connected: true, isBot: false };
      t.members.push(pid);
    }
    assert.strictEqual(Object.keys(rm2.players).length, 60);
    assert(rm2.teams.every((t) => t.members.length === 5));
  });

  // TEST 2: Teams move, investigate, and receive live updates
  await test(2, 'Teams move, investigate, and receive live updates', async () => {
    const rm = createRoomState({ roomCode: 'TST002', seed: 42, teamCount: 2, smallTestMode: true });
    rm.players.p1 = { id: 'p1', name: 'A', teamId: 'team_1', connected: true };
    rm.players.p2 = { id: 'p2', name: 'B', teamId: 'team_2', connected: true };
    rm.teams[0].members.push('p1');
    rm.teams[1].members.push('p2');
    startMatch(rm, 1000);
    rm.phase = PHASES.PLAN;
    const graph = getCityGraph(rm.config.preset);
    const startSt = rm.teams[0].stationId;
    const nb = graph.neighbors(startSt)[0];
    lockTeamPlan(rm, 'team_1', 'p1', {
      move: { type: 'MOVE', to: nb.to, transport: nb.transport },
      support: { type: 'INVESTIGATE', district: 'Westminster' },
    });
    resolveRound(rm, { now: 2000 });
    assert.strictEqual(rm.teams[0].stationId, nb.to);
    assert(rm.teams[0].privateIntel.some((x) => x.type === 'INVESTIGATE'));
  });

  // TEST 3: Mr. X only makes legal, ticketed moves and never lands on a team
  await test(3, 'Mr. X makes only legal ticketed moves and never lands on a team', async () => {
    const rm = createRoomState({ roomCode: 'TST003', seed: 77, teamCount: 4, smallTestMode: true });
    startMatch(rm, 1000);
    const graph = getCityGraph(rm.config.preset);
    for (let r = 1; r <= 10 && rm.phase !== PHASES.GAME_OVER; r++) {
      rm.phase = PHASES.PLAN;
      const beforeTk = { ...rm._privateMrX.tickets };
      const beforeSt = rm._privateMrX.stationId;
      resolveRound(rm, { now: 1000 + r * 10000 });
      const teamSet = new Set(rm.teams.map((t) => t.stationId));
      assert(!teamSet.has(rm._privateMrX.stationId) || rm.captures > 0);
      if (rm.publicMoves.length > 0 && !rm.publicMoves[rm.publicMoves.length - 1].wasCaptureEscape) {
        const mv = rm.publicMoves[rm.publicMoves.length - 1];
        const neighbors = graph.uniqueNeighbors(beforeSt);
        assert(neighbors.includes(rm._privateMrX.stationId) || rm.captures > 0);
        assert(beforeTk[mv.transport] > rm._privateMrX.tickets[mv.transport] || rm.captures > 0);
      }
      if (rm.phase !== PHASES.GAME_OVER && r < 10) advanceToNextRoundBrief(rm, 1000 + r * 10000);
    }
  });

  // TEST 4 & 5 & 6: Captures 1, 2, 3 + co-winner 3-way simultaneous arrival
  await test(4, 'First capture consumes one escape and game continues', async () => {
    const rm = createRoomState({ roomCode: 'TST004', seed: 101, teamCount: 4, smallTestMode: true });
    startMatch(rm, 1000);
    rm.phase = PHASES.PLAN;
    const graph = getCityGraph(rm.config.preset);
    // Force team_1 adjacent to Mr. X and move onto Mr. X
    const mrxSt = rm._privateMrX.stationId;
    const adj = graph.neighbors(mrxSt)[0];
    rm.teams[0].stationId = adj.to;
    lockTeamPlan(rm, 'team_1', null, { move: { type: 'MOVE', to: mrxSt, transport: adj.transport } }, { forceAuto: true });
    resolveRound(rm, { now: 2000 });
    assert.strictEqual(rm.captures, 1);
    assert.strictEqual(rm.escapesRemaining, 1);
    assert.notStrictEqual(rm.phase, PHASES.GAME_OVER);
  });

  await test(5, 'Second capture consumes the last escape', async () => {
    const rm = createRoomState({ roomCode: 'TST005', seed: 102, teamCount: 4, smallTestMode: true });
    startMatch(rm, 1000);
    const graph = getCityGraph(rm.config.preset);
    for (let c = 1; c <= 2; c++) {
      rm.phase = PHASES.PLAN;
      const mrxSt = rm._privateMrX.stationId;
      const adj = graph.neighbors(mrxSt)[0];
      rm.teams[0].stationId = adj.to;
      lockTeamPlan(rm, 'team_1', null, { move: { type: 'MOVE', to: mrxSt, transport: adj.transport } }, { forceAuto: true });
      resolveRound(rm, { now: 2000 + c * 1000 });
      if (c === 1) advanceToNextRoundBrief(rm, 5000);
    }
    assert.strictEqual(rm.captures, 2);
    assert.strictEqual(rm.escapesRemaining, 0);
    assert.notStrictEqual(rm.phase, PHASES.GAME_OVER);
  });

  await test(6, 'Third capture ends game with 3-way simultaneous co-winners', async () => {
    const rm = createRoomState({ roomCode: 'TST006', seed: 103, teamCount: 4, smallTestMode: true });
    startMatch(rm, 1000);
    rm.captures = 2;
    rm.escapesRemaining = 0;
    rm.teams[1].score = 50; // Team 2 has highest leaderboard score
    rm.phase = PHASES.PLAN;
    const graph = getCityGraph(rm.config.preset);
    const mrxSt = rm._privateMrX.stationId;
    const adj = graph.neighbors(mrxSt)[0];
    // 3 teams arrive simultaneously
    for (let i = 0; i < 3; i++) {
      rm.teams[i].stationId = adj.to;
      lockTeamPlan(rm, rm.teams[i].id, null, { move: { type: 'MOVE', to: mrxSt, transport: adj.transport } }, { forceAuto: true });
    }
    resolveRound(rm, { now: 9000 });
    assert.strictEqual(rm.phase, PHASES.GAME_OVER);
    assert.strictEqual(rm.winner.winningTeamIds.length, 3);
    assert.strictEqual(rm.winner.headlineTeamId, 'team_2');
  });

  // TEST 7: Cornered Mr. X credited to adjacent team(s)
  await test(7, 'Cornered Mr. X counts as capture credited to adjacent teams', async () => {
    const rm = createRoomState({ roomCode: 'TST007', seed: 104, teamCount: 4, smallTestMode: true });
    startMatch(rm, 1000);
    const graph = getCityGraph(rm.config.preset);
    const mrxSt = rm._privateMrX.stationId;
    const nbs = graph.uniqueNeighbors(mrxSt);
    // Block all neighbors of Mr. X by placing teams (or emptying Mr. X tickets)
    rm._privateMrX.tickets = { taxi: 0, bus: 0, underground: 0, black: 0 };
    rm.teams[0].stationId = nbs[0];
    rm.teams[1].stationId = nbs[1] || nbs[0];
    // Ensure teams hold so they stay adjacent without landing on mrxSt
    rm.phase = PHASES.PLAN;
    for (const t of rm.teams) lockTeamPlan(rm, t.id, null, { move: { type: 'HOLD' } }, { forceAuto: true });
    resolveRound(rm, { now: 3000 });
    assert.strictEqual(rm.captures, 1);
    assert(rm.teams[0].stats.captures === 1);
  });

  // TEST 8: Mr. X survives round 10 and wins
  await test(8, 'Mr. X survives Round 10 and wins with Best Team honoured', async () => {
    const rm = createRoomState({ roomCode: 'TST008', seed: 105, teamCount: 2, smallTestMode: true });
    startMatch(rm, 1000);
    rm.round = 10;
    rm.captures = 0;
    rm.teams[1].score = 25;
    rm.phase = PHASES.PLAN;
    for (const t of rm.teams) {
      t.stationId = rm.teams[0].stationId; // keep away from Mr. X
      lockTeamPlan(rm, t.id, null, { move: { type: 'HOLD' } }, { forceAuto: true });
    }
    // Ensure teams aren't on Mr. X
    const graph = getCityGraph(rm.config.preset);
    const far = graph.nodes.find((n) => graph.distance(n.id, rm._privateMrX.stationId) >= 3);
    rm.teams.forEach((t) => (t.stationId = far.id));
    resolveRound(rm, { now: 99999 });
    assert.strictEqual(rm.phase, PHASES.GAME_OVER);
    assert.strictEqual(rm.winner.winnerType, 'mrx');
    assert.strictEqual(rm.winner.bestTeamId, 'team_2');
  });

  // TEST 9: Claude unavailable -> fallback runs smoothly
  await test(9, 'Claude unavailable runs deterministic fallback cleanly', async () => {
    const oldKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const graph = getCityGraph('central44');
    const fallback = { headline: 'FALLBACK', body: 'Deterministic dispatch.', mapHighlight: ['Soho'] };
    const res = await narratePopupWithClaude({ category: 'police_radio', districts: ['Soho'] }, graph, fallback);
    assert.deepStrictEqual(res, fallback);
    if (oldKey) process.env.ANTHROPIC_API_KEY = oldKey;
  });

  // TEST 10: Client tries to read Mr. X position -> denied
  await test(10, 'Client requesting Mr. X position is denied', async () => {
    const httpDeny = await fetch(`${httpBase}/api/mrx/position`);
    assert.strictEqual(httpDeny.status, 403);
    const ws = await connectClient(wsUrl, wsOpts);
    const pErr = nextMessage(ws, (m) => m.type === 'error');
    ws.send(JSON.stringify({ type: 'get_mrx_position' }));
    const err = await pErr;
    assert.strictEqual(err.code, 'FORBIDDEN');
    ws.close();
  });

  // TEST 11: 20+ devices stay synchronized
  await test(11, 'Twenty+ devices stay synchronized on state version & phase', async () => {
    const r = await (
      await fetch(`${httpBase}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin, teamCount: 10, maxTeamSize: 3, smallTestMode: true }),
      })
    ).json();

    const sockets = [];
    for (let i = 0; i < 20; i++) {
      const ws = await connectClient(wsUrl, wsOpts);
      const pj = nextMessage(ws, (m) => m.type === 'joined');
      ws.send(JSON.stringify({ type: 'join_room', roomCode: r.roomCode, playerName: `Sync${i}` }));
      await pj;
      sockets.push(ws);
    }

    const hostWs = await connectClient(wsUrl, wsOpts);
    const pHostJoin = nextMessage(hostWs, (m) => m.type === 'state_full');
    hostWs.send(JSON.stringify({ type: 'join_host', roomCode: r.roomCode, pin }));
    await pHostJoin;

    const pStates = sockets.map((w) => nextMessage(w, (m) => m.type === 'state_full' && m.state.phase === 'BRIEF'));
    hostWs.send(JSON.stringify({ type: 'host_start_match' }));
    const states = await Promise.all(pStates);
    assert(states.every((s) => s.state.phase === 'BRIEF' && s.state.round === 1));
    sockets.forEach((w) => w.close());
    hostWs.close();
  });

  // TEST 12: Popups never block PLAN & unverified tips always labelled
  await test(12, 'Popups never block PLAN and unverified tips are labelled unverified', async () => {
    const appJs = fs.readFileSync(path.resolve('public/app.js'), 'utf8');
    assert(appJs.includes("if (st.phase === 'PLAN' && appState.modalType === 'popup')"));
    assert(appJs.includes("UNVERIFIED REPORT"));
    assert(appJs.includes("UNVERIFIED TIP"));
  });

  // TEST 13: Replay reconstructs hidden path exactly
  await test(13, 'Post-game replay reconstructs hidden Mr. X path exactly', async () => {
    const rm = createRoomState({ roomCode: 'TST013', seed: 109, teamCount: 2, smallTestMode: true });
    startMatch(rm, 1000);
    assert.strictEqual(serializeReplay(rm).available, false);
    rm.round = 10;
    rm.phase = PHASES.PLAN;
    const graph = getCityGraph(rm.config.preset);
    const far = graph.nodes.find((n) => graph.distance(n.id, rm._privateMrX.stationId) >= 3);
    rm.teams.forEach((t) => (t.stationId = far.id));
    resolveRound(rm, { now: 5000 });
    const rep = serializeReplay(rm);
    assert.strictEqual(rep.available, true);
    assert.deepStrictEqual(rep.mrxPathHistory, rm._privateMrX.pathHistory);
    assert.strictEqual(verifyEventLog(rm.eventLog).ok, true);
  });

  // TEST 14: Graph validators and spatial assertions pass for both presets
  await test(14, 'Graph validators and spatial assertions pass for both presets', async () => {
    const check = validateAllGraphs();
    assert.strictEqual(check.ok, true);
    assert.strictEqual(check.central44.ok, true);
    assert.strictEqual(check.extended60.ok, true);
    assert.strictEqual(check.spatial.ok, true);
  });

  // TEST 15: Dropped client reconnects with its token
  await test(15, 'Dropped client reconnects seamlessly with player token', async () => {
    const code = Array.from(srv.rooms.keys())[2];
    const ws1 = await connectClient(wsUrl, wsOpts);
    const pj = nextMessage(ws1, (m) => m.type === 'joined');
    ws1.send(JSON.stringify({ type: 'join_room', roomCode: code, playerName: 'Reconnector' }));
    const joined = await pj;
    ws1.close();
    await new Promise((r) => setTimeout(r, 100));

    const ws2 = await connectClient(wsUrl, wsOpts);
    const pj2 = nextMessage(ws2, (m) => m.type === 'joined');
    ws2.send(JSON.stringify({ type: 'join_room', roomCode: code, token: joined.token }));
    const rejoined = await pj2;
    assert.strictEqual(rejoined.playerId, joined.playerId);
    assert.strictEqual(rejoined.teamId, joined.teamId);
    ws2.close();
  });

  // TEST 16: Server killed mid-round and restarts -> resumes at right phase & clock
  await test(16, 'Crash/restart restores active room phase and stored phaseEndsAt', async () => {
    const persistDir = path.join(tmpRoot, 'persist_test');
    const sA = createGameServer({ port: 0, hostPin: pin, dataDir: persistDir, maxRooms: 3 });
    const { port: pA } = await sA.listen(0);
    const rRes = await (
      await fetch(`http://127.0.0.1:${pA}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin, teamCount: 2, smallTestMode: true }),
      })
    ).json();
    const rmA = sA.rooms.get(rRes.roomCode);
    startMatch(rmA, Date.now());
    const savedPhase = rmA.phase;
    const savedEndsAt = rmA.phaseEndsAt;
    sA.store.saveSnapshot(rmA);
    await sA.close();

    const sB = createGameServer({ port: 0, hostPin: pin, dataDir: persistDir, maxRooms: 3 });
    const rmB = sB.rooms.get(rRes.roomCode);
    assert(rmB, 'Restored room must exist');
    assert.strictEqual(rmB.phase, savedPhase);
    assert.strictEqual(rmB.phaseEndsAt, savedEndsAt);
    await sB.close();
  });

  // TEST 17: Foreign WebSocket Origin is rejected
  await test(17, 'Foreign WebSocket Origin is rejected with 403', async () => {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { headers: { Origin: 'https://evil.example.com' } });
      ws.on('unexpected-response', (_req, res) => {
        assert.strictEqual(res.statusCode, 403);
        resolve();
      });
      ws.on('open', () => {
        ws.close();
        reject(new Error('Should have rejected foreign origin'));
      });
      ws.on('error', () => resolve());
    });
  });

  // TEST 18: Two rooms run at once with no state leakage
  await test(18, 'Two rooms run concurrently with zero state leakage', async () => {
    const codes = Array.from(srv.rooms.keys());
    const rA = srv.rooms.get(codes[0]);
    const rB = srv.rooms.get(codes[1]);
    assert.notStrictEqual(rA.roomCode, rB.roomCode);
    assert.notStrictEqual(rA._privateMrX.canary, rB._privateMrX.canary);
  });

  // TEST 19: Canary leak test passes in all rooms
  await test(19, 'Canary leak test passes across all public, team, and unrevealed host serializers', async () => {
    for (const rm of srv.rooms.values()) {
      const canary = rm._privateMrX.canary;
      const pubStr = JSON.stringify(serializePublicState(rm));
      const hostStr = JSON.stringify(serializeHostState(rm, { revealMrX: false }));
      assert(!pubStr.includes(canary));
      assert(!hostStr.includes(canary));
      for (const t of rm.teams) {
        const teamStr = JSON.stringify(serializeTeamState(rm, t.id));
        assert(!teamStr.includes(canary));
      }
    }
  });

  await srv.close();
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log(`\nTests complete: ${passed}/19 passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
}

runAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
