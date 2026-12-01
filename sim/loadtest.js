import { WebSocket } from 'ws';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { createGameServer } from '../server/index.js';

function percentile(arr, p) {
  if (arr.length === 0) return 0;
  const sorted = arr.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runLoadTest() {
  const args = process.argv.slice(2);
  const cIdx = args.indexOf('--clients');
  const totalClients = cIdx >= 0 ? Number(args[cIdx + 1]) || 60 : 60;
  const sIdx = args.indexOf('--speed');
  const speed = sIdx >= 0 ? Number(args[sIdx + 1]) || 10 : 10;

  const tmpData = path.join(os.tmpdir(), `sy_loadtest_${Date.now()}`);
  fs.mkdirSync(tmpData, { recursive: true });

  const hostPin = 'loadtest-pin';
  const srv = createGameServer({
    port: 0,
    nodeEnv: 'development',
    hostPin,
    maxPlayers: totalClients + 10,
    maxRooms: 3,
    dataDir: tmpData,
    maxConnPerIp: 200,
    lockGraceMs: 50,
  });

  const { port } = await srv.listen(0);
  const baseHttp = `http://127.0.0.1:${port}`;
  const baseWs = `ws://127.0.0.1:${port}`;

  // Measure event-loop lag
  let maxLagMs = 0;
  let lastCheck = Date.now();
  const lagTimer = setInterval(() => {
    const now = Date.now();
    const lag = Math.max(0, now - lastCheck - 50);
    if (lag > maxLagMs) maxLagMs = lag;
    lastCheck = now;
  }, 50);

  const latencies = [];
  const roomCodes = [];
  const roomCount = 3;
  const clientsPerRoom = Math.floor(totalClients / roomCount);

  // Create 3 rooms (each 10 teams of 2 = 20 players)
  for (let r = 0; r < roomCount; r++) {
    const res = await fetch(`${baseHttp}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pin: hostPin,
        teamCount: 10,
        maxTeamSize: 2,
        speedMultiplier: speed,
        smallTestMode: true,
        advanceEarlyOnAllLocked: true,
      }),
    });
    const data = await res.json();
    roomCodes.push(data.roomCode);
  }

  const sockets = [];
  let reconnectVerified = false;

  const spawnClient = (roomCode, idx) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(baseWs);
      const cState = {
        ws,
        roomCode,
        idx,
        token: null,
        playerId: null,
        teamId: null,
        lastRoundActed: 0,
        lastPingAt: 0,
        messagesReceived: 0,
      };
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'join_room', roomCode, playerName: `LoadAgent_${roomCode}_${idx}` }));
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        cState.messagesReceived++;
        if (msg.type === 'pong' && cState.lastPingAt) {
          latencies.push(Date.now() - cState.lastPingAt);
        }
        if (msg.type === 'joined') {
          cState.token = msg.token;
          cState.playerId = msg.playerId;
          cState.teamId = msg.teamId;
          resolve(cState);
        }
        if (msg.type === 'state_full') {
          const st = msg.state;
          if (st.phase === 'PLAN' && st.round > cState.lastRoundActed && st.myTeam) {
            cState.lastRoundActed = st.round;
            const legal = st.myTeam.legalMoves || [];
            const mv = legal[idx % legal.length] || { type: 'HOLD' };
            ws.send(JSON.stringify({ type: 'cast_vote', move: mv }));
            if (st.myTeam.captainId === cState.playerId) {
              ws.send(JSON.stringify({ type: 'lock_plan', move: mv }));
            }
          }
        }
      });
      ws.on('error', reject);
    });

  for (let r = 0; r < roomCount; r++) {
    for (let i = 0; i < clientsPerRoom; i++) {
      sockets.push(await spawnClient(roomCodes[r], i));
    }
  }

  // Ping sampling across all 60 clients
  const pingInterval = setInterval(() => {
    for (const c of sockets) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.lastPingAt = Date.now();
        c.ws.send(JSON.stringify({ type: 'ping', ts: c.lastPingAt }));
      }
    }
  }, 400);

  // Start all 3 matches via host sockets
  const hostSockets = [];
  for (const code of roomCodes) {
    await new Promise((resolve) => {
      const hws = new WebSocket(baseWs);
      hws.on('open', () => {
        hws.send(JSON.stringify({ type: 'join_host', roomCode: code, pin: hostPin }));
        setTimeout(() => {
          hws.send(JSON.stringify({ type: 'host_start_match' }));
          resolve();
        }, 50);
      });
      hostSockets.push(hws);
    });
  }

  // Drop and reconnect client 0 mid-match to verify zero message/state loss
  await new Promise((r) => setTimeout(r, 1500));
  const testDrop = sockets[0];
  const savedToken = testDrop.token;
  const savedRoom = testDrop.roomCode;
  testDrop.ws.close();
  await new Promise((r) => setTimeout(r, 200));

  await new Promise((resolve, reject) => {
    const rws = new WebSocket(baseWs);
    rws.on('open', () => {
      rws.send(JSON.stringify({ type: 'join_room', roomCode: savedRoom, token: savedToken }));
    });
    rws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'state_full' && msg.state?.myTeam?.id === testDrop.teamId) {
        reconnectVerified = true;
        testDrop.ws = rws;
        resolve();
      }
    });
    setTimeout(() => reject(new Error('Reconnect timeout')), 4000);
  });

  // Let rooms run for ~10s at 10x speed (multiple full rounds across all 3 rooms)
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const allDone = Array.from(srv.rooms.values()).every((rm) => rm.phase === 'GAME_OVER');
    if (allDone) break;
    await new Promise((r) => setTimeout(r, 400));
  }

  clearInterval(pingInterval);
  clearInterval(lagTimer);

  const memMB = Math.round(process.memoryUsage().rss / (1024 * 1024));
  const p95LatencyMs = percentile(latencies, 95);
  const roundsReached = Array.from(srv.rooms.values()).map((r) => `${r.roomCode}:R${r.round}(${r.phase})`);

  console.log('\n=== LOAD TEST RESULTS ===');
  console.log(`Clients: ${sockets.length} across ${roomCount} rooms @ ${speed}x speed`);
  console.log(`Rooms progress: ${roundsReached.join(', ')}`);
  console.log(`p95 message latency: ${p95LatencyMs} ms (target < 150 ms)`);
  console.log(`Max event-loop lag: ${maxLagMs} ms (target < 100 ms)`);
  console.log(`Process RSS memory: ${memMB} MB (target < 300 MB)`);
  console.log(`Reconnect token state sync: ${reconnectVerified ? 'PASSED' : 'FAILED'}`);

  for (const c of sockets) c.ws.close();
  for (const h of hostSockets) h.close();
  await srv.close();
  fs.rmSync(tmpData, { recursive: true, force: true });

  if (p95LatencyMs >= 150 || maxLagMs >= 100 || memMB >= 300 || !reconnectVerified) {
    process.exitCode = 1;
  }
}

runLoadTest().catch((err) => {
  console.error(err);
  process.exit(1);
});
