// What a build earns: rates per banked second/hour, floors, and time to the next level.
import { rate, reach, mean, COL } from './stats.js';
import { buildState } from './account.js';
import { expToNext, FRAG_KEYS } from './gamedata.js';

export const RATE_SEEDS = 20000;

/**
 * Baseline numbers for one build on the shared seeds 1..n.
 * Rates are per banked second (EXP) or per banked hour (fragments).
 */
export async function buildRates(pool, account, build, n = RATE_SEEDS) {
  const state = buildState(account, build);
  const rows = await pool.rows(pool.prepare(state), n);
  const target = (account.current_max_floor | 0) + 1;
  const xp = rate(rows, COL.xp, n);
  const frag = (i) => {
    const r = rate(rows, COL.frag(i), n);
    return { value: r.value * 3600, half95: r.half95 * 3600 };
  };
  const need = Math.max(0, expToNext(account.arch_level) - (account.current_exp || 0));
  return {
    n,
    xp,
    ...Object.fromEntries(FRAG_KEYS.map((k, i) => [k, frag(i + 1)])),
    runSeconds: mean(rows, COL.time, n),
    avgFloor: mean(rows, COL.floor, n),
    reach: { floor: target, ...reach(rows, target, n) },
    nextLevel: {
      need,
      // Banked seconds to next level at this rate; range from the rate's range.
      seconds: need / xp.value,
      low: need / (xp.value + xp.half95),
      high: xp.value - xp.half95 > 0 ? need / (xp.value - xp.half95) : Infinity,
    },
  };
}
