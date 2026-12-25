// Global ROI: what each affordable upgrade (and each +1 stat) is worth for a build's goal,
// ranked by gain per unit spent within each currency. Shared seeds, adaptive sampling.
import { compare, DEFAULTS, BLOCK } from './sim.js';
import { Z99, COL } from './stats.js';
import { buildState, unassigned } from './account.js';
import {
  STATS, UPGRADE_IDS, upgradeLock, upgradeCap, calculateUpgradeCost, ascTier, statCaps, upgradeName, nextStageUnlocks,
} from './gamedata.js';

/** Every rate a row also reports (relative change on the same runs). */
export const ALSO = { xp: COL.xp, com: COL.frag(1), rare: COL.frag(2), epic: COL.frag(3) };

/** What a goal measures. Rate goals are per banked second; floor push is chance per run. */
export function goalMetric(goal, account) {
  switch (goal) {
    case 'com': return { type: 'rate', col: 3, label: 'Common' };
    case 'rare': return { type: 'rate', col: 4, label: 'Rare' };
    case 'epic': return { type: 'rate', col: 5, label: 'Epic' };
    case 'floor': return { type: 'reach', floor: (account.current_max_floor | 0) + 1, label: 'stage push' };
    default: return { type: 'rate', col: 1, label: 'Exp' };
  }
}

/** Total cost of going from `from` to `to`; null if levels cost different currencies (#8). */
export function costRange(id, from, to, account) {
  let currency = null, amount = 0;
  for (let l = from + 1; l <= to; l++) {
    const c = calculateUpgradeCost(id, l, ascTier(account));
    if (!c) return null;
    if (currency && c.currency !== currency) return null;
    currency = c.currency;
    amount += c.amount;
  }
  return currency ? { currency, amount: Math.round(amount * 100) / 100 } : null;
}

/**
 * +`levels` of every open upgrade that has room. With `peek`, also +1 of the upgrades the next
 * max stage unlocks, flagged `locked: stage` (the engine doesn't gate upgrades by stage, so they
 * simulate normally; they're never bought).
 */
export function upgradeOptions(account, build, levels = 1, { peek = false } = {}) {
  const out = [];
  const next = peek && levels === 1 ? nextStageUnlocks(account) : null;
  for (const id of UPGRADE_IDS) {
    const locked = next && next.ids.includes(id) ? next.stage : null;
    if (!locked && upgradeLock(id, account)) continue;
    const from = account.upgrade_levels[id] | 0;
    const to = from + levels;
    if (to > upgradeCap(id, account)) continue;
    const cost = costRange(id, from, to, account);
    if (!cost) continue;
    const acc = { ...account, upgrade_levels: { ...account.upgrade_levels, [id]: to } };
    out.push({ key: `u${id}+${levels}`, kind: 'upgrade', id, from, to, levels, name: upgradeName(id),
      cost, state: buildState(acc, build), ...(locked ? { locked } : {}) });
  }
  return out;
}

/** +1 in every stat that's below its cap. Cost is one stat point. */
export function statOptions(account, build) {
  const caps = statCaps(account);
  return STATS.filter((s) => caps[s] > 0 && (build.stats[s] | 0) < caps[s]).map((s) => ({
    key: `s${s}`, kind: 'stat', stat: s, from: build.stats[s] | 0, to: (build.stats[s] | 0) + 1, levels: 1,
    name: s, cost: { currency: 'stat', amount: 1 },
    state: buildState(account, { ...build, stats: { ...build.stats, [s]: (build.stats[s] | 0) + 1 } }),
  }));
}

/**
 * Turns a comparison result into the numbers the table shows.
 * gain: relative change (0.0039 = +0.39%) for rate goals with a non-zero baseline;
 * absolute change otherwise (chance per run for floor push, or per-second rate from zero).
 */
export function describe(r, metric) {
  const relative = metric.type === 'rate' && r.base > 0;
  const scale = relative ? 1 / r.base : 1;
  return { relative, gain: r.diff * scale, half95: r.half95 * scale, half99: Z99 * r.se * scale };
}

/** Stopping rule: settled once clearly non-zero, or negligible next to the best in its currency. */
function makeDecide(meta, metric) {
  return (r, all) => {
    if (Math.abs(r.diff) > Z99 * r.se) return 'stop';
    const m = meta.get(r.key);
    const d = describe(r, metric);
    let best = 0;
    for (const o of all) {
      if (o.diff == null || meta.get(o.key).cost.currency !== m.cost.currency || meta.get(o.key).locked) continue;
      if (Math.abs(o.diff) <= Z99 * o.se || o.diff <= 0) continue;
      best = Math.max(best, describe(o, metric).gain / meta.get(o.key).cost.amount);
    }
    if (best > 0 && (d.gain + d.half99) / m.cost.amount < best / 4) return 'stop';
    return 'more';
  };
}

/** Lower the seed cap when a job would take too long on this device (PLAN 5b). */
function seedCap(pool, nOptions, maxSeeds) {
  if (!pool.msPerRun) return maxSeeds;
  const budgetMs = 15000;
  const fits = Math.floor(budgetMs / (pool.msPerRun * Math.max(1, nOptions + 1)) / BLOCK) * BLOCK;
  return Math.max(Math.min(10000, maxSeeds), Math.min(maxSeeds, fits));
}

/**
 * Ranks everything for one build and goal.
 * Returns { metric, rows, settledAt } where each row is an option plus its result, description,
 * gain per unit cost, and `lookahead` (+2/+3 results) when +1 wasn't a clear gain.
 */
export async function rank(pool, account, build, goal, {
  minSeeds = DEFAULTS.minSeeds, maxSeeds = DEFAULTS.maxSeeds, onProgress = null,
  upgrades = true, stats = true, lookahead = true, currency = null, peek = false,
} = {}) {
  // currency: only rank upgrades paid in this currency (the planner re-ranks just what it spent).
  const metric = goalMetric(goal, account);
  const base = buildState(account, build);
  const opts = [...(upgrades ? upgradeOptions(account, build, 1, { peek }).filter((o) => !currency || o.cost.currency === currency) : []),
    ...(stats ? statOptions(account, build) : [])];
  if (!opts.length) return { metric, rows: [], seedCap: maxSeeds, unassigned: unassigned(account, build) };
  const meta = new Map(opts.map((o) => [o.key, o]));
  const cap = seedCap(pool, opts.length, maxSeeds);
  const results = await compare(pool, base, opts, metric, {
    minSeeds, maxSeeds: cap, decide: makeDecide(meta, metric), also: ALSO,
    onProgress: onProgress && ((res) => onProgress('main', res)),
  });
  const rows = results.map((r) => finish(meta.get(r.key), r, metric));

  // Lookahead: +2 and +3 where +1 isn't a clear gain (breakpoint upgrades like Flat Damage).
  const ahead = [];
  for (const row of lookahead ? rows : []) {
    if (row.kind !== 'upgrade' || row.clearGain || row.locked) continue;
    for (const lv of [2, 3]) {
      const o = upgradeOptions(account, build, lv).find((x) => x.id === row.id);
      if (o) ahead.push(o);
    }
  }
  if (ahead.length) {
    ahead.forEach((o) => meta.set(o.key, o));
    const res2 = await compare(pool, base, ahead, metric, {
      minSeeds, maxSeeds: cap, decide: makeDecide(meta, metric), also: ALSO,
      onProgress: onProgress && ((res) => onProgress('lookahead', res)),
    });
    for (const r of res2) {
      const o = meta.get(r.key);
      const row = rows.find((x) => x.kind === 'upgrade' && x.id === o.id && x.levels === 1);
      (row.lookahead ||= []).push(finish(o, r, metric));
    }
  }
  return { metric, rows, seedCap: cap, unassigned: unassigned(account, build) };
}

/** Relative change in every rate: { xp|com|rare|epic: { gain, half95, clear } or null when the rate is 0 }. */
function fxOf(r) {
  if (!r.also) return null;
  const out = {};
  for (const [k, d] of Object.entries(r.also)) {
    out[k] = d.base > 0 ? { gain: d.diff / d.base, half95: d.half95 / d.base, abs: d.diff, absHalf95: d.half95, clear: Math.abs(d.diff) > Z99 * d.se } : null;
  }
  return out;
}

function finish(o, r, metric) {
  const d = describe(r, metric);
  const clear = Math.abs(r.diff) > Z99 * r.se;
  const { state, ...rest } = o;
  void state;
  return {
    ...rest, result: r, ...d,
    perCost: d.gain / o.cost.amount,
    fx: fxOf(r),
    clearGain: clear && r.diff > 0,
    clearLoss: clear && r.diff < 0,
    // 'clear' | 'stopped' (negligible) | 'unclear' (ran out of seeds)
    status: r.status,
  };
}

/** Groups rows by currency, best gain per cost first. */
export function byCurrency(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = r.cost.currency;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  for (const list of groups.values()) list.sort((a, b) => b.perCost - a.perCost);
  return groups;
}
