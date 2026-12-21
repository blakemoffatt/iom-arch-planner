// Game rules: the upstream tables (vendor/arch/game_data.js, unchanged) plus the few rules that
// live elsewhere upstream (stat caps, stat budget, EXP per level).
export {
  INTERNAL_UPGRADE_CAPS, UPGRADE_NAMES, ASC1_LOCKED_UPGS, ASC2_LOCKED_UPGS, UPGRADE_LEVEL_REQS,
  UPGRADE_COST_DATA, EXTERNAL_UI_GROUPS, calculateUpgradeCost, enforceUpgradeCap,
} from '../vendor/arch/game_data.js';
import {
  UPGRADE_NAMES, ASC1_LOCKED_UPGS, ASC2_LOCKED_UPGS, UPGRADE_LEVEL_REQS, UPGRADE_COST_DATA,
  INTERNAL_UPGRADE_CAPS, calculateUpgradeCost, enforceUpgradeCap,
} from '../vendor/arch/game_data.js';

export const STATS = ['Str', 'Agi', 'Per', 'Int', 'Luck', 'Div', 'Corr'];
export const STAT_LABELS = { Str: 'Strength', Agi: 'Agility', Per: 'Perception', Int: 'Intellect',
  Luck: 'Luck', Div: 'Divinity', Corr: 'Corruption' };

// Fragment tiers by engine index (frag0..frag6 in sim rows).
export const FRAGS = ['dirt', 'com', 'rare', 'epic', 'leg', 'myth', 'div'];
export const CURRENCY_LABELS = { gems: 'Gems', com: 'Common', rare: 'Rare', epic: 'Epic',
  leg: 'Legendary', myth: 'Mythic', div: 'Divine' };
export const HOLDING_KEYS = ['com', 'rare', 'epic', 'leg', 'myth', 'div', 'gems'];

export const BLOCK_IDS = ['dirt', 'com', 'rare', 'epic', 'leg', 'myth', 'div']
  .flatMap((t) => [1, 2, 3, 4].map((n) => t + n));

export const GOALS = {
  exp: { label: 'Exp', short: 'Exp' },
  com: { label: 'Common Fragment farming', short: 'Common' },
  rare: { label: 'Rare Fragment farming', short: 'Rare' },
  epic: { label: 'Epic Fragment farming', short: 'Epic' },
  floor: { label: 'Stage push', short: 'Stage' },
};

export const ascTier = (a) => (a.asc2_unlocked ? 2 : a.asc1_unlocked ? 1 : 0);

/** EXP needed to go from `level` to `level + 1` (upstream pathfinder_engine.js getExpRequired). */
export const expToNext = (level) => 10 * Math.pow(1.2, level + 1);

/** Stat points available: arch level + upgrade #12 (upstream PlayerSetup.jsx). */
export const statBudget = (a) => (a.arch_level | 0) + (a.upgrade_levels[12] | 0);

/** Per-stat caps (upstream PlayerSetup.jsx); Div needs Asc 1 and Corr needs Asc 2. */
export function statCaps(a) {
  const inc = (a.upgrade_levels[45] | 0) * 5;
  return {
    Str: 50 + inc, Agi: 50 + inc, Per: 25 + inc, Int: 25 + inc, Luck: 25 + inc,
    Div: a.asc1_unlocked ? 10 + inc : 0, Corr: a.asc2_unlocked ? 10 + inc : 0,
  };
}

// In-game names (from the wiki, 2026-12-20). The two Flat Damage upgrades are told apart by what
// each level adds; the Gem one of the two "Max Stamina, Stamina Mod Chance" says so.
const UPGRADE_FULL_NAMES = {
  3: 'Max Stamina, Stamina Mod Chance (Gem)', 4: 'Archaeology Exp Gain, Exp Mod Chance',
  5: 'Fragment Gain, Loot Mod Chance', 8: 'Unlock New Ability', 9: 'Flat Damage +1',
  10: 'Armor Penetration', 11: 'Archaeology Exp Gain', 13: 'Crit Chance, Crit Damage',
  14: 'Max Stamina, Stamina Mod Chance', 15: 'Flat Damage +2', 16: 'Loot Mod Gain Multi',
  18: 'Enrage Damage/Crit Damage, Enrage Cooldown', 20: 'Flat Damage, Super Crit Chance',
  21: 'Archaeology Exp Gain, Fragment Gain', 22: 'Flurry Stamina Gain, Flurry Cooldown',
  23: 'Max Stamina, Stamina Mod Gain', 25: 'Strength Skill Buff: Flat Damage, Damage',
  26: 'Agility Skill Buff: Max Stamina, Mod Ch.', 28: 'Archaeology Exp Gain, Maximum Stamina',
  29: 'Armor Penetration, Ability Cooldown', 30: 'Crit Damage, Super Crit Damage',
  31: 'Quake Attacks, Quake Cooldown', 33: 'Perception Skill Buff: Mod Ch., Armor Pen',
  35: 'Intellect Skill Buff: Exp Gain, Mod Ch.', 36: 'Damage, Armor Penetration',
  37: 'Super / Ultra Crit Chance', 38: 'Exp Mod Gain/Chance', 39: 'Ability Instacharge/Max Stamina',
  41: 'Polychrome Archaeology Card Bonus', 42: 'Fragment Gain', 43: 'Stamina Mod Gain',
  44: 'All Mod Chances', 45: 'Exp Gain / All Stat Point Caps',
  // Ascension 1 and 2 (wiki list, 2026-12-20). 24 shares its name with 44, so it says Asc 1.
  17: '[Unlock Crosshair Fairies], Armor Penetration', 24: 'All Mod Chances (Asc 1)',
  32: 'Flat Damage, Enrage Cooldown', 40: 'Ultra Crit Damage, Stamina Mod Chance',
  47: 'Strength Skill Buff: Damage, Crit Damage', 48: 'Gold Crosshair Chance, Crosshair Auto-Tap Chance',
  49: 'Flat Damage, Ultra Crit Chance', 50: 'Ability Instacharge, Stamina Mod Chance',
  51: 'Damage, Archaeology Exp Gain', 53: 'Super Crit Damage, Exp Mod Gain',
  54: 'Max Stamina, Crosshair Auto-Tap Ch.', 19: 'Gleaming Floor Chance',
  27: '[Unlock Ability Fairy], Loot Mod Gain', 34: 'Buff Divinity: All Div Stats', 46: 'Gleaming Floor Multi',
  52: 'Corruption buff: Damage, Speed Mod', 55: 'All Mod Multis',
  12: 'Stat Points',   // not in the wiki list
};
export const upgradeName = (id) => UPGRADE_FULL_NAMES[id] || UPGRADE_NAMES[id] || `Upgrade ${id}`;
/** Same as upgradeName: the names above are already unique. */
export const upgradeLabel = upgradeName;

/**
 * What each stat point gives, as the game lists it: [{ name, per, total, pct }].
 * Per-point values and the upgrades that raise them are from upstream engine_wasm/src/player.rs
 * (upgrade F/H multipliers × level, zero while ascension-locked).
 */
export function statEffects(a, stat, points = 0) {
  const MULT = { 25: [0.2, 0.001], 26: [1, 0.0002], 33: [0.0001, 1], 34: [0.2, 0], 35: [0.01, 0.0001],
    47: [0.01, 0.01], 52: [0.002, 0.0002] };
  const locked = (id) => (!a.asc1_unlocked && ASC1_LOCKED_UPGS.includes(id)) || (!a.asc2_unlocked && ASC2_LOCKED_UPGS.includes(id));
  const F = (id) => (locked(id) ? 0 : (a.upgrade_levels[id] | 0) * MULT[id][0]);
  const H = (id) => (locked(id) ? 0 : (a.upgrade_levels[id] | 0) * MULT[id][1]);
  const flat = (name, per) => ({ name, per, pct: false });
  const pc = (name, per) => ({ name, per, pct: true });
  const list = {
    Str: [flat('Flat Damage', 1 + F(25)), pc('Damage', 0.01 + F(47) + H(25)), pc('Crit Damage', 0.03 + H(47))],
    Agi: [flat('Max Stamina', 5 + F(26)), pc('Crit Chance', 0.01), pc('Speed Mod Chance', 0.002 + H(26))],
    Per: [pc('Fragment Gain', 0.04), pc('Loot Mod Chance', 0.003 + F(33)), flat('Armor Penetration', 2 + H(33))],
    Int: [pc('Exp Gain', 0.05 + F(35)), pc('Exp Mod Chance', 0.003 + H(35)), pc('Armor Penetration', 0.03)],
    Luck: [pc('Crit Chance', 0.02), pc('All Mod Chances', 0.002), pc('Gold Crosshair Chance', 0.005)],
    Div: [flat('Flat Damage', 2 + F(34)), pc('Super Crit Chance', 0.02 + 0.01 * F(34)), pc('Auto-Tap Chance', 0.02 + 0.01 * F(34))],
    Corr: [pc('Damage', 0.06 + F(52)), pc('Max Stamina', -0.03), pc('Mod Gains', 0.01 + H(52))],
  }[stat] || [];
  return list.map((e) => ({ ...e, total: e.per * points }));
}

/** Highest level the account can hold for an upgrade (gem upgrades capped at arch level + 4). */
export const upgradeCap = (id, a) => enforceUpgradeCap(id, INTERNAL_UPGRADE_CAPS[id] ?? 0, a.arch_level);

/** Why an upgrade can't be bought yet, or null if it's open. */
export function upgradeLock(id, a) {
  if (!a.asc1_unlocked && ASC1_LOCKED_UPGS.includes(id)) return 'Ascension 1';
  if (!a.asc2_unlocked && ASC2_LOCKED_UPGS.includes(id)) return 'Ascension 2';
  const floor = UPGRADE_LEVEL_REQS[id] ?? 0;
  if ((a.current_max_floor | 0) < floor) return `max stage ${floor}`;
  if (!calculateUpgradeCost(id, 1, ascTier(a))) return 'not buyable yet';
  return null;
}

/**
 * The upgrades the next max stage unlocks: { stage, ids } for the lowest stage above yours that
 * opens anything (ascension locks still apply), or null if none is left.
 */
export function nextStageUnlocks(a) {
  const mine = a.current_max_floor | 0;
  let stage = Infinity;
  const ids = [];
  for (const [k, need] of Object.entries(UPGRADE_LEVEL_REQS)) {
    const id = Number(k);
    if (need <= mine) continue;
    if ((!a.asc1_unlocked && ASC1_LOCKED_UPGS.includes(id)) || (!a.asc2_unlocked && ASC2_LOCKED_UPGS.includes(id))) continue;
    if (!calculateUpgradeCost(id, 1, ascTier(a))) continue;
    if (need < stage) { stage = need; ids.length = 0; }
    if (need === stage) ids.push(id);
  }
  return ids.length ? { stage, ids } : null;
}

/** All upgrade ids with cost data, in id order. */
export const UPGRADE_IDS = Object.keys(UPGRADE_COST_DATA).map(Number).sort((x, y) => x - y);

/** Cost of the next level, or null at cap / not buyable. */
export function nextCost(id, a) {
  const lvl = a.upgrade_levels[id] | 0;
  if (lvl >= upgradeCap(id, a)) return null;
  return calculateUpgradeCost(id, lvl + 1, ascTier(a));
}
