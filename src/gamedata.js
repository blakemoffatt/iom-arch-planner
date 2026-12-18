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
  exp: { label: 'EXP', short: 'EXP' },
  com: { label: 'Common farming', short: 'Common' },
  rare: { label: 'Rare farming', short: 'Rare' },
  epic: { label: 'Epic farming', short: 'Epic' },
  floor: { label: 'Floor push', short: 'Floor' },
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

export const upgradeName = (id) => UPGRADE_NAMES[id] || `Upgrade ${id}`;

/** Highest level the account can hold for an upgrade (gem upgrades capped at arch level + 4). */
export const upgradeCap = (id, a) => enforceUpgradeCap(id, INTERNAL_UPGRADE_CAPS[id] ?? 0, a.arch_level);

/** Why an upgrade can't be bought yet, or null if it's open. */
export function upgradeLock(id, a) {
  if (!a.asc1_unlocked && ASC1_LOCKED_UPGS.includes(id)) return 'Ascension 1';
  if (!a.asc2_unlocked && ASC2_LOCKED_UPGS.includes(id)) return 'Ascension 2';
  const floor = UPGRADE_LEVEL_REQS[id] ?? 0;
  if ((a.current_max_floor | 0) < floor) return `max floor ${floor}`;
  if (!calculateUpgradeCost(id, 1, ascTier(a))) return 'not buyable yet';
  return null;
}

/** All upgrade ids with cost data, in id order. */
export const UPGRADE_IDS = Object.keys(UPGRADE_COST_DATA).map(Number).sort((x, y) => x - y);

/** Cost of the next level, or null at cap / not buyable. */
export function nextCost(id, a) {
  const lvl = a.upgrade_levels[id] | 0;
  if (lvl >= upgradeCap(id, a)) return null;
  return calculateUpgradeCost(id, lvl + 1, ascTier(a));
}
