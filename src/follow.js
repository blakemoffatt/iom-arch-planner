// Following a plan: what the plan expects you to have at each step, how your actual numbers
// compare, and whether a check-in looks like the game also ran in real time.
//
// Positions along a plan are kept as continuous totals so they can be compared and interpolated:
//   t      seconds used since you started following: banked seconds, or with no bank (`real`)
//          seconds of real-time play
//   xpTot  Exp earned since then (across level-ups)
//   gross  fragments held + fragments the plan has spent since then
// What you hold is gross − spent, where spent counts the plan's purchases done so far.
import { expToNext } from './gamedata.js';
import { expBetween } from './log.js';

export const FOLLOW_FRAGS = ['com', 'rare', 'epic'];
const pick = (h) => Object.fromEntries(FOLLOW_FRAGS.map((k) => [k, (h && h[k]) || 0]));

/** Changes in any of these (or in the build's stats) mean you've left the plan. */
export function snapKey(account, build) {
  return JSON.stringify({
    b: account.banked_seconds || 0, e: account.current_exp || 0, l: account.arch_level,
    h: account.holdings, u: account.upgrade_levels, s: build ? build.stats : null,
  });
}

/** The saved state for following one option's plan from the account as it is now. */
export function newFollow(account, build, plan, { horizon, level }) {
  const strip = (s) => ({
    t: s.t, type: s.type, id: s.id, name: s.name, from: s.from, to: s.to, cost: s.cost, level: s.level,
    ...(s.type === 'switch' ? { buildId: s.buildId, build: s.build } : {}), stat: s.stat, fx: s.fx || null,
    ...(s.type === 'craft' ? { idol: s.idol, n: s.n, n0: s.n0, odds: s.odds, left: s.after.holdings[s.idol] } : {}), gain: s.gain, relative: s.relative,
    after: s.after ? { level: s.after.level, exp: s.after.exp, holdings: pick(s.after.holdings) } : null,
  });
  const now = new Date().toISOString();
  return {
    buildId: build.id, build: build.name, started: now, checked: now, horizon, level,
    real: !(account.banked_seconds > 0), used: 0, clock: 0, segClock: 0,
    base: { bank: account.banked_seconds || 0, level: account.arch_level, exp: account.current_exp || 0, holdings: pick(account.holdings) },
    steps: plan.steps.map(strip),
    end: { t: plan.end.t, level: plan.end.level, exp: plan.end.exp, holdings: pick(plan.end.holdings) },
    next: 0, last: null, alert: null, snap: snapKey(account, build),
  };
}

/**
 * A follow cut short at `t` seconds: when a plan runs past the end of the bank, you follow it to
 * there and plan again. Rates are steady between steps, so the end is on the line between them.
 */
export function cutAt(f, t) {
  if (f.end.t <= t) return f;
  const n = f.steps.filter((s) => s.t <= t).length;
  const { level, exp, holdings } = shown(f, expectedAt(f, n, t));
  return { ...f, horizon: Math.round(t), steps: f.steps.slice(0, n), end: { t, level, exp, holdings } };
}

/**
 * The legs still to come after `used` seconds, for planning the rest of the same path:
 * [{ buildId, seconds, avoid, focus }], starting with the build you're on. phases: the path's legs,
 * [{ buildId, from, to, avoid, focus }]; switched: how many of its build changes you've made.
 */
export function legsLeft(phases, used, switched) {
  let i = 0;
  for (let n = switched; n > 0 && i < phases.length - 1; i++) if (phases[i + 1].buildId !== phases[i].buildId) n--;
  const rest = phases.slice(i);
  const left = rest.map((x, k) => ({ buildId: x.buildId, avoid: x.avoid || [], focus: x.focus || [], seconds: Math.max(0, x.to - Math.max(used, k ? x.from : 0)) }));
  // Keep the build you're on first even when its time is up: the switch is still to be made.
  return left.filter((x, k) => x.seconds > 0 || (k === 0 && left[1] && left[1].buildId !== x.buildId));
}

/** Expected positions: index 0 is the start, i + 1 is right after step i, and the last is the end. */
export function points(f) {
  const out = [{ t: 0, xpTot: 0, gross: { ...f.base.holdings }, spent: pick({}) }];
  const spent = pick({});
  const at = (t, level, exp, holdings) => ({
    t, xpTot: expBetween(f.base.level, f.base.exp, level, exp),
    gross: Object.fromEntries(FOLLOW_FRAGS.map((k) => [k, holdings[k] + spent[k]])), spent: { ...spent },
  });
  for (const s of f.steps) {
    if ((s.type === 'buy' || s.type === 'craft') && s.cost && s.cost.currency in spent) spent[s.cost.currency] += s.cost.amount;
    const a = s.after || { level: f.base.level, exp: f.base.exp, holdings: f.base.holdings };
    out.push(at(s.t, a.level, a.exp, a.holdings));
  }
  out.push(at(f.end.t, f.end.level, f.end.exp, f.end.holdings));
  return out;
}

/**
 * Where the plan expects you after `done` steps. With `used` (banked seconds used so far), it's
 * the point that far along the way to the next step instead (for a check-in between steps).
 */
export function expectedAt(f, done, used = null) {
  const P = points(f);
  const prev = P[done];
  const bankAt = (t) => (f.real ? 0 : f.base.bank - t);
  if (used == null) return { ...prev, bank: bankAt(prev.t) };
  const nxt = P[Math.min(done + 1, P.length - 1)];
  const span = nxt.t - prev.t;
  const x = span > 0 ? Math.max(0, (used - prev.t) / span) : 0;
  const lerp = (p, q) => p + (q - p) * x;
  return {
    t: used, bank: bankAt(used), xpTot: lerp(prev.xpTot, nxt.xpTot),
    gross: Object.fromEntries(FOLLOW_FRAGS.map((k) => [k, lerp(prev.gross[k], nxt.gross[k])])), spent: { ...prev.spent },
  };
}

/** Your actual numbers as a position, with the plan's purchases so far (`spent`) counted.
 * v: { bank, level, exp, holdings }, plus `played` (seconds since the start) when there's no bank. */
export function actualPoint(f, v, spent) {
  return {
    t: f.real ? v.played : f.base.bank - v.bank, bank: f.real ? 0 : v.bank, xpTot: expBetween(f.base.level, f.base.exp, v.level, v.exp),
    gross: Object.fromEntries(FOLLOW_FRAGS.map((k) => [k, (v.holdings[k] || 0) + spent[k]])), spent: { ...spent },
  };
}

/** A position as level, Exp and fragments held. */
export function shown(f, p) {
  let level = f.base.level, exp = f.base.exp + p.xpTot;
  while (exp >= expToNext(level)) { exp -= expToNext(level); level++; }
  return { bank: p.bank, level, exp, holdings: Object.fromEntries(FOLLOW_FRAGS.map((k) => [k, p.gross[k] - p.spent[k]])) };
}

/**
 * Actual minus expected, as an amount and a share of what the plan expected so far:
 * bank (more left = better), Exp and each fragment (more = better).
 */
export function diffs(f, E, A) {
  const rel = (d, of) => (of > 0 ? d / of : null);
  const out = {
    // Time: getting there with less used is better (more bank left, or sooner in real time).
    bank: { diff: E.t - A.t, rel: rel(E.t - A.t, E.t) },
    xp: { diff: A.xpTot - E.xpTot, rel: rel(A.xpTot - E.xpTot, E.xpTot) },
  };
  for (const k of FOLLOW_FRAGS) out[k] = { diff: A.gross[k] - E.gross[k], rel: rel(A.gross[k] - E.gross[k], E.gross[k] - f.base.holdings[k]) };
  return out;
}

/**
 * Did this check-in earn much more than the banked seconds it used should give? (The game runs in
 * real time too.) Compares the gain since the last check-in with the plan's rate over that stretch.
 * Returns null, or { key, actual, expected } for the worst one.
 */
export function realTimeGains(f, prevE, prevA, newE, newA) {
  if (f.real) return null;   // playing in real time is the plan
  const used = newA.t - prevA.t;
  const dt = newE.t - prevE.t;
  const level = shown(f, newA).level;
  const checks = [
    { key: 'xp', exp: newE.xpTot - prevE.xpTot, act: newA.xpTot - prevA.xpTot, slack: 0.05 * expToNext(level) },
    ...['com', 'rare'].map((k) => ({ key: k, exp: newE.gross[k] - prevE.gross[k], act: newA.gross[k] - prevA.gross[k], slack: 1 })),
  ];
  let worst = null;
  for (const c of checks) {
    const expected = dt > 0 ? Math.max(0, c.exp) / dt * Math.max(0, used) : 0;
    const over = c.act - expected;
    if (over > Math.max(0.5 * expected, c.slack) && (!worst || over / Math.max(expected, c.slack) > worst.score)) {
      worst = { key: c.key, actual: c.act, expected, score: over / Math.max(expected, c.slack) };
    }
  }
  return worst;
}

/** Same next step? (Used to tell whether a re-plan from your actual numbers changed anything.) */
export function sameStep(a, b) {
  if (!a || !b) return !a && !b;
  if (a.type !== b.type) return false;
  if (a.type === 'buy') return a.id === b.id && a.to === b.to;
  if (a.type === 'level') return a.level === b.level;
  if (a.type === 'switch') return a.buildId === b.buildId;
  if (a.type === 'craft') return a.idol === b.idol && a.n0 === b.n0;
  return a.stat === b.stat;
}
