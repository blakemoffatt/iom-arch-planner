// Crafting on the way to an idol goal: once a path starts saving for its idols, each craft happens
// as soon as it's affordable ("craft as you go"). Crafting doesn't change any rate, so the steps
// can be added to a finished plan.
import { craftCost, craftsFor, craftedFrom, typeCost, typeTotal, shownIdols, idolCount, idolState, idolGoals } from './idols.js';
import { expBetween } from './log.js';
import { expToNext } from './gamedata.js';

/** Crafts closer together than this share of the path are one step: a check-in for each would be a chore. */
export const CRAFT_GAP = 0.1;

/** The goals crafting can still get closer to. */
export const openGoals = (a) => idolGoals(a).filter((g) => g.avg > 0);

/** Idols of a type that you want more of: [{ i, have, want }]. */
export const wantedIdols = (a, type) => shownIdols(a, type)
  .map((i) => ({ i, have: idolCount(a, i), want: Math.min(i.cap, (a.idol_goals || {})[i.id] | 0) })).filter((x) => x.want > x.have);

/** What the k-th craft from now can give: { names, of } (wanted idols in a pool of `of`) or { unlocks }. */
function oddsAt(a, type, k) {
  const total = typeTotal(a, type) + k;
  const pool = shownIdols(a, type).filter((i) => { const n = idolCount(a, i); return n < i.cap && (n > 0 || idolState(a, i, total, 0).open); });
  const want = wantedIdols(a, type).map((x) => x.i);
  const open = want.filter((i) => pool.includes(i));
  return open.length ? { names: open.map((i) => i.name), of: pool.length } : { unlocks: want.map((i) => i.name) };
}

/**
 * Adds craft steps to a plan: { t, type: 'craft', idol, n, n0 (crafted before), cost, odds, after }.
 * from: seconds when the path stops spending those fragments on anything else. Crafts stop at what
 * the goal takes on average. Holdings after each step (and at the end) are what's left once
 * crafted. gap: seconds within which crafts are done together.
 */
export function addCrafts(account, plan, { from = 0, gap = CRAFT_GAP * plan.end.t } = {}) {
  const goals = openGoals(account);
  if (!goals.length) return plan;
  const steps = plan.steps;
  const start = { t: 0, level: account.arch_level, exp: account.current_exp || 0, holdings: account.holdings };
  // Stretches between steps. Rates are steady inside one, so numbers in between are on a line.
  const marks = [start, ...steps.map((s) => ({ t: s.t, ...s.after })), { ...plan.end }];
  const segs = marks.slice(1).map((to, i) => {
    const s = steps[i], paid = s && s.cost ? { [s.cost.currency]: s.cost.amount } : {};
    const before = (k) => (to.holdings[k] || 0) + (paid[k] || 0);
    return { a: marks[i], to, before };
  });
  const lerp = (seg, x) => {
    const { a, to, before } = seg;
    let level = a.level, exp = a.exp + expBetween(a.level, a.exp, to.level, to.exp) * x;
    while (level < to.level && exp >= expToNext(level) && x < 1) { exp -= expToNext(level); level++; }
    const holdings = {};
    for (const k of new Set([...Object.keys(a.holdings), ...Object.keys(to.holdings)])) holdings[k] = (a.holdings[k] || 0) + (before(k) - (a.holdings[k] || 0)) * x;
    return { level, exp, holdings };
  };
  /** When you'd first hold `amount` in all of a fragment (crafts not taken off), from `from` on. */
  const when = (k, amount) => {
    for (const [i, seg] of segs.entries()) {
      if (seg.to.t < from && i < segs.length - 1) continue;
      const h0 = seg.a.holdings[k] || 0, h1 = seg.before(k), span = seg.to.t - seg.a.t;
      const x0 = span > 0 ? Math.min(1, Math.max(0, (from - seg.a.t) / span)) : 0;
      const x = h0 + (h1 - h0) * x0 >= amount - 1e-6 ? x0 : h1 > h0 ? (amount - h0) / (h1 - h0) : Infinity;
      if (x <= 1 + 1e-6) return { seg, i, x: Math.min(1, x), t: seg.a.t + span * Math.min(1, x) };
    }
    return null;
  };
  const crafts = [];
  for (const g of goals) {
    const n0 = craftedFrom(typeCost(account, g.type));
    const all = craftsFor(g.avg + 1e-6, n0).crafts;
    let used = 0, group = null;
    for (let k = 0; k < all; k++) {
      const cost = craftCost(n0 + k), at = when(g.type, used + cost);
      if (!at) break;
      used += cost;
      if (!group || at.t - group.first > gap) {
        group = { first: at.t, n0: n0 + k, n: 0, amount: 0, k };
        crafts.push(group);
      }
      Object.assign(group, { at, t: at.t, type: g.type, n: group.n + 1, amount: group.amount + cost });
      group.odds = oddsAt(account, g.type, k);
    }
  }
  // Put them in order (a craft goes before a step at the same moment, unless it's after it).
  const items = [...steps.map((s, i) => ({ t: s.t, i, s })), ...crafts.map((c) => ({ t: c.t, i: c.at.i - 0.5, c }))].sort((x, y) => x.t - y.t || x.i - y.i);
  const gone = {};
  const less = (h) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k, gone[k] ? Math.max(0, v - gone[k]) : v]));
  const out = items.map(({ s, c }) => {
    if (s) return { ...s, after: s.after ? { ...s.after, holdings: less(s.after.holdings) } : s.after };
    gone[c.type] = (gone[c.type] || 0) + c.amount;
    const p = lerp(c.at.seg, c.at.x);
    return { t: c.t, type: 'craft', idol: c.type, n: c.n, n0: c.n0, cost: { currency: c.type, amount: c.amount }, odds: c.odds,
      after: { level: p.level, exp: p.exp, holdings: less(p.holdings) } };
  });
  return { ...plan, steps: out, end: { ...plan.end, holdings: less(plan.end.holdings) } };
}

/** What crafting `n` more of a type costs, from the account's next craft cost. */
export function craftSpend(account, type, n) {
  const n0 = craftedFrom(typeCost(account, type));
  let sum = 0;
  for (let k = 0; k < n; k++) sum += craftCost(n0 + k);
  return sum;
}

/**
 * Do two plans go on the same way? The next step other than crafting has to match, and so does how
 * many of each idol type are crafted before the next craft (when the crafts come moves around a
 * little with every check-in, and doesn't matter).
 */
export function sameNext(now, was, sameStep) {
  const next = (xs) => xs.find((s) => s.type !== 'craft') || null;
  if (!sameStep(next(now), next(was))) return false;
  const firsts = (xs) => { const m = {}; for (const s of xs) if (s.type === 'craft' && !(s.idol in m)) m[s.idol] = s.n0; return m; };
  const a = firsts(now), b = firsts(was);
  if (!Object.keys(b).length && Object.keys(a).length) return false;
  return Object.keys(a).every((k) => !(k in b) || a[k] === b[k]);
}
