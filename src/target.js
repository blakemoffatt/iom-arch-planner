// Next target: is the next stretch of banked time better spent pushing the level or farming?
//
// The stretch is the time to the next level on whichever build gets there first (or the bank, if
// that ends sooner). Each build is planned for that stretch, buying as it goes. Where each one ends
// is then valued in one unit, the way the claude.ai sessions did it: the % change in the EXP rate
// (on the EXP build) and in the Rare rate (on the Rare build), measured directly at the end state.
// A part-level counts as that fraction of the next stat point's measured gain.
import { plan } from './planner.js';
import { engineState } from './account.js';
import { expToNext } from './gamedata.js';
import { rank } from './roi.js';
import { effects } from './effects.js';

const clone = (o) => JSON.parse(JSON.stringify(o));

function accountAt(account, p) {
  const a = clone(account);
  a.arch_level = p.end.level;
  a.current_exp = p.end.exp;
  a.holdings = { ...a.holdings, ...p.end.holdings };
  a.upgrade_levels = { ...p.end.upgrade_levels };
  return a;
}

/** A build's stats on an account, with any unplaced points placed where they help its goal most. */
async function placed(pool, account, build, opt) {
  const p = await plan(pool, account, build, build.goal, { ...opt, bank: 0, purchases: false });
  return p.end.stats;
}

/** Best relative gain from one more stat point for this build (0 if no stat has room). */
async function pointGain(pool, account, build, stats, opt) {
  const r = await rank(pool, account, { ...build, stats }, build.goal, { maxSeeds: opt.maxSeeds, upgrades: false, lookahead: false });
  const best = r.rows.slice().sort((x, y) => y.gain - x.gain)[0];
  // Stage push gains are chance points per run, not relative: still the right unit for that key.
  return best && (best.relative || build.goal === 'floor') ? Math.max(0, best.gain) : 0;
}

/**
 * nextTarget(pool, account, builds, { bank, ... }) → {
 *   horizon, level (the next level), toLevel: { buildId: seconds or null },
 *   valuers: { xp: build, rare: build, epic: build },
 *   options: [{ build, plan, leveled, levelPart, buys, value: { xp, rare, epic }, detail }], best: { xp, rare, epic } (build ids)
 * }
 * value.xp: % change in EXP rate on the EXP build (relative, 0.02 = +2%), counting a part-level.
 */
export async function nextTarget(pool, account, builds, {
  bank, rateSeeds, maxSeeds, onProgress = null, horizonCap = 400000, keys = ['xp', 'rare', 'epic'],
} = {}) {
  // keys: the rates to value each option on. Each one can need its own valuing build, so leaving
  // one out can save a measurement per option.
  const opt = { rateSeeds, maxSeeds };
  const L = account.arch_level + 1;
  let step = 0;
  const total = builds.length * 2 + 4 + builds.length * 2;
  const say = (msg) => onProgress && onProgress(msg, Math.min(0.99, step / total));

  // 1. Time to the next level on each build (buying along the way).
  const toLevel = {};
  for (const b of builds) {
    say(`${b.name}: time to level ${L}…`);
    const p = await plan(pool, account, b, b.goal, { ...opt, bank: 0, stop: { level: L }, horizon: horizonCap });
    toLevel[b.id] = p.reachedAt;
    step++;
  }
  const times = Object.values(toLevel).filter((t) => t != null);
  const fastest = times.length ? Math.min(...times) : Infinity;
  const horizon = Math.max(1, Math.min(bank > 0 ? bank : Infinity, fastest, horizonCap));

  // 2. Each build over the same stretch.
  const options = [];
  for (const b of builds) {
    say(`${b.name}: planning ${Math.round(horizon).toLocaleString('en-US')} sec…`);
    // A second past the stretch so a level-up landing exactly at its end is included.
    const p = await plan(pool, account, b, b.goal, { ...opt, bank: horizon + 1 });
    step++;
    const leveled = p.end.level > account.arch_level;
    const levelPart = leveled ? 0 : Math.min(0.999, p.end.exp / expToNext(p.end.level));
    options.push({ build: b, plan: p, end: accountAt(account, p), leveled, levelPart,
      buys: p.steps.filter((s) => s.type === 'buy') });
  }

  // 3. Value each end state: Exp rate on the Exp build, Rare on the Rare build, Epic on the Epic
  // build (each falls back to another build if there's none with that priority). One measurement
  // per valuing build gives every rate, so a build that values two of them is only run once.
  const rareV = builds.find((b) => b.goal === 'rare') || builds.find((b) => b.goal !== 'exp') || builds[0];
  const all = {
    xp: builds.find((b) => b.goal === 'exp') || builds[0],
    rare: rareV,
    epic: builds.find((b) => b.goal === 'epic') || rareV,
    floor: builds.find((b) => b.goal === 'floor') || builds[0],
  };
  const valuers = Object.fromEntries(keys.map((k) => [k, all[k]]));
  const GOAL_OF = { xp: 'exp', rare: 'rare', epic: 'epic', floor: 'floor' };
  const keysOf = new Map();   // valuing build → the rates it values
  for (const [k, v] of Object.entries(valuers)) keysOf.set(v, [...(keysOf.get(v) || []), k]);
  const floor = (account.current_max_floor | 0) + 1;
  const base = new Map();
  for (const v of keysOf.keys()) {
    say(`Measuring your rates on ${v.name} now…`);
    base.set(v, await placed(pool, account, v, opt));
  }
  step += 2;
  for (const o of options) {
    o.value = {};
    o.detail = {};
    for (const [v, ks] of keysOf) {
      say(`Valuing ${o.build.name}'s stretch on ${v.name}…`);
      // The valuing build at the end state: its own stats if it's the build that ran, else its
      // split with any new points placed for its goal.
      const stats = o.build.id === v.id ? o.plan.end.stats : await placed(pool, o.end, v, opt);
      const fx = await effects(pool, engineState(account, base.get(v)), engineState(o.end, stats), maxSeeds, floor);
      for (const k of ks) {
        // Stage push: the change in the chance per run of clearing the next stage (points).
        const f = k === 'floor' ? { rel: fx.reach.diff, relHalf95: fx.reach.half95 } : fx[k];
        const rel = f.rel ?? 0;
        const part = o.levelPart > 0 ? o.levelPart * await pointGain(pool, o.end, { ...v, goal: GOAL_OF[k] }, stats, opt) : 0;
        o.value[k] = rel + part;
        o.detail[k] = { measured: rel, half95: f.relHalf95 ?? 0, part, none: f.rel == null };
      }
    }
    step += 2;
  }
  const pick = (k) => options.slice().sort((x, y) => y.value[k] - x.value[k])[0].build.id;
  return { horizon, level: L, toLevel, valuers, keys, options, best: Object.fromEntries(keys.map((k) => [k, pick(k)])) };
}
