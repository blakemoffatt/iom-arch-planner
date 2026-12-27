// Results log: what happened in game over a bank, next to what the engine predicts for it.
//
// An entry keeps the engine state at the start (and at the end, if upgrades were bought or stats
// changed), the banked seconds used, and what was earned. The prediction is rate × seconds for the
// start state; with a different end state it's a range between the two, shown as its midpoint.
import { expToNext, FRAG_KEYS } from './gamedata.js';
import { buildState, taps, newId } from './account.js';
import { costRange } from './roi.js';
import { rate, COL } from './stats.js';

export const LOG_KEYS = ['xp', ...FRAG_KEYS];
const COLS = { xp: COL.xp, ...Object.fromEntries(FRAG_KEYS.map((k, i) => [k, COL.frag(i + 1)])) };

/** EXP earned going from (level l0, exp e0) to (level l1, exp e1). */
export function expBetween(l0, e0, l1, e1) {
  let total = -e0;
  for (let l = l0; l < l1; l++) total += expToNext(l);
  return total + e1;
}

/** What a tracked bank starts from: a snapshot of the account and the build being run. */
export function startSnapshot(account, build) {
  return {
    date: new Date().toISOString(),
    buildId: build.id, build: build.name,
    banked: account.banked_seconds,
    level: account.arch_level, exp: account.current_exp || 0,
    holdings: Object.fromEntries(FRAG_KEYS.map((k) => [k, account.holdings[k] || 0])),
    upgrade_levels: { ...account.upgrade_levels },
    stats: { ...build.stats }, tap: taps(build),
    state: buildState(account, build),
  };
}

/** Upgrades bought since the snapshot (from the account's levels now), with their costs. */
export function purchasesSince(snap, account) {
  const out = [];
  for (const [id, to] of Object.entries(account.upgrade_levels)) {
    const from = snap.upgrade_levels[id] | 0;
    if ((to | 0) > from) {
      const cost = costRange(+id, from, to | 0, account);
      out.push({ id: +id, from, to: to | 0, cost });
    }
  }
  return out;
}

/**
 * Finishes a tracked bank. end: { banked (seconds left), level, exp, holdings { com, rare, … } }.
 * Fragments earned = end holdings − start holdings + what the purchases cost (a fragment left
 * unchanged, with nothing spent on it, isn't counted). end.crafted: fragments spent on idols, { rare: N, … }.
 */
export function finishEntry(snap, account, build, end, note = '') {
  const purchases = purchasesSince(snap, account);
  // (A bank tracked since before 2026-12-27.4 only started with Common, Rare and Epic.)
  const frags = FRAG_KEYS.filter((k) => snap.holdings[k] != null);
  const spent = Object.fromEntries(frags.map((k) => [k, 0]));
  for (const p of purchases) if (p.cost && p.cost.currency in spent) spent[p.cost.currency] += p.cost.amount;
  for (const k in spent) spent[k] += (end.crafted && end.crafted[k]) || 0;
  const earned = { xp: expBetween(snap.level, snap.exp, end.level, end.exp) };
  for (const k of frags) {
    // Unchanged and nothing spent: most likely not updated, so not counted.
    const untouched = end.holdings[k] === snap.holdings[k] && !spent[k];
    earned[k] = end.holdings[k] == null || untouched ? null : end.holdings[k] - snap.holdings[k] + spent[k];
  }
  const endState = buildState(account, build);
  const changed = JSON.stringify(endState) !== JSON.stringify(snap.state);
  return {
    id: newId(), date: snap.date.slice(0, 10), build: snap.build, kind: end.level > snap.level ? 'level' : 'bank',
    seconds: Math.max(0, snap.banked - end.banked),
    start: { level: snap.level, exp: snap.exp }, end: { level: end.level, exp: end.exp },
    earned, purchases, spent, state: snap.state, end_state: changed ? endState : null, note,
  };
}

/** A result typed in after the fact, predicted with the account and build as they are now. */
export function quickEntry(account, build, { seconds, startLevel, startExp, endLevel, endExp, note = '', ...frags }) {
  return {
    id: newId(), date: new Date().toISOString().slice(0, 10), build: build.name,
    kind: endLevel > startLevel ? 'level' : 'bank', seconds,
    start: { level: startLevel, exp: startExp }, end: { level: endLevel, exp: endExp },
    earned: { xp: expBetween(startLevel, startExp, endLevel, endExp), ...Object.fromEntries(FRAG_KEYS.map((k) => [k, frags[k] ?? null])) },
    purchases: [], state: buildState(account, build), end_state: null, note,
  };
}

/** Per-second rates for one engine state over seeds 1..n. */
async function ratesFor(pool, state, n) {
  const rows = await pool.rows(pool.prepare(state), n);
  return Object.fromEntries(LOG_KEYS.map((k) => [k, rate(rows, COLS[k], n)]));
}

/**
 * Prediction for an entry: { [key]: { value, low, high, half95, ratio } }, plus `secondsForExp`
 * (banked seconds the engine says the actual EXP would take).
 */
export async function predict(pool, entry, n) {
  const a = await ratesFor(pool, entry.state, n);
  const b = entry.end_state ? await ratesFor(pool, entry.end_state, n) : a;
  const out = {};
  for (const k of LOG_KEYS) {
    const lo = Math.min(a[k].value, b[k].value) * entry.seconds;
    const hi = Math.max(a[k].value, b[k].value) * entry.seconds;
    const value = (lo + hi) / 2;
    const half95 = Math.max(a[k].half95, b[k].half95) * entry.seconds;
    const actual = entry.earned[k];
    out[k] = { value, low: lo, high: hi, half95, actual, ratio: actual == null || !(value > 0) ? null : actual / value };
  }
  const xpRate = (a.xp.value + b.xp.value) / 2;
  out.secondsForExp = xpRate > 0 ? entry.earned.xp / xpRate : null;
  return out;
}

/** Actual ÷ predicted across entries, per key: { [key]: { ratio, n } } (seconds-weighted). */
export function summarize(entries, predictions) {
  const out = {};
  for (const k of LOG_KEYS) {
    let act = 0, pred = 0, n = 0;
    for (const e of entries) {
      const p = predictions.get(e.id);
      if (!p || p[k].ratio == null) continue;
      act += p[k].actual; pred += p[k].value; n += 1;
    }
    out[k] = n ? { ratio: act / pred, n } : null;
  }
  return out;
}
