// Simulation core: a pool of engine workers, a result cache, and shared-seed comparisons.
//
// Seeds: a state's runs are always seeds 1, 2, 3, ... in blocks of BLOCK. Every option in a
// comparison uses the same seeds as the baseline, so luck cancels out of the differences.
import { COLS, rateDiff, reachDiff, Z99 } from './stats.js';

export const BLOCK = 1000;
export const DEFAULTS = { minSeeds: 2000, maxSeeds: 20000 };

const codec = () => globalThis.IoMWasmStateCodec;

export class Cancelled extends Error {
  constructor() { super('cancelled'); this.name = 'Cancelled'; }
}

/** 64-bit-ish hash of the packed engine input (two FNV-1a passes). */
function hashBytes(u8) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < u8.length; i++) {
    a = Math.imul(a ^ u8[i], 0x01000193);
    b = Math.imul(b ^ u8[i], 0x5bd1e995) ^ (b >>> 15);
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
}

export class SimPool {
  constructor({ size, workerUrl = new URL('../app/engine-worker.js', import.meta.url), cacheBlocks = 400 } = {}) {
    const hc = navigator.hardwareConcurrency || 4;
    this.size = size || Math.max(1, Math.min(8, hc));
    this.workerUrl = workerUrl;
    this.cacheBlocks = cacheBlocks;
    this.cache = new Map();      // key -> Float64Array (insertion order = LRU order)
    this.pending = new Map();    // key -> Promise (in flight)
    this.queue = [];
    this.idle = [];
    this.gen = 0;                // bumped by cancel()
    this.seq = 0;
    this.runs = 0;               // runs simulated (not cached)
    this.msPerRun = null;        // wall-clock per run across the pool, recent average
  }

  init() {
    if (this.ready) return this.ready;
    this.workers = Array.from({ length: this.size }, () => new Worker(this.workerUrl));
    this.ready = Promise.all(this.workers.map((w) => this._call(w, { cmd: 'init' })))
      .then(() => { this.idle = [...this.workers]; });
    return this.ready;
  }

  _call(w, msg, transfer) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const onMsg = (e) => {
        if (e.data.id !== id) return;
        w.removeEventListener('message', onMsg);
        e.data.ok ? resolve(e.data) : reject(new Error(e.data.error));
      };
      w.addEventListener('message', onMsg);
      w.postMessage({ id, ...msg }, transfer || []);
    });
  }

  /** Packs a state once; the result is what block()/rows() take. */
  prepare(state) {
    const packed = codec().packPlayerState(state);
    return { packed, hash: hashBytes(packed) };
  }

  /** Drops queued work (running blocks finish and are cached). Pending promises reject with Cancelled. */
  cancel() {
    this.gen++;
    const q = this.queue;
    this.queue = [];
    for (const t of q) { this.pending.delete(t.key); t.reject(new Cancelled()); }
  }

  _pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop();
      const t = this.queue.shift();
      const started = performance.now();
      this._call(w, { cmd: 'run', packed: t.packed, from: t.from, to: t.to })
        .then(({ rows }) => {
          const n = t.to - t.from + 1;
          this.runs += n;
          const ms = (performance.now() - started) / n / this.size;
          this.msPerRun = this.msPerRun == null ? ms : this.msPerRun * 0.8 + ms * 0.2;
          this._store(t.key, rows);
          t.resolve(rows);
        }, t.reject)
        .finally(() => { this.pending.delete(t.key); this.idle.push(w); this._pump(); });
    }
  }

  _store(key, rows) {
    this.cache.set(key, rows);
    while (this.cache.size > this.cacheBlocks) this.cache.delete(this.cache.keys().next().value);
  }

  /** Rows for seed block b (seeds b*BLOCK+1 .. (b+1)*BLOCK) of a prepared state. */
  block(prep, b) {
    const key = prep.hash + ':' + b;
    const hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); return Promise.resolve(hit); }
    if (this.pending.has(key)) return this.pending.get(key);
    const p = new Promise((resolve, reject) => {
      this.queue.push({ key, packed: prep.packed, from: b * BLOCK + 1, to: (b + 1) * BLOCK, resolve, reject });
    });
    this.pending.set(key, p);
    this._pump();
    return p;
  }

  /** Rows for seeds 1..n (n rounded up to whole blocks), as one Float64Array. */
  async rows(prep, n) {
    await this.init();
    const nb = Math.ceil(n / BLOCK);
    const parts = await Promise.all(Array.from({ length: nb }, (_, b) => this.block(prep, b)));
    const out = new Float64Array(nb * BLOCK * COLS);
    parts.forEach((p, b) => out.set(p, b * BLOCK * COLS));
    return out;
  }
}

/**
 * Compares options against a baseline on shared seeds, adding seed blocks to each option only
 * until its answer is settled.
 *
 * metric: { type: 'rate', col } (per banked second) or { type: 'reach', floor }.
 * decide(r, all): 'stop' | 'more'. Default: stop once the 99% range excludes zero.
 * Each result: { key, n, base, cand, diff, se, half95, status: 'clear' | 'stopped' | 'unclear' }.
 */
export async function compare(pool, base, options, metric, {
  minSeeds = DEFAULTS.minSeeds, maxSeeds = DEFAULTS.maxSeeds, decide = null, onProgress = null, also = null,
} = {}) {
  // also: { name: col } rates to measure on the same runs once an option settles (no extra runs).
  const basePrep = pool.prepare(base);
  const res = options.map((o) => ({ key: o.key, prep: pool.prepare(o.state), n: minSeeds, status: 'more' }));
  const measure = (b, c, n) => (metric.type === 'reach' ? reachDiff(b, c, metric.floor, n) : rateDiff(b, c, metric.col, n));
  const settled = (r) => Math.abs(r.diff) > Z99 * r.se;

  for (;;) {
    const active = res.filter((r) => r.status === 'more');
    if (!active.length) break;
    const nBase = Math.max(...active.map((r) => r.n));
    const [baseRows, ...candRows] = await Promise.all([
      pool.rows(basePrep, nBase), ...active.map((r) => pool.rows(r.prep, r.n)),
    ]);
    active.forEach((r, i) => {
      Object.assign(r, measure(baseRows, candRows[i], r.n));
      const verdict = decide ? decide(r, res) : (settled(r) ? 'stop' : 'more');
      if (verdict === 'stop') r.status = settled(r) ? 'clear' : 'stopped';
      else if (r.n >= maxSeeds) r.status = 'unclear';
      else r.n = Math.min(maxSeeds, r.n + BLOCK);
      if (also && r.status !== 'more') {
        r.also = {};
        for (const [k, col] of Object.entries(also)) r.also[k] = rateDiff(baseRows, candRows[i], col, r.n);
      }
    });
    if (onProgress) onProgress(res);
  }
  return res.map(({ prep, ...r }) => r);
}
