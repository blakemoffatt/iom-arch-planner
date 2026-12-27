// Next target: which build, or builds one after the other, to run next, and what to aim for.
//
// Fragment gain is what counts. A level is only worth what its stat point adds to fragment gain,
// and Exp only what it adds towards the next level. A level-up is when builds need optimizing again,
// so that's where a plan ends: each path's timeline runs to its own next level (or the end of the
// bank). To compare them fairly, every path is scored over the same stretch, long enough for the
// best one to reach its level, on where it ends:
//   % change in each ticked fragment's rate, each on the build that earns the most of it, weighted
//     by how much of your upgrading that fragment pays for (rate × gain per fragment of its best
//     upgrade), so the total reads as "how much faster your fragments improve you"
//   + the part of the next level reached × what its stat point is worth
//   + the part of the next upgrade already saved up × what it's worth.
// An idol goal that's close comes first: then every path is planned all the way to the goal (saving
// from the start, or buying upgrades for the stretch and saving after it) and the quickest wins.
// For a goal that's far off, fragment gain comes first: over that long, upgrades pay for themselves.
import { plan, ratesOf } from './planner.js';
import { buildState } from './account.js';
import { expToNext, FRAG_KEYS, fragsFor, UPGRADE_IDS, UPGRADE_COST_DATA, upgradeLock, upgradeCap } from './gamedata.js';
import { rank, costRange } from './roi.js';
import { effects } from './effects.js';
import { rate, COL } from './stats.js';
import { idolGoals } from './idols.js';

/** Extra score a path with a switch needs over staying on one build: less is about the noise. */
export const SWITCH_MIN = 0.0075;
/** An idol goal further off than this many level-ups' time is "far": improve fragment gain first. */
export const FAR = 3;
export const HORIZON_CAP = 400000;
/** On the way to an idol goal: what overall gain counts for next to the goal's own fragments, and
 *  the smallest gain worth buying (the other fragments have nothing better to do meanwhile). */
const SIDE_WEIGHT = 0.1, FOCUS_MIN_GAIN = 0.0002;

const clone = (o) => JSON.parse(JSON.stringify(o));
const sum = (xs) => xs.reduce((s, x) => s + x, 0);

/**
 * What every path of one search shares: the build that earns the most of each thing (`valuers`),
 * what the next stat point is worth, and rankings by total fragment gain. Results are remembered,
 * so paths that start the same way cost almost nothing extra.
 */
export async function planContext(pool, account, builds, { keys = fragsFor(account), rateSeeds, maxSeeds } = {}) {
  account = { ...account, holdings: { ...account.holdings, gems: 0 } };   // plans never spend gems (see gemPick)
  const floor = (account.current_max_floor | 0) + 1;
  const memo = new Map();
  const once = (k, fn) => { if (!memo.has(k)) memo.set(k, fn()); return memo.get(k); };
  const hashOf = (acc, b) => pool.prepare(buildState(acc, b)).hash;
  const rates = (state) => once(`r${pool.prepare(state).hash}`, () => ratesOf(pool, state, rateSeeds, floor));
  const points = (acc, b) => once(`p${b.goal}${hashOf(acc, b)}`,
    async () => (await rank(pool, acc, b, b.goal, { maxSeeds, upgrades: false, lookahead: false })).rows);

  /** A build's stats on an account, with any unplaced points placed where they help its goal most. */
  const placed = async (acc, b) => (await plan(pool, acc, b, b.goal, { bank: 0, purchases: false, tools: { rates, points } })).end.stats;

  const now = [];
  for (const b of builds) {
    const stats = await placed(account, b);
    now.push({ build: b, stats, rates: await rates(buildState(account, { ...b, stats })) });
  }
  const most = (get) => now.reduce((x, y) => (get(y.rates) > get(x.rates) ? y : x)).build;
  const valuers = { xp: most((r) => r.xp), floor: most((r) => r.reach) };
  for (const k of FRAG_KEYS) valuers[k] = most((r) => r.frag[k]);
  const statsNow = Object.fromEntries(now.map((x) => [x.build.id, x.stats]));

  /** Change in every ticked rate from now, each on its own build: { com, rare, …, floor }. */
  const changeTo = async (acc, stats) => {
    const by = new Map(), value = {};
    for (const k of keys) {
      const v = valuers[k];
      if (!by.has(v)) by.set(v, await effects(pool, buildState(account, { ...v, stats: statsNow[v.id] }), buildState(acc, { ...v, stats: stats[v.id] }), maxSeeds, floor));
      const fx = by.get(v);
      // Stage push is in points of chance, counted as they are; fragments are weighted below.
      value[k] = k === 'floor' ? fx.reach.diff : fx[k].rel ?? (fx[k].cand > 0 ? 1 : 0);
    }
    return value;
  };

  // The next stat point: every build gets one, so each fragment gains what it adds on its own
  // build. Measured the way a path's end is, so a level and part of a level compare fairly.
  const up = { ...account, arch_level: account.arch_level + 1 }, upStats = {};
  for (const b of builds) upStats[b.id] = await placed(up, { ...b, stats: statsNow[b.id] });
  const point = await changeTo(up, upStats);

  /** Every upgrade's effect on each rate, each measured on the build that earns the most of it. */
  const table = async (stats, acc, b, { currency = null, peek = false } = {}, focus = []) => {
    const statsOf = (v) => (v.id === b.id ? b.stats : stats[v.id]);
    const used = [...new Set([...keys, ...focus, 'xp'].map((k) => valuers[k]))];
    const by = new Map();
    for (const v of used) {
      const rows = await once(`u${v.goal}${hashOf(acc, { ...v, stats: statsOf(v) })}${currency}${peek}`,
        async () => (await rank(pool, acc, { ...v, stats: statsOf(v) }, v.goal, { maxSeeds, stats: false, lookahead: false, currency, peek })).rows);
      by.set(v.id, new Map(rows.map((x) => [x.key, x])));
    }
    return [...by.get(used[0].id).values()].map((x) => {
      const on = (k) => by.has(valuers[k].id) && by.get(valuers[k].id).get(x.key);
      const stage = keys.includes('floor') && valuers.floor.goal === 'floor' && on('floor') && (on('floor').clearGain || on('floor').clearLoss) ? on('floor').gain : 0;
      const { result, lookahead, ...rest } = x;
      return { ...rest, stage, fx: Object.fromEntries(['xp', ...FRAG_KEYS].map((k) => [k, on(k) && on(k).fx ? on(k).fx[k] : null])) };
    });
  };
  const clearPart = (x, k) => (x.fx[k] && x.fx[k].clear ? x.fx[k].gain : 0);

  // How much each fragment counts: the share of your upgrading it pays for. Worth depends on the
  // weights themselves (what an upgrade adds), so repeat until it settles.
  const frags = keys.filter((k) => k !== 'floor');
  const first = (await table(statsNow, account, { ...builds[0], stats: statsNow[builds[0].id] }, { peek: true })).filter((x) => !x.locked);
  const speed = {};
  for (const k of frags) {
    const v = valuers[k];
    const m = rate(await pool.rows(pool.prepare(buildState(account, { ...v, stats: statsNow[v.id] })), rateSeeds), COL.frag(FRAG_KEYS.indexOf(k) + 1), rateSeeds);
    // Too rare to measure well: counts for less (nothing at ±25% or worse), as its % changes are
    // mostly noise.
    speed[k] = m.value > 0 ? m.value * Math.max(0, 1 - 4 * m.half95 / m.value) : 0;
  }
  const even = Object.fromEntries(frags.map((k) => [k, 1 / frags.length]));
  let weights = even;
  for (let i = 0; i < 30 && frags.length > 1; i++) {
    const pays = {};
    for (const k of frags) {
      const best = Math.max(0, ...first.filter((x) => x.cost.currency === k).map((x) => sum(frags.map((j) => weights[j] * clearPart(x, j))) / x.cost.amount));
      pays[k] = speed[k] * best;
    }
    const all = sum(Object.values(pays));
    if (!(all > 0)) { weights = even; break; }
    weights = Object.fromEntries(frags.map((k) => [k, pays[k] / all]));
  }
  const weigh = (get) => sum(keys.map((k) => (k === 'floor' ? 1 : weights[k]) * get(k)));
  const pointValue = Math.max(0, weigh((k) => point[k]));
  /** Fragments that come too rarely on any build for their % changes to mean anything. */
  const tooRare = frags.filter((k) => !(speed[k] > 0));

  /**
   * Upgrades ranked by total gain across the ticked priorities; `avoid`: currencies being saved.
   * `focus`: fragments an idol goal needs. Then what an upgrade adds to those comes first.
   */
  const upgradesFor = (stats, avoid, focus = []) => async (acc, b, opts) => (await table(stats, acc, b, opts, focus))
    .filter((x) => !avoid.includes(x.cost.currency)).map((x) => {
      // More Exp brings the next stat point that much sooner.
      const overall = weigh((k) => (k === 'floor' ? x.stage : clearPart(x, k))) + clearPart(x, 'xp') * pointValue;
      const gain = !focus.length ? overall
        : sum(focus.map((k) => clearPart(x, k) + clearPart(x, 'xp') * Math.max(0, point[k] || 0))) / focus.length + SIDE_WEIGHT * overall;
      return { ...x, gain, half95: 0, relative: true, perCost: gain / x.cost.amount, clearGain: gain > 0, clearLoss: gain < 0 };
    });
  return { pool, account, builds, keys, floor, maxSeeds, rates, points, placed, changeTo, valuers, statsNow, weights, weigh, point, pointValue, tooRare, upgradesFor };
}

/**
 * Plans builds one after the other: legs = [{ buildId, seconds, avoid, focus, hold }]. Returns the same
 * shape as plan(), with a { type: 'switch', buildId, build, from } step where the build changes.
 * avoid: currencies a leg doesn't spend. focus: fragments its upgrades should add to first. hold: { rare: N, … } ends the whole plan as soon as you
 * hold that much (`seconds` is then the longest the leg may take). level: N does the same on reaching level N.
 * Also returns `legs` (one per build in a row) and `phases` (one per leg given, with its avoid).
 */
export async function planLegs(ctx, legs, { avoid = [], stop = null } = {}) {
  const { pool } = ctx;
  let acc = clone(ctx.account);
  const stats = Object.fromEntries(ctx.builds.map((b) => [b.id, { ...b.stats }]));
  const out = { steps: [], earned: {}, legs: [], phases: [], peek: [] };
  let t0 = 0, prev = null;
  for (const leg of legs) {
    const b = ctx.builds.find((x) => x.id === leg.buildId);
    if (prev && prev.id !== b.id) {
      out.steps.push({ t: t0, type: 'switch', buildId: b.id, build: b.name, from: prev.name,
        after: { level: acc.arch_level, exp: acc.current_exp, holdings: { ...acc.holdings } } });
    }
    const p = await plan(pool, acc, { ...b, stats: stats[b.id] }, b.goal, {
      bank: leg.hold || leg.level ? 0 : leg.seconds, stop: leg.hold ? { hold: leg.hold } : leg.level ? { level: leg.level } : stop, horizon: stop ? HORIZON_CAP : leg.seconds,
      tools: { rates: ctx.rates, points: ctx.points, upgrades: ctx.upgradesFor(stats, leg.avoid || avoid, leg.focus) },
      ...(leg.focus && leg.focus.length ? { minGain: FOCUS_MIN_GAIN } : {}) });
    if (!prev) { out.start = p.start; out.peek = p.peek; out.firstRows = p.firstRows; }
    out.lastRows = p.lastRows || out.lastRows;
    out.steps.push(...p.steps.map((s) => ({ ...s, t: s.t + t0 })));
    for (const [k, v] of Object.entries(p.earned)) out.earned[k] = (out.earned[k] || 0) + v;
    if (prev && prev.id === b.id) out.legs[out.legs.length - 1].to = t0 + p.end.t;
    else out.legs.push({ build: b, from: t0, to: t0 + p.end.t });
    out.phases.push({ buildId: b.id, from: t0, to: t0 + p.end.t, avoid: leg.avoid || avoid, focus: leg.focus || [] });
    out.end = { ...p.end, t: t0 + p.end.t };
    out.nextLevelAt = t0 + p.nextLevelAt;
    out.reachedAt = p.reachedAt == null ? null : t0 + p.reachedAt;
    stats[b.id] = p.end.stats;
    acc = { ...acc, arch_level: p.end.level, current_exp: p.end.exp, holdings: { ...acc.holdings, ...p.end.holdings }, upgrade_levels: { ...p.end.upgrade_levels } };
    t0 += p.end.t; prev = b;
    if ((leg.hold || leg.level) && p.reachedAt !== null) break;
  }
  return { ...out, account: acc, stats };
}

/**
 * Plans legs until you reach `level`, or for `max` seconds if that's sooner. The last leg runs as
 * long as it takes; the others keep their length. `reachedAt` is null when the level isn't reached.
 */
export async function planToLevel(ctx, legs, level, max) {
  const run = (end) => {
    const out = [];
    let from = 0;
    for (const [i, x] of legs.entries()) {
      const left = Math.max(0, end - from), seconds = i === legs.length - 1 ? left : Math.min(x.seconds, left);
      if (i && !(left > 0)) break;
      out.push({ ...x, seconds, level });
      from += seconds;
    }
    return planLegs(ctx, out);
  };
  const far = await run(max);
  if (far.reachedAt === null) return far;
  // Again with the end in sight, so it doesn't save for upgrades that only come long after it.
  const near = await run(Math.min(max, far.reachedAt * 1.02 + 1));
  return near.reachedAt === null ? far : near;
}

/** What the fragments held are worth as part of the next best upgrade in each currency. */
function savedValue(rows, holdings) {
  const best = new Map();
  for (const x of rows || []) {
    const cur = best.get(x.cost.currency);
    if (!x.locked && x.clearGain && (!cur || x.perCost > cur.perCost)) best.set(x.cost.currency, x);
  }
  return sum([...best.values()].filter((x) => x.cost.currency !== 'gems').map((x) => x.gain * Math.min(1, (holdings[x.cost.currency] || 0) / x.cost.amount)));
}

/** Seconds until some build has every fragment in `need`, from `holdings`; Infinity if none can. */
function timeFor(need, holdings, ratesList) {
  return Math.min(...ratesList.map((r) => Math.max(0, ...Object.entries(need).map(([k, n]) => {
    const left = n - (holdings[k] || 0);
    return left <= 0 ? 0 : r.frag[k] > 0 ? left / r.frag[k] : Infinity;
  }))));
}

/**
 * nextTarget(pool, account, builds, { bank, keys }) → {
 *   horizon (seconds the paths are compared over), level, levelAt: { buildId: seconds or null }, keys, valuers, weights, tooRare, point, pointValue,
 *   aim: 'frags' | 'goal' (get the idols: every path runs to the goal) | 'build' (goal set but far off,
 *     so improve fragment gain first),
 *   goal: null or { goals, save (seconds, saving from now), far, blocked },
 *   paths: best first: [{ id, legs, phases, plan, toGoal, value: { com, rare, …, floor }, levelPart, leveled,
 *     levelValue, saved, fragGain, score, levelAt, goalAt: { avg, p90 }, saving }],
 *     (value to score, and leveled, are at the horizon; legs, phases, plan and levelAt are the
 *     timeline, which runs to the path's own next level or the end of the bank)
 * }
 */
export async function nextTarget(pool, account, builds, { bank, rateSeeds, maxSeeds, keys = fragsFor(account), onProgress = null } = {}) {
  let step = 0, total = builds.length + 4;
  const say = (msg) => onProgress && onProgress(msg, Math.min(0.99, step / total));
  say('Measuring your builds…');
  const ctx = await planContext(pool, account, builds, { keys, rateSeeds, maxSeeds });
  const { valuers, pointValue } = ctx;
  const L = account.arch_level + 1;

  // The stretch starts as the time to the next level on the fastest build, buying on the way.
  const levelAt = {};
  for (const b of builds) {
    say(`${b.name}: time to level ${L}…`);
    levelAt[b.id] = (await planLegs(ctx, [{ buildId: b.id, seconds: 0 }], { stop: { level: L } })).reachedAt;
    step++;
  }
  const fastest = Math.min(HORIZON_CAP, ...Object.values(levelAt).filter((t) => t != null));
  const longest = Math.max(1, Math.min(HORIZON_CAP, bank > 0 ? bank : Infinity));
  let horizon = Math.max(1, Math.min(longest, fastest));

  const goals = idolGoals(account).filter((g) => g.avg > 0);
  const need = (q) => Object.fromEntries(goals.map((g) => [g.type, g[q]]));
  const ratesNow = [];
  for (const b of builds) ratesNow.push(await ctx.rates(buildState(account, { ...b, stats: ctx.statsNow[b.id] })));

  let goal = null, aim = 'frags';
  if (goals.length) {
    const save = timeFor(need('avg'), account.holdings, ratesNow);
    // Against a whole level's time, not just what's left of this one.
    const wholeLevel = fastest * expToNext(account.arch_level) / Math.max(1, expToNext(account.arch_level) - (account.current_exp || 0));
    const far = save > FAR * wholeLevel;
    goal = { goals, save, far };
    aim = far ? 'build' : 'goal';
  }

  const seen = new Map();
  let tried = 0;
  /** Plans and scores one path. Legs' ends are fractions of the stretch. */
  async function path(parts) {
    const id = parts.map((x) => `${x.b.id}@${x.to}`).join('>');
    if (seen.has(id)) return seen.get(id);
    say(`Trying ${parts.map((x) => x.b.name).join(', then ')}…`);
    let from = 0;
    const legs = parts.map((x, i) => {
      // A second past the end, so a level-up landing exactly there is included.
      const s = (x.to - from) * horizon + (i === parts.length - 1 ? 1 : 0);
      from = x.to;
      return { buildId: x.b.id, seconds: s };
    });
    const out = { ...await assess(id, await planLegs(ctx, legs)), parts: legs };
    seen.set(id, out);
    step++; tried++;
    return out;
  }

  /** What a plan gets you by its end. */
  async function assess(id, p, { saving = false, toGoal = false } = {}) {
    const statsEnd = {};
    for (const b of builds) statsEnd[b.id] = await ctx.placed(p.account, { ...b, stats: p.stats[b.id] });
    const value = await ctx.changeTo(p.account, statsEnd);
    const leveled = p.end.level > account.arch_level;
    // Counted from where you are now, so Exp you already have isn't a gain.
    const startPart = Math.min(1, (account.current_exp || 0) / expToNext(account.arch_level));
    const levelPart = Math.min(0.999, p.end.exp / expToNext(p.end.level));
    const levelValue = pointValue * (levelPart - startPart);
    const saved = savedValue(p.lastRows, p.end.holdings) - savedValue(p.firstRows, account.holdings);
    const lv = p.steps.find((s) => s.type === 'level');
    let goalAt = null, finish = null;
    if (goals.length) {
      const ends = [];
      for (const b of builds) ends.push(await ctx.rates(buildState(p.account, { ...b, stats: statsEnd[b.id] })));
      const at = (q) => {
        const n = need(q), has = (x) => Object.entries(n).every(([k, a]) => (x[k] || 0) >= a - 1e-6);
        if (has(account.holdings)) return 0;
        const hit = p.steps.find((s) => s.after && has(s.after.holdings));
        return hit ? hit.t : p.end.t + timeFor(n, p.end.holdings, ends);
      };
      goalAt = { avg: at('avg'), p90: at('p90') };
      // The build that finishes the goal soonest from here.
      const left = ends.map((r) => timeFor(need('avg'), p.end.holdings, [r]));
      finish = builds[left.indexOf(Math.min(...left))].id;
    }
    return { id, legs: p.legs, phases: p.phases, plan: p, value, leveled, levelPart, levelValue, saved, saving, toGoal, goalAt, finish,
      fragGain: ctx.weigh((k) => value[k]), score: ctx.weigh((k) => value[k]) + levelValue + saved, levelAt: lv ? lv.t : p.nextLevelAt };
  }

  /**
   * Every path planned right through to the idol goal, quickest first: saving from the start on
   * each build, and each of `stretch`'s paths (upgrades for the stretch, then saving on whichever
   * build finishes soonest).
   */
  async function goalPaths(stretch) {
    const hold = need('avg'), avoid = Object.keys(hold);
    const spends = (r) => r.plan.steps.some((s) => s.type === 'buy' && avoid.includes(s.cost.currency));
    const nameOf = (r) => r.legs.map((l) => l.build.id).join('>') + (r.saving ? '$' : '');
    const timeOf = (r) => r.goalAt.avg * (r.legs.length > 1 ? 1 + SWITCH_MIN : 1);
    const kept = new Map();
    const keep = (r) => { const k = nameOf(r); if (!kept.has(k) || timeOf(r) < timeOf(kept.get(k))) kept.set(k, r); };
    total = step + builds.length + stretch.length;
    for (const [i, b] of builds.entries()) {
      // Builds that are far too slow for it would only be clutter.
      if (timeFor(hold, account.holdings, [ratesNow[i]]) <= 2 * goal.save) {
        say(`Saving for your idols on ${b.name}…`);
        keep(await assess(`${b.id}$`, await planLegs(ctx, [{ buildId: b.id, seconds: HORIZON_CAP, avoid, focus: avoid, hold }]), { saving: true, toGoal: true }));
      }
      step++;
    }
    // Already there: nothing to compare.
    if ([...kept.values()].some((r) => r.goalAt.avg <= 0)) return [...kept.values()].slice(0, 1);
    // Switching away and back again never pays: leave those out.
    for (const r of stretch.filter((x) => x.legs.length === 1 || x.finish === x.legs[x.legs.length - 1].build.id)) {
      say(`${r.legs.map((l) => l.build.name).join(', then ')}: on to your idol goal…`);
      const legs = [...r.parts.map((x) => ({ ...x, focus: avoid, hold })), { buildId: r.finish, seconds: HORIZON_CAP, avoid, focus: avoid, hold }];
      const x = await assess(`${r.id}*`, await planLegs(ctx, legs), { toGoal: true });
      // Never spent what the idols need: that's saving, so list it as that.
      keep(spends(x) ? x : { ...x, saving: true });
      step++;
    }
    return [...kept.values()].sort((x, y) => timeOf(x) - timeOf(y) || y.score - x.score);
  }

  // 1. Every build on its own. 2. Switching halfway between the leading builds. 3. Better times
  // for the best switch. If the winner hasn't reached its level by the end of the stretch, stretch
  // it to there and compare again: what's best may change over the longer time.
  const byScore = (x, y) => y.score - x.score;
  const splitOf = (b) => pool.prepare(buildState(account, { ...b, stats: ctx.statsNow[b.id] })).hash;
  // Builds in a row up to the path's level-up. A switch after it isn't part of the plan (you'll have
  // optimized and planned again by then), so such a path is the same as staying on the first build.
  const legsToLevel = (r) => {
    const lv = aim !== 'goal' && r.plan.steps.find((s) => s.type === 'level');
    return lv ? r.legs.filter((l, i) => !i || l.from < lv.t).length : r.legs.length;
  };
  const rankOf = (r) => r.score - (legsToLevel(r) > 1 ? SWITCH_MIN : 0);
  const byRank = (x, y) => rankOf(y) - rankOf(x);
  const quick = builds.filter((b) => levelAt[b.id] != null).sort((x, y) => levelAt[x.id] - levelAt[y.id])[0];
  let paths = [];
  for (let pass = 0; ; pass++) {
    seen.clear();
    const short = (r) => aim !== 'goal' && !r.leveled && horizon < longest && pass < 5;
    const stretchTo = (r) => { horizon = Math.min(longest, 1.02 * Math.max(horizon, r.levelAt)); total += builds.length; };
    const singles = [];
    for (const b of builds) singles.push({ b, r: await path([{ b, to: 1 }]) });
    singles.sort((x, y) => byScore(x.r, y.r));
    if (short(singles[0].r)) { stretchTo(singles[0].r); continue; }
    const pool3 = [...new Set([...singles.slice(0, 2).map((x) => x.b), ...(quick ? [quick] : [])])];
    total += pool3.length * (pool3.length - 1) + 4;
    const half = [];
    for (const x of pool3) for (const y of pool3) {
      // Two builds with the same split: nothing to switch.
      if (x !== y && splitOf(x) !== splitOf(y)) half.push({ x, y, at: 0.5, r: await path([{ b: x, to: 0.5 }, { b: y, to: 1 }]) });
    }
    let top = half.sort((x, y) => byScore(x.r, y.r))[0];
    const alone = singles[0].r.score;
    // (Not for an idol goal: these are scored on the stretch, and the goal is what decides.)
    for (const d of top && aim !== 'goal' && top.r.score > alone - 0.05 ? [0.25, 0.125] : []) {
      const { x, y, at } = top;
      for (const f of [at - d, at + d]) {
        const r = await path([{ b: x, to: f }, { b: y, to: 1 }]);
        if (r.score > top.r.score) top = { x, y, at: f, r };
      }
    }
    // One entry per order of builds: near-identical switch times would only be clutter.
    const kinds = new Map();
    for (const r of seen.values()) {
      const legs = r.legs.slice(0, legsToLevel(r)).map((l) => l.build);
      // (Switches between builds with the same split are the same path, too.)
      const k = legs.length > 1 ? legs.map(splitOf).join('>') : legs[0].id;
      if (!kinds.has(k) || r.score > kinds.get(k).score) kinds.set(k, r);
    }
    paths = [...kinds.values()].sort(byRank);
    if (!short(paths[0])) break;
    stretchTo(paths[0]);
  }

  if (aim === 'goal') paths = await goalPaths(paths);
  else {
    // Every build on its own, and the best switches up to 5 paths in all.
    let room = 5 - paths.filter((r) => legsToLevel(r) === 1).length;
    paths = paths.filter((r) => legsToLevel(r) === 1 || room-- > 0);
    // The timelines, each to its own level-up.
    const out = [];
    for (const r of paths) {
      say(`${r.legs[0].build.name}: timeline to level ${L}…`);
      const p = await planToLevel(ctx, r.parts.slice(0, legsToLevel(r)), L, longest);
      out.push({ ...r, plan: p, legs: p.legs, phases: p.phases, levelAt: p.reachedAt ?? p.nextLevelAt });
    }
    paths = out;
  }
  return { horizon, level: L, levelAt, keys, valuers, weights: ctx.weights, tooRare: ctx.tooRare, point: ctx.point, pointValue, aim, goal, paths, tried, gems: await gemUpgrades(ctx) };
}

/** Gem upgrades are looked at this many levels at a time: one level is too small to weigh up. */
export const GEM_LEVELS = 5;

/** What the next few levels of each gem upgrade would add, valued the way everything else in a plan is. */
async function gemUpgrades(ctx) {
  const { pool, account, keys, valuers, statsNow, weights, floor, maxSeeds, pointValue } = ctx;
  const out = [];
  for (const id of UPGRADE_IDS.filter((x) => UPGRADE_COST_DATA[x].currency === 'gems' && !upgradeLock(x, account))) {
    const from = account.upgrade_levels[id] | 0, to = Math.min(from + GEM_LEVELS, upgradeCap(id, account));
    const cost = to > from ? costRange(id, from, to, account) : null;
    if (!cost) continue;
    const acc = { ...account, upgrade_levels: { ...account.upgrade_levels, [id]: to } };
    const by = new Map(), fx = {};
    for (const k of new Set(['xp', ...keys])) {
      const v = valuers[k], on = { ...v, stats: statsNow[v.id] };
      if (!by.has(v.id)) by.set(v.id, await effects(pool, buildState(account, on), buildState(acc, on), maxSeeds, floor));
      const e = by.get(v.id), gain = k === 'floor' ? e.reach.diff : e[k].rel ?? 0, half95 = k === 'floor' ? e.reach.half95 : e[k].relHalf95 ?? 0;
      fx[k] = { gain, half95, clear: Math.abs(gain) > half95 };
    }
    const part = (k) => (fx[k].clear ? fx[k].gain : 0);
    const gain = sum(keys.map((k) => (k === 'floor' ? 1 : weights[k]) * part(k))) + part('xp') * pointValue;
    out.push({ kind: 'upgrade', id, from, to, cost, fx, gain, perCost: gain / cost.amount });
  }
  return out;
}

/**
 * The gem upgrade worth pointing out, or null: its next few levels add more than any upgrade the
 * path buys with fragments, and more than the next level's stat point. Paths never spend gems
 * themselves, since digging doesn't earn them and the rest of the game needs them too.
 */
export function gemPick(path, res) {
  const bar = Math.max(0, res.pointValue, ...path.plan.steps.filter((s) => s.type === 'buy').map((s) => s.gain));
  return (res.gems || []).filter((x) => x.gain > bar).sort((x, y) => y.perCost - x.perCost)[0] || null;
}

/** The most valuable thing the best path gets you: the idols, the level, or an upgrade. */
export function targetOf(path, res) {
  if (path.toGoal) return { kind: 'goal', at: path.goalAt.avg };
  const by = new Map();
  for (const s of path.plan.steps) {
    if (s.type !== 'buy') continue;
    const e = by.get(s.id) || { kind: 'upgrade', id: s.id, from: s.from, n: 0, gain: 0 };
    Object.assign(e, { to: s.to, at: s.t, n: e.n + 1, gain: e.gain + s.gain });
    by.set(s.id, e);
  }
  const top = [...by.values()].sort((x, y) => y.gain - x.gain)[0];
  const lv = path.plan.steps.find((s) => s.type === 'level');
  if (lv && (!top || res.pointValue >= top.gain)) return { kind: 'level', level: lv.level, stat: lv.stat, at: lv.t };
  if (top) return top;
  return Number.isFinite(path.levelAt) ? { kind: 'level', level: res.level, stat: null, at: path.levelAt } : null;
}
