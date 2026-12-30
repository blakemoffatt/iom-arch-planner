// Test page: app code vs Python reference (test/reference.json, test/fixtures/*.json).
import { fromOptimizerExport, engineState, buildState, taps, tapShare, adoptLevels, accountDiffs, newBuild, unassigned } from '../src/account.js';
import { upgradeName, expToNext, nextCost, upgradeLock, upgradeCap, statBudget, statCaps, nextStageUnlocks, fragsFor, upgradesFrom, upgradeCurrency, UPGRADE_IDS, UPGRADE_COST_DATA } from '../src/gamedata.js';
import { SimPool, compare, BLOCK } from '../src/sim.js';
import { sums, rateDiff, reach } from '../src/stats.js';
import { makeCode, readText } from '../src/codes.js';
import { syncUrl, syncAddress, setupLink } from '../src/sync.js';
import { Syncer } from '../src/syncer.js';
import { buildRates } from '../src/rates.js';
import { rank, costRange, upgradeOptions, statOptions, byCurrency } from '../src/roi.js';
import { plan, MIN_GAIN } from '../src/planner.js';
import { compareBuilds } from '../src/compare.js';
import { nextTarget, gemPick, targetOf, planContext, planLegs, planToLevel } from '../src/target.js';
import { craftCost, craftedFrom, craftsFor, idolState, expectedIdols, craftable, IDOLS, goalCost } from '../src/idols.js';
import { newFollow, points, expectedAt, actualPoint, shown, diffs, realTimeGains, sameStep, snapKey, cutAt, legsLeft, rebase, splice, planOver, buysNow, buyStep, fragsOf, gameFrag, gameBank, settleFrag, settleBank, boosted } from '../src/follow.js';
import { crosshairRate, useCounts, tapBoost, withTaps } from '../src/crosshairs.js';
import { upgrade, freshData } from '../app/store.js';
import { addCrafts, craftSpend, sameNext, openGoals } from '../src/crafts.js';
import { optimize, optimizeKey, neighbours, evenSplit, fitSplit } from '../src/optimize.js';
import { expBetween, startSnapshot, finishEntry, predict, summarize } from '../src/log.js';

const out = document.getElementById('out');
let passed = 0, failed = 0;
function report(ok, name, detail = '') {
  ok ? passed++ : failed++;
  const li = document.createElement('li');
  li.innerHTML = `<span class="${ok ? 'pass' : 'fail'}">${ok ? 'PASS' : 'FAIL'}</span> ${name}${detail ? ` <span class="note">${detail}</span>` : ''}`;
  out.append(li);
}
async function test(name, fn) {
  try { const r = await fn(); report(r === undefined || r === true || (r && r.ok !== false), name, r && r.detail ? r.detail : ''); }
  catch (e) { report(false, name, e.message); console.error(e); }
}
const sortKeys = (o) => (o && typeof o === 'object' && !Array.isArray(o)
  ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])])) : o);
const json = (o) => JSON.stringify(sortKeys(o));
const bytesEqual = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const codec = globalThis.IoMWasmStateCodec;

const ref = await fetch('reference.json').then((r) => r.json());
const N = ref.seeds[1];
const fixtures = {};
for (const name of Object.keys(ref.fixtures)) {
  fixtures[name] = await fetch(`fixtures/${name}.json`).then((r) => r.json());
}
const imported = Object.fromEntries(Object.entries(fixtures).map(([k, v]) => [k, fromOptimizerExport(v)]));
const stateOf = (name) => engineState(imported[name].account, imported[name].stats);
const pool = new SimPool();

// ---- importer ----
for (const name of Object.keys(ref.fixtures)) {
  await test(`Import ${name}: engine input matches Python`, () => {
    const mine = codec.packPlayerState(stateOf(name));
    const theirs = codec.packPlayerState(ref.fixtures[name].state);
    return { ok: bytesEqual(mine, theirs), detail: bytesEqual(mine, theirs) ? '484 bytes identical' : `${json(stateOf(name))} vs ${json(ref.fixtures[name].state)}` };
  });
}
await test('Stale profile stats: top-level base_stats are used', () => {
  const s = imported.lvl26_rare_stale_profile_stats.stats;
  return { ok: s.Str === 11 && s.Agi === 10 && s.Per === 4 && s.Luck === 1, detail: JSON.stringify(s) };
});
await test('EXP and rare exports from the same day share one account (no level question)', () => {
  const d = accountDiffs(imported.lvl30_exp.account, imported.lvl30_rare.account, upgradeName);
  return { ok: d.length === 0, detail: d.join('; ') || 'no differences' };
});
await test('Level 26 vs level 30 export: differences are listed', () => {
  const d = accountDiffs(imported.lvl26_exp_validation_a.account, imported.lvl30_exp.account, upgradeName);
  return { ok: d.some((x) => x.startsWith('Arch level: 26 → 30')) && d.some((x) => x.startsWith('Flat Damage')), detail: d.join('; ') };
});
await test('Stat budget and unassigned points', () => {
  const a = imported.lvl30_exp.account;
  const b = newBuild('t', 'exp', imported.lvl30_exp.stats, a);
  return { ok: statBudget(a) === 30 && unassigned(a, b) === 0, detail: `budget ${statBudget(a)}, unassigned ${unassigned(a, b)}` };
});
await test('EXP per level (HANDOFF 3.3: 1,374 / 1,648 / 1,978 / 2,849)', () => {
  const v = [26, 27, 28, 30].map((l) => Math.round(expToNext(l)));
  return { ok: json(v) === json([1374, 1648, 1978, 2849]), detail: v.join(', ') };
});
await test('Costs: #15 level 6 is 7.46 Rare; #18 needs floor 7; #12 not buyable pre-Asc', () => {
  const a = { ...imported.lvl30_exp.account };
  const c15 = nextCost(15, a);
  const lock12 = upgradeLock(12, a);
  const lock18 = upgradeLock(18, { ...a, current_max_floor: 6 });
  return { ok: c15.amount === 7.46 && c15.currency === 'rare' && lock12 === 'Ascension 1' && lock18 === 'max stage 7',
    detail: `#15 ${c15.amount} ${c15.currency}; #12 ${lock12}; #18 at floor 6: ${lock18}` };
});

// ---- sim core ----
for (const name of Object.keys(ref.fixtures)) {
  await test(`Sim ${name}: totals over seeds 1..${N} equal Python exactly`, async () => {
    const rows = await pool.rows(pool.prepare(stateOf(name)), N);
    const s = sums(rows, N);
    const r = ref.fixtures[name].sums;
    const bad = s.map((x, i) => (x === r[i] ? null : `${ref.columns[i]} ${x} vs ${r[i]}`)).filter(Boolean);
    const rc = reach(rows, ref.fixtures[name].reach_target_floor, N).count;
    if (rc !== ref.fixtures[name].reach_count) bad.push(`reach ${rc} vs ${ref.fixtures[name].reach_count}`);
    return { ok: !bad.length, detail: bad.join('; ') || `EXP/s ${(s[1] / s[0]).toFixed(5)}` };
  });
}
for (const p of ref.pairs) {
  await test(`Paired difference: ${p.label}`, async () => {
    const base = stateOf(p.fixture);
    const cand = JSON.parse(JSON.stringify(base));
    if (p.change.upgrade) { const [u, d] = p.change.upgrade; cand.upgrade_levels[u] = (cand.upgrade_levels[u] | 0) + d; }
    if (p.change.stat) { const [s, d] = p.change.stat; cand.base_stats[s] += d; }
    const [b, c] = await Promise.all([pool.rows(pool.prepare(base), N), pool.rows(pool.prepare(cand), N)]);
    const r = rateDiff(b, c, p.column, N);
    const relSe = Math.abs(r.se - p.se) / p.se;
    return { ok: r.diff === p.diff && relSe < 1e-12,
      detail: `${(r.diff / r.base * 100).toFixed(3)}% ± ${(r.half95 / r.base * 100).toFixed(3)}% (Python ${(p.diff / p.base * 100).toFixed(3)}% ± ${(p.half95 / p.base * 100).toFixed(3)}%)` };
  });
}
await test('Cache: same state again is served without new runs', async () => {
  const before = pool.runs;
  await pool.rows(pool.prepare(stateOf('lvl30_exp')), N);
  return { ok: pool.runs === before, detail: `${pool.cache.size} blocks cached` };
});
await test('Adaptive compare: stops early on a clear gain, agrees with a direct calculation', async () => {
  const base = stateOf('lvl30_exp');
  const cand = JSON.parse(JSON.stringify(base)); cand.upgrade_levels[9] += 1;
  const zero = JSON.parse(JSON.stringify(base)); zero.upgrade_levels[10] += 1;   // Armor Pen: expected ~0
  const [r1, r2] = await compare(pool, base, [{ key: 'fd', state: cand }, { key: 'ap', state: zero }],
    { type: 'rate', col: 1 }, { minSeeds: 2000, maxSeeds: 10000 });
  const [b, c] = await Promise.all([pool.rows(pool.prepare(base), r1.n), pool.rows(pool.prepare(cand), r1.n)]);
  const direct = rateDiff(b, c, 1, r1.n);
  return { ok: r1.status === 'clear' && r1.diff === direct.diff && r1.n % BLOCK === 0 && r2.n >= r1.n,
    detail: `Flat Damage: ${r1.status} after ${r1.n} seeds; Armor Pen: ${r2.status} after ${r2.n} seeds, ${(r2.diff / r2.base * 100).toFixed(3)}%` };
});
await test('Validation row A: level 26 → 27 from 200 EXP ≈ 18,513 s actual (18,600 predicted)', async () => {
  const a = { ...imported.lvl26_exp_validation_a.account, current_exp: 200 };
  const r = await buildRates(pool, a, { stats: imported.lvl26_exp_validation_a.stats }, 20000);
  const s = r.nextLevel.seconds;
  return { ok: Math.abs(s - 18600) / 18600 < 0.03, detail: `${Math.round(s).toLocaleString()} s (EXP/s ${r.xp.value.toFixed(5)})` };
});

// ---- rankings (step 2) ----
await test('Cost of several levels: #9 21→24 = 23.00 + 27.60 + 33.12 Common', () => {
  const c = costRange(9, 21, 24, imported.lvl30_exp.account);
  return { ok: c.currency === 'com' && Math.abs(c.amount - 83.72) < 1e-9, detail: `${c.amount} ${c.currency}` };
});
await test('Options: open upgrades only, gem upgrades capped at level + 4, stats below cap', () => {
  const a = imported.lvl30_exp.account, b = { stats: imported.lvl30_exp.stats };
  const ups = upgradeOptions(a, b).map((o) => o.id);
  const stats = statOptions(a, b).map((o) => o.stat);
  const capped = upgradeOptions({ ...a, upgrade_levels: { ...a.upgrade_levels, 3: 34 } }, b).some((o) => o.id === 3);
  const want = [3, 4, 5, 8, 9, 10, 11, 13, 14, 15, 16, 18];
  return { ok: json(ups) === json(want) && !capped && !stats.includes('Int') && stats.includes('Str') && !stats.includes('Div'),
    detail: `upgrades ${ups.join(',')}; stats ${stats.join(',')}` };
});
let ranked;
await test('Ranking the EXP build for EXP: settles, groups by currency, matches direct maths', async () => {
  const a = imported.lvl30_exp.account, b = { stats: imported.lvl30_exp.stats };
  ranked = await rank(pool, a, b, 'exp', { maxSeeds: 20000 });
  const fd = ranked.rows.find((r) => r.kind === 'upgrade' && r.id === 9);
  const base = stateOf('lvl30_exp');
  const cand = JSON.parse(JSON.stringify(base)); cand.upgrade_levels[9] += 1;
  const n = fd.result.n;
  const [bb, cc] = await Promise.all([pool.rows(pool.prepare(base), n), pool.rows(pool.prepare(cand), n)]);
  const direct = rateDiff(bb, cc, 1, n);
  const groups = byCurrency(ranked.rows);
  const orderOk = [...groups.values()].every((l) => l.every((r, i) => i === 0 || l[i - 1].perCost >= r.perCost));
  const expGain = ranked.rows.find((r) => r.id === 11);
  return { ok: fd.result.diff === direct.diff && orderOk && groups.has('com') && groups.has('rare') && groups.has('stat')
      && ranked.rows.every((r) => r.status !== 'more'),
    detail: `#9 ${(fd.gain * 100).toFixed(2)}% ± ${(fd.half95 * 100).toFixed(2)} after ${n} seeds; #11 Exp Gain ${(expGain.gain * 100).toFixed(2)}% (${expGain.status})` };
});
await test('Every ranked row also reports EXP, Common, Rare and Epic on the same runs', () => {
  const bad = ranked.rows.filter((r) => !r.fx || !r.fx.xp || Math.abs(r.fx.xp.gain - r.gain) > 1e-12
    || !r.fx.com || !r.fx.rare);
  const fd = ranked.rows.find((r) => r.kind === 'upgrade' && r.id === 9);
  const f = (k) => `${k} ${(fd.fx[k].gain * 100).toFixed(2)}%${fd.fx[k].clear ? '' : ' (unclear)'}`;
  return { ok: bad.length === 0, detail: `${ranked.rows.length} rows; #9 ${['xp', 'com', 'rare'].map(f).join(', ')}` };
});
await test('Lookahead: +2/+3 checked for upgrades whose +1 is not a clear gain', () => {
  const notClear = ranked.rows.filter((r) => r.kind === 'upgrade' && !r.clearGain);
  const withAhead = notClear.filter((r) => r.lookahead && r.lookahead.length);
  const clearWithAhead = ranked.rows.filter((r) => r.clearGain && r.lookahead);
  return { ok: withAhead.length > 0 && clearWithAhead.length === 0,
    detail: notClear.map((r) => `#${r.id}: ${(r.lookahead || []).map((x) => `+${x.levels} ${(x.gain * 100).toFixed(2)}%`).join(', ') || 'at cap'}`).join('; ') };
});

// ---- run planner (step 3) ----
await test('Planner, row A without buying: level 27 at ≈ 18,600 s (18,513 s actual)', async () => {
  const a = { ...imported.lvl26_exp_validation_a.account, current_exp: 200 };
  const b = { stats: imported.lvl26_exp_validation_a.stats };
  const p = await plan(pool, a, b, 'exp', { bank: 30000, purchases: false });
  const lv = p.steps.find((s) => s.type === 'level');
  return { ok: !!lv && lv.level === 27 && Math.abs(lv.t - 18600) / 18600 < 0.03 && p.steps.every((s) => s.type === 'level'),
    detail: `level ${lv && lv.level} at ${lv && Math.round(lv.t).toLocaleString()} s; point placed in ${lv && lv.stat}` };
});
await test('Planner with buying: affordable, time-ordered, clear buys; ends level 31 sooner than not buying', async () => {
  const a = { ...imported.lvl30_exp.account, holdings: { ...imported.lvl30_exp.account.holdings, rare: 8 } };
  const b = { stats: imported.lvl30_exp.stats };
  const p = await plan(pool, a, b, 'exp', { bank: 40000, maxSeeds: 20000 });
  const q = await plan(pool, a, b, 'exp', { bank: 40000, purchases: false });
  const ordered = p.steps.every((s, i) => i === 0 || p.steps[i - 1].t <= s.t + 1e-9);
  const buys = p.steps.filter((s) => s.type === 'buy');
  const lv = (x) => x.steps.find((s) => s.type === 'level')?.t ?? x.nextLevelAt;
  const held = Object.values(p.end.holdings).every((v) => v >= 0);
  return { ok: ordered && buys.length > 0 && buys.every((s) => s.gain >= MIN_GAIN) && held && lv(p) < lv(q),
    detail: `${buys.length} buys, level 31 at ${Math.round(lv(p)).toLocaleString()} s vs ${Math.round(lv(q)).toLocaleString()} s without; ${(p.ms / 1000).toFixed(1)} s to plan` };
});
await test('Planner across a level-up: level recorded, stat point placed within budget', async () => {
  const a = { ...imported.lvl30_exp.account, current_exp: 2800 };
  const b = { stats: imported.lvl30_exp.stats };
  const p = await plan(pool, a, b, 'exp', { bank: 3000, purchases: false });
  const lv = p.steps.find((s) => s.type === 'level');
  const used = Object.values(p.end.stats).reduce((x, y) => x + y, 0);
  const before = Object.values(b.stats).reduce((x, y) => x + y, 0);
  return { ok: !!lv && lv.level === 31 && p.end.level === 31 && used === before + (lv.stat ? 1 : 0) && b.stats === imported.lvl30_exp.stats,
    detail: `level 31 at ${lv && Math.round(lv.t)} s, +1 ${lv && lv.stat}` };
});

// ---- which build (step 4) ----
await test('Planner with a target: matches the plain plan up to the bank, then carries on to the target', async () => {
  const a = { ...imported.lvl30_exp.account, holdings: { ...imported.lvl30_exp.account.holdings, rare: 8 } };
  const b = { stats: imported.lvl30_exp.stats };
  const plain = await plan(pool, a, b, 'exp', { bank: 10000, maxSeeds: 20000 });
  const far = await plan(pool, a, b, 'exp', { bank: 10000, maxSeeds: 20000, stop: { level: 31 }, horizon: 100000 });
  const same = Math.abs(far.atBank.earned.xp - plain.earned.xp) < 1e-6 && far.atBank.level === plain.end.level;
  const lv = far.steps.find((s) => s.type === 'level');
  return { ok: same && lv && Math.abs(far.reachedAt - lv.t) < 1e-6 && far.reachedAt > 10000,
    detail: `EXP at bank ${plain.earned.xp.toFixed(1)} both ways; level 31 at ${Math.round(far.reachedAt).toLocaleString()} s` };
});
await test('Which build: EXP build reaches level 31 first, Rare build earns more Rare', async () => {
  const a = imported.lvl30_exp.account;
  const builds = [{ id: 'e', name: 'EXP', stats: imported.lvl30_exp.stats }, { id: 'r', name: 'Rare', stats: imported.lvl30_rare.stats }];
  const lvl = await compareBuilds(pool, a, builds, 'exp', { bank: 20000, purchases: false });
  const rare = await compareBuilds(pool, a, builds, 'rare', { bank: 20000, amount: 15, purchases: false });
  const [e, r] = lvl.rows;
  const [e2, r2] = rare.rows;
  return { ok: lvl.best.eta === 'e' && lvl.best.xp === 'e' && rare.best.eta === 'r' && rare.best.rare === 'r' && r2.eta < e2.eta,
    detail: `level 31: ${Math.round(e.eta)} s vs ${Math.round(r.eta)} s; 15 Rare: ${Math.round(e2.eta)} s vs ${Math.round(r2.eta)} s` };
});

// ---- paths for a bank (planning rework) ----
await test('Planner places a build\'s unplaced points first', async () => {
  const a = imported.lvl30_exp.account;
  const st = { ...imported.lvl30_exp.stats };
  const s0 = Object.keys(st).find((k) => st[k] > 0);
  st[s0] -= 1;
  const p = await plan(pool, a, { stats: st }, 'exp', { bank: 1000, purchases: false });
  const pts = p.steps.filter((s) => s.type === 'point');
  const used = Object.values(p.end.stats).reduce((x, y) => x + y, 0);
  return { ok: pts.length === 1 && used === statBudget(a) && pts[0].t === 0,
    detail: `took 1 from ${s0}, placed it in ${pts[0] && pts[0].stat}` };
});
const planBuilds2 = [{ id: 'e', name: 'EXP', goal: 'exp', stats: imported.lvl30_exp.stats },
  { id: 'r', name: 'Rare', goal: 'rare', stats: imported.lvl30_rare.stats }];
const target = (over = {}, opt = {}) => nextTarget(pool, { ...imported.lvl30_exp.account, ...over }, planBuilds2, { bank: 0, rateSeeds: 10000, maxSeeds: 10000, ...opt });
const must = (ok, what) => { if (!ok) throw new Error(what); };
await test('Next target: fragment gain decides, levels count through their stat point, switches are tried', async () => {
  const t0 = performance.now(), res = await target(), ms = performance.now() - t0;
  const best = res.paths[0], fast = Math.min(...Object.values(res.levelAt));
  must(res.levelAt.e < res.levelAt.r && res.horizon > fast && best.leveled, 'the stretch is long enough for the winner to level, not just the fastest build');
  must(Math.abs(Object.values(res.weights).reduce((x, y) => x + y, 0) - 1) < 1e-9 && res.weights.rare > res.weights.epic, 'weights add to 1, and barely-earned Epic counts for less');
  must(res.pointValue > 0 && res.aim === 'frags', 'the stat point is worth something');
  must(best.legs[0].build.id === 'r' && best.score >= Math.max(...res.paths.filter((x) => x.legs.length === 1).map((x) => x.score)), 'Rare build wins though the EXP build levels sooner');
  must(res.paths.some((x) => x.legs.length === 2), 'switching was tried');
  for (const x of res.paths) {
    const last = x.plan.steps[x.plan.steps.length - 1];
    must(last.type === 'level' && last.level === 31 && Math.abs(last.t - x.plan.end.t) < 1 && Math.abs(x.levelAt - x.plan.end.t) < 1 && Math.abs(x.legs[x.legs.length - 1].to - x.plan.end.t) < 1, `${x.id} runs to its own level-up`);
    must(x.plan.steps.every((s) => s.type !== 'switch' || s.t < x.levelAt), 'and has no switch after it');
  }
  must(new Set(res.paths.map((x) => x.legs.map((l) => l.build.id).join())).size === res.paths.length, 'no path listed twice');
  const exp = res.paths.find((x) => x.legs.length === 1 && x.legs[0].build.id === 'e');
  must(exp.leveled && exp.plan.end.t < best.plan.end.t && exp.levelValue < res.pointValue && exp.score < best.score, 'the EXP build ends sooner, and only its progress to the level after that is counted as part of a level');
  return { ok: true, detail: `${(ms / 1000).toFixed(1)} s, ${res.tried} paths; ${best.id} ${(best.score * 100).toFixed(1)}% vs EXP ${(exp.score * 100).toFixed(1)}%` };
});
await test('Plans end at the level-up, or with the bank; a re-check follows the level when it moves', async () => {
  const short = await target({}, { bank: 3000 });
  must(short.horizon === 3000 && short.paths.every((x) => Math.abs(x.plan.end.t - 3000) < 1 && x.plan.end.level === 30), 'a short bank ends first');
  const a = { ...imported.lvl30_exp.account, banked_seconds: 400000 }, ctx = await planContext(pool, a, planBuilds2, { rateSeeds: 10000, maxSeeds: 10000 });
  const p = await planToLevel(ctx, [{ buildId: 'r', seconds: 100 }], 31, 400000);
  must(p.reachedAt > 100 && p.end.level === 31 && Math.abs(p.end.t - p.reachedAt) < 1, 'the last build runs as long as it takes');
  const two = await planToLevel(ctx, [{ buildId: 'e', seconds: 1000 }, { buildId: 'r', seconds: 1 }], 31, 400000);
  must(two.legs.length === 2 && Math.abs(two.legs[0].to - 1000) < 1 && two.end.level === 31, 'and the ones before keep their time');
  // Checked in with less Exp than planned: the end moves with the level-up.
  const f = newFollow(a, planBuilds2[1], p, { horizon: Math.round(p.end.t), level: 31 });
  const at = expectedAt(f, 0, 1), g = rebase(f, 0, { t: 1, level: 30, exp: a.current_exp, holdings: a.holdings });
  const lv = g.steps[g.steps.length - 1];
  must(lv.type === 'level' && Math.abs(g.end.t - lv.t) < 1.5 && g.end.t > f.end.t && at.t === 1, 'the end stays at the level-up');
  return { ok: true, detail: `bank ${short.horizon} s; level at ${Math.round(p.end.t)} s` };
});
await test('Next target: a close idol goal means saving, a far one means improving first', async () => {
  const near = await target({ idol_goals: { apollo: 8 } }, { bank: 10000 });
  const far = await target({ idol_goals: { minos: 5 }, obelisk_level: 30 }, { bank: 10000 });
  must(near.aim === 'goal' && near.paths[0].saving && !near.paths[0].plan.steps.some((s) => s.type === 'buy' && s.cost.currency === 'rare'), 'saves Rare for the close goal');
  const top = near.paths[0], need = near.goal.goals[0].avg;
  must(near.paths.every((x) => top.goalAt.avg <= x.goalAt.avg * 1.0076), 'and it’s the quickest (a switch needs 0.75%)');
  for (const x of near.paths) must(x.toGoal && Math.abs(x.plan.end.t - x.goalAt.avg) < 1 && Math.abs(x.legs[x.legs.length - 1].to - x.goalAt.avg) < 1 && x.plan.end.holdings.rare >= need - 0.001, `${x.id} runs right to the goal, past the bank`);
  must(top.goalAt.avg > 10000 && new Set(near.paths.map((x) => x.legs.map((l) => l.build.id).join() + x.saving)).size === near.paths.length, 'no path listed twice');
  must(far.aim === 'build' && far.goal.far && !far.paths[0].saving, 'improves for the far goal');
  must(targetOf(near.paths[0], near).kind === 'goal' && targetOf(far.paths[0], far).kind !== 'goal', 'targets');
  return { ok: true, detail: `close: ${Math.round(near.goal.save)} s, far: ${Math.round(far.goal.save)} s` };
});
await test('Idol goal further than the next level: planned to the end, with the level-up and its point', async () => {
  const res = await target({ idol_goals: { apollo: 14 } }), save = res.paths.find((x) => x.saving), buy = res.paths.find((x) => !x.saving);
  must(res.aim === 'goal' && res.goal.save > res.horizon, `goal (${Math.round(res.goal.save)}) is past the next level (${Math.round(res.horizon)})`);
  must(save.leveled && save.plan.steps.some((s) => s.type === 'level' && s.stat && s.t > res.horizon && s.t < save.goalAt.avg), 'saving path levels up on the way');
  must(save.goalAt.avg <= res.goal.save * 1.01, 'which doesn’t make it slower');
  must(buy, 'buying first is compared');
  const last = buy.phases[buy.phases.length - 1];
  must(last.avoid.includes('rare') && !buy.plan.steps.some((s) => s.type === 'buy' && s.cost.currency === 'rare' && s.t > last.from), 'and saves after the stretch');
  return { ok: true, detail: res.paths.map((x) => `${x.legs.map((l) => l.build.id).join('>')}${x.saving ? ' saving' : ''} ${Math.round(x.goalAt.avg)}`).join(', ') };
});
await test('Saving for an idol goal: the other fragments go on upgrades that add most to the one saved', async () => {
  const a = { ...imported.lvl30_exp.account, idol_goals: { apollo: 14 } }, ctx = await planContext(pool, a, planBuilds2, { rateSeeds: 10000, maxSeeds: 10000 });
  const row = async (focus) => (await ctx.upgradesFor(ctx.statsNow, ['rare'], focus)(a, { ...planBuilds2[1], stats: ctx.statsNow.r }, {})).filter((x) => x.cost.currency !== 'gems');
  const rows = await row(['rare']), plain = await row([]);
  must(rows.every((x) => x.cost.currency !== 'rare') && rows.some((x) => x.gain > 0), 'Rare isn’t spent, others are');
  const part = (x) => (x.fx.rare && x.fx.rare.clear ? x.fx.rare.gain : 0);
  must(rows.every((x) => x.gain >= part(x) - 1e-9) && rows.some((x) => part(x) > 0 && x.gain > plain.find((y) => y.key === x.key).gain), 'Rare gain counts in full');
  const hold = { rare: 46 }, leg = { buildId: 'r', seconds: 400000, hold, focus: ['rare'] };
  const buys = await planLegs(ctx, [{ ...leg, avoid: ['rare'] }]), none = await planLegs(ctx, [{ ...leg, avoid: ['com', 'rare', 'epic', 'gems'] }]);
  must(buys.end.t < none.end.t && buys.steps.some((s) => s.type === 'buy') && buys.phases[0].focus[0] === 'rare', 'and it gets there sooner than not buying');
  return { ok: true, detail: `${Math.round(buys.end.t)} s vs ${Math.round(none.end.t)} s without buying` };
});
await test('Following to an idol goal: cut at the end of the bank, and the rest of the path is kept', () => {
  const a = { ...imported.lvl30_exp.account, current_exp: 0, banked_seconds: 600, holdings: { com: 0, rare: 0, epic: 0, gems: 0 } };
  const p = { steps: [{ t: 400, type: 'buy', id: 1, from: 0, to: 1, cost: { currency: 'com', amount: 4 }, after: { level: 30, exp: 800, holdings: { com: 0, rare: 2, epic: 0 } } }],
    end: { t: 1000, level: 30, exp: 2000, holdings: { com: 6, rare: 5, epic: 0 } } };
  const f = newFollow(a, planBuilds2[0], p, { horizon: 1000, level: 31 }), c = cutAt(f, 600), near = (x, y) => Math.abs(x - y) < 1e-6;
  must(c.horizon === 600 && c.steps.length === 1 && near(c.end.exp, 1200) && near(c.end.holdings.com, 2) && near(c.end.holdings.rare, 3), 'numbers at the end of the bank');
  must(cutAt(f, 300).steps.length === 0 && cutAt(f, 2000) === f, 'steps after it are dropped');
  const ph = [{ buildId: 'e', from: 0, to: 100, avoid: [] }, { buildId: 'r', from: 100, to: 300, avoid: [] }, { buildId: 'r', from: 300, to: 900, avoid: ['rare'] }];
  const s = (used, n) => legsLeft(ph, used, n).map((x) => `${x.buildId}${x.seconds}${x.avoid.join()}`).join(' ');
  must(s(0, 0) === 'e100 r200 r600rare' && s(40, 0) === 'e60 r200 r600rare', 'from the start');
  must(s(120, 0) === 'e0 r180 r600rare' && s(120, 1) === 'r180 r600rare' && s(500, 1) === 'r400rare', 'late to switch, after it, and once saving');
  return { ok: true, detail: s(40, 0) };
});
await test('Switching builds: one plan across both, unplaced points placed after the switch, and followable', async () => {
  const a = { ...imported.lvl30_exp.account, current_exp: 2500, banked_seconds: 20000 };
  const ctx = await planContext(pool, a, planBuilds2, { rateSeeds: 10000, maxSeeds: 10000 });
  const p = await planLegs(ctx, [{ buildId: 'e', seconds: 8000 }, { buildId: 'r', seconds: 12000 }]);
  const types = p.steps.map((s) => s.type), at = types.indexOf('switch');
  must(types.indexOf('level') >= 0 && types.indexOf('level') < at && types[at + 1] === 'point', 'level, switch, then the Rare build’s new point');
  must(p.steps.every((s, i) => !i || s.t >= p.steps[i - 1].t) && Math.abs(p.end.t - 20000) < 1 && p.steps[at].t === 8000, 'times run on across the switch');
  must(p.end.level === 31 && Object.values(p.stats.r).reduce((x, y) => x + y, 0) === statBudget({ ...a, arch_level: 31 }), 'Rare build ends with every point placed');
  const f = newFollow(a, planBuilds2[0], p, { horizon: 20000, level: 31 });
  must(f.steps[at].buildId === 'r' && Math.round(expectedAt(f, at + 1).bank) === 12000, 'Active mode knows the switch');
  must(sameStep(f.steps[at], p.steps[at]) && !sameStep(f.steps[at], { ...p.steps[at], buildId: 'e' }), 'switch steps compare by build');
  return { ok: true, detail: types.join(', ') };
});

// ---- optimizer (step 5) ----
await test('Fragment types: Legendary, Mythic and Divine show from the stage they first appear, or once you need them', () => {
  const a = imported.lvl30_exp.account, at = (stage, more = {}) => ({ ...a, current_max_floor: stage, ...more });
  const shows = (acc, goals) => fragsFor(acc, goals).slice(3).join();
  must(shows(at(11)) === '' && shows(at(12)) === 'leg' && shows(at(20)) === 'leg,myth' && shows(at(50)) === 'leg,myth,div', 'by stage');
  must(shows(at(7, { holdings: { ...a.holdings, leg: 0.5 } })) === 'leg' && shows(at(7), ['myth']) === 'myth', 'or sooner if you hold some or an idol goal needs them');
  must(upgradesFrom(at(13), 'leg') === 'stage 17' && upgradesFrom(at(17), 'leg') === null && upgradesFrom(at(13), 'div') === 'Ascension 1' && upgradesFrom(at(13), 'rare') === null, 'when upgrades that cost them open');
});
await test('Legendary counts like any other fragment: rates, rankings, plans, Active mode and the Log', async () => {
  // A made-up account far enough in: level 80, max stage 22, most upgrades nearly done.
  const a = JSON.parse(JSON.stringify(imported.lvl30_rare.account));
  Object.assign(a, { arch_level: 80, current_max_floor: 22, current_exp: 0, banked_seconds: 20000 });
  for (const id of UPGRADE_IDS) {
    if (!upgradeLock(id, a) && ['com', 'rare', 'epic'].includes(UPGRADE_COST_DATA[id].currency)) a.upgrade_levels[id] = Math.max(a.upgrade_levels[id] | 0, Math.floor(upgradeCap(id, a) * 0.8));
  }
  a.holdings = { ...a.holdings, com: 0, rare: 0, epic: 0, leg: 30 };
  const b = { ...newBuild('Rare', 'rare', { Str: 30, Agi: 19, Per: 16, Luck: 15 }, a), id: 'deep' };
  const rates = await buildRates(pool, a, b, 5000);
  must(rates.leg.value > 0 && rates.leg.half95 < 0.1 * rates.leg.value, 'it earns Legendary');
  const rows = (await rank(pool, a, b, 'leg', { minSeeds: 1000, maxSeeds: 5000, lookahead: false })).rows;
  must(rows.some((x) => x.cost.currency === 'leg') && rows.every((x) => x.fx.leg) && rows.some((x) => x.clearGain), 'ranked for Legendary, with its own upgrades');
  const res = await nextTarget(pool, a, [b], { bank: 20000, rateSeeds: 5000, maxSeeds: 5000 });
  must(res.keys.join() === 'com,rare,epic,leg,myth' && res.weights.leg > 0 && !res.tooRare.includes('leg') && Number.isFinite(res.paths[0].value.leg), 'the plan counts it');
  const p = res.paths[0].plan, i = p.steps.findIndex((s) => s.type === 'buy' && s.cost.currency === 'leg');
  must(i >= 0, 'and buys upgrades with it');
  const f = newFollow(a, b, p, { horizon: Math.round(p.end.t), level: 81 });
  const E = shown(f, expectedAt(f, i + 1)), P = points(f)[i + 1];
  must(Math.abs(E.holdings.leg - p.steps[i].after.holdings.leg) < 1e-6 && P.spent.leg > 0, 'Active mode follows it');
  const later = rebase(f, 0, { t: 100, level: 80, exp: 10, holdings: { ...a.holdings, leg: 0 } });
  must(later.steps[i].t > f.steps[i].t, 'and waits for it when you have less');
  const snap = startSnapshot(a, b), after = { ...a, upgrade_levels: { ...a.upgrade_levels, [p.steps[i].id]: p.steps[i].to } };
  const e = finishEntry(snap, after, b, { banked: 10000, level: 80, exp: 500, holdings: { ...a.holdings, leg: 25 } });
  must(Math.abs(e.earned.leg - (25 - 30 + e.spent.leg)) < 1e-9 && e.spent.leg > 0, 'the Log counts what was spent');
  return { ok: true, detail: `Legendary weight ${(res.weights.leg * 100).toFixed(0)}%, first bought ${p.steps[i].name}` };
});
await test('Every upgrade has a type to be listed under, maxed or not, even one that costs a different fragment each level', () => {
  const at = (get) => { const a = structuredClone(imported.lvl30_exp.account); for (const id of UPGRADE_IDS) a.upgrade_levels[id] = get(id, a); return a; };
  const known = ['gems', 'com', 'rare', 'epic', 'leg', 'myth', 'div'];
  const none = at(() => 0), max = at((id, a) => upgradeCap(id, a)), type = (lvl) => upgradeCurrency(8, at((id) => (id === 8 ? lvl : 0)));
  return [none, max].every((a) => UPGRADE_IDS.every((id) => known.includes(upgradeCurrency(id, a))))
    && [0, 1, 2, 3].map(type).join() === 'com,rare,epic,epic';
});
await test('Gems: a plan never spends them, and points out a gem upgrade only when it beats everything else', async () => {
  const a = structuredClone(imported.lvl30_exp.account), b = newBuild('EXP build', 'exp', imported.lvl30_exp.stats, a);
  a.holdings.gems = 1e6;
  const res = await nextTarget(pool, a, [b], { bank: 20000, rateSeeds: 5000, maxSeeds: 5000 });
  const row = (gain, perCost) => ({ id: 3, from: 0, to: 5, gain, perCost });
  const pick = (gems, steps) => gemPick({ plan: { steps } }, { pointValue: 0.02, gems });
  const buy = { type: 'buy', gain: 0.05 };
  const g = res.gems[0], one = nextCost(g.id, a).amount;
  return {
    ok: res.gems.length > 0 && res.gems.every((x) => x.cost.currency === 'gems' && x.to > x.from && x.to - x.from <= 5) && g.cost.amount > one
      && !res.paths.some((p) => p.plan.steps.some((s) => s.cost && s.cost.currency === 'gems'))
      && pick([row(0.04, 1)], [buy]) === null && pick([row(0.01, 1)], []) === null
      && pick([row(0.06, 1), row(0.07, 2)], [buy]).perCost === 2 && pick([], [buy]) === null,
    detail: `${res.gems.map((x) => `#${x.id} ${x.from}→${x.to}: ${(100 * x.gain).toFixed(2)}% for ${Math.round(x.cost.amount)}`).join(', ')}; stat point ${(100 * res.pointValue).toFixed(2)}%`,
  };
});
await test('Plans and tracked banks from before Legendary carry on with the three they started with', () => {
  const acc = { banked_seconds: 10000, arch_level: 30, current_exp: 100, holdings: { com: 5, rare: 0, epic: 0, leg: 2 }, upgrade_levels: {} };
  const p = { steps: [{ t: 1000, type: 'buy', id: 9, from: 21, to: 22, cost: { currency: 'com', amount: 23 }, after: { level: 30, exp: 200, holdings: { com: 0, rare: 1, epic: 0 } } }],
    end: { t: 2000, level: 30, exp: 300, holdings: { com: 18, rare: 2, epic: 0 } } };
  const f = newFollow(acc, { id: 'r', name: 'Rare', stats: {} }, p, { horizon: 2000, level: 31 });
  const three = ({ com, rare, epic }) => ({ com, rare, epic });
  const old = { ...f, base: { ...f.base, holdings: three(f.base.holdings) }, steps: f.steps.map((s) => ({ ...s, after: { ...s.after, holdings: three(s.after.holdings) } })), end: { ...f.end, holdings: three(f.end.holdings) } };
  must(fragsOf(old).join() === 'com,rare,epic' && fragsOf(f).length === 6, 'knows which it has');
  const g = rebase(old, 1, { t: 900, level: 30, exp: 190, holdings: { com: 1, rare: 1, epic: 0, leg: 3 } });
  const E = shown(g, expectedAt(g, 1)), dx = diffs(g, expectedAt(g, 2), actualPoint(g, { bank: 8000, level: 30, exp: 300, holdings: { com: 19, rare: 2, epic: 0, leg: 3 } }, expectedAt(g, 2).spent));
  must(json(E.holdings) === json({ com: 1, rare: 1, epic: 0 }) && !('leg' in dx) && Object.values(dx).every((x) => Number.isFinite(x.diff)), 'no Legendary, and no broken numbers');
  const real = imported.lvl30_rare.account, b = { id: 'r', name: 'Rare', stats: imported.lvl30_rare.stats }, snap = startSnapshot(real, b);
  const e = finishEntry({ ...snap, holdings: three(snap.holdings) }, real, b, { banked: 0, level: 30, exp: 900, holdings: { com: 4, rare: 3, epic: 0.1, leg: 2 } });
  must(e.earned.leg == null && !('leg' in e.spent) && Number.isFinite(e.earned.epic), 'a tracked bank, too');
});
await test('Optimizer moves: same total, within caps, no duplicates; even split fills the budget', () => {
  const a = imported.lvl30_exp.account, st = imported.lvl30_exp.stats;
  const ns = neighbours(a, st);
  const caps = statCaps(a);
  const total = (x) => Object.values(x).reduce((p, q) => p + q, 0);
  const ok = ns.every((n) => total(n.stats) === total(st) && Object.entries(n.stats).every(([k, v]) => v >= 0 && v <= caps[k]))
    && new Set(ns.map((n) => n.key)).size === ns.length;
  const ev = evenSplit(a);
  const fit = fitSplit(a, { Str: 60, Agi: 0, Per: 0, Int: 0, Luck: 0, Div: 0, Corr: 0 });
  return { ok: ok && total(ev) === statBudget(a) && fit.Str === 30,
    detail: `${ns.length} moves from ${JSON.stringify(st)}; even ${JSON.stringify(ev)}` };
});
await test('Optimizer results stay usable unless this build, its priority, levels or upgrades change', () => {
  const a = imported.lvl30_exp.account, b = { stats: imported.lvl30_exp.stats, goal: 'exp' };
  const k = (acc, bb) => optimizeKey(pool, acc, bb), base = k(a, b);
  const same = [k({ ...a, current_exp: 1, banked_seconds: 5, holdings: { com: 999 } }, b), k(a, { ...b, name: 'x', reoptimize: true, noPlan: true })];
  const differ = [k({ ...a, arch_level: a.arch_level + 1 }, b), k({ ...a, current_max_floor: a.current_max_floor + 1 }, b),
    k({ ...a, upgrade_levels: { ...a.upgrade_levels, 9: (a.upgrade_levels[9] | 0) + 1 } }, b),
    k(a, { ...b, goal: 'rare' }), k(a, { ...b, stats: imported.lvl30_rare.stats })];
  return same.every((x) => x === base) && differ.every((x) => x !== base);
});
await test('Optimizer from the imported EXP build (goal EXP): improves on it or confirms it', async () => {
  const a = imported.lvl30_exp.account, b = { stats: imported.lvl30_exp.stats };
  const o = await optimize(pool, a, b, 'exp', { starts: [{ label: 'Rare build', stats: imported.lvl30_rare.stats }], timeLimitMs: 300000 });
  const total = (x) => Object.values(x).reduce((p, q) => p + q, 0);
  const caps = statCaps(a);
  const valid = total(o.best) === statBudget(a) && Object.entries(o.best).every(([k, v]) => v >= 0 && v <= caps[k]);
  const verdict = o.gain ? `${JSON.stringify(o.best)} ${(o.gain.gain * 100).toFixed(2)}% ± ${(o.gain.half95 * 100).toFixed(2)} (${o.clear ? 'clear' : 'not clear'})` : 'confirmed: no clearly better split nearby';
  return { ok: valid && !o.timedOut && (!o.gain || (o.gain.gain > 0 && o.effects && Math.abs(o.effects.xp.rel - o.gain.gain) < 0.01)),
    detail: `${verdict}; effects ${o.effects ? `Rare ${(o.effects.rare.rel * 100).toFixed(2)}%, Common ${(o.effects.com.rel * 100).toFixed(2)}%` : '–'}; ${o.runs.map((r) => `${r.label}: ${r.moves.length} moves`).join(', ')}; ${o.checked} splits checked in ${(o.ms / 1000).toFixed(1)} s` };
});

await test('Optimizer: a start that reaches a searched split takes that search’s result', async () => {
  const a = imported.lvl30_exp.account, b = newBuild('t', 'exp', imported.lvl30_exp.stats, a);
  const run = (stats, starts = []) => optimize(pool, a, { ...b, stats }, 'exp', { starts, timeLimitMs: 300000, maxSeeds: 4000 });
  // A start on a split the first search ends at: it's been searched, so nothing more is checked.
  const one = await run(b.stats), end = one.runs[0].stats;
  const both = await run(b.stats, [{ label: 'End', stats: end }]), alone = await run(end);
  const r = both.runs[1];
  return { ok: r.joined === 'This build' && both.checked === one.checked && json(r.stats) === json(alone.runs[0].stats) && json(both.best) === json(one.best),
    detail: `${both.checked} splits checked with or without it` };
});

// ---- crosshair tapping ----
await test('Tapping: on for stage push, a build’s own setting wins, and only external 17 changes', () => {
  const a = imported.lvl30_exp.account, s = imported.lvl30_exp.stats;
  const ext = (acc, b) => buildState(acc, b).external_levels[17] | 0;
  const push = newBuild('p', 'floor', s, a), exp = newBuild('e', 'exp', s, a), l = a.external_levels[17] | 0;
  const plain = json(engineState(a, s));
  const on = buildState(a, push); on.external_levels[17] = a.external_levels[17];
  const at = (lv, share) => ext({ ...a, tap_share: share, external_levels: { ...a.external_levels, 17: lv } }, push);
  return { ok: taps(push) && !taps(exp) && !taps({ ...push, tap: false }) && taps({ ...exp, tap: true })
      && json(buildState(a, exp)) === plain && json(buildState(a, { ...push, tap: false })) === plain
      && json(sortKeys({ ...on, external_levels: { ...on.external_levels, 17: l } })) === json(sortKeys({ ...engineState(a, s), external_levels: { ...a.external_levels, ...engineState(a, s).external_levels, 17: l } }))
      && at(0, 0.55) === 11 && at(10, 0.5) === 15 && at(0, 1) === 20 && at(20, 1) === 20 && at(0, 0.01) === 1,
    detail: `level ${l} → ${ext(a, push)}` };
});
await test('Tapping: your own rate is kept on import, and a change leaves a followed plan', () => {
  const a = imported.lvl30_exp.account, b = newBuild('e', 'exp', imported.lvl30_exp.stats, a);
  const mine = { ...a, tap_share: 0.4 };
  return { ok: adoptLevels(mine, a).tap_share === 0.4 && !('tap_share' in adoptLevels(a, a))
      && snapKey(a, b) !== snapKey(a, { ...b, tap: true }) && snapKey(a, b) !== snapKey(mine, b) && !/"ts"|"t":/.test(snapKey(a, b))
      && startSnapshot(a, { ...b, tap: true }).tap === true };
});
await test('Crosshair counts: they add up, get more exact, and set your rate; an old single rate becomes the first count', () => {
  const c = (tapped, missed, seconds, whole = true) => ({ id: `${tapped}`, tapped, missed, seconds, whole });
  const one = crosshairRate([c(20, 10, 300)]), two = crosshairRate([c(20, 10, 300), c(60, 30, 900), c(5, 0, 50000, false)]);
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  must(near(one.spawn.every, 10) && near(one.spawn.hit, 2 / 3) && near(two.spawn.every, 10) && two.tapped === 80 && near(two.share, 80 * 3.5 / 1200), 'counts add up; one not watched throughout is left out');
  must(two.half < one.half && two.spawn.high - two.spawn.low < one.spawn.high - one.spawn.low, 'more counts, narrower ranges');
  must(crosshairRate([c(48, null, 300)]).spawn === null && near(crosshairRate([c(48, null, 300)]).share, 0.56), 'without misses: a tapping rate but no spawn rate');
  must(crosshairRate([c(999, 0, 100)]).share === 1 && crosshairRate([c(1, 0, 1e5)]).share === 0.05 && crosshairRate([]).share === null, 'kept to 5%..100%');
  const a = imported.lvl30_exp.account, d = { ...freshData(), account: { ...a }, crosshairs: [c(48, null, 300)] };
  useCounts(d); must(d.account.tap_share === 0.56, 'used');
  d.settings.tapMine = false; useCounts(d); must(!('tap_share' in d.account), 'or the default if you prefer');
  const old = upgrade(JSON.parse(JSON.stringify({ ...freshData(), crosshairs: undefined, account: { ...a, tap_share: 0.4, tap_from: { taps: 48, runs: 3 } } })));
  must(old.crosshairs.length === 1 && old.crosshairs[0].runs === 3 && !('tap_from' in old.account), 'moved over once');
  useCounts(old); must(Math.abs(tapShare(old.account) - 0.4) < 0.001, 'at the same rate');
  must(upgrade(JSON.parse(JSON.stringify(old))).crosshairs.length === 1, 'and not again');
});
await test('Crosshair counts: tapping earns more than a build without it assumes, and less than one with it if you tap less', async () => {
  const a = imported.lvl30_exp.account, b = newBuild('e', 'exp', imported.lvl30_exp.stats, a), on = { ...b, tap: true };
  const [none, some, all, same, less] = await Promise.all([tapBoost(pool, a, b, 0, 5000), tapBoost(pool, a, b, 0.3, 5000), tapBoost(pool, a, b, 1, 5000), tapBoost(pool, a, on, tapShare(a), 5000), tapBoost(pool, a, on, 0.1, 5000)]);
  must(Math.abs(none.xp - 1) < 1e-9 && some.xp > 1 && all.xp > some.xp && all.com > 1, 'more taps, more gains');
  must(Math.abs(same.xp - 1) < 0.01 && less.xp < 1, 'against a build that assumes tapping');
  must(json(withTaps(engineState(a, b.stats), a, tapShare(a))) === json(buildState(a, on)), 'the same state as a build set to tap');
  return { ok: true, detail: `30%: +${((some.xp - 1) * 100).toFixed(1)}% Exp, all: +${((all.xp - 1) * 100).toFixed(1)}%` };
});
await test('Check-ins allow for how the game rounds: whole fragments from 100, thousands of seconds from 100,000', () => {
  must(gameFrag(104.37) === 104 && gameFrag(99.456) === 99.46 && gameBank(123456) === 123000 && gameBank(99999) === 99999, 'filled in as the game shows them');
  must(settleFrag(104, 104.97) === 104.97 && settleFrag(103, 104.97) === 103 && settleFrag(50.1, 50.4) === 50.1, 'fragments');
  must(settleBank(123000, 123999) === 123999 && settleBank(122000, 123999) === 122000 && settleBank(50000, 50400) === 50000, 'banked time');
  const p = (xpTot, com) => ({ t: 0, xpTot, gross: { com, rare: 0 }, spent: { com: 0, rare: 0 } });
  const up = boosted(p(100, 10), p(200, 20), { xp: 1.1, com: 1.2, rare: 1 });
  must(Math.abs(up.xpTot - 210) < 1e-9 && Math.abs(up.gross.com - 22) < 1e-9 && up.gross.rare === 0, 'crosshair gains go on top of what was earned since');
  // Nothing but rounding (bank "120k" was really 120,900; Common 100 was 100.9): no warning.
  const f = { real: false, base: { bank: 121000, level: 30, exp: 0, holdings: { com: 99, rare: 0 } }, steps: [], end: { t: 121000, level: 30, exp: 0, holdings: { com: 220, rare: 0 } }, next: 0 };
  const at = (bank, com, xpTot = 0) => ({ t: 121000 - bank, bank, xpTot, gross: { com, rare: 0 }, spent: { com: 0, rare: 0 } });
  must(realTimeGains(f, at(121000, 99), at(121000, 99), at(120900, 99.1), at(120900, 100.9)) === null, 'rounding alone never warns');
  must(realTimeGains(f, at(121000, 99), at(121000, 99), at(120000, 100), at(120000, 130)) !== null, 'a real difference still does');
});
await test('Tapping helps: more Exp, and stage push at least as likely', async () => {
  const a = imported.lvl30_exp.account, b = newBuild('e', 'exp', imported.lvl30_exp.stats, a);
  const [off, on] = [await buildRates(pool, a, b, 10000), await buildRates(pool, a, { ...b, tap: true }, 10000)];
  return { ok: on.xp.value > off.xp.value * 1.03 && on.reach.value >= off.reach.value,
    detail: `Exp ${(off.xp.value * 1000).toFixed(1)} → ${(on.xp.value * 1000).toFixed(1)} per 1,000 sec` };
});

await test('Crafting on the way: crafts come when affordable, stop at the goal’s average, and add up', () => {
  // 7 Rare idols (2 crafted): the next cost 1.21, 1.33, 1.46, 1.61 …; Iris unlocks at 10.
  const a = { arch_level: 30, current_exp: 0, obelisk_level: 34, external_levels: {}, banked_seconds: 1000, holdings: { com: 0, rare: 1.3, epic: 0 },
    upgrade_levels: {}, idols: { apollo: 7 }, idol_costs: { rare: 1.21 }, idol_goals: { apollo: 11 } };
  const need = openGoals(a)[0].avg;
  // 0.01 Rare per sec, a Common upgrade at 200 sec; ends when the goal's average has been earned.
  const T = (need - 1.3) / 0.01, at = (t, com) => ({ level: 30, exp: t / 10, holdings: { com, rare: 1.3 + 0.01 * t, epic: 0 } });
  const p = { steps: [{ t: 200, type: 'buy', id: 9, from: 1, to: 2, cost: { currency: 'com', amount: 4 }, after: at(200, 0) }],
    end: { t: T, ...at(T, 5) }, phases: [] };
  const near = (x, y, e = 0.02) => Math.abs(x - y) < e;
  const one = addCrafts(a, p, { gap: 0 }), c = one.steps.filter((s) => s.type === 'craft');
  must(c[0].t === 0 && c.every((s, i) => s.n === 1 && s.n0 === 2 + i), 'the first is affordable now, then one at a time');
  let sum = 0;
  for (const s of c) { sum += s.cost.amount; must(s.t === 0 || near(1.3 + 0.01 * s.t, sum), `craft ${s.n0 + 1} comes when ${sum.toFixed(2)} Rare has been earned`); }
  must(sum <= need + 1e-3 && need - sum < craftCost(2 + c.length), 'they stop at the average the goal takes');
  must(near(one.end.holdings.rare, need - sum) && near(one.steps.find((s) => s.type === 'buy').after.holdings.rare, 3.3 - c.filter((s) => s.t <= 200).reduce((x, s) => x + s.cost.amount, 0)), 'holdings are what’s left');
  must(near(craftSpend(a, 'rare', c.length), sum), 'spend matches');
  must(c[0].odds.of === 1 && c[0].odds.names[0] === 'Apollo' && c[3].odds.of === 2, 'Iris joins the pool after 3');
  const few = addCrafts(a, p, { gap: T / 4 }).steps.filter((s) => s.type === 'craft');
  must(few.length < c.length && few.reduce((x, s) => x + s.n, 0) === c.length, 'close ones are one step');
  must(addCrafts(a, p, { from: 150, gap: 0 }).steps.filter((s) => s.type === 'craft').every((s) => s.t >= 150 - 1e-6), 'none before saving starts');
  must(addCrafts({ ...a, idol_goals: {} }, p) === p, 'no goal, no crafts');
  // Followed: on plan right after each craft, with nothing ahead or behind.
  const f = newFollow(a, planBuilds2[0], one, { horizon: Math.round(T), level: 31 });
  f.steps.forEach((s, i) => { const E = expectedAt(f, i + 1), v = shown(f, E); must(near(v.holdings.rare, one.steps[i].after.holdings.rare), 'expected Rare'); });
  const last = f.steps.length, E = expectedAt(f, last), v = shown(f, E);
  must(near(diffs(f, E, actualPoint(f, v, E.spent)).rare.diff, 0, 1e-6), 'crafts don’t read as a loss');
  must(sameNext(one.steps, one.steps, sameStep) && !sameNext(one.steps.slice(1), one.steps, sameStep) && !sameNext(one.steps, p.steps, sameStep), 'same way on');
  const seg = startSnapshot({ ...a, external_levels: {} , ...imported.lvl30_exp.account, holdings: a.holdings }, planBuilds2[0]);
  const e = finishEntry(seg, imported.lvl30_exp.account, planBuilds2[0], { banked: 0, level: seg.level, exp: seg.exp, holdings: { com: 0, rare: 0.5, epic: 0 }, crafted: { rare: 4 } });
  must(near(e.earned.rare, 3.2), 'the Log counts what crafts cost as earned');
  return { ok: true, detail: `${c.length} crafts for ${sum.toFixed(2)} of ${need.toFixed(2)} Rare, ${few.length} steps when grouped` };
});
// ---- Active mode (following a plan) ----
await test('Active mode: expected numbers per step, overshoot reads as on plan, real-time gains are caught', () => {
  const acc = { banked_seconds: 10000, arch_level: 30, current_exp: 100, holdings: { com: 5, rare: 0, epic: 0 }, upgrade_levels: { 9: 21 } };
  const b = { id: 'r', name: 'Rare', stats: { Str: 1 } };
  // 0.1 Exp, 0.018 Common, 0.001 Rare per sec; Flat Damage +1 for 23 Common at 1,000 sec.
  const p = { steps: [{ t: 1000, type: 'buy', id: 9, from: 21, to: 22, cost: { currency: 'com', amount: 23 },
    after: { level: 30, exp: 200, holdings: { com: 0, rare: 1, epic: 0 } } }],
  end: { t: 2000, level: 30, exp: 300, holdings: { com: 18, rare: 2, epic: 0 } } };
  const f = newFollow(acc, b, p, { horizon: 2000, level: 31 });
  const e1 = shown(f, expectedAt(f, 1));
  const atStepOk = Math.abs(e1.bank - 9000) < 1e-9 && Math.abs(e1.exp - 200) < 1e-9 && Math.abs(e1.holdings.com) < 1e-9 && Math.abs(e1.holdings.rare - 1) < 1e-9;
  // Overshot by 100 sec: a bit more of everything, nothing ahead or behind.
  const A = actualPoint(f, { bank: 8900, level: 30, exp: 210, holdings: { com: 1.8, rare: 1.1, epic: 0 } }, expectedAt(f, 1).spent);
  const dx = diffs(f, expectedAt(f, 1, A.t), A);
  const overshootOk = ['bank', 'xp', 'com', 'rare'].every((k) => Math.abs(dx[k].diff) < 1e-6);
  const start = expectedAt(f, 0);
  const normal = realTimeGains(f, start, start, expectedAt(f, 1), A);
  // Same 1,000 sec used, but 400 Exp: the game ran in real time too.
  const B = actualPoint(f, { bank: 9000, level: 30, exp: 500, holdings: { com: 0, rare: 1, epic: 0 } }, expectedAt(f, 1).spent);
  const rt = realTimeGains(f, start, start, expectedAt(f, 1), B);
  const acc2 = { ...acc, holdings: { ...acc.holdings, com: 4 } };
  return { ok: atStepOk && overshootOk && !normal && rt && rt.key === 'xp'
      && sameStep(p.steps[0], { type: 'buy', id: 9, to: 22 }) && !sameStep(p.steps[0], { type: 'buy', id: 9, to: 23 })
      && snapKey(acc, b) !== snapKey(acc2, b),
    detail: `after step: ${JSON.stringify(e1)}; overshoot diffs ${JSON.stringify(Object.fromEntries(Object.entries(dx).map(([k, x]) => [k, +x.diff.toFixed(6)])))}; real-time: ${rt ? `${rt.key} ${rt.actual} vs ${rt.expected}` : 'none'}` };
});

await test('Active mode: after a check-in the plan carries on from your numbers', () => {
  const near = (x, y, e = 1e-3) => Math.abs(x - y) < e;
  const must = (ok, what) => { if (!ok) throw new Error(what); };
  const acc = { banked_seconds: 80000, arch_level: 30, current_exp: 0, holdings: { com: 5, rare: 1, epic: 0 }, upgrade_levels: {} };
  // 0.01 Common and 0.001 Rare per sec: 100 Common at 9,500 sec, 50 Common at 14,500, 21 Rare at 20,000.
  const at = (t, com, rare) => ({ level: 30, exp: t * 0.01, holdings: { com, rare, epic: 0 } });
  const p = { steps: [{ t: 9500, type: 'buy', id: 9, from: 1, to: 2, cost: { currency: 'com', amount: 100 }, after: at(9500, 0, 10.5) },
    { t: 14500, type: 'buy', id: 9, from: 2, to: 3, cost: { currency: 'com', amount: 50 }, after: at(14500, 0, 15.5) },
    { t: 20000, type: 'buy', id: 15, from: 1, to: 2, cost: { currency: 'rare', amount: 21 }, after: at(20000, 55, 0) }],
  end: { t: 30000, ...at(30000, 155, 10) } };
  const f = newFollow(acc, { id: 'r', name: 'Rare', stats: {} }, p, { horizon: 30000, level: 31 });
  // Bought the first after only 2,000 sec, with 48 Common left over and 11 Rare.
  const g = { ...rebase(f, 1, { t: 2000, level: 30, exp: 95, holdings: { com: 48, rare: 11, epic: 0 } }), next: 1, used: 2000 };
  must(near(g.steps[1].t, 2200), `2 more Common takes 200 sec, not ${g.steps[1].t - 2000}`);
  must(near(g.steps[2].t, 12000), 'and 10 more Rare takes 10,000');
  must(near(g.steps[2].after.holdings.com, 98) && near(g.end.holdings.rare, 18) && g.end.t === 30000, 'holdings follow, and the stretch keeps its end');
  const E = shown(g, expectedAt(g, 1));
  must(near(E.bank, 78000) && near(E.holdings.com, 48) && near(E.exp, 95), 'the plan is at your numbers');
  // On the plan's rates from there: nothing ahead or behind, and nothing looks like real time.
  const from = expectedAt(g, 1), E2 = expectedAt(g, 2), A2 = actualPoint(g, { bank: 77800, level: 30, exp: 97, holdings: { com: 0, rare: 11.2, epic: 0 } }, E2.spent);
  const dx = diffs(g, E2, A2, from);
  must(['bank', 'xp', 'com', 'rare'].every((k) => near(dx[k].diff, 0)) && !realTimeGains(g, from, from, E2, A2), 'the next check-in compares from there');
  // Checked in without buying, and slower than planned.
  const slow = rebase(f, 0, { t: 9500, level: 30, exp: 60, holdings: { com: 60, rare: 6, epic: 0 } });
  must(near(slow.steps[0].t, 13500), 'behind: later');
  must(rebase({ ...f, base: { ...f.base, bank: 15000 }, end: { ...f.end, t: 15000 } }, 0, { t: 9500, level: 30, exp: 60, holdings: { com: 60, rare: 6, epic: 0 } }).steps.length === 1, 'steps past the bank are dropped');
  // Leveling up: the Exp still needed, at the plan's rate.
  const lv = newFollow(acc, { id: 'r', name: 'Rare', stats: {} }, { steps: [{ t: expToNext(30) / 0.5, type: 'level', level: 31, after: { level: 31, exp: 0, holdings: acc.holdings } }], end: { t: 60000, level: 31, exp: 60000 * 0.5 - expToNext(30), holdings: acc.holdings } }, { horizon: 60000, level: 31 });
  const up = rebase(lv, 0, { t: 100, level: 30, exp: expToNext(30) - 50, holdings: acc.holdings });
  must(near(up.steps[0].t, 200) && up.steps[0].after.level === 31, 'level up');
  // A re-plan joins on after the steps done.
  const again = splice(g, { ...newFollow({ ...acc, banked_seconds: 78000, holdings: { com: 48, rare: 11, epic: 0 } }, { id: 'r', name: 'Rare', stats: {} }, { steps: [{ ...p.steps[1], t: 200 }], end: { t: 28000, ...at(30000, 278, 39) } }, { horizon: 28000, level: 31 }), phases: [{ buildId: 'r', from: 0, to: 28000 }] });
  must(again.steps.length === 2 && again.steps[1].t === 2200 && again.horizon === 30000 && again.next === 1 && again.phases[0].from === 2000 && near(expectedAt(again, 1).bank, 78000), 'joined on');
  must(legsLeft([{ buildId: 'r', from: 0, to: 1000 }], -500, 0)[0].seconds === 1500, 'a bank that grew leaves more time');
  return { ok: true, detail: 'next step 200 sec away instead of 12,500' };
});

await test('Active mode: the last step ends the plan, unless there is time left to use', () => {
  const f = { steps: [{}, {}], next: 2, horizon: 5000, used: 4998.6, real: false }, bank = { banked_seconds: 9000 };
  must(planOver(f, bank), 'nothing left');
  must(!planOver({ ...f, next: 1 }, bank), 'a step still to do');
  must(!planOver({ ...f, used: 4000 }, bank), 'time left to use');
  must(planOver({ ...f, used: 4000 }, { banked_seconds: 0 }), 'the bank ran out early');
  must(!planOver({ ...f, used: 4000, real: true }, { banked_seconds: 0 }), 'no bank: real time is still to come');
  return true;
});
await test('Active mode: upgrades affordable now are bought on the spot, with only cost and level changing', () => {
  const near = (x, y) => Math.abs(x - y) < 1e-6;
  const acc = { banked_seconds: 5000, arch_level: 30, current_exp: 100, holdings: { com: 8, rare: 1, epic: 0 }, upgrade_levels: { 9: 1 } };
  const buy = (t, from, amount, com) => ({ t, type: 'buy', id: 9, from, to: from + 1, cost: { currency: 'com', amount }, after: { level: 30, exp: 100 + t * 0.01, holdings: { com, rare: 1 + t * 0.001, epic: 0 } } });
  // 0.01 Common per sec: two now, the third 400 sec away.
  const p = { steps: [buy(0, 1, 3, 5), buy(0, 2, 4, 1), buy(400, 3, 5, 0)], end: { t: 1000, level: 30, exp: 110, holdings: { com: 6, rare: 2, epic: 0 } } };
  let f = newFollow(acc, { id: 'r', name: 'Rare', stats: {} }, p, { horizon: 1000, level: 31 });
  const n = [buysNow(f, acc), buysNow(f, { ...acc, holdings: { ...acc.holdings, com: 5 } })];
  f = buyStep(f, acc); n.push(buysNow(f, acc)); f = buyStep(f, acc); n.push(buysNow(f, acc));
  const E = shown(f, expectedAt(f, 2));
  return { ok: json(n) === json([2, 1, 1, 0]) && f.next === 2 && acc.holdings.com === 1 && acc.holdings.rare === 1 && acc.upgrade_levels[9] === 3
      && acc.banked_seconds === 5000 && acc.current_exp === 100 && near(f.steps[2].t, 400) && f.last === null
      && near(E.bank, 5000) && near(E.exp, 100) && near(E.holdings.com, 1) && near(f.end.holdings.com, 6), detail: `buyable now: ${n.join(', ')}` };
});

await test('Active mode with no banked time: seconds played drive the comparison', () => {
  const acc = { banked_seconds: 0, arch_level: 30, current_exp: 100, holdings: { com: 5, rare: 0, epic: 0 }, upgrade_levels: {} };
  const p = { steps: [{ t: 1000, type: 'buy', id: 9, from: 21, to: 22, cost: { currency: 'com', amount: 23 },
    after: { level: 30, exp: 200, holdings: { com: 0, rare: 1, epic: 0 } } }],
  end: { t: 2000, level: 30, exp: 300, holdings: { com: 18, rare: 2, epic: 0 } } };
  const f = newFollow(acc, { id: 'r', name: 'Rare', stats: {} }, p, { horizon: 2000, level: 31 });
  const E = expectedAt(f, 1);
  // Got there 100 sec late with the plan's numbers for 1,100 sec: behind on time only.
  const A = actualPoint(f, { bank: 0, played: 1100, level: 30, exp: 210, holdings: { com: 1.8, rare: 1.1, epic: 0 } }, E.spent);
  const dx = diffs(f, expectedAt(f, 1, 1100), A);
  const lateAt = diffs(f, E, A);
  const start = expectedAt(f, 0);
  return { ok: f.real && E.bank === 0 && A.t === 1100 && Math.abs(dx.xp.diff) < 1e-6 && lateAt.bank.diff === -100
      && realTimeGains(f, start, start, E, A) === null,
    detail: `real ${f.real}; time diff at step ${lateAt.bank.diff} sec; Exp diff at time played ${dx.xp.diff.toFixed(6)}` };
});

// ---- Idols ----
await test('Idols: craft cost, crafted count from the game\'s cost, pool and unlocks', () => {
  const acc = { arch_level: 30, obelisk_level: 34, external_levels: {}, holdings: {},
    idols: { athena: 18, cassandra: 20, demeter: 4, apollo: 7, pandora: 1, andromeda: 6, zeus: 3 }, idol_costs: { com: 17.1, rare: 1.21 } };
  const byId = (id) => IDOLS.find((i) => i.id === id);
  const costOk = Math.abs(craftCost(0) - 1) < 1e-9 && Math.abs(craftCost(33) - 17.102) < 0.001 && craftCost(107) === 999 && craftCost(500) === 999;
  const nOk = craftedFrom(17.1) === 33 && craftedFrom(1.21) === 2 && craftedFrom(1) === 0 && craftedFrom(999) === 107;
  const eros = idolState(acc, byId('eros')).why, hera = idolState(acc, byId('hera'), 95).why;
  const c = craftsFor(100, 33);   // 17.10 + 18.46 + 19.92 + 21.49 = 76.97; the 5th (23.17) is too much
  const ex = expectedIdols(acc, 'com', 9);
  const sum = Object.values(ex.per).reduce((x, y) => x + y, 0);
  const athenaOk = Math.abs(ex.per.athena - (8 / 3 + 1 / 4)) < 0.1;
  const rows = craftable(acc, { com: 100, rare: 0 });
  return { ok: costOk && nOk && eros === '42/50 Common idols to unlock' && hera === 'Obelisk level 34/35 to unlock'
      && c.crafts === 4 && Math.abs(sum - 9) < 1e-9 && ex.unlocks.length === 1 && ex.unlocks[0].name === 'Eros' && ex.unlocks[0].after === 8
      && athenaOk && rows.length === 1 && rows[0].crafts === 4,
    detail: `cost(33) ${craftCost(33).toFixed(3)}; Eros: ${eros}; Hera at 95: ${hera}; 100 Common buys ${c.crafts} (${c.spent.toFixed(2)}); 9 crafts: ${JSON.stringify(Object.fromEntries(Object.entries(ex.per).filter(([, v]) => v).map(([k, v]) => [k, +v.toFixed(2)])))}, unlocks ${JSON.stringify(ex.unlocks)}` };
});

await test('Idol goal: 5 Minos from 7 Rare (2 crafted) is about 250 Rare; a goal behind Obelisk level is blocked', () => {
  const acc = { arch_level: 30, obelisk_level: 34, external_levels: {}, holdings: {},
    idols: { apollo: 7 }, idol_costs: { rare: 1.21 } };
  const g = goalCost(acc, 'rare', { minos: 5 });
  const apollo = goalCost(acc, 'rare', { apollo: 9 });   // only Apollo in the pool: 2 crafts, 1.21 + 1.33
  const none = goalCost(acc, 'rare', { apollo: 5 });      // already owned
  const hera = goalCost({ ...acc, obelisk_level: 20 }, 'com', { hera: 1 });
  return { ok: g.avg > 220 && g.avg < 285 && g.p90 > g.avg && g.crafts > 30 && g.crafts < 37 && !g.blocked.length
      && Math.abs(apollo.avg - (craftCost(2) + craftCost(3))) < 1e-9 && apollo.crafts === 2 && none === null
      && hera.blocked.length === 1 && /Obelisk/.test(hera.blocked[0].why),
    detail: `Minos 5: ${g.avg.toFixed(1)} Rare avg, 90% ${g.p90.toFixed(1)}, ${g.crafts.toFixed(1)} crafts; Hera: ${hera.blocked[0] && hera.blocked[0].why}` };
});

// ---- results log (step 6) ----
await test('Log: EXP between levels; a tracked bank counts purchases and what they cost', () => {
  const ok1 = Math.abs(expBetween(26, 200, 27, 0) - (expToNext(26) - 200)) < 1e-9
    && Math.abs(expBetween(29, 100, 31, 50) - (expToNext(29) - 100 + expToNext(30) + 50)) < 1e-9;
  const acc = JSON.parse(JSON.stringify(imported.lvl30_rare.account));
  acc.banked_seconds = 20000; acc.holdings = { ...acc.holdings, com: 1, rare: 8, epic: 0 };
  const b = { id: 'r', name: 'Rare', stats: imported.lvl30_rare.stats };
  const snap = startSnapshot(acc, b);
  acc.upgrade_levels[15] = 6;   // bought #15 5→6 for 7.46 Rare
  const e = finishEntry(snap, acc, b, { banked: 5000, level: 30, exp: 900, holdings: { com: 4, rare: 3, epic: 0.1 } });
  return { ok: ok1 && e.seconds === 15000 && e.purchases.length === 1 && Math.abs(e.earned.rare - (3 - 8 + 7.46)) < 1e-9
      && Math.abs(e.earned.com - 3) < 1e-9 && e.earned.epic !== null
      && finishEntry(snap, acc, b, { banked: 5000, level: 30, exp: 900, holdings: { com: 1, rare: 3, epic: 0 } }).earned.com === null
      && e.end_state && e.end_state.upgrade_levels['15'] === 6 && snap.state.upgrade_levels['15'] === 5,
    detail: `${e.seconds} s, Rare earned ${e.earned.rare.toFixed(2)} (incl. 7.46 spent), EXP ${e.earned.xp}` };
});
await test('Log: validation rows predict within a few percent (A 18,513 s, B 23,207 s actual)', async () => {
  const rows = await fetch('../data/validation.json').then((r) => r.json());
  const preds = new Map();
  for (const e of rows) preds.set(e.id, await predict(pool, e, 20000));
  const [a, b] = rows.map((e) => preds.get(e.id));
  const sum = summarize(rows, preds);
  return { ok: Math.abs(a.xp.ratio - 1) < 0.03 && Math.abs(b.xp.ratio - 1) < 0.08 && a.xp.low === a.xp.high && b.xp.low < b.xp.high,
    detail: `A: ${(a.xp.ratio * 100).toFixed(1)}% (engine ${Math.round(a.secondsForExp).toLocaleString()} s); B: ${(b.xp.ratio * 100).toFixed(1)}% (range ${Math.round(b.xp.low)}–${Math.round(b.xp.high)} EXP, engine ${Math.round(b.secondsForExp).toLocaleString()} s); overall ${(sum.xp.ratio * 100).toFixed(1)}%` };
});

await test('Next stage unlocks: max stage 7 opens Flat Damage, Super Crit Chance at stage 9 (ranked as locked)', async () => {
  const acc = imported.lvl30_rare.account;
  const next = nextStageUnlocks(acc);
  const opts = upgradeOptions(acc, { stats: imported.lvl30_rare.stats }, 1, { peek: true });
  const locked = opts.filter((o) => o.locked);
  return { ok: next && next.stage === 9 && json(next.ids) === '[20]' && locked.length === 1 && locked[0].id === 20
      && !upgradeOptions(acc, { stats: imported.lvl30_rare.stats }).some((o) => o.id === 20),
    detail: `stage ${next && next.stage}: ${next && next.ids.map(upgradeName).join(', ')}` };
});

// ---- sync ----
await test('Sync script: saves in parts, refuses an out-of-date save, keeps 5 copies, checks what it is sent', async () => {
  // Runs the real Google script against stand-ins for Google's services.
  const src = await fetch('../tools/sync-script.gs').then((r) => r.text());
  const kv = new Map();
  const props = { getProperty: (k) => kv.get(k) ?? null, deleteProperty: (k) => kv.delete(k),
    setProperty: (k, v) => { if (v.length > 9000) throw new Error('value too big'); kv.set(k, v); },
    setProperties: (o) => Object.entries(o).forEach(([k, v]) => props.setProperty(k, v)) };
  const env = [{ getScriptProperties: () => props }, { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ setMimeType: () => t }) }];
  const gs = new Function('PropertiesService', 'LockService', 'ContentService', `${src}; return { doGet, doPost };`)(...env);
  const get = (parameter = {}) => JSON.parse(gs.doGet({ parameter }));
  const post = (o) => JSON.parse(gs.doPost({ postData: { contents: typeof o === 'string' ? o : JSON.stringify(o) } }));
  const code = (n) => 'ARCH1:' + String(n).repeat(20000);
  const empty = get();
  const first = post({ data: code(1), base: 0, device: 'Desktop' });
  const clash = post({ data: code(2), base: 0, device: 'iPhone' });
  const kept = get().data === code(1);
  const forced = post({ data: code(2), base: 0, device: 'iPhone', force: true });
  for (let i = 3; i <= 8; i++) post({ data: code(i), base: i - 1 });
  const now = get(), old = get({ rev: '4' }), gone = get({ rev: '3' });
  const bad = [post({ data: '<script>', base: 8 }), post({ data: 'ARCH1:' + 'a'.repeat(50000), base: 8 }), post('nope'), get({ slot: 'other' })];
  return { ok: empty.ok && empty.rev === 0 && empty.data === null && first.rev === 1 && clash.conflict && !clash.ok && clash.data === code(1) && kept
      && forced.rev === 2 && now.rev === 8 && now.data === code(8) && now.copies.length === 5 && old.data === code(4) && gone.data === null
      && kv.size === 5 * 3 + 1 && bad.every((b) => b.ok === false && b.error) && get({ slot: 'test' }).rev === 0
      && syncUrl(' https://script.google.com/macros/s/AKfycbxxxxxxxxxxxxxxxxxxxx/exec?x=1 ') === 'https://script.google.com/macros/s/AKfycbxxxxxxxxxxxxxxxxxxxx/exec'
      && syncUrl('https://example.com/macros/s/AKfycbxxxxxxxxxxxxxxxxxxxx/exec') === null,
    detail: `revision ${now.rev}, ${now.copies.length} copies, ${kv.size} stored values` };
});

/** A pretend script and devices, following the same rules as tools/sync-script.gs. */
function pretendSync() {
  const cloud = { rev: 0, data: null, online: true, loseAnswer: false, beforeSave: null };
  const look = () => ({ ok: true, rev: cloud.rev, data: cloud.data, device: cloud.device });
  const put = ({ data, base, device }) => {
    if (base !== cloud.rev) return { ...look(), ok: false, conflict: true };
    Object.assign(cloud, { rev: cloud.rev + 1, data, device });
    return { ok: true, rev: cloud.rev };
  };
  const api = {
    load: async () => { if (!cloud.online) throw new TypeError('offline'); return look(); },
    save: async (url, req) => {
      const hook = cloud.beforeSave; cloud.beforeSave = null;
      if (hook) await hook();
      const res = put(req);
      if (cloud.loseAnswer) { cloud.loseAnswer = false; throw new TypeError('lost'); }
      return res;
    },
    saveOnLeave: (url, req) => { put(req); return true; },
  };
  const upgrade = (d) => ({ extra: 0, ...d });
  const device = (name, level, theme = 'dark') => {
    const d = { data: { app: 'arch-planner', version: 1, extra: 0, account: level ? { arch_level: level } : null, builds: [], settings: { theme } }, busy: false };
    const start = (state) => new Syncer({ api, state, persist: (s) => { d.saved = JSON.stringify(s); }, get: () => d.data, upgrade,
      apply: (next) => { d.data = next; }, canApply: () => !d.busy, version: 1, device: name });
    d.sync = start({ url: 'x', rev: null });
    d.set = (n) => { d.data = { ...d.data, account: { arch_level: n } }; };
    d.level = () => d.data.account && d.data.account.arch_level;
    d.reopen = () => { d.sync.stop(); d.sync = start(JSON.parse(d.saved)); };
    return d;
  };
  return { cloud, device };
}
const expect = (ok, what) => { if (!ok) throw new Error(what); };

await test('Sync: two devices follow each other, and each keeps its own theme', async () => {
  const { cloud, device } = pretendSync();
  const pc = device('PC', 30), phone = device('Phone', null, 'light');
  await pc.sync.sync(); await phone.sync.sync();
  expect(phone.level() === 30 && phone.data.settings.theme === 'light', 'empty phone loads the PC’s data');
  phone.set(31); await phone.sync.sync(); await pc.sync.sync();
  expect(pc.level() === 31 && pc.data.settings.theme === 'dark', 'PC loads the phone’s change');
  const rev = cloud.rev;
  pc.data = { ...pc.data, settings: { theme: 'light' } };
  await pc.sync.sync(); await phone.sync.sync(); await pc.sync.sync();
  expect(cloud.rev === rev, 'nothing changed, nothing saved');
  phone.reopen(); phone.set(32); await phone.sync.sync();
  expect(cloud.rev === rev + 1 && phone.sync.status === 'synced', 'still in step after reopening');
});
await test('Sync: changes on both devices wait for a choice, and nothing is overwritten', async () => {
  const { cloud, device } = pretendSync();
  const pc = device('PC', 30), phone = device('Phone', 20);
  await pc.sync.sync(); await phone.sync.sync();
  expect(phone.sync.status === 'conflict' && phone.level() === 20 && cloud.rev === 1, 'first connection with different data asks');
  await phone.sync.sync({ use: 'online', rev: 1 });
  expect(phone.level() === 30 && phone.sync.status === 'synced', 'online copy chosen');
  pc.set(31); phone.set(40); await pc.sync.sync(); await phone.sync.sync();
  expect(phone.sync.status === 'conflict' && phone.level() === 40 && cloud.rev === 2, 'both changed asks');
  pc.set(33); await pc.sync.sync();
  await phone.sync.sync({ use: 'mine', rev: 2 });
  expect(phone.sync.status === 'conflict' && phone.sync.detail.rev === 3 && cloud.rev === 3, 'a choice about an older copy asks again');
  await phone.sync.sync({ use: 'mine', rev: 3 }); await pc.sync.sync();
  expect(pc.level() === 40, 'this device’s copy chosen');
  phone.set(41);
  cloud.beforeSave = async () => { pc.set(50); await pc.sync.sync(); };
  await phone.sync.sync();
  expect(phone.sync.status === 'conflict' && phone.level() === 41 && cloud.rev === 5, 'a save landing in between asks');
});
await test('Sync: closing the app, lost answers, being offline and new releases', async () => {
  const { cloud, device } = pretendSync();
  const pc = device('PC', 30), phone = device('Phone', null);
  await pc.sync.sync(); await phone.sync.sync();
  phone.set(31); await phone.sync.touched();
  expect(phone.sync.leave() && cloud.rev === 2, 'saved while closing');
  phone.reopen(); phone.set(32); await phone.sync.sync();
  expect(phone.sync.status === 'synced' && cloud.rev === 3, 'its own closing save isn’t a conflict');
  cloud.loseAnswer = true; phone.set(33); await phone.sync.sync();
  expect(phone.sync.status === 'offline' && cloud.rev === 4, 'answer lost');
  phone.set(34); await phone.sync.sync();
  expect(phone.sync.status === 'synced' && cloud.rev === 5, 'carries on after a lost answer');
  cloud.online = false; pc.set(30); await pc.sync.sync();
  expect(pc.sync.status === 'offline' && pc.level() === 30, 'offline keeps the data');
  cloud.online = true; pc.busy = true; await pc.sync.sync();
  expect(pc.sync.status === 'waiting' && pc.level() === 30, 'waits while editing');
  pc.busy = false; await pc.sync.sync();
  expect(pc.level() === 34, 'then loads');
  const old = JSON.parse(phone.saved), base = JSON.parse(old.base);
  delete base.extra; phone.saved = JSON.stringify({ ...old, base: JSON.stringify(base) });
  phone.reopen();
  expect(!phone.sync.dirty(), 'fields added by a release aren’t changes');
  phone.data = { ...phone.data, account: null }; await phone.sync.sync();
  expect(cloud.rev === 5, 'an empty device never replaces the online copy');
  const url = 'https://script.google.com/macros/s/AKfycbxxxxxxxxxxxxxxxxxxxx/exec';
  expect(syncAddress(setupLink(url, 'https://a.example/app/#x')) === url && syncAddress(url) === url && syncAddress('https://a.example/#sync=short') === null, 'setup link');
});

// ---- codes ----
await test('Export code round trip', async () => {
  const data = { app: 'arch-planner', version: 1, account: imported.lvl30_exp.account,
    builds: [newBuild('EXP build', 'exp', imported.lvl30_exp.stats, imported.lvl30_exp.account)], settings: {}, log: [] };
  const code = await makeCode(data);
  const back = await readText('  ' + code.slice(0, 40) + '\n' + code.slice(40) + '\n');
  return { ok: back.kind === 'planner' && json(back.data) === json(data), detail: `${code.slice(0, 6)} code, ${code.length} characters` };
});
await test('Pasted Arch optimizer JSON is recognized', async () => {
  const back = await readText(JSON.stringify(fixtures.lvl30_rare));
  return back.kind === 'optimizer';
});

document.getElementById('summary').innerHTML = failed
  ? `<span class="fail">${failed} failed</span>, ${passed} passed`
  : `<span class="pass">All ${passed} passed</span> (${pool.size} workers, ${pool.runs.toLocaleString()} runs)`;
