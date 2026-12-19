// Paths for a bank: each build on its own, and two-part paths that switch builds partway
// (at a level-up or purchase of the first build's plan). Every build buys and places points for
// its own goal. Paths are scored by one number: from where each path ends, keep running the same
// continuation build (buying as it goes) to a shared milestone level, and compare total times.
import { plan } from './planner.js';

const clone = (o) => JSON.parse(JSON.stringify(o));

/** The account as it stands at the end of a plan. */
function accountAfter(account, p) {
  const a = clone(account);
  a.arch_level = p.end.level;
  a.current_exp = p.end.exp;
  a.holdings = { ...a.holdings, ...p.end.holdings };
  a.upgrade_levels = { ...p.end.upgrade_levels };
  return a;
}

/** Up to `n` switch times from a plan: level-ups first, then purchases spread over the bank. */
export function switchTimes(p, bank, n) {
  const ok = (s) => s.t > 1 && s.t + 1 < bank;
  const levels = p.steps.filter((s) => s.type === 'level' && ok(s));
  const buys = p.steps.filter((s) => s.type === 'buy' && ok(s));
  const out = levels.slice(0, n);
  for (let i = 0; out.length < n && i < buys.length; i++) {
    const pick = buys[Math.floor((i + 0.5) * buys.length / Math.min(buys.length, n - levels.length))];
    if (pick && !out.includes(pick)) out.push(pick);
  }
  return out.sort((x, y) => x.t - y.t).map((s) => ({ t: s.t + 1, after: s }));
}

const eventLabel = (s) => (s.type === 'level' ? `level ${s.level}` : `#${s.id} ${s.name} ${s.to}`);

/**
 * comparePaths → { bank, milestone, contBuild, paths (best first), best }
 * path: { id, label, segments: [{ build, from, to, plan }], steps (with buildId), end, earned,
 *         totalTime (to the milestone, from now), behind (seconds vs the best), cont (plan) }
 */
export async function comparePaths(pool, account, builds, {
  bank, rateSeeds, maxSeeds, continueWith = null, switches = 2, horizon = null, onProgress = null,
  isCancelled = () => false,
} = {}) {
  const contBuild = builds.find((b) => b.id === continueWith) || builds.find((b) => b.goal === 'exp') || builds[0];
  const opt = { rateSeeds, maxSeeds };
  let done = 0, total = builds.length;
  const say = (msg) => onProgress && onProgress(msg, Math.min(0.99, done / total));
  const check = () => { if (isCancelled()) throw new Error('cancelled'); };

  // 1. Each build alone.
  const pure = new Map();
  for (const b of builds) {
    say(`Planning ${b.name}…`);
    pure.set(b.id, await plan(pool, account, b, b.goal, { ...opt, bank }));
    done++; check();
  }
  const paths = builds.map((b) => ({
    id: b.id, label: `${b.name} the whole bank`, segments: [{ build: b, from: 0, to: bank, plan: pure.get(b.id) }],
  }));

  // 2. Switch from A to B partway.
  const pairs = [];
  if (switches > 0) {
    for (const a of builds) for (const b of builds) if (a.id !== b.id) pairs.push([a, b, switchTimes(pure.get(a.id), bank, switches)]);
  }
  const nSwitch = pairs.reduce((n, x) => n + x[2].length, 0);
  total = builds.length + nSwitch * 2 + builds.length + nSwitch;   // plans, then one score each
  for (const [a, b, times] of pairs) {
    for (const sw of times) {
      say(`Planning ${a.name} → ${b.name} after ${eventLabel(sw.after)}…`);
      const p1 = await plan(pool, account, a, a.goal, { ...opt, bank: sw.t });
      done++; check();
      // Name the switch after what the first part actually did last (a shorter plan may buy differently).
      const lastEvent = p1.steps.filter((x) => x.type !== 'point').pop() || sw.after;
      if (paths.some((x) => x.switchAfter && x.segments[0].build.id === a.id && x.segments[1].build.id === b.id
        && eventLabel(x.switchAfter) === eventLabel(lastEvent))) { done += 2; continue; }   // same switch as one already planned
      const p2 = await plan(pool, accountAfter(account, p1), b, b.goal, { ...opt, bank: bank - sw.t });
      done++; check();
      paths.push({ id: `${a.id}>${b.id}@${Math.round(sw.t)}`, label: `${a.name}, then ${b.name} after ${eventLabel(lastEvent)}`,
        switchAt: sw.t, switchAfter: lastEvent,
        segments: [{ build: a, from: 0, to: sw.t, plan: p1 }, { build: b, from: sw.t, to: bank, plan: p2 }] });
    }
  }

  // Combine segments.
  for (const path of paths) {
    path.steps = path.segments.flatMap((s) => s.plan.steps.map((st) => ({ ...st, t: st.t + s.from, buildId: s.build.id })));
    const last = path.segments[path.segments.length - 1].plan;
    path.end = last.end;
    path.earned = {};
    for (const s of path.segments) for (const [k, v] of Object.entries(s.plan.earned)) path.earned[k] = (path.earned[k] || 0) + v;
    path.finalStats = last.end.stats;
  }
  // Chain the accounts properly (each segment started from the previous one's end).
  for (const path of paths) {
    let acc = account;
    for (const s of path.segments) acc = accountAfter(acc, s.plan);
    path.endAccount = acc;
  }

  // 3. Score: continue each path with the same build to one level past the furthest path.
  const milestone = Math.max(...paths.map((p) => p.end.level)) + 1;
  for (const path of paths) {
    say(`Scoring: ${path.label} → level ${milestone}…`);
    const cont = await plan(pool, path.endAccount, contBuild, contBuild.goal, {
      ...opt, bank: 0, stop: { level: milestone }, horizon: horizon ?? Math.max(bank * 6, 300000) });
    done++; check();
    path.cont = cont;
    path.totalTime = cont.reachedAt == null ? Infinity : bank + cont.reachedAt;
  }
  paths.sort((x, y) => x.totalTime - y.totalTime);
  const best = paths[0];
  for (const p of paths) p.behind = p.totalTime - best.totalTime;
  return { bank, milestone, contBuild, paths, best };
}
