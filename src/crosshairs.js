// Crosshairs you've counted: how often they appear, how many you hit, and what tapping them earns.
//
// Each count is { id, date, source: 'runs' | 'checkin', build, seconds, tapped, missed (null: not
// counted), whole }. whole: you were watching all that time, so it says something about your rate.
// (Tapping now and then over a long bank doesn't: most crosshairs came and went unseen.)
//
// The engine has a crosshair every CROSSHAIR_SECONDS, always. What matters for gains is how many get
// tapped per second, so your rate is kept as a share of the engine's crosshairs (`share`).
import { engineState, buildState, CROSSHAIR_SECONDS } from './account.js';
import { ratesOf } from './planner.js';

const Z95 = 1.96;
// Counts swing more than pure chance: three counted runs gave 16, 9 and 23, about 3 times the spread.
const SPREAD = 3;
const sum = (xs, get) => xs.reduce((s, x) => s + get(x), 0);
export const shareOf = (tapped, seconds) => (seconds > 0 ? tapped * CROSSHAIR_SECONDS / seconds : 0);

/**
 * All counts together: { n, tapped, seconds, share (kept to 5%..100%, null without counts), half (± share of
 * it, 95%), spawn: null or { every, low, high (seconds between crosshairs), hit, hitHalf, seen } }.
 * Every count adds up, so the ranges narrow as you add more.
 */
export function crosshairRate(counts) {
  const all = (counts || []).filter((c) => c.whole && c.seconds > 0);
  const tapped = sum(all, (c) => c.tapped), seconds = sum(all, (c) => c.seconds);
  // Where they appear needs the misses too.
  const both = all.filter((c) => c.missed != null);
  const hits = sum(both, (c) => c.tapped), seen = hits + sum(both, (c) => c.missed), watched = sum(both, (c) => c.seconds);
  const r = Z95 * Math.sqrt(SPREAD / seen), p = hits / seen;
  return {
    n: all.length, tapped, seconds,
    share: tapped > 0 ? Math.min(1, Math.max(0.05, shareOf(tapped, seconds))) : null, raw: shareOf(tapped, seconds),
    half: tapped > 0 ? Z95 * Math.sqrt(SPREAD / tapped) : null,
    spawn: seen > 0 ? { every: watched / seen, low: watched / seen / (1 + r), high: r < 1 ? watched / seen / (1 - r) : Infinity,
      hit: p, hitHalf: Z95 * Math.sqrt(p * (1 - p) / seen), seen } : null,
  };
}

/** Puts your counted rate to use (or the default, if you'd rather or there are no counts). Changes `d`. */
export function useCounts(d) {
  const { share } = crosshairRate(d.crosshairs);
  if (share == null || d.settings.tapMine === false) delete d.account.tap_share;
  else d.account.tap_share = Math.round(share * 1000) / 1000;
}

/** Auto-tap levels (external 17, 5% each) that stand in for tapping `share` of crosshairs; not rounded. */
const tapLevel = (account, share) => {
  const l = Math.min(20, Math.max(0, account.external_levels[17] | 0));
  return l + 20 * Math.min(1, share) * (1 - l / 20);
};
/** An engine state as if `share` of its crosshairs had been tapped (0 is fine), to the nearest level. */
export const withTaps = (state, account, share) => ({ ...state, external_levels: { ...state.external_levels, 17: Math.round(tapLevel(account, share)) } });

/**
 * What tapping `share` of crosshairs earns against what the plan assumes for the build:
 * { xp, com, rare, … } as a multiple (1.08 = 8% more). Between auto-tap levels it's on the line
 * between them, so a few taps over a long stretch count for a little.
 */
export async function tapBoost(pool, account, build, share, n) {
  const lv = tapLevel(account, share), lo = Math.floor(lv), x = lv - lo, plain = engineState(account, build.stats);
  const at = (l) => ratesOf(pool, { ...plain, external_levels: { ...plain.external_levels, 17: l } }, n, 1);
  const [was, a, b] = await Promise.all([ratesOf(pool, buildState(account, build), n, 1), at(lo), at(Math.min(20, lo + 1))]);
  const times = (get) => (get(was) > 0 ? (get(a) + (get(b) - get(a)) * x) / get(was) : 1);
  return { xp: times((r) => r.xp), ...Object.fromEntries(Object.keys(was.frag).map((k) => [k, times((r) => r.frag[k])])) };
}
