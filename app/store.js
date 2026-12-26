// App state: one JSON blob in localStorage, with an in-memory Undo history.
import { DATA_VERSION } from '../src/account.js';

const KEY = 'archPlanner.v1';
const MAX_UNDO = 30;

export function freshData() {
  return {
    app: 'arch-planner', version: DATA_VERSION,
    account: null, builds: [], activeBuildId: null,
    settings: { rateSeeds: 20000, maxSeeds: 20000, compareGoal: 'exp', compareAmount: 10, optSeconds: 120, theme: 'dark', darkDefault: true },
    log: [], logOpen: null, follow: null,
  };
}

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return freshData();
    return upgrade(JSON.parse(raw));
  } catch (e) {
    console.error('Could not read saved data', e);
    return freshData();
  }
}

/** Fills in fields added since the data was saved (and checks it's ours). */
export function upgrade(d) {
  if (!d || d.app !== 'arch-planner') throw new Error('Not Arch Planner data.');
  const base = freshData();
  const out = { ...base, ...d, settings: { ...base.settings, ...(d.settings || {}) } };
  // Dark became the default (2026-12-20): move saves still on the old default over, once.
  if (!(d.settings && d.settings.darkDefault)) {
    if (!d.settings || !d.settings.theme || d.settings.theme === 'auto') out.settings.theme = 'dark';
    out.settings.darkDefault = true;
  }
  return out;
}

const listeners = new Set();
const history = [];
export let data = load();
let lastSaveError = null;

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); lastSaveError = null; }
  catch (e) { lastSaveError = e; console.error('Could not save', e); }
}

export const saveError = () => lastSaveError;
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notify = () => listeners.forEach((fn) => fn(data));

/**
 * Changes the data. `fn` edits a copy in place. Returns the label, which the caller can show in
 * an Undo toast. Every change can be undone, toast or not. `background`: not something you did
 * (a re-check), so Undo takes it back along with your last change.
 */
export function change(label, fn, { background = false } = {}) {
  history.push({ label, json: JSON.stringify(data), background });
  if (history.length > MAX_UNDO) history.shift();
  const draft = JSON.parse(JSON.stringify(data));
  fn(draft);
  data = draft;
  save();
  notify();
  return label;
}

export function replaceAll(label, next) {
  return change(label, (d) => { for (const k of Object.keys(d)) delete d[k]; Object.assign(d, next); });
}

export const canUndo = () => history.length > 0;

export function undo() {
  let h = history.pop();
  while (h && h.background && history.length) h = history.pop();
  if (!h) return null;
  data = JSON.parse(h.json);
  save();
  notify();
  return h.label;
}
