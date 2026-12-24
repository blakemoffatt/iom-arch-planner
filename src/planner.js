// Run planner: spend as you go over a bank of seconds.
//
// From the current state: simulate the build's rates; for each currency find the best upgrade
// (clear gain per unit spent) that becomes affordable before the bank runs out; jump to the
// earliest such purchase or level-up, add what was earned meanwhile, apply it, re-simulate, repeat.
// Earnings between events are expected values (rate × time). Gems aren't earned in Arch.
import { rate, reach, COL } from './stats.js';
import { engineState, unassigned } from './account.js';
import { expToNext, FRAGS } from './gamedata.js';
import { rank, goalMetric } from './roi.js';
import { RATE_SEEDS } from './rates.js';

const MAX_STEPS = 80;
/** Smallest gain worth spending on in a plan (relative, 0.001 = 0.1%); smaller ones just delay better buys. */
export const MIN_GAIN = 0.001;
const FRAG_KEYS = FRAGS.slice(1);   // com, rare, epic, leg, myth, div (dirt isn't a currency)

/** Per-second rates (EXP and each fragment) and floor chance for one state, seeds 1..n. */
export async function ratesOf(pool, state, n, targetFloor) {
  const rows = await pool.rows(pool.prepare(state), n);
  const out = { xp: rate(rows, COL.xp, n).value, frag: {} };
  FRAG_KEYS.forEach((k, i) => { out.frag[k] = rate(rows, COL.frag(i + 1), n).value; });
  out.reach = reach(rows, targetFloor, n).value;
  return out;
}

const clone = (o) => JSON.parse(JSON.stringify(o));

/**
 * Plans a bank. Returns { steps, end, earned, start, nextLevelAt, goal }.
 * steps: { t, type: 'buy', id, name, from, to, cost, gain, half95, relative, after }
 *      | { t, type: 'level', level, stat, gain }
 *      | { t: 0, type: 'point', stat, gain }   (a point the build hadn't placed yet, placed at the start)
 * after: { level, exp, holdings } expected right after the step.
 * nextLevelAt: banked seconds (from now) when the next level after the last one in the plan comes,
 * possibly after the bank ends.
 */
export async function plan(pool, account, build, goal, {
  bank, purchases = true, rateSeeds = RATE_SEEDS, maxSeeds, onProgress = null,
  stop = null, horizon = bank, tools = null, minGain = MIN_GAIN,
} = {}) {
  // tools: { upgrades(acc, build, { currency, peek }) → rows, points(acc, build) → rows, rates(state) }
  // replaces how upgrades are ranked (default: by this build's own goal) and lets a search reuse results.
  const rankUpgrades = tools ? tools.upgrades : async (x, y, o) => (await rank(pool, x, y, goal, { maxSeeds, stats: false, lookahead: false, ...o })).rows;
  const rankPoints = tools ? tools.points : async (x, y) => (await rank(pool, x, y, goal, { maxSeeds, upgrades: false, lookahead: false })).rows;
  const measure = tools ? tools.rates : (state) => ratesOf(pool, state, rateSeeds, target);
  // stop: { level: L }, { frag: 'rare', amount: N } (earned since now) or { hold: { rare: N, … } }
  // (held all at once). With a stop, planning goes on
  // past the bank (up to `horizon` seconds) until the target is reached; `atBank` keeps the totals at
  // the end of the bank, and `reachedAt` is when the target came (null if not within the horizon).
  const until = stop ? Math.max(bank, horizon) : bank;
  const started = performance.now();
  const acc = clone(account);
  const b = { ...build, stats: { ...build.stats } };
  const hold = { ...acc.holdings };
  let exp = acc.current_exp || 0;
  let t = 0;
  const steps = [];
  const earned = { xp: 0, ...Object.fromEntries(FRAG_KEYS.map((k) => [k, 0])) };
  const target = goalMetric(goal, acc).floor ?? (acc.current_max_floor | 0) + 1;
  const progress = (msg) => onProgress && onProgress(msg, until > 0 ? Math.min(1, t / until) : 0);
  let atBank = null, reachedAt = null;
  let firstRows = null, lastRows = null;   // rankings at the start and the latest one
  let rows = null, spent = null;   // last upgrade ranking, and the currency spent since
  let peek = null;   // upgrades the next max stage unlocks that would beat what's open now
  // What the plan expects you to have right after a step (for following a plan step by step).
  const after = () => ({ level: acc.arch_level, exp, holdings: { ...hold } });
  const snapshot = () => ({ t, level: acc.arch_level, exp, earned: { ...earned }, holdings: { ...hold },
    steps: steps.length, rates: r });

  // Points the build hasn't placed (e.g. a build made before a level-up): place them first.
  for (let k = unassigned(acc, b); k > 0; k--) {
    progress('Placing unplaced stat points…');
    const pick = (await rankPoints(acc, b)).slice().sort((x, y) => y.gain - x.gain)[0];
    if (!pick) break;
    b.stats[pick.stat] += 1;
    steps.push({ t: 0, type: 'point', stat: pick.stat, gain: pick.gain, half95: pick.half95, relative: pick.relative, clear: pick.clearGain, fx: pick.fx, after: after() });
  }

  let r = await measure(engineState(acc, b.stats));
  const start = { ...r, level: acc.arch_level };

  const holds = () => Object.entries(stop.hold).every(([k, n]) => (hold[k] || 0) >= n - 1e-6);
  const reachedLevel = () => {
    if (stop && stop.level && reachedAt === null && acc.arch_level >= stop.level) reachedAt = t;
    if (stop && stop.hold && reachedAt === null && holds()) reachedAt = t;
  };
  reachedLevel();
  // Plan to the end of the bank, and past it until the target is reached.
  const end = () => (reachedAt !== null || !stop ? bank : until);
  for (let i = 0; i < MAX_STEPS && t < end(); i++) {
    if (!atBank && t >= bank) atBank = snapshot();
    const left = end() - t;
    const need = Math.max(0, expToNext(acc.arch_level) - exp);
    const tLevel = r.xp > 0 ? need / r.xp : Infinity;

    // Best purchase per currency that's affordable before the bank ends; take the earliest.
    let buy = null;
    if (purchases) {
      // Rank every upgrade at the start and after a level-up; after a purchase, re-rank only the
      // currency just spent (other gains barely move between single purchases).
      if (!rows) {
        progress(`Ranking upgrades (step ${steps.length + 1})…`);
        rows = await rankUpgrades(acc, b, { peek: peek === null });
        if (peek === null) {
          // The first ranking also measures the next stage's upgrades: note any that beat the best
          // open upgrade in their currency, then drop them (they can't be bought).
          const open = new Map();
          for (const row of rows) if (!row.locked && row.clearGain) open.set(row.cost.currency, Math.max(open.get(row.cost.currency) || 0, row.perCost));
          peek = rows.filter((row) => row.locked && row.clearGain && row.perCost > (open.get(row.cost.currency) || 0))
            .map(({ result, lookahead, ...x }) => x);
          rows = rows.filter((row) => !row.locked);
        }
      } else if (spent) {
        progress(`Re-ranking ${spent} upgrades (step ${steps.length + 1})…`);
        const fresh = await rankUpgrades(acc, b, { currency: spent });
        rows = [...rows.filter((x) => x.cost.currency !== spent), ...fresh];
      }
      spent = null;
      lastRows = rows;
      firstRows ||= rows;
      const ranked = { rows };
      // Skip clear-but-tiny gains: under 1/4 of the best gain per unit in that currency
      // (affordable or not). Saving up beats spending on them.
      const top = new Map();
      for (const row of ranked.rows) {
        if (row.clearGain) top.set(row.cost.currency, Math.max(top.get(row.cost.currency) || 0, row.perCost));
      }
      const best = new Map();
      for (const row of ranked.rows) {
        if (!row.clearGain || row.kind !== 'upgrade') continue;
        const c = row.cost.currency;
        if (row.perCost < top.get(c) / 4) continue;
        if (row.relative && row.gain < minGain) continue;
        const have = hold[c] || 0;
        const perSec = c === 'gems' ? 0 : r.frag[c] || 0;
        const wait = have >= row.cost.amount ? 0 : perSec > 0 ? (row.cost.amount - have) / perSec : Infinity;
        if (wait > left) continue;
        const cur = best.get(c);
        if (!cur || row.perCost > cur.row.perCost) best.set(c, { row, wait });
      }
      for (const cand of best.values()) {
        if (!buy || cand.wait < buy.wait || (cand.wait === buy.wait && cand.row.perCost > buy.row.perCost)) buy = cand;
      }
    }

    // Stop points that aren't events: the end of the bank, and a fragment target.
    const tBank = !atBank && bank > t ? bank - t : Infinity;
    const wait = (left, perSec) => (left <= 0 ? 0 : perSec > 0 ? left / perSec : Infinity);
    const tFrag = !stop || reachedAt !== null ? Infinity
      : stop.frag ? wait(stop.amount - earned[stop.frag], r.frag[stop.frag])
        : stop.hold ? Math.max(0, ...Object.entries(stop.hold).map(([k, n]) => wait(n - (hold[k] || 0), r.frag[k] || 0))) : Infinity;
    const dt = Math.min(left, tLevel, buy ? buy.wait : Infinity, tBank, tFrag);
    // Earn for dt seconds.
    exp += r.xp * dt;
    earned.xp += r.xp * dt;
    for (const k of FRAG_KEYS) { hold[k] = (hold[k] || 0) + r.frag[k] * dt; earned[k] += r.frag[k] * dt; }
    t += dt;

    const event = Math.min(tLevel, buy ? buy.wait : Infinity);
    if (tFrag <= dt && tFrag < event) { reachedAt = t; if (tBank <= dt) atBank = snapshot(); continue; }
    if (tBank <= dt && tBank < event) { atBank = snapshot(); continue; }
    if (tLevel <= dt && tLevel <= (buy ? buy.wait : Infinity)) {
      // Level up: one more stat point, placed where it helps the goal most.
      exp = Math.max(0, exp - expToNext(acc.arch_level));
      acc.arch_level += 1;
      rows = null;   // new stats change every gain: re-rank everything next
      progress(`Level ${acc.arch_level}: choosing a stat…`);
      const pick = (await rankPoints(acc, b)).slice().sort((x, y) => y.gain - x.gain)[0];
      if (pick) b.stats[pick.stat] += 1;
      steps.push({ t, type: 'level', level: acc.arch_level, stat: pick ? pick.stat : null,
        gain: pick ? pick.gain : 0, half95: pick ? pick.half95 : 0, relative: pick ? pick.relative : true,
        clear: pick ? pick.clearGain : false, fx: pick ? pick.fx : null, after: after() });
    } else if (buy && buy.wait <= dt) {
      const row = buy.row;
      hold[row.cost.currency] = Math.max(0, (hold[row.cost.currency] || 0) - row.cost.amount);
      acc.upgrade_levels[row.id] = row.to;
      spent = row.cost.currency;
      steps.push({ t, type: 'buy', id: row.id, name: row.name, from: row.from, to: row.to, cost: row.cost,
        gain: row.gain, half95: row.half95, relative: row.relative, fx: row.fx, after: after() });
    } else {
      break;   // bank (or horizon) used up
    }
    reachedLevel();
    progress(`Simulating the new build (step ${steps.length + 1})…`);
    r = await measure(engineState(acc, b.stats));
  }

  const need = Math.max(0, expToNext(acc.arch_level) - exp);
  if (!atBank) atBank = snapshot();   // bank ended exactly on an event, or ran out of steps
  return {
    atBank, reachedAt, stop,
    goal, bank, purchases, target,
    steps, earned, start, peek: peek || [], firstRows, lastRows,
    end: { t, level: acc.arch_level, exp, holdings: hold, stats: b.stats, upgrade_levels: acc.upgrade_levels, rates: r },
    nextLevelAt: r.xp > 0 ? t + need / r.xp : Infinity,
    ms: performance.now() - started,
  };
}
