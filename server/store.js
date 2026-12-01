import fs from 'fs';
import path from 'path';

/**
 * Persistence store: saves full JSON snapshots at phase boundaries into DATA_DIR
 * and maintains an append-only NDJSON event log per room for crash/restart recovery.
 */
export class RoomStore {
  constructor(dataDir = process.env.DATA_DIR || './data') {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  _roomDir(roomCode) {
    const safeCode = String(roomCode).replace(/[^A-Z0-9_-]/gi, '');
    const dir = path.resolve(this.dataDir, safeCode);
    if (!dir.startsWith(this.dataDir + path.sep)) {
      throw new Error('Invalid room code path');
    }
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  _serializeStateForDisk(state) {
    const copy = {
      ...state,
      scheduledSightingRounds: Array.from(state.scheduledSightingRounds || []),
    };
    return JSON.stringify(copy);
  }

  _hydrateStateFromDisk(raw) {
    const parsed = JSON.parse(raw);
    parsed.scheduledSightingRounds = new Set(parsed.scheduledSightingRounds || []);
    return parsed;
  }

  saveSnapshot(state) {
    const dir = this._roomDir(state.roomCode);
    const snapPath = path.join(dir, 'snapshot.json');
    const tmpPath = path.join(dir, 'snapshot.json.tmp');
    fs.writeFileSync(tmpPath, this._serializeStateForDisk(state), 'utf8');
    fs.renameSync(tmpPath, snapPath);

    // Sync append-only event log up to current eventLog length
    this.syncEvents(state);
  }

  syncEvents(state) {
    const dir = this._roomDir(state.roomCode);
    const logPath = path.join(dir, 'events.ndjson');
    let existingLines = 0;
    if (fs.existsSync(logPath)) {
      const content = fs.readFileSync(logPath, 'utf8');
      existingLines = content ? content.trim().split('\n').length : 0;
    }
    if (state.eventLog.length > existingLines) {
      const toAppend = state.eventLog
        .slice(existingLines)
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n';
      fs.appendFileSync(logPath, toAppend, 'utf8');
    }
  }

  loadAllRooms() {
    const rooms = [];
    if (!fs.existsSync(this.dataDir)) return rooms;
    const entries = fs.readdirSync(this.dataDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const snapPath = path.join(this.dataDir, ent.name, 'snapshot.json');
      if (fs.existsSync(snapPath)) {
        try {
          const state = this._hydrateStateFromDisk(fs.readFileSync(snapPath, 'utf8'));
          // Mark all players disconnected on fresh boot until they reconnect with token
          for (const p of Object.values(state.players || {})) {
            if (!p.isBot) p.connected = false;
          }
          rooms.push(state);
        } catch (err) {
          console.error(`Failed to restore room ${ent.name}:`, err.message);
        }
      }
    }
    return rooms;
  }

  deleteRoom(roomCode) {
    const safeCode = String(roomCode).replace(/[^A-Z0-9_-]/gi, '');
    const dir = path.resolve(this.dataDir, safeCode);
    if (dir.startsWith(this.dataDir + path.sep) && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
