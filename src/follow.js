// Following a plan: what the plan expects you to have at each step, how your actual numbers
// compare, and whether a check-in looks like the game also ran in real time.
//
// Positions along a plan are kept as continuous totals so they can be compared and interpolated:
//   t      seconds used since you started following: banked seconds, or with no bank (`real`)
//          seconds of real-time play
//   xpTot  Exp earned since then (across level-ups)
//   gross  fragments held + fragments the plan has spent since then
// What you hold is gross − spent, where spent counts the plan's purchases done so far.
import { expToNext, FRAG_KEYS } from './gamedata.js';
import { expBetween } from './log.js';

const pick = (h, keys = FRAG_KEYS) => Object.fromEntries(keys.map((k) => [k, (h && h[k]) || 0]));
/** The fragments a followed plan keeps track of. (Ones started before 2026-12-27.4: Common, Rare and Epic.) */
export const fragsOf = (f) => FRAG_KEYS.filter((k) => k in f.base.holdings);

// ---- What the game shows ----------------------------------------------------------------------
// From 100 fragments it drops the decimals, and from 100,000 banked seconds it shows "100k". So
// that's as closely as a number you type can be compared with the plan's.
const fragUnit = (x) => (x >= 100 ? 1 : 0.01), bankUnit = (x) => (x >= 100000 ? 1000 : 1);
const near = (x, unit) => (unit < 1 ? Math.round(x / unit) / Math.round(1 / unit) : Math.round(x / unit) * unit);
/** Fragments held, and banked seconds, rounded the way the game shows them. */
export const gameFrag = (x) => near(x, fragUnit(x));
export const gameBank = (x) => near(x, bankUnit(x));
/** What you typed, or the number expected if the game wouldn't show a difference between them. */
export const settleFrag = (typed, expected) => (Math.abs(typed - expected) < fragUnit(Math.max(typed, expected)) ? expected : typed);
export const settleBank = (typed, expected) => (Math.abs(typed - expected) < bankUnit(Math.max(typed, expected)) ? expected : typed);

/** Changes in any of these (or in the build's stats) mean you've left the plan. */
export function snapKey(account, build) {
  return JSON.stringify({
    b: account.banked_seconds || 0, e: account.current_exp || 0, l: account.arch_level,
    h: account.holdings, u: account.upgrade_levels, s: build ? build.stats : null,
    // Only once set, so plans followed before tapping existed still match.
    ...(build && build.tap !== undefined ? { t: build.tap } : {}),
    ...(account.tap_share != null ? { ts: account.tap_share } : {}),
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
  // (used can be below 0: the bank grew past where it started.)
  const left = rest.map((x, k) => ({ buildId: x.buildId, avoid: x.avoid || [], focus: x.focus || [], seconds: Math.max(0, x.to - (k ? Math.max(used, x.from) : used)) }));
  // Keep the build you're on first even when its time is up: the switch is still to be made.
  return left.filter((x, k) => x.seconds > 0 || (k === 0 && left[1] && left[1].buildId !== x.buildId));
}

/**
 * Expected positions: index 0 is the start, i + 1 is right after step i, and the last is the end.
 * After a check-in, the one you're at (`anchor`) is your actual numbers.
 */
export function points(f) {
  const keys = fragsOf(f);
  const out = [{ t: 0, xpTot: 0, gross: { ...f.base.holdings }, spent: pick({}, keys) }];
  const spent = pick({}, keys);
  const at = (t, level, exp, holdings) => ({
    t, xpTot: expBetween(f.base.level, f.base.exp, level, exp),
    gross: Object.fromEntries(keys.map((k) => [k, (holdings[k] || 0) + spent[k]])), spent: { ...spent },
  });
  for (const s of f.steps) {
    if ((s.type === 'buy' || s.type === 'craft') && s.cost && s.cost.currency in spent) spent[s.cost.currency] += s.cost.amount;
    const a = s.after || { level: f.base.level, exp: f.base.exp, holdings: f.base.holdings };
    out.push(at(s.t, a.level, a.exp, a.holdings));
  }
  out.push(at(f.end.t, f.end.level, f.end.exp, f.end.holdings));
  const n = f.anchor;
  if (n && out[n.done]) {
    const gross = Object.fromEntries(keys.map((k) => [k, (n.holdings[k] || 0) + out[n.done].spent[k]]));
    out[n.done] = { ...out[n.done], t: n.t, xpTot: expBetween(f.base.level, f.base.exp, n.level, n.exp), gross };
  }
  return out;
}

/**
 * The followed plan carried on from your actual numbers at a check-in. now: { t (seconds used),
 * level, exp, holdings }; done: steps done. The steps left keep their order and the plan's rates,
 * and move to when you'd really get to them.
 */
export function rebase(f, done, now) {
  const P = points(f), keys = fragsOf(f);
  const segs = f.steps.concat([null]).map((s, i) => {
    const a = P[i], b = P[i + 1], dt = b.t - a.t;
    return dt > 1e-6 ? { xp: (b.xpTot - a.xpTot) / dt, frag: Object.fromEntries(keys.map((k) => [k, (b.gross[k] - a.gross[k]) / dt])) } : null;
  });
  // A step at the same moment as the one before it has no rate of its own: use the nearest one.
  const none = { xp: 0, frag: pick({}, keys) };
  const rateOf = (i) => segs.slice(i).find(Boolean) || segs.slice(0, i).reverse().find(Boolean) || none;
  const holdings = pick(now.holdings, keys);
  const anchor = { done, t: now.t, level: now.level, exp: now.exp, holdings };
  const spent = { ...P[done].spent };
  let t = now.t, xpTot = expBetween(f.base.level, f.base.exp, now.level, now.exp);
  const gross = Object.fromEntries(keys.map((k) => [k, holdings[k] + spent[k]]));
  const go = (r, dt) => { t += dt; xpTot += r.xp * dt; for (const k of keys) gross[k] += r.frag[k] * dt; };
  const here = () => { const v = shown(f, { bank: 0, xpTot, gross, spent }); return { level: v.level, exp: v.exp, holdings: v.holdings }; };
  const steps = f.steps.map((s, i) => {
    if (i < done) return s;
    const r = rateOf(i), plannedGap = Math.max(0, P[i + 1].t - P[i].t);
    const wait = (need, rate) => (need <= 1e-9 ? 0 : rate > 0 ? need / rate : plannedGap);
    let dt = plannedGap;
    if ((s.type === 'buy' || s.type === 'craft') && s.cost && s.cost.currency in spent) {
      const k = s.cost.currency;
      dt = wait(spent[k] + s.cost.amount - gross[k], r.frag[k]);
      go(r, dt);
      spent[k] += s.cost.amount;
    } else if (s.type === 'level') {
      const need = expBetween(f.base.level, f.base.exp, s.level, 0);
      dt = wait(need - xpTot, r.xp);
      go(r, dt);
      xpTot = Math.max(xpTot, need + 1e-6);
    } else {
      // A build switch is planned for a set time.
      if (s.type === 'switch') dt = Math.max(0, P[i + 1].t - t);
      go(r, dt);
    }
    return { ...s, t, after: here() };
  });
  // To an idol goal or a level-up, it ends when that's reached; otherwise when the bank does.
  const n = f.steps.length, tail = P[n + 1].t - P[n].t;
  const endT = f.toGoal || (n && f.steps[n - 1].type === 'level' && tail < 2) ? t + (done > n ? 0 : tail) : Math.max(f.end.t, t);
  go(rateOf(n), endT - t);
  const out = { ...f, anchor, steps, horizon: Math.round(endT), end: { t: endT, ...here() } };
  // Nothing past the end of the bank.
  if (f.real || endT <= f.base.bank + 1.5) return out;
  const keep = Math.max(done, steps.filter((s) => s.t <= f.base.bank).length);
  if (done > keep || keep >= n) return out;
  const E = shown(out, expectedAt(out, keep, f.base.bank));
  return { ...out, toGoal: false, horizon: Math.round(f.base.bank), steps: steps.slice(0, keep), end: { t: f.base.bank, level: E.level, exp: E.exp, holdings: E.holdings } };
}

/** Every step is done and no time is left in the plan, so there's nothing more to check in for.
 *  (A plan to a level-up can end a second or two after it.) */
export function planOver(f, account) {
  return f.next >= f.steps.length && (f.horizon - (f.used || 0) < 3 || (!f.real && !(account.banked_seconds >= 1)));
}

/** How many of the next steps are upgrades you can buy right now with what you hold, one after another. */
export function buysNow(f, account) {
  const left = { ...account.holdings };
  let n = 0;
  for (const s of f.steps.slice(f.next)) {
    if (s.type !== 'buy' || !s.cost || s.t - (f.used || 0) >= 0.5) break;
    const c = s.cost.currency;
    if ((left[c] || 0) < s.cost.amount - 0.005) break;   // amounts are kept to 2 places
    left[c] -= s.cost.amount;
    n++;
  }
  return n;
}

/**
 * Buys the next step on the spot (changes `account` and returns the follow): nothing is earned and no
 * time passes, so only its cost and level change. The Log picks the purchase up at the next check-in.
 */
export function buyStep(f, account) {
  const s = f.steps[f.next], c = s.cost.currency, left = Math.max(0, (account.holdings[c] || 0) - s.cost.amount);
  account.holdings = { ...account.holdings, [c]: c === 'gems' ? Math.floor(left) : Math.round(left * 100) / 100 };
  account.upgrade_levels = { ...account.upgrade_levels, [s.id]: Math.max(account.upgrade_levels[s.id] | 0, s.to) };
  const done = f.next + 1;
  return { ...rebase(f, done, { t: f.used || 0, level: account.arch_level, exp: account.current_exp || 0, holdings: account.holdings }), next: done, alert: null };
}

/**
 * A plan made from the account as it is now (`next`, from newFollow), joined onto the steps already
 * done in `f`, so its place, its start and what was done so far carry on.
 */
export function splice(f, next) {
  const used = f.used || 0, later = (x) => ({ ...x, t: x.t + used });
  return {
    ...f, ...next, base: f.base, started: f.started, checked: f.checked, real: f.real, used, last: f.last, next: f.next,
    steps: [...f.steps.slice(0, f.next), ...next.steps.map(later)], end: later(next.end), horizon: Math.round(next.horizon + used),
    phases: (next.phases || []).map((x) => ({ ...x, from: x.from + used, to: x.to + used })), phasesFrom: f.next, switchTo: null,
    anchor: { done: f.next, t: used, level: next.base.level, exp: next.base.exp, holdings: { ...next.base.holdings } }, alert: null,
  };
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
  // The next point that's later: steps at the same moment say nothing about what you earn.
  const nxt = P.slice(done + 1).find((p) => p.t > prev.t + 1e-6) || P[Math.min(done + 1, P.length - 1)];
  const span = nxt.t - prev.t;
  const x = span > 0 ? Math.max(0, (used - prev.t) / span) : 0;
  const lerp = (p, q) => p + (q - p) * x;
  return {
    t: used, bank: bankAt(used), xpTot: lerp(prev.xpTot, nxt.xpTot),
    gross: Object.fromEntries(fragsOf(f).map((k) => [k, lerp(prev.gross[k], nxt.gross[k])])), spent: { ...prev.spent },
  };
}

/** Your actual numbers as a position, with the plan's purchases so far (`spent`) counted.
 * v: { bank, level, exp, holdings }, plus `played` (seconds since the start) when there's no bank. */
export function actualPoint(f, v, spent) {
  return {
    t: f.real ? v.played : f.base.bank - v.bank, bank: f.real ? 0 : v.bank, xpTot: expBetween(f.base.level, f.base.exp, v.level, v.exp),
    gross: Object.fromEntries(fragsOf(f).map((k) => [k, (v.holdings[k] || 0) + spent[k]])), spent: { ...spent },
  };
}

/** An expected position with what was earned since `from` multiplied by `boost` ({ xp, com, … }), e.g. for tapping crosshairs. */
export function boosted(from, p, boost) {
  const up = (a, b, m = 1) => a + (b - a) * m;
  return { ...p, xpTot: up(from.xpTot, p.xpTot, boost.xp), gross: Object.fromEntries(Object.keys(p.gross).map((k) => [k, up(from.gross[k] || 0, p.gross[k], boost[k])])) };
}

/** A position as level, Exp and fragments held. */
export function shown(f, p) {
  let level = f.base.level, exp = f.base.exp + p.xpTot;
  while (exp >= expToNext(level)) { exp -= expToNext(level); level++; }
  return { bank: p.bank, level, exp, holdings: Object.fromEntries(fragsOf(f).map((k) => [k, (p.gross[k] || 0) - (p.spent[k] || 0)])) };
}

/**
 * Actual minus expected, as an amount and a share of what the plan expected so far:
 * bank (more left = better), Exp and each fragment (more = better). from: the position the plan was
 * last carried on from (the start, or the check-in before this one).
 */
export function diffs(f, E, A, from = { t: 0, xpTot: 0, gross: f.base.holdings }) {
  const rel = (d, of) => (of > 0 ? d / of : null);
  const out = {
    // Time: getting there with less used is better (more bank left, or sooner in real time).
    bank: { diff: E.t - A.t, rel: rel(E.t - A.t, E.t - from.t) },
    xp: { diff: A.xpTot - E.xpTot, rel: rel(A.xpTot - E.xpTot, E.xpTot - from.xpTot) },
  };
  for (const k of fragsOf(f)) out[k] = { diff: A.gross[k] - E.gross[k], rel: rel(A.gross[k] - E.gross[k], E.gross[k] - from.gross[k]) };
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
  // Banked time the game shows as "120k" could be up to 1,000 sec off, and 100+ fragments up to 1.
  const loose = Math.max(newA.bank, prevA.bank ?? f.base.bank - prevA.t) >= 100000 ? 1000 : 0;
  const slack = (k) => 1 + (Math.max(newA.gross[k] - newA.spent[k], prevA.gross[k] - prevA.spent[k]) >= 100 ? 1 : 0);
  const checks = [
    { key: 'xp', exp: newE.xpTot - prevE.xpTot, act: newA.xpTot - prevA.xpTot, slack: 0.05 * expToNext(level) },
    ...['com', 'rare'].map((k) => ({ key: k, exp: newE.gross[k] - prevE.gross[k], act: newA.gross[k] - prevA.gross[k], slack: slack(k) })),
  ];
  let worst = null;
  for (const c of checks) {
    const expected = dt > 0 ? Math.max(0, c.exp) / dt * (Math.max(0, used) + loose) : 0;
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
