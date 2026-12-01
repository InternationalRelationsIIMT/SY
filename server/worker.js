import { Worker, isMainThread, parentPort } from 'worker_threads';
import { fileURLToPath } from 'url';
import { getCityGraph } from './engine/graph.js';
import { SeededRNG } from './engine/rng.js';
import { chooseMrXMove } from './engine/mrx.js';

if (!isMainThread && parentPort) {
  parentPort.on('message', (msg) => {
    const { taskId, aiInput, rngState, options } = msg;
    try {
      const graph = getCityGraph(aiInput.preset || 'central44');
      const rng = SeededRNG.fromJSON(rngState);
      const result = chooseMrXMove(graph, aiInput, rng, options || {});
      parentPort.postMessage({
        taskId,
        ok: true,
        result,
        rngState: rng.toJSON(),
      });
    } catch (err) {
      parentPort.postMessage({
        taskId,
        ok: false,
        error: err?.message || 'Worker error',
      });
    }
  });
}

/**
 * Manages a persistent worker_thread for Mr. X AI decisions with an 800ms budget.
 */
export class MrXWorkerRunner {
  constructor() {
    this.worker = null;
    this.pending = new Map();
    this.nextTaskId = 1;
    this.lastDecisionMs = 0;
    this._spawn();
  }

  _spawn() {
    if (!isMainThread) return;
    const workerUrl = fileURLToPath(import.meta.url);
    this.worker = new Worker(workerUrl);
    this.worker.on('message', (msg) => {
      const entry = this.pending.get(msg.taskId);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.taskId);
      if (msg.ok) {
        this.lastDecisionMs = msg.result?.elapsedMs || 0;
        entry.resolve(msg);
      } else {
        entry.reject(new Error(msg.error));
      }
    });
    this.worker.on('error', (err) => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(err);
        this.pending.delete(id);
      }
      this._spawn();
    });
  }

  async decide(aiInput, rngState, { budgetMs = 800, options = {} } = {}) {
    if (!this.worker) {
      const graph = getCityGraph(aiInput.preset || 'central44');
      const rng = SeededRNG.fromJSON(rngState);
      const result = chooseMrXMove(graph, aiInput, rng, options);
      this.lastDecisionMs = result.elapsedMs;
      return { result, rngState: rng.toJSON() };
    }

    const taskId = this.nextTaskId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.has(taskId)) {
          this.pending.delete(taskId);
          // Deterministic synchronous fallback if budget exceeded
          const graph = getCityGraph(aiInput.preset || 'central44');
          const rng = SeededRNG.fromJSON(rngState);
          const result = chooseMrXMove(graph, aiInput, rng, options);
          this.lastDecisionMs = result.elapsedMs;
          resolve({ result, rngState: rng.toJSON(), timedOut: true });
        }
      }, budgetMs);

      this.pending.set(taskId, {
        timer,
        resolve: (msg) => resolve({ result: msg.result, rngState: msg.rngState }),
        reject: () => {
          const graph = getCityGraph(aiInput.preset || 'central44');
          const rng = SeededRNG.fromJSON(rngState);
          const result = chooseMrXMove(graph, aiInput, rng, options);
          resolve({ result, rngState: rng.toJSON() });
        },
      });

      this.worker.postMessage({ taskId, aiInput, rngState, options });
    });
  }

  close() {
    if (this.worker) {
      this.worker.terminate().catch(() => {});
      this.worker = null;
    }
  }
}
