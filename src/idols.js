// Idols: crafted with fragments, one fragment type each. Data from the IOM wiki (Archaeology page,
// v2.2.23) and play-checked rules (see IDOLS-research.md in the relay folder):
// - Next craft cost of a type: (1.1 − n/3250)^n, capped at 999, n = idols CRAFTED of that type
//   (Idol Tokens don't count). Other types' crafts don't affect it.
// - A craft (or token) is a random pick from that type's pool: idols unlocked and not maxed.
// - Unlocked: owned idols of that type (crafted or token) ≥ the idol's count, Obelisk level ≥ its
//   level, plus Arch level and Ascension for the later idols. The wiki's "Requirement" column is
//   only needed for the bonus, not to craft, so it's left out.
// Caps with a range (Dino quest) use the low end.
import { CURRENCY_LABELS } from './gamedata.js';

export const IDOL_TYPES = ['com', 'rare', 'epic', 'leg', 'myth', 'div'];
export const IDOL_COST_CAP = 999;

// [id, name, type, cap, idols of the type to unlock, obelisk level, ascension, arch level, external row]
const ROWS = [
  ['athena', 'Athena', 'com', 500, 0, 30, 0], ['cassandra', 'Cassandra', 'com', 150, 10, 30, 0],
  ['demeter', 'Demeter', 'com', 100, 25, 30, 0], ['eros', 'Eros', 'com', 50, 50, 30, 0],
  ['hera', 'Hera', 'com', 3, 90, 35, 0], ['astraeus', 'Astraeus', 'com', 500, 400, 46, 0],
  ['apollo', 'Apollo', 'rare', 500, 0, 30, 0], ['iris', 'Iris', 'rare', 100, 10, 30, 0],
  ['minos', 'Minos', 'rare', 5, 25, 30, 0], ['leto', 'Leto', 'rare', 10, 50, 30, 0],
  ['poseidon', 'Poseidon', 'rare', 20, 85, 37, 0], ['chione', 'Chione', 'rare', 300, 250, 48, 0],
  ['pandora', 'Pandora', 'epic', 500, 0, 30, 0], ['cephalus', 'Cephalus', 'epic', 100, 15, 30, 0],
  ['dionysus', 'Dionysus', 'epic', 5, 60, 37, 0], ['talos', 'Talos', 'epic', 750, 250, 50, 0],
  ['andromeda', 'Andromeda', 'leg', 300, 0, 30, 0], ['nyx', 'Nyx', 'leg', 20, 25, 35, 0],
  ['castor', 'Castor', 'leg', 5, 70, 35, 0], ['aphrodite', 'Aphrodite', 'leg', 500, 200, 52, 0],
  ['zeus', 'Zeus', 'myth', 150, 0, 30, 0], ['atlas', 'Atlas', 'myth', 10, 20, 42, 0],
  ['xanthe', 'Xanthe', 'myth', 5, 40, 42, 0], ['tethys', 'Tethys', 'myth', 500, 100, 54, 0],
  // Ascension 1
  ['hestia', 'Hestia', 'com', 3000, 20, 0, 1, 10, 4], ['ares', 'Ares', 'rare', 5000, 20, 0, 1, 30],
  ['hephaestus', 'Hephaestus', 'epic', 3000, 20, 0, 1, 50], ['hyperion', 'Hyperion', 'leg', 2500, 20, 0, 1, 65],
  ['cronus', 'Cronus', 'myth', 2000, 20, 0, 1, 75], ['hades', 'Hades', 'div', 6666, 0, 0, 1, 85, 21],
  // Ascension 2
  ['hermes', 'Hermes', 'com', 1000, 20, 66, 2, 20], ['theseus', 'Theseus', 'rare', 3000, 20, 66, 2, 40],
  ['mnemosyne', 'Mnemosyne', 'epic', 5000, 20, 66, 2, 60], ['themis', 'Themis', 'leg', 5000, 20, 66, 2, 65],
  ['charon', 'Charon', 'myth', 3000, 20, 66, 2, 75], ['prometheus', 'Prometheus', 'div', 1000, 20, 66, 2, 80],
  ['sisyphus', 'Sisyphus', 'div', 7777, 777, 66, 2, 90],
];
export const IDOLS = ROWS.map(([id, name, type, cap, need, obelisk, asc, arch = 0, ext = null]) =>
  ({ id, name, type, cap, need, obelisk, asc, arch, ext }));
export const idolsOfType = (type) => IDOLS.filter((i) => i.type === type);

const ascOf = (a) => (a.asc2_unlocked ? 2 : a.asc1_unlocked ? 1 : 0);
/** Idols shown for this account (later Ascensions only once unlocked). */
export const shownIdols = (a, type) => idolsOfType(type).filter((i) => i.asc <= ascOf(a));

/** How many of an idol you own (Hestia and Hades live in the engine's external rows). */
export function idolCount(a, idol) {
  if (idol.ext != null) return Math.max(0, a.external_levels?.[idol.ext] | 0);
  return Math.max(0, (a.idols || {})[idol.id] | 0);
}
export const typeTotal = (a, type) => idolsOfType(type).reduce((s, i) => s + idolCount(a, i), 0);

/**
 * Whether an idol is in the crafting pool, given owned counts per type (`owned`, defaulting to
 * the account's). Returns { open, maxed, why } where why says what's missing, game-style.
 */
export function idolState(a, idol, owned = typeTotal(a, idol.type), count = idolCount(a, idol)) {
  if (count >= idol.cap) return { open: false, maxed: true, why: 'Maxed' };
  if (idol.asc > ascOf(a)) return { open: false, why: `Ascension ${idol.asc} to unlock` };
  if (idol.arch && a.arch_level < idol.arch) return { open: false, why: `Arch level ${a.arch_level}/${idol.arch} to unlock` };
  if (idol.id === 'hades' && !a.hades_unlocked) return { open: false, why: 'Blackened Basker Legendary Fish T2 to unlock' };
  const ob = a.obelisk_level;
  if (idol.obelisk && ob != null && ob < idol.obelisk) return { open: false, why: `Obelisk level ${ob}/${idol.obelisk} to unlock` };
  if (owned < idol.need) return { open: false, why: `${owned}/${idol.need} ${CURRENCY_LABELS[idol.type]} idols to unlock` };
  return { open: true, why: 'Unlocked' };
}

/** Cost of the next craft after n crafted. */
export function craftCost(n) {
  const c = Math.pow(1.1 - n / 3250, n);
  return n >= 107 || !(c < IDOL_COST_CAP) ? IDOL_COST_CAP : c;
}

/** Idols crafted, from the next craft cost the game shows (rounded to about 3 figures). */
export function craftedFrom(cost) {
  if (!(cost > 0)) return 0;
  if (cost >= IDOL_COST_CAP) return 107;
  let best = 0;
  for (let n = 1; n <= 107; n++) if (Math.abs(craftCost(n) - cost) < Math.abs(craftCost(best) - cost)) best = n;
  return best;
}

/** How many crafts a budget buys, and what they cost, from n crafted. */
export function craftsFor(budget, n) {
  let k = 0, spent = 0;
  for (;;) {
    const c = craftCost(n + k);
    if (spent + c > budget + 1e-9 || k > 100000) break;
    spent += c; k++;
  }
  return { crafts: k, spent, next: craftCost(n + k) };
}

// Small seeded generator so the same numbers show every time.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * What `crafts` crafts of one type are expected to give: { per: {id: expected count}, unlocks:
 * [{name, after}] (idols that join the pool on the way, after how many crafts), wasted (crafts
 * with nothing left in the pool) }. Picks are random, so this averages many runs.
 */
export function expectedIdols(a, type, crafts, runs = 2000) {
  const list = shownIdols(a, type);
  const per = Object.fromEntries(list.map((i) => [i.id, 0]));
  const unlocks = [];
  if (!crafts) return { per, unlocks, wasted: 0 };
  const start = Object.fromEntries(list.map((i) => [i.id, idolCount(a, i)]));
  const total0 = typeTotal(a, type);
  // Unlocks depend only on the type's total, so they're the same in every run (maxing isn't).
  for (const i of list) {
    if (idolState(a, i, total0, start[i.id]).open || start[i.id] > 0) continue;
    for (let k = 1; k <= crafts; k++) {
      if (idolState(a, i, total0 + k, 0).open) { unlocks.push({ name: i.name, after: k }); break; }
    }
  }
  const rand = rng(12345);
  let wasted = 0;
  for (let r = 0; r < runs; r++) {
    const have = { ...start };
    for (let k = 0; k < crafts; k++) {
      // In the pool: not maxed, and either already owned or unlocked by now.
      const pool = list.filter((i) => have[i.id] < i.cap && (have[i.id] > 0 || idolState(a, i, total0 + k, 0).open));
      if (!pool.length) { wasted++; continue; }
      const pick = pool[Math.floor(rand() * pool.length)];
      have[pick.id]++;
      per[pick.id]++;
    }
  }
  for (const id in per) per[id] /= runs;
  return { per, unlocks, wasted: wasted / runs };
}

/** Next craft cost per type: what you typed from the game, or the start cost. */
export const typeCost = (a, type) => ((a.idol_costs || {})[type] > 0 ? a.idol_costs[type] : 1);

/**
 * What a set of fragments would craft, per type: [{ type, crafts, spent, per, unlocks }] for types
 * with at least one craft (fragments: { com, rare, ... }).
 */
export function craftable(a, fragments) {
  const out = [];
  for (const type of IDOL_TYPES) {
    const budget = fragments[type] || 0;
    if (!(budget > 0) || !shownIdols(a, type).length) continue;
    const n = craftedFrom(typeCost(a, type));
    const c = craftsFor(budget, n);
    if (!c.crafts) continue;
    out.push({ type, ...c, ...expectedIdols(a, type, c.crafts) });
  }
  return out;
}

/**
 * Fragments to craft until every idol goal of one type is met (goals: { id: count wanted }).
 * Crafts in order (craft as you go): each costs the next craft cost, and each pick is random from
 * the pool, which grows as the type's total passes unlock counts. Idol Tokens aren't counted.
 * Returns null when the type has no goal above what you own, else { avg, p90, crafts (average),
 * craftsP90, blocked: [{ name, why }] } — blocked goals need something crafting can't give
 * (Obelisk level, Arch level, ascension) and are left out of the numbers.
 */
export function goalCost(a, type, goals, runs = 600) {
  const list = shownIdols(a, type);
  const start = Object.fromEntries(list.map((i) => [i.id, idolCount(a, i)]));
  const total0 = typeTotal(a, type);
  const blocked = [];
  const want = [];
  for (const i of list) {
    const g = Math.min(i.cap, (goals || {})[i.id] | 0);
    if (!(g > start[i.id])) continue;
    // Open at some total? Then crafting gets there; otherwise something else is in the way.
    const st = idolState(a, i, 1e9, start[i.id]);
    if (start[i.id] === 0 && !st.open) { blocked.push({ name: i.name, why: st.why }); continue; }
    want.push({ i, g });
  }
  if (!want.length) return blocked.length ? { avg: 0, p90: 0, crafts: 0, craftsP90: 0, blocked } : null;
  const n0 = craftedFrom(typeCost(a, type));
  const rand = rng(777);
  const spent = [], counts = [];
  const LIMIT = 20000;
  for (let r = 0; r < runs; r++) {
    const have = { ...start };
    let k = 0, cost = 0;
    while (k < LIMIT && want.some((w) => have[w.i.id] < w.g)) {
      const pool = list.filter((i) => have[i.id] < i.cap && (have[i.id] > 0 || idolState(a, i, total0 + k, 0).open));
      if (!pool.length) break;
      cost += craftCost(n0 + k);
      k++;
      have[pool[Math.floor(rand() * pool.length)].id]++;
    }
    spent.push(cost); counts.push(k);
  }
  const at = (xs, q) => xs.slice().sort((x, y) => x - y)[Math.min(xs.length - 1, Math.floor(q * xs.length))];
  return { avg: spent.reduce((s, x) => s + x, 0) / runs, p90: at(spent, 0.9),
    crafts: counts.reduce((s, x) => s + x, 0) / runs, craftsP90: at(counts, 0.9), blocked };
}

/** goalCost for every type with a goal: [{ type, ...goalCost }]. */
export function idolGoals(a) {
  const out = [];
  for (const type of IDOL_TYPES) {
    const g = goalCost(a, type, a.idol_goals || {});
    if (g) out.push({ type, ...g });
  }
  return out;
}
