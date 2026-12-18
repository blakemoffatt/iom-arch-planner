// Which build to run: the run planner for every saved build, same seeds, same bank and holdings.
import { plan } from './planner.js';
import { GOALS } from './gamedata.js';

/** Targets a comparison can measure time to. */
export function targetFor(goal, account, amount) {
  if (goal === 'exp') return { level: account.arch_level + 1 };
  if (['com', 'rare', 'epic'].includes(goal)) return { frag: goal, amount: Math.max(0.01, +amount || 0) };
  return null;   // floor push: compared on the chance per run at the end of the bank
}

/**
 * Plans each build for `goal` over the bank, carrying on past it to the target.
 * Returns rows { build, plan, eta, atBank } in the builds' order, plus `best` (build id per column).
 */
export async function compareBuilds(pool, account, builds, goal, {
  bank, amount, purchases = true, rateSeeds, maxSeeds, horizon, onProgress = null,
} = {}) {
  const stop = targetFor(goal, account, amount);
  const rows = [];
  for (const [i, b] of builds.entries()) {
    const p = await plan(pool, account, b, goal, {
      bank, purchases, rateSeeds, maxSeeds, stop,
      horizon: horizon ?? Math.max(bank * 4, 200000),
      onProgress: onProgress && ((msg) => onProgress(`${b.name} (${i + 1} of ${builds.length}): ${msg}`, i / builds.length)),
    });
    rows.push({ build: b, plan: p, eta: p.reachedAt, atBank: p.atBank });
  }
  const pick = (score, higher = true) => {
    let best = null;
    for (const r of rows) {
      const v = score(r);
      if (v == null || !Number.isFinite(v)) continue;
      if (!best || (higher ? v > best.v : v < best.v)) best = { v, id: r.build.id };
    }
    return best && best.id;
  };
  const best = {
    eta: stop ? pick((r) => r.eta, false) : null,
    xp: pick((r) => r.atBank.earned.xp),
    com: pick((r) => r.atBank.earned.com),
    rare: pick((r) => r.atBank.earned.rare),
    epic: pick((r) => r.atBank.earned.epic),
    reach: pick((r) => r.atBank.rates.reach),
  };
  return { goal, label: GOALS[goal].label, stop, bank, purchases, rows, best };
}
