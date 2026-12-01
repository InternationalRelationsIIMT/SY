/**
 * Deterministic seeded PRNG (Mulberry32 + FNV-1a seed hashing).
 * Never uses Math.random() so simulations and engine resolution are 100% reproducible.
 */

export function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return (seed >>> 0) || 0x9e3779b9;
  }
  const str = String(seed ?? 'scotland-yard-default');
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 0x9e3779b9;
}

export class SeededRNG {
  constructor(seed) {
    this.initialSeed = seed;
    this.state = hashSeed(seed);
  }

  /** Returns float in [0, 1) */
  next() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns integer in [min, max] inclusive */
  int(min, max) {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Picks one element from non-empty array */
  pick(arr) {
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(this.next() * arr.length)];
  }

  /** Returns a new shuffled copy of array */
  shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /** Returns true with probability p */
  chance(p) {
    return this.next() < p;
  }

  /** Fork an independent deterministic child RNG */
  fork(label) {
    return new SeededRNG(`${this.state}:${label}`);
  }

  /** Serialize internal state */
  toJSON() {
    return { initialSeed: this.initialSeed, state: this.state };
  }

  static fromJSON(obj) {
    const rng = new SeededRNG(obj?.initialSeed ?? 1);
    if (typeof obj?.state === 'number') {
      rng.state = obj.state >>> 0;
    }
    return rng;
  }
}
