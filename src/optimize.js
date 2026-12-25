// Local-search optimizer for a build's stat split.
//
// From a split, try every move of one or two points between stats (one-to-one, one stat to two,
// two stats to one), all on shared seeds against the current split: first a quick pass on a few
// runs to shortlist, then the shortlist precisely. Take the best clearly positive move and repeat
// until none is. Do that from the build's own split and a few other starts (other
// saved builds, an even spread), then compare the finishers against the starting build.
import { STATS, STAT_LABELS, statCaps, statBudget } from './gamedata.js';
import { buildState } from './account.js';
import { compare, DEFAULTS, Cancelled, BLOCK } from './sim.js';
import { effects } from './effects.js';
import { Z99 } from './stats.js';
import { goalMetric, describe } from './roi.js';

const sum = (s) => STATS.reduce((t, k) => t + (s[k] | 0), 0);
const key = (s) => STATS.map((k) => s[k] | 0).join('-');
const open = (account) => { const c = statCaps(account); return STATS.filter((k) => c[k] > 0); };

/**
 * What a build's result depends on: its own split and priority, and the levels and upgrades the
 * engine reads. Other builds are only extra starting points, so changing them doesn't matter.
 */
export const optimizeKey = (pool, account, build) => [pool.prepare(buildState(account, build)).hash,
  build.goal, account.arch_level | 0, account.current_max_floor | 0].join('|');

/** Fixes a split to this account: drops points over a cap or over budget, ready for filling. */
export function fitSplit(account, stats) {
  const caps = statCaps(account);
  const s = Object.fromEntries(STATS.map((k) => [k, Math.min(stats[k] | 0, caps[k])]));
  let over = sum(s) - statBudget(account);
  for (const k of [...STATS].reverse()) {   // trim from the least common stats first
    while (over > 0 && s[k] > 0) { s[k] -= 1; over -= 1; }
  }
  return s;
}

/** An even spread of the budget over the open stats, respecting caps. */
export function evenSplit(account) {
  const caps = statCaps(account);
  const s = Object.fromEntries(STATS.map((k) => [k, 0]));
  let left = statBudget(account);
  const ks = open(account);
  while (left > 0) {
    let moved = false;
    for (const k of ks) if (left > 0 && s[k] < caps[k]) { s[k] += 1; left -= 1; moved = true; }
    if (!moved) break;
  }
  return s;
}

/** Every split one or two points away (same total), within caps. */
export function neighbours(account, stats) {
  const caps = statCaps(account);
  const ks = open(account);
  const out = new Map();
  const add = (deltas, label) => {
    const s = { ...stats };
    for (const [k, d] of deltas) s[k] = (s[k] | 0) + d;
    if (ks.some((k) => s[k] < 0 || s[k] > caps[k])) return;
    const id = key(s);
    if (id !== key(stats) && !out.has(id)) out.set(id, { key: id, stats: s, label });
  };
  const L = STAT_LABELS;
  for (const a of ks) for (const b of ks) {
    if (a === b) continue;
    add([[a, -1], [b, 1]], `${L[a]} → ${L[b]}`);
    add([[a, -2], [b, 2]], `2 ${L[a]} → ${L[b]}`);
    for (const c of ks) {
      if (c === a || c <= b || c === b) continue;
      add([[a, -2], [b, 1], [c, 1]], `2 ${L[a]} → ${L[b]}, ${L[c]}`);   // one stat to two
      add([[b, -1], [c, -1], [a, 2]], `${L[b]}, ${L[c]} → ${L[a]}`);    // two stats to one
    }
  }
  return [...out.values()];
}

/**
 * Optimizes a stat split for a goal.
 * starts: [{ label, stats }] other splits to restart from (the build's own split is always first).
 * Returns { metric, start, best, gain, starts: [{label, stats, moves, result}], checked, timedOut }.
 */
export async function optimize(pool, account, build, goal, {
  starts = [], minSeeds = DEFAULTS.minSeeds, maxSeeds = DEFAULTS.maxSeeds,
  timeLimitMs = 120000, onProgress = null, isCancelled = () => false,
  quickSeeds = BLOCK, shortlist = 6,
} = {}) {
  const t0 = performance.now();
  const metric = goalMetric(goal, account);
  const state = (s) => buildState(account, { ...build, stats: s });
  const late = () => performance.now() - t0 > timeLimitMs;
  let checked = 0, timedOut = false;

  // Fill unassigned points one at a time, each where it helps most.
  async function fill(s) {
    s = fitSplit(account, s);
    const caps = statCaps(account);
    while (sum(s) < statBudget(account)) {
      const opts = open(account).filter((k) => s[k] < caps[k])
        .map((k) => ({ key: k, state: state({ ...s, [k]: s[k] + 1 }) }));
      if (!opts.length) break;
      const res = await compare(pool, state(s), opts, metric, { minSeeds, maxSeeds: minSeeds * 2 });
      const top = res.sort((x, y) => y.diff - x.diff)[0];
      s = { ...s, [top.key]: s[top.key] + 1 };
    }
    return s;
  }

  // A move is settled once clearly non-zero, or once it clearly can't beat the best clear gain.
  const decide = (r, all) => {
    if (Math.abs(r.diff) > Z99 * r.se) return 'stop';
    let floor = 0;
    for (const o of all) if (o.diff != null && o.diff > Z99 * o.se) floor = Math.max(floor, o.diff - Z99 * o.se);
    return floor > 0 && r.diff + Z99 * r.se < floor ? 'stop' : 'more';
  };

  // Splits searched so far → the run that searched them. The search is the same every time from a
  // given split (same seeds), so a run that reaches one ends where that run did.
  const been = new Map();

  async function climb(label, s0, i, n) {
    let s = await fill(s0);
    const moves = [], run = { label, from: s0, stats: s, moves };
    for (;;) {
      if (isCancelled()) throw new Cancelled();
      const met = been.get(key(s));
      if (met && met !== run) { s = met.stats; run.joined = met.label; break; }
      been.set(key(s), run);
      if (late()) { timedOut = true; break; }
      const opts = neighbours(account, s).map((o) => ({ ...o, state: state(o.stats) }));
      if (onProgress) onProgress({ label, start: i, of: n, moves: moves.length, options: opts.length, elapsed: performance.now() - t0 });
      // Quick pass: every nearby split on a few shared runs; keep the most promising few.
      const quick = await compare(pool, state(s), opts, metric, { minSeeds: quickSeeds, maxSeeds: quickSeeds });
      checked += opts.length;
      const keep = new Set(quick.sort((x, y) => y.diff - x.diff).slice(0, shortlist).map((r) => r.key));
      const short = opts.filter((o) => keep.has(o.key));
      const res = await compare(pool, state(s), short, metric, { minSeeds, maxSeeds, decide });
      const byKey = new Map(opts.map((o) => [o.key, o]));
      const best = res.filter((r) => r.status === 'clear' && r.diff > 0).sort((x, y) => y.diff - x.diff)[0];
      if (!best) break;
      const d = describe(best, metric);
      moves.push({ label: byKey.get(best.key).label, gain: d.gain, half95: d.half95, relative: d.relative, n: best.n });
      s = byKey.get(best.key).stats;
    }
    run.stats = s;
    return run;
  }

  const all = [{ label: 'This build', stats: build.stats }, ...starts];
  const seen = new Set();
  const runs = [];
  for (const [i, st] of all.entries()) {
    const k = key(fitSplit(account, st.stats));
    if (seen.has(k) || (i > 0 && late())) continue;
    seen.add(k);
    runs.push(await climb(st.label, st.stats, i, all.length));
  }

  // Finishers against the starting build, on the same seeds, at full depth.
  const startStats = fitSplit(account, build.stats);
  const finals = [];
  const fseen = new Set();
  for (const r of runs) {
    const k = key(r.stats);
    if (fseen.has(k)) continue;
    fseen.add(k);
    finals.push({ key: `f${finals.length}`, run: r, state: state(r.stats) });
  }
  const changed = finals.filter((f) => key(f.run.stats) !== key(startStats));
  let results = [];
  if (changed.length) {
    results = await compare(pool, state(startStats), changed, metric, { minSeeds: maxSeeds, maxSeeds });
  }
  for (const r of results) {
    const f = changed.find((x) => x.key === r.key);
    f.result = r;
    f.desc = describe(r, metric);
  }
  for (const r of runs) {
    const f = finals.find((x) => key(x.run.stats) === key(r.stats));
    r.result = f.result || null;
    r.desc = f.desc || null;
  }
  const better = changed.filter((f) => f.result.diff > 0).sort((x, y) => y.result.diff - x.result.diff)[0];
  // Everything else the better split changes (EXP, each fragment, floor push).
  const fx = better ? await effects(pool, state(startStats), state(better.run.stats), maxSeeds, (account.current_max_floor | 0) + 1) : null;
  return {
    effects: fx,
    metric, goal, start: startStats,
    best: better ? better.run.stats : startStats,
    bestRun: better ? better.run : null,
    gain: better ? better.desc : null,
    clear: better ? better.result.diff > Z99 * better.result.se : false,
    runs, checked, timedOut, ms: performance.now() - t0,
  };
}
