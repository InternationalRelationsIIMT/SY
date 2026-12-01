# SCOTLAND YARD – THE MR. X PROTOCOL

> *"{N} detectives. One elusive target. Three captures. Forty minutes."*

A deterministic, server-authoritative multiplayer deduction and pursuit game for up to 12 detective teams (60 players) across 3 isolated rooms, hunting a real lookahead AI-controlled Mr. X across an original, stylised map of London.

---

## 1. Install & Run Locally (LAN Event)

Requirements: **Node.js 18+** and **one runtime dependency (`ws`)**.

```bash
npm install
npm start
```

The server binds to `0.0.0.0:3000` and prints the exact LAN address on boot:
- Players on the same Wi-Fi open: `http://<LAN-IP>:3000`
- Host Command Console: `http://<LAN-IP>:3000/host`
- Big-Screen Projector Board: `http://<LAN-IP>:3000/board`

Works 100% offline on a local network (system font fallbacks apply if Google Fonts is unreachable).

---

## 2. Cloud Hosting Profiles (Single Instance + WebSockets)

Because active room clocks, WebSocket sockets, and Mr. X's private state live in memory and snapshot to disk, **run ONE instance only** (no sticky sessions required) on a plan that **never sleeps during an event** and supports WebSockets (`wss://` is derived automatically from `location.protocol`).

### Docker
```bash
docker build -t scotland-yard-mrx .
docker run -d -p 3000:3000 \
  -e NODE_ENV=production \
  -e HOST_PIN=your-secret-pin \
  -e ALLOWED_ORIGINS=https://your-domain.example \
  -v sy_data:/app/data \
  scotland-yard-mrx
```

### Render (`render.yaml`)
1. Connect the repository as a Blueprint or Web Service using `render.yaml` (`numInstances: 1`, `plan: starter` or higher so it does not spin down).
2. Set `HOST_PIN` (mandatory in production) and `ALLOWED_ORIGINS` (e.g. `https://your-app.onrender.com`).
3. Persistent disk mounts at `/var/data` for crash/restart recovery.

### Railway
1. Deploy from GitHub with `Start Command: node server/index.js`.
2. Attach a persistent Volume at `/app/data` and set `DATA_DIR=/app/data`, `NODE_ENV=production`, `TRUST_PROXY=true`, `HOST_PIN=<pin>`, `ALLOWED_ORIGINS=https://<your-service>.up.railway.app`.
3. Set Healthcheck Path to `/healthz`.

### Fly.io (`fly.toml`)
```bash
fly launch --no-deploy
fly volumes create sy_data --size 1 --region lhr
fly secrets set HOST_PIN="your-secret-pin" ALLOWED_ORIGINS="https://scotland-yard-mrx-protocol.fly.dev"
fly deploy
```

---

## 3. Quick Remote Play via Tunnel (Laptop Host)

For remote play without cloud deployment, run locally and expose port `3000` via a tunnel:

- **Cloudflare Tunnel**:
  ```bash
  cloudflared tunnel --url http://localhost:3000
  ```
- **ngrok**:
  ```bash
  ngrok http 3000
  ```

> **Caveat**: Keep your laptop plugged into AC power and disable sleep/hibernation for the full 40-minute match.

---

## 4. Environment Variables

| Variable | Default | Notes |
| --- | --- | --- |
| `PORT` | `3000` | HTTP + WebSocket listen port |
| `NODE_ENV` | `development` | In `production`, server refuses to boot without `HOST_PIN` |
| `HOST_PIN` | `""` | Mandatory in production; protects `/api/rooms` and `/host` |
| `ALLOWED_ORIGINS` | `""` | Comma-separated origins enforced on WebSocket upgrades |
| `MAX_PLAYERS` | `60` | Maximum concurrent players per room |
| `MAX_ROOMS` | `3` | Maximum isolated concurrent matches |
| `DATA_DIR` | `./data` | Directory for phase snapshots and `events.ndjson` |
| `TRUST_PROXY` | `false` | Set `true` behind Render / Railway / Fly / Cloudflare |
| `ANTHROPIC_API_KEY` | `""` | Optional server-side key for bounded Narrator & Adviser |
| `ANTHROPIC_MODEL` | `claude-haiku-4-5` | Optional Anthropic model name |

---

## 5. Data Schema & Replay

Each active room persists to `${DATA_DIR}/${ROOM_CODE}/`:
- `snapshot.json`: Full serialized room state saved atomically at every phase boundary (`phase`, `round`, `phaseEndsAt`, `teams`, `players`, `publicMoves`, `sightings`, `eventLog`, and server-only `_privateMrX`). On server restart, active rooms resume seamlessly from their stored `phaseEndsAt`.
- `events.ndjson`: Append-only tamper-evident event log where every record contains `{ seq, ts, type, payload, prevHash, hash }` (SHA-256 chain).

**Reading the Replay**:
Once a match enters `GAME_OVER`, `serializeReplay(room)` unlocks `mrxPathHistory` (the exact station IDs visited from step 0 through final capture/Round 10), `mrxDecisionLog` (candidate move scores and AI features per round), `publicMoves`, `sightings`, and `disruptions`. Use the Prev / Next Replay controls in the end-of-match modal to step through Mr. X's true route on the map.

---

## 6. Verification, Simulation & Pre-Event Checklist

- Run unit & integration suite (19 tests): `npm test`
- Run calibration simulator: `npm run sim -- --matches 10000`
- Run 60-client / 3-room load test: `npm run loadtest -- --clients 60 --speed 10`

### Pre-Event Checklist
1. Run `npm run loadtest -- --clients 60 --speed 10` and verify p95 < 150 ms, lag < 100 ms, memory < 300 MB.
2. Check `GET /healthz` and `GET /metrics` return `200 OK` with `"ok": true`.
3. Test joining from a phone on cellular/mobile data (not just office Wi-Fi) to confirm `wss://` upgrade works.
4. Confirm `HOST_PIN` is set in production env and `ALLOWED_ORIGINS` matches the public URL.
5. Open `/board` on the room projector and verify 10x test mode works cleanly before resetting for the live event.

---

## Tuning Difficulty, Clue Rates & Pacing
Edit `server/engine/config.js` (or `server/data/tuned_constants.json`) to adjust `tau` (lower = sharper Hard AI) and `weights` (`A` risk avoidance, `G` lookahead).
Modify `sightingRounds`, `midpointSightingRound`, and `tierPrecisionBias` per team count `T` to make public clues earlier or tighter.
Adjust `p_true` (`easy`/`normal`/`hard`) to control the reliability of unverified informant tips.
Change `PHASE_DURATIONS_SEC` (`BRIEF`, `PLAN`, `LOCK_RESOLVE`, `MRX_MOVES`, `REPORT`) in `server/engine/config.js` to alter total match duration.
Use the Host Console `1x / 10x` speed toggle or `advanceEarlyOnAllLocked` for rapid practice runs without editing code.
