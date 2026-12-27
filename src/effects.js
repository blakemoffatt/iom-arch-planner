// What changes between two engine states on every measure at once (EXP, each fragment, floor
// push), on shared seeds. Used for an optimizer result's side effects and for valuing where a
// stretch of banked time leaves you.
import { rateDiff, reachDiff, COL } from './stats.js';
import { FRAG_KEYS } from './gamedata.js';

export const EFFECT_KEYS = ['xp', ...FRAG_KEYS];
const COLS = { xp: COL.xp, ...Object.fromEntries(FRAG_KEYS.map((k, i) => [k, COL.frag(i + 1)])) };

/**
 * effects(pool, baseState, candState, n, floor) →
 *   { xp|com|rare|epic|leg|myth|div: { base, cand, rel, relHalf95 }, reach: { base, cand, diff, half95 }, n }
 * rel: relative change (0.02 = +2%), null when the base rate is 0.
 */
export async function effects(pool, baseState, candState, n, floor) {
  const [b, c] = await Promise.all([pool.rows(pool.prepare(baseState), n), pool.rows(pool.prepare(candState), n)]);
  const out = { n };
  for (const k of EFFECT_KEYS) {
    const d = rateDiff(b, c, COLS[k], n);
    out[k] = { base: d.base, cand: d.cand, rel: d.base > 0 ? d.diff / d.base : null, relHalf95: d.base > 0 ? d.half95 / d.base : null };
  }
  const r = reachDiff(b, c, floor, n);
  out.reach = { base: r.base, cand: r.cand, diff: r.diff, half95: r.half95 };
  return out;
}
