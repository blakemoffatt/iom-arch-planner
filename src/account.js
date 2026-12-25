// Account (shared game state) and builds (stat splits), and turning them into engine input.
import { STATS, HOLDING_KEYS, statBudget, statCaps } from './gamedata.js';

export const DATA_VERSION = 1;

export function newAccount() {
  return {
    arch_level: 1, current_exp: 0, current_max_floor: 1,
    asc1_unlocked: false, asc2_unlocked: false, geoduck_unlocked: false, hades_unlocked: false,
    starting_speed_pool: 0, total_infernal_cards: 0, arch_ability_infernal_bonus_pct: 0,
    upgrade_levels: {}, external_levels: {}, cards: {},
    holdings: Object.fromEntries(HOLDING_KEYS.map((k) => [k, 0])),
    banked_seconds: 0,
    obelisk_level: null, idols: {}, idol_costs: {}, idol_goals: {},
    updated_at: new Date().toISOString(),
  };
}

export const emptyStats = () => Object.fromEntries(STATS.map((s) => [s, 0]));

let idSeq = 0;
export const newId = () => Date.now().toString(36) + (idSeq++).toString(36);

export function newBuild(name, goal, stats, account) {
  return {
    id: newId(), name, goal,
    stats: { ...emptyStats(), ...stats },
    made_at_level: account ? account.arch_level : null,
    created_at: new Date().toISOString(),
    reoptimize: false,
    note: '',
  };
}

/** Points the build hasn't placed yet (negative = over budget, e.g. after a level change). */
export function unassigned(account, build) {
  return statBudget(account) - STATS.reduce((t, s) => t + (build.stats[s] | 0), 0);
}

/** Stats that are over their cap for this account. */
export function overCap(account, build) {
  const caps = statCaps(account);
  return STATS.filter((s) => (build.stats[s] | 0) > caps[s]);
}

/** Seconds of game time between crosshairs in the engine (its author's rough estimate). */
export const CROSSHAIR_SECONDS = 3.5;
/** Share of the engine's crosshairs you hit when tapping them, unless you've set your own. */
export const TAP_SHARE = 0.55;
export const tapShare = (account) => account.tap_share ?? TAP_SHARE;
/** Whether a build is played with crosshair tapping: its own setting, else only for stage push. */
export const taps = (build) => build.tap ?? build.goal === 'floor';
/** A tap share from crosshairs counted over a few runs of a known length, kept to 5%..100%. */
export const shareFrom = (count, runs, runSeconds) => Math.min(1, Math.max(0.05, count * CROSSHAIR_SECONDS / (runs * runSeconds)));

/** Engine input for a build as you play it, crosshair tapping included. */
export const buildState = (account, build) => engineState(account, build.stats, taps(build) ? tapShare(account) : 0);

/**
 * Engine input for one build, in the shape wasm_state_codec.packPlayerState expects.
 * Mirrors upstream OptimizerTab.jsx baseStateDict + engine_worker.js:
 * infernal bonus as a fraction, Geoduck (external 8) forced to 0 unless unlocked,
 * hades_idol_level from external 21.
 * tap: share of crosshairs you hit by hand. External 17 is +5% crosshair auto-tap a level and
 * nothing else, so extra levels of it stand in for tapping (what auto-tap misses, in 5% steps).
 */
export function engineState(account, stats, tap = 0) {
  const ext = { ...account.external_levels };
  if (tap > 0) {
    const l = Math.max(0, ext[17] | 0);
    if (l < 20) ext[17] = l + Math.max(1, Math.round(20 * tap * (1 - l / 20)));
  }
  if (!account.geoduck_unlocked) ext[8] = 0;
  // As upstream: nothing your ascension or Hades can't have yet.
  const cards = {};
  for (const [id, lv] of Object.entries(account.cards || {})) {
    const open = (account.asc1_unlocked || !id.startsWith('div')) && (account.asc2_unlocked || !id.endsWith('4'));
    cards[id] = open ? Math.min(lv | 0, account.hades_unlocked ? 4 : 3) : 0;
  }
  return {
    asc1_unlocked: !!account.asc1_unlocked,
    asc2_unlocked: !!account.asc2_unlocked,
    arch_level: account.arch_level | 0,
    current_max_floor: account.current_max_floor | 0,
    hades_idol_level: ext[21] | 0,
    total_infernal_cards: account.hades_unlocked ? account.total_infernal_cards | 0 : 0,
    starting_speed_pool: account.starting_speed_pool | 0,
    arch_ability_infernal_bonus: (parseFloat(account.arch_ability_infernal_bonus_pct) || 0) / 100,
    base_stats: { ...emptyStats(), ...stats },
    upgrade_levels: { ...account.upgrade_levels },
    external_levels: ext,
    cards,
  };
}

/** External rows the WASM engine ignores (codec packs 0..21 only). */
export const IGNORED_EXTERNALS = { 22: 'Lynx Star', 23: 'Kromak Statue', 24: 'W4 Statues Gilded',
  25: 'World Quest 22', 26: 'Divine Challenge 14', 27: 'Divine Challenge 17' };

export function ignoredExternals(account) {
  return Object.entries(IGNORED_EXTERNALS)
    .filter(([row]) => (account.external_levels[row] | 0) > 0)
    .map(([, name]) => name);
}

// ---- import from the Arch optimizer's "download json" ------------------------------------

const intMap = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, parseInt(v, 10) || 0]));

/**
 * Reads an export from the original tool. Levels, externals and cards come from the active
 * profile; base_stats from the top level (the profile copy can be stale, see HANDOFF 2.4).
 * Returns { account, stats, warnings } or throws if it doesn't look like an export.
 */
export function fromOptimizerExport(save) {
  if (!save || !Array.isArray(save.profiles)) throw new Error("This doesn't look like an Arch optimizer export.");
  const prof = save.profiles.find((p) => p.id === save.activeProfileId) || save.profiles[0];
  const d = prof && prof.data;
  if (!d || !d.upgrade_levels) throw new Error('The export has no active profile data.');
  const a = newAccount();
  a.arch_level = parseInt(d.arch_level, 10) || 1;
  a.current_max_floor = parseInt(d.current_max_floor, 10) || 1;
  a.asc1_unlocked = !!d.asc1_unlocked;
  a.asc2_unlocked = !!d.asc2_unlocked;
  a.geoduck_unlocked = !!d.geoduck_unlocked;
  a.hades_unlocked = !!d.hades_unlocked;
  a.starting_speed_pool = parseInt(d.starting_speed_pool, 10) || 0;
  a.total_infernal_cards = parseInt(d.total_infernal_cards, 10) || 0;
  a.arch_ability_infernal_bonus_pct = parseFloat(d.arch_ability_infernal_bonus) || 0;
  a.upgrade_levels = intMap(d.upgrade_levels);
  a.external_levels = intMap(d.external_levels);
  a.cards = intMap(d.cards);
  for (const k of HOLDING_KEYS) a.holdings[k] = parseFloat((d.frags || {})[k]) || 0;
  const stats = { ...emptyStats(), ...intMap(save.base_stats || d.base_stats) };
  const warnings = [];
  const ignored = ignoredExternals(a);
  if (ignored.length) {
    warnings.push(`The engine ignores ${ignored.join(', ')}, so rates and times will come out a bit low.`);
  }
  return { account: a, stats, warnings, profileName: prof.name || '' };
}

/** Differences between two accounts' game levels, as readable lines (for the import question). */
export function accountDiffs(cur, inc, upgradeName) {
  const out = [];
  const keys = ['arch_level', 'current_max_floor', 'asc1_unlocked', 'asc2_unlocked'];
  const labels = { arch_level: 'Arch level', current_max_floor: 'Max stage',
    asc1_unlocked: 'Ascension 1', asc2_unlocked: 'Ascension 2' };
  for (const k of keys) if (cur[k] !== inc[k]) out.push(`${labels[k]}: ${cur[k]} → ${inc[k]}`);
  const ids = new Set([...Object.keys(cur.upgrade_levels), ...Object.keys(inc.upgrade_levels)]);
  for (const id of [...ids].sort((x, y) => x - y)) {
    const x = cur.upgrade_levels[id] | 0, y = inc.upgrade_levels[id] | 0;
    if (x !== y) out.push(`${upgradeName(+id)}: ${x} → ${y}`);
  }
  const ext = new Set([...Object.keys(cur.external_levels), ...Object.keys(inc.external_levels)]);
  if ([...ext].some((r) => (cur.external_levels[r] | 0) !== (inc.external_levels[r] | 0))) out.push('Other upgrades (externals) differ');
  const cards = new Set([...Object.keys(cur.cards), ...Object.keys(inc.cards)]);
  if ([...cards].some((c) => (cur.cards[c] | 0) !== (inc.cards[c] | 0))) out.push('Cards differ');
  return out;
}

/** Copies the imported game levels onto an account, keeping its EXP, holdings and bank. */
export function adoptLevels(cur, inc) {
  const keep = { current_exp: cur.current_exp, holdings: cur.holdings, banked_seconds: cur.banked_seconds,
    obelisk_level: cur.obelisk_level ?? null, idols: cur.idols || {}, idol_costs: cur.idol_costs || {}, idol_goals: cur.idol_goals || {},
    ...(cur.tap_share != null ? { tap_share: cur.tap_share, tap_from: cur.tap_from } : {}) };
  const hasHoldings = Object.values(inc.holdings).some((v) => v > 0);
  return { ...inc, ...keep, holdings: hasHoldings ? inc.holdings : cur.holdings,
    updated_at: new Date().toISOString() };
}

/** Guess a goal from a stat split (only a default for the import form). */
export function guessGoal(stats) {
  if ((stats.Int | 0) >= Math.max(stats.Str | 0, stats.Agi | 0, stats.Per | 0)) return 'exp';
  return 'rare';
}
