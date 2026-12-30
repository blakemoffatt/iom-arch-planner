// UI: tabs, cards and dialogs. Plain DOM, re-rendered from the store on every change.
import * as store from './store.js';
import {
  STATS, STAT_LABELS, GOALS, CURRENCY_LABELS, BLOCK_IDS, EXTERNAL_UI_GROUPS,
  UPGRADE_IDS, upgradeCurrency, upgradeName, upgradeLabel, statEffects, upgradeCap, upgradeLock, nextCost, statBudget, statCaps, expToNext,
  FRAG_KEYS, fragsFor, upgradesFrom,
} from '../src/gamedata.js';
import {
  newAccount, newBuild, unassigned, overCap, engineState, buildState, taps, tapShare, TAP_SHARE, CROSSHAIR_SECONDS, fromOptimizerExport, accountDiffs,
  adoptLevels, guessGoal, ignoredExternals, IGNORED_EXTERNALS,
} from '../src/account.js';
import { makeCode, readText } from '../src/codes.js';
import { SimPool, Cancelled } from '../src/sim.js';
import { buildRates } from '../src/rates.js';
import { rank as rankAll, byCurrency, goalMetric } from '../src/roi.js';
import { nextTarget, targetOf, gemPick, GEM_LEVELS, planContext, planLegs, planToLevel, HORIZON_CAP, SWITCH_MIN } from '../src/target.js';
import { IDOL_TYPES, shownIdols, idolCount, typeTotal, idolState, craftedFrom, craftCost, typeCost, craftable, goalCost, idolGoals } from '../src/idols.js';
import { addCrafts, openGoals, wantedIdols, craftSpend, sameNext, CRAFT_GAP } from '../src/crafts.js';
import { effects } from '../src/effects.js';
import { newFollow, snapKey, points, expectedAt, actualPoint, shown, diffs, realTimeGains, sameStep, cutAt, legsLeft, rebase, splice, planOver, buysNow, buyStep, fragsOf, gameFrag, gameBank, settleFrag, settleBank, boosted } from '../src/follow.js';
import { crosshairRate, useCounts, shareOf, tapBoost, withTaps } from '../src/crosshairs.js';
import { optimize, evenSplit, optimizeKey } from '../src/optimize.js';
import { startUpdates, restoredTab } from './update.js';
import { startSync, syncCard, syncChip, disconnect, syncOn } from './syncing.js';
import { newId } from '../src/account.js';
import { LOG_KEYS, startSnapshot, purchasesSince, finishEntry, quickEntry, predict, summarize } from '../src/log.js';

// ---- small helpers ------------------------------------------------------------------------
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
/** replaceChildren that skips null/false (DOM's own turns them into text). */
const put = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
const fmt = (n, d = 0) => (Number.isFinite(n)
  ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
/** Significant-figures style for small rates. */
const sig = (n, s = 3) => {
  if (!Number.isFinite(n)) return '–';
  if (n === 0) return '0';
  const d = Math.max(0, s - 1 - Math.floor(Math.log10(Math.abs(n))));
  return fmt(n, Math.min(d, 8));
};
/** Banked time, always in seconds (how the game shows banked Arch time). */
const secs = (s) => (Number.isFinite(s) ? `${fmt(s)} sec` : '–');
const pct = (p, d = 1) => `${fmt(p * 100, d)}%`;
const cost = (c) => (c ? `${c.currency === 'gems' ? fmt(c.amount) : fmt(c.amount, 2)} ${CURRENCY_LABELS[c.currency]}` : '');
/** A ± range as a share of the value: compact, and comparable across very different sizes. */
const relRange = (half, value) => {
  if (!(value > 0) || !Number.isFinite(half)) return null;
  const r = half / value * 100;
  return `${r < 1 ? fmt(r, 1) : fmt(r)}%`;
};

/** The fragment types to show for an account: Legendary, Mythic and Divine only once they matter. */
const shownFrags = (a) => fragsFor(a, IDOL_TYPES.filter((t) => shownIdols(a, t).some((i) => ((a.idol_goals || {})[i.id] | 0) > 0)));
/** Fields in even rows: 3 on one line, 4 as 2 and 2, 5 as 2 and 3. */
const ROWS = { 4: [2, 2], 5: [2, 3], 6: [3, 3], 7: [2, 2, 3] };
const inRows = (els) => {
  let i = 0;
  return h('div', { class: 'holds' }, (ROWS[els.length] || [els.length]).map((n) => h('div', { class: 'trio', style: `--n:${n}` }, els.slice(i, i += n))));
};
/** Gems are only shown as something you hold if you ask for it: Arch doesn't earn them. */
const showGems = () => !!D().settings.showGems;
/** Holdings boxes: every fragment type shown (and Gems if they're on; the Plan leaves them out). */
const holdingFields = (a, { gems = showGems() } = {}) => inRows([...shownFrags(a), ...(gems ? ['gems'] : [])].map((k) => bigField(typeName(k), gameFrag(a.holdings[k] || 0),
  (v) => setAcc(`${CURRENCY_LABELS[k]} held`, (x) => { x.holdings[k] = v; }), { decimals: k !== 'gems' })));
/** A bulleted list. Items can be text, elements or arrays of them; empty ones are left out. */
const bullets = (items, cls = '') => h('ul', { class: `bul ${cls}` }, items.filter((x) => x != null && x !== false && x !== '').map((x) => h('li', {}, x)));
/** A fragment type (or Exp, Gems, a stage) in its own colour. */
const typeName = (k, text = null) => h('span', { class: `t-${k}` }, text ?? (k === 'xp' ? 'Exp' : k === 'floor' ? 'Stage' : CURRENCY_LABELS[k]));
/** ["Common 12.00", "Rare 3.40", …] */
const fragItems = (keys, holdings) => keys.map((k) => [typeName(k), ` ${held(holdings[k])}`]);
/** Fragments held, as the game shows them: whole numbers from 100. */
const held = (x) => fmt(gameFrag(x || 0), x >= 100 ? 0 : 2);
/** Options for a build's priority: farming only what the account can earn (or the one already picked). */
const goalOptions = (a, goal) => Object.entries(GOALS).filter(([k]) => k === goal || !FRAG_KEYS.includes(k) || shownFrags(a).includes(k))
  .map(([k, g]) => h('option', { value: k, selected: k === goal }, g.label));

/** [▲▼ rocker][number] /cap for a whole number. Typing sets it directly; the rocker steps by 1. */
function stepper(value, onSet, { min = 0, max = Infinity, label = '', cap = null } = {}) {
  const clamp = (v) => Math.min(max, Math.max(min, v));
  return h('div', { class: 'stepper' },
    h('div', { class: 'rocker' },
      h('button', { type: 'button', 'aria-label': `${label} plus one`, disabled: value >= max, onclick: () => onSet(clamp(value + 1)) }, '▲'),
      h('button', { type: 'button', 'aria-label': `${label} minus one`, disabled: value <= min, onclick: () => onSet(clamp(value - 1)) }, '▼')),
    h('input', { type: 'number', inputmode: 'numeric', class: 'step-in', value, min, max: Number.isFinite(max) ? max : null,
      'aria-label': label, onchange: (e) => {
        const v = parseInt(e.target.value, 10);
        if (Number.isFinite(v) && clamp(v) !== value) onSet(clamp(v)); else e.target.value = value;
      } }),
    cap != null ? h('span', { class: 'step-cap' }, `/${cap}`) : null);
}

// Tapping a box selects what's in it, so typing replaces it.
document.addEventListener('focusin', (e) => {
  const el = e.target;
  if (el instanceof HTMLInputElement && ['number', 'text'].includes(el.type)) setTimeout(() => { try { el.select(); } catch { /* */ } }, 0);
});

/** An upgrade's name with a line break after each comma, so long names stack instead of stretching. */
function nameEl(id) {
  const parts = upgradeName(id).split(', ');
  return h('span', { class: 'upg-label' }, parts.flatMap((p, i) => (i < parts.length - 1 ? [`${p},`, h('br')] : [p])));
}

// ---- UI state (not saved) -------------------------------------------------------------------
const ui = {
  tab: restoredTab(),
  rates: new Map(),     // state hash + seeds -> rates result
  ratesEls: new Map(),  // build id -> element to fill
  lastShown: new Map(), // build id -> last rates shown (kept on screen while updating)
  open: new Set(),      // <details> ids left open
  shut: new Set(),      // ones that start open but were closed
};
let pool = null;
const getPool = () => (pool ||= new SimPool());

const root = document.getElementById('app');
const D = () => store.data;

// ---- toast ----------------------------------------------------------------------------------
let toastTimer = null;
function toast(msg, { undo = true } = {}) {
  const el = document.getElementById('toast');
  put(el, h('span', {}, msg),
    undo && store.canUndo() ? h('button', { class: 'link', onclick: () => {
      const label = store.undo();
      toast(label ? `Undid: ${label}` : 'Nothing to undo', { undo: false });
    } }, 'Undo') : null);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 10000);
}
const change = (label, fn, { quiet = false, background = false } = {}) => {
  store.change(label, fn, { background });
  if (!quiet) toast(label);
};

// ---- dialogs --------------------------------------------------------------------------------
function dialog(title, body, buttons) {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'dlg' },
      h('form', { method: 'dialog' },
        h('h2', {}, title), body,
        h('div', { class: 'row end' }, buttons.map((b) => h('button', {
          value: b.value, class: b.primary ? '' : 'secondary',
        }, b.label)))));
    // Finish on submit (synchronous) rather than the 'close' event, which browsers may defer.
    let done = false;
    const finish = (v) => { if (done) return; done = true; if (dlg.open) dlg.close(); dlg.remove(); resolve(v || null); };
    dlg.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      finish(e.submitter ? e.submitter.value : '');
    });
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(''); });
    dlg.addEventListener('close', () => finish(dlg.returnValue));
    document.body.append(dlg);
    dlg.showModal();
  });
}

/** A small ⓘ that opens a short explanation: for the few places where you'd wonder on the spot. */
function info(title, ...points) {
  return h('button', { type: 'button', class: 'i-btn', 'aria-label': `About: ${title}`, onclick: (e) => {
    e.preventDefault(); e.stopPropagation();   // it can sit in a label or a card's folding header
    dialog(title, bullets(points), [{ label: 'Got it', value: 'ok', primary: true }]);
  } }, 'i');
}

// ---- header and tabs -----------------------------------------------------------------------
function tabs() {
  const has = !!D().account;
  return has
    ? [['account', 'Account'], ['builds', 'Builds'], ['upgrades', 'Upgrades'], ['plan', 'Plan'], ['log', 'Log'], ['crosshairs', 'Crosshairs'], ['settings', 'Settings'], ['help', 'How to use']]
    : [['setup', 'Setup'], ['settings', 'Settings'], ['help', 'How to use']];
}

function header() {
  const a = D().account;
  const sub = a
    ? [`Level ${a.arch_level}`, `Stage ${a.current_max_floor}`, `${fmt(a.current_exp)} / ${fmt(expToNext(a.arch_level))} Exp`].map((x) => h('span', { class: 'pill' }, x))
    : 'Set up your account to start';
  return h('header', {},
    h('div', { class: 'title' }, h('div', { class: 'title-row' }, h('h1', {}, 'Arch Planner'), h('span', { class: 'title-side' }, syncChip(),
      ui.tab === 'help' ? null : h('button', { class: 'help-btn', 'aria-label': 'How to use this tab', onclick: () => openHelp(ui.tab === 'plan' && D().follow ? 'active' : ui.tab) }, '?'))), h('p', { class: 'sub' }, sub)),
    h('nav', { class: 'tabs' }, tabs().map(([id, label]) => h('button', {
      class: 'tab' + (ui.tab === id ? ' on' : ''), onclick: () => { ui.tab = id; render(); },
    }, label))));
}

// ---- Setup --------------------------------------------------------------------------------
function importBox() {
  const ta = h('textarea', { placeholder: 'Paste an Arch Planner code, or the JSON from the Arch optimizer', rows: 4 });
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true,
    onchange: async () => { if (file.files[0]) await importText(await file.files[0].text()); file.value = ''; } });
  return h('div', {},
    h('button', { onclick: () => file.click() }, 'Choose Arch optimizer file'), file,
    h('p', { class: 'muted small' }, 'In the Arch optimizer, use Download JSON, then choose that file here.'),
    ta,
    h('button', { class: 'secondary', onclick: () => importText(ta.value) }, 'Import pasted text'));
}

function setupTab() {
  return [
    h('section', { class: 'card' },
      h('h2', {}, 'Import your save'),
      h('p', {}, 'Bring in your account and stat build from the Arch optimizer, or an Arch Planner code from another device.'),
      importBox()),
    syncCard(),
    h('section', { class: 'card' },
      h('h2', {}, 'Or start from scratch'),
      h('p', { class: 'muted' }, 'Enter your levels and upgrades by hand on the Account tab.'),
      h('button', { class: 'secondary', onclick: () => {
        change('Started a new account', (d) => { d.account = newAccount(); }, { quiet: true });
        ui.tab = 'account'; render();
      } }, 'Start blank')),
  ];
}

async function importText(text) {
  if (!text || !text.trim()) return toast('Nothing to import', { undo: false });
  let parsed;
  try { parsed = await readText(text); } catch (e) { return toast(e.message, { undo: false }); }
  if (parsed.kind === 'planner') return importPlannerCode(parsed.data);
  return importOptimizer(parsed.data);
}

async function importPlannerCode(next) {
  let d;
  try { d = store.upgrade(next); } catch (e) { return toast(e.message, { undo: false }); }
  const nb = d.builds.length;
  const ok = await dialog('Replace your data?',
    h('p', {}, `This code has ${d.account ? `an account at level ${d.account.arch_level}` : 'no account'} and ${nb} build${nb === 1 ? '' : 's'}. It replaces everything saved on this device. (You can undo it right after.)`),
    [{ label: 'Cancel', value: '' }, { label: 'Replace', value: 'ok', primary: true }]);
  if (ok !== 'ok') return;
  store.replaceAll('Imported a code', d);
  ui.tab = 'builds';
  toast('Imported a code');
}

async function importOptimizer(save) {
  let imp;
  try { imp = fromOptimizerExport(save); } catch (e) { return toast(e.message, { undo: false }); }
  const cur = D().account;
  const diffs = cur ? accountDiffs(cur, imp.account, upgradeLabel) : [];
  const goal = guessGoal(imp.stats);
  const taken = new Set(D().builds.map((b) => b.name));
  let name = `${GOALS[goal].short} build`;
  for (let i = 2; taken.has(name); i++) name = `${GOALS[goal].short} build ${i}`;

  const statLine = STATS.filter((s) => imp.stats[s]).map((s) => `${STAT_LABELS[s]} ${imp.stats[s]}`).join(', ') || 'no stats';
  const nameIn = h('input', { value: name, required: true });
  const goalIn = h('select', {}, goalOptions(imp.account, goal));
  const builds = D().builds;
  const replaceIn = h('select', {}, builds.map((b) => h('option', { value: b.id }, b.name)));
  const radio = (nm, value, label, checked, extra) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: nm, value, checked }), h('span', {}, label, extra || null));

  const body = h('div', {},
    imp.warnings.map((w) => h('p', { class: 'warn' }, w)),
    cur ? (diffs.length
      ? h('div', {}, h('h3', {}, 'Your levels differ from this export'),
          h('ul', { class: 'small' }, diffs.slice(0, 12).map((x) => h('li', {}, x)),
            diffs.length > 12 ? h('li', {}, `and ${diffs.length - 12} more`) : null),
          radio('levels', 'import', 'Use the export’s levels (it’s newer)', true),
          radio('levels', 'keep', 'Keep my current levels', false))
      : h('p', { class: 'muted' }, 'Levels and upgrades match your account.'))
      : h('p', {}, `Account: level ${imp.account.arch_level}, max stage ${imp.account.current_max_floor}.`),
    h('h3', {}, 'Stats in this export'),
    h('p', {}, statLine),
    radio('stats', 'new', 'Save as a new build', true),
    h('div', { class: 'indent' }, h('label', {}, 'Name', nameIn), h('label', {}, 'Goal', goalIn)),
    builds.length ? radio('stats', 'replace', 'Replace the stats of ', false, replaceIn) : null,
    cur ? radio('stats', 'skip', 'Don’t save the stats', false) : null);

  const res = await dialog('Import from the Arch optimizer', body,
    [{ label: 'Cancel', value: '' }, { label: 'Import', value: 'ok', primary: true }]);
  if (res !== 'ok') return;
  const pick = (nm) => (body.querySelector(`input[name=${nm}]:checked`) || {}).value;
  const levels = cur ? (diffs.length ? pick('levels') : 'keep') : 'import';
  const stats = pick('stats');
  const label = cur ? 'Imported from the Arch optimizer' : 'Set up from the Arch optimizer';
  change(label, (d) => {
    if (!d.account) d.account = imp.account;
    else if (levels === 'import') d.account = adoptLevels(d.account, imp.account);
    if (stats === 'new') {
      const b = newBuild(nameIn.value.trim() || name, goalIn.value, imp.stats, d.account);
      d.builds.push(b);
      d.activeBuildId = b.id;
    } else if (stats === 'replace') {
      const b = d.builds.find((x) => x.id === replaceIn.value);
      if (b) { b.stats = { ...b.stats, ...imp.stats }; b.made_at_level = d.account.arch_level; b.reoptimize = false; }
    }
  });
  ui.tab = 'builds';
  render();
}

// ---- Builds --------------------------------------------------------------------------------
function buildsTab() {
  const d = D(), a = d.account;
  const out = [];
  const ignored = ignoredExternals(a);
  if (ignored.length) out.push(h('p', { class: 'warn' }, `The engine ignores ${ignored.join(', ')}, so rates and times come out a bit low.`));
  if (!d.builds.length) {
    out.push(h('section', { class: 'card' }, h('h2', {}, 'No builds yet'),
      h('p', { class: 'muted' }, 'Import one from the Arch optimizer (Settings), or add a blank one.')));
  }
  if (d.builds.length > 1) {
    const ok = d.builds.filter((b) => canOptimize(a, b));
    const idle = ok.filter((b) => !jobActive(b.id));
    out.push(h('section', { class: 'card' },
      h('button', { class: 'hero-btn', disabled: !idle.length, onclick: () => queueOptimize(ok.map((b) => b.id)) },
        ok.length && !idle.length ? 'Optimizing…' : 'Optimize All'),
      batchStatus()));
  }
  for (const b of d.builds) out.push(buildCard(a, b));
  out.push(h('div', { class: 'row' },
    h('button', { class: 'secondary', onclick: () => {
      const name = prompt('Name for the new build', 'New build');
      if (name == null) return;
      change(`Added ${name}`, (dd) => { dd.builds.push(newBuild(name.trim() || 'New build', 'exp', {}, dd.account)); });
    } }, 'Add a blank build')));
  queueRates();
  return out;
}

// ---- Optimizer (per build) -------------------------------------------------------------------
// One optimizer job per build, kept until you close it: results stay put while another build runs.
// Jobs share the workers, so they run one at a time; the rest wait in the queue.
// batch: every build queued since the optimizer was last idle, for the status under Optimize all.
const opt = { jobs: new Map(), queue: [], current: null, batch: [] };
const jobActive = (id) => ['queued', 'running'].includes((opt.jobs.get(id) || {}).status);
const optBusy = () => !!opt.current;
const optKey = (a, b) => optimizeKey(getPool(), a, b);
/** Levelled up since it was optimized, and not since checked and found to be fine. */
const needsOptimize = (a, b) => {
  const j = opt.jobs.get(b.id);
  return !!b.reoptimize && !(j && j.status === 'done' && !j.result.clear && j.key === optKey(a, b));
};
const canOptimize = (a, b) => unassigned(a, b) >= 0 && !overCap(a, b).length;

function queueOptimize(ids) {
  if (!optBusy()) opt.batch = [];
  for (const id of ids) {
    const j = opt.jobs.get(id);
    if (j && (j.status === 'queued' || j.status === 'running')) continue;
    opt.jobs.set(id, { status: 'queued' });
    opt.queue.push(id);
    if (!opt.batch.includes(id)) opt.batch.push(id);
  }
  render();
  runQueue();
}

/** Under Optimize all: which build is running and how far along, then what was found. */
function batchStatus() {
  const jobs = opt.batch.map((id) => [D().builds.find((b) => b.id === id), opt.jobs.get(id)]).filter(([b]) => b);
  if (optBusy()) {
    return h('div', { class: 'batch', role: 'status' },
      h('div', { class: 'row' }, h('span', { class: 'small', id: 'opt-all-status' }, batchText()),
        h('button', { class: 'secondary small-btn', onclick: stopAll }, jobs.length > 1 ? 'Stop all' : 'Stop')),
      h('div', { class: 'progress' }, h('div', { id: 'opt-all-bar', style: `width:${batchShare() * 100}%` })));
  }
  const names = (test) => jobs.filter(([, j]) => j && test(j)).map(([b]) => b.name).join(', ');
  const better = names((j) => j.status === 'done' && j.result.clear);
  const same = names((j) => j.status === 'done' && !j.result.clear);
  const failed = names((j) => j.status === 'error');
  if (!better && !same && !failed) return null;
  return h('div', { class: 'batch small', role: 'status' },
    better ? h('p', {}, h('strong', { class: 'good' }, 'Better split found: '), better) : null,
    same ? h('p', {}, h('strong', {}, 'No clearly better split: '), same) : null,
    failed ? h('p', { class: 'bad' }, h('strong', {}, 'Failed: '), failed) : null);
}
const batchDone = () => opt.batch.filter((id) => !jobActive(id)).length;
function batchText() {
  const b = D().builds.find((x) => x.id === opt.current);
  return `Optimizing ${b ? b.name : 'build'}${opt.batch.length > 1 ? ` (${batchDone() + 1} of ${opt.batch.length})` : ''}…`;
}
/** 0..1 through the batch; a build counts by its starting points tried or its time limit, whichever is further. */
function batchShare() {
  const j = opt.jobs.get(opt.current);
  const p = j && j.progress;
  const part = j && j.status === 'running' ? Math.min(1, Math.max(p ? p.start / p.of : 0, (performance.now() - j.t0) / j.limit)) : 0;
  return Math.min(1, (batchDone() + part) / (opt.batch.length || 1));
}
function stopAll() {
  for (const id of opt.queue) opt.jobs.delete(id);
  opt.queue = [];
  const j = opt.jobs.get(opt.current);
  if (j) j.cancelled = true;
  render();
}

async function runQueue() {
  if (opt.current) return;
  const id = opt.queue.shift();
  if (id == null) return;
  const d = D(), a = d.account, b = d.builds.find((x) => x.id === id);
  const job = opt.jobs.get(id);
  if (!b || !job || job.status !== 'queued') { runQueue(); return; }
  opt.current = id;
  const limit = (d.settings.optSeconds || 120) * 1000;
  Object.assign(job, { status: 'running', key: optKey(a, b), cancelled: false, progress: null, t0: performance.now(), limit });
  if (ui.tab === 'builds') render();
  const starts = [
    ...d.builds.filter((x) => x.id !== b.id).map((x) => ({ label: x.name, stats: x.stats })),
    { label: 'Even spread', stats: evenSplit(a) },
  ];
  const tick = () => {
    const all = document.getElementById('opt-all-bar');
    if (all) all.style.width = `${batchShare() * 100}%`;
    const el = document.getElementById(`opt-status-${id}`);
    const bar = document.getElementById(`opt-bar-${id}`);
    const p = job.progress;
    if (el && p) el.textContent = `Start ${p.start + 1} of ${p.of} (${p.label}): ${p.moves} move${p.moves === 1 ? '' : 's'} taken, checking ${p.options} nearby splits…`;
    if (bar) bar.style.width = `${Math.min(100, (performance.now() - job.t0) / limit * 100)}%`;
  };
  const timer = setInterval(tick, 250);
  try {
    job.result = await optimize(getPool(), a, b, b.goal, {
      starts, maxSeeds: d.settings.maxSeeds, timeLimitMs: limit,
      isCancelled: () => job.cancelled || opt.jobs.get(id) !== job,
      onProgress: (p) => { job.progress = p; tick(); },
    });
    job.status = 'done';
  } catch (e) {
    if (e instanceof Cancelled) opt.jobs.delete(id);
    else Object.assign(job, { status: 'error', error: e.message });
  } finally { clearInterval(timer); }
  opt.current = null;
  if (ui.tab === 'builds') render();
  runQueue();
}

function stopJob(id) {
  const j = opt.jobs.get(id);
  if (!j) return;
  if (j.status === 'running') j.cancelled = true;
  else { opt.jobs.delete(id); opt.queue = opt.queue.filter((x) => x !== id); render(); }
}

const splitItems = (s) => STATS.filter((k) => s[k]).map((k) => `${STAT_LABELS[k]} ${s[k]}`);
const splitText = (s) => splitItems(s).join(', ');
const splitDiff = (from, to) => STATS.filter((k) => (from[k] | 0) !== (to[k] | 0))
  .map((k) => `${STAT_LABELS[k]} ${from[k] | 0}→${to[k] | 0}`).join(', ');

/** ["Exp +0.6%", "Rare −1.2%", …]: green or red when clear of the noise, grey when not. */
function effectsLine(fx, a) {
  const part = (label, rel, half) => {
    if (rel == null) return null;
    const clear = Math.abs(rel) > half;
    return h('span', { class: clear ? (rel > 0 ? 'good' : 'bad') : 'muted' },
      `${label} ${rel >= 0 ? '+' : '−'}${fmt(Math.abs(rel) * 100, Math.abs(rel) < 0.1 ? 2 : 1)}%`);
  };
  // (Results kept from before Legendary was measured don't have it.)
  const parts = [part('Exp', fx.xp.rel, fx.xp.relHalf95), ...shownFrags(a).map((k) => (fx[k] ? part(CURRENCY_LABELS[k], fx[k].rel, fx[k].relHalf95) : null))];
  const r = fx.reach;
  if (r.base > 0 || r.cand > 0) {
    parts.push(h('span', { class: Math.abs(r.diff) > r.half95 ? (r.diff > 0 ? 'good' : 'bad') : 'muted' },
      `stage ${(a.current_max_floor | 0) + 1} ${r.diff >= 0 ? '+' : '−'}${fmt(Math.abs(r.diff) * 100, 2)} pts`));
  }
  return bullets(parts, 'fx');
}

/** Once a result is dealt with: brings the build's header back if it's off the top, ready to fold. */
function showHeader(id) {
  requestAnimationFrame(() => {
    const el = document.getElementById(`fold-build-${id}`), bar = document.querySelector('header');
    if (!el) return;
    const up = el.getBoundingClientRect().top - Math.max(0, bar.getBoundingClientRect().bottom) - 10;
    if (up < 0) window.scrollBy(0, up);
  });
}
function optimizePanel(a, b) {
  const job = opt.jobs.get(b.id);
  if (!job) return null;
  const metric = goalMetric(b.goal, a);
  const close = h('button', { class: 'secondary small-btn', onclick: () => {
    const checked = b.reoptimize && !needsOptimize(a, b);   // ran at this level and found nothing better
    opt.jobs.delete(b.id);
    if (checked) change(`${b.name}: checked the split`, (d) => { d.builds.find((x) => x.id === b.id).reoptimize = false; }, { quiet: true });
    else render();
    showHeader(b.id);
  } }, 'Close');
  if (job.status === 'queued') {
    const ahead = (opt.current != null ? 1 : 0) + opt.queue.indexOf(b.id);
    return h('div', { class: 'opt row' }, h('span', { class: 'small muted' }, `Queued: starts after ${ahead} other build${ahead === 1 ? '' : 's'}.`),
      h('button', { class: 'secondary small-btn', onclick: () => stopJob(b.id) }, 'Cancel'));
  }
  if (job.status === 'running') {
    return h('div', { class: 'opt' },
      h('p', { class: 'small', id: `opt-status-${b.id}` }, 'Starting…'),
      h('div', { class: 'progress' }, h('div', { id: `opt-bar-${b.id}` })),
      h('button', { class: 'secondary small-btn', onclick: () => stopJob(b.id) }, 'Stop'));
  }
  if (job.status === 'error') return h('div', { class: 'warn small row' }, `Optimizer failed: ${job.error}`, close);
  const o = job.result;
  const stale = job.key !== optKey(a, b);
  const staleNote = stale ? h('p', { class: 'warn small' }, 'This build’s stats or priority, or your levels or upgrades, changed since this ran. Tap Optimize to run it again.') : null;
  const runs = details(`opt-runs-${b.id}`, 'What it tried',
    o.runs.map((r) => h('div', { class: 'small tried' }, h('h4', {}, `From ${r.label}`), bullets([
      ...(r.moves.length ? r.moves.map((m) => `${m.label} (${gainText(m, metric)})`) : r.joined ? [] : ['No clearly better move']),
      r.joined ? `${r.moves.length ? 'Then the' : 'The'} same search as from ${r.joined}` : null,
      h('b', {}, `Ends at ${splitText(r.stats)}`), r.desc ? `${gainText(r.desc, metric)} vs this build` : null]))),
    h('p', { class: 'muted tiny' }, `${fmt(o.checked)} splits checked in ${fmt(o.ms / 1000, 1)} sec${o.timedOut ? ' (stopped at the time limit)' : ''}.`));
  if (!o.gain || !o.clear) {
    return h('div', { class: 'opt' + (stale ? ' stale' : '') }, staleNote,
      h('p', { class: 'small' }, h('strong', {}, 'No clearly better split found. '),
        o.gain ? `The best one tried (${splitDiff(o.start, o.best)}) was ${gainText(o.gain, metric)}, within the noise.` : 'This build looks like a local best for its goal.'),
      runs, h('div', { class: 'row wrap' }, close));
  }
  return h('div', { class: 'opt' + (stale ? ' stale' : '') },
    staleNote,
    h('p', { class: 'opt-win good' }, `Better split: ${gainText(o.gain, metric)} ${metric.type === 'reach' ? 'per run' : metric.label}`),
    h('div', { class: 'opt-cols' },
      h('div', {}, h('h4', {}, 'Move points'), bullets(splitDiff(o.start, o.best).split(', '))),
      o.effects ? h('div', {}, h('h4', {}, 'What changes'), effectsLine(o.effects, a)) : null),
    h('p', { class: 'muted small' }, `New split: ${splitText(o.best)}`),
    runs,
    h('div', { class: 'row wrap' },
      h('button', { class: 'small-btn', disabled: stale, onclick: () => {
        opt.jobs.delete(b.id);
        change(`${b.name}: optimized split`, (d) => {
          const x = d.builds.find((y) => y.id === b.id);
          x.stats = { ...o.best }; x.reoptimize = false; x.made_at_level = d.account.arch_level;
        });
        showHeader(b.id);
      } }, 'Replace this split'),
      h('button', { class: 'secondary small-btn', disabled: stale, onclick: () => {
        const name = prompt('Name for the new build', `${b.name} (optimized)`);
        if (name == null) return;
        opt.jobs.delete(b.id);
        change(`Added ${name}`, (d) => {
          const src = d.builds.find((y) => y.id === b.id);
          d.builds.splice(d.builds.indexOf(src) + 1, 0, { ...newBuild(name.trim() || `${b.name} (optimized)`, b.goal, { ...o.best }, d.account), ...(src.tap !== undefined ? { tap: src.tap } : {}) });
        });
        showHeader(b.id);
      } }, 'Save as new build'),
      close));
}

/** Flags a build whose biggest stat is at its cap: new points go to weaker stats from here. */
function capNote(a, b, caps) {
  const main = STATS.filter((s) => caps[s] > 0).sort((x, y) => (b.stats[y] | 0) - (b.stats[x] | 0))[0];
  if (!main || !(b.stats[main] > 0) || (b.stats[main] | 0) < caps[main]) return null;
  return h('p', { class: 'muted small cap-note' }, `${STAT_LABELS[main]} is at its cap (${caps[main]}) `, info(`${STAT_LABELS[main]} is at its cap`, 'New points go to other stats and gain less.', 'This is often when farming starts to beat levelling.'));
}

/** "+0.20%" / "+7": whole numbers bare, anything else to 2 places. */
function effNum(v, isPct) {
  const x = isPct ? v * 100 : v;
  const r = Math.round(x * 100) / 100;
  return `${r >= 0 ? '+' : '−'}${fmt(Math.abs(r), Number.isInteger(r) ? 0 : 2)}${isPct ? '%' : ''}`;
}

function buildCard(a, b) {
  const caps = statCaps(a), left = unassigned(a, b), over = overCap(a, b);
  const shown = STATS.filter((s) => caps[s] > 0 || b.stats[s]);
  const setStat = (s, v) => change(`${b.name}: ${STAT_LABELS[s]} ${v}`,
    (d) => { d.builds.find((x) => x.id === b.id).stats[s] = v; }, { quiet: true });
  const ratesEl = h('div', { class: 'rates' });
  ui.ratesEls.set(b.id, ratesEl);
  fillRates(b, ratesEl);

  return foldCard(`build-${b.id}`, '', [
      h('h2', {}, b.name),
      left !== 0 ? h('span', { class: 'chip ' + (left > 0 ? 'chip-accent' : 'chip-bad') },
        left > 0 ? `${left} point${left > 1 ? 's' : ''} to place` : `${-left} over budget`) : null],
    h('label', { class: 'priority' }, h('span', {}, 'Priority'),
      h('select', { onchange: (e) => change(`${b.name}: priority ${GOALS[e.target.value].label}`,
        (d) => { d.builds.find((x) => x.id === b.id).goal = e.target.value; }, { quiet: true }) },
      goalOptions(a, b.goal))),
    // Up here so you can optimize, apply or close, and fold the card without scrolling.
    needsOptimize(a, b) ? h('div', { class: 'warn small row' }, h('span', {}, 'You’ve levelled up: optimize this build again.'),
      h('button', { class: 'link small', onclick: () => change(`${b.name}: kept the split`, (d) => { d.builds.find((x) => x.id === b.id).reoptimize = false; }, { quiet: true }) }, 'Dismiss')) : null,
    h('button', { class: 'hero-btn', disabled: !canOptimize(a, b) || jobActive(b.id),
        title: 'Search nearby stat splits for a better one for this priority',
        onclick: () => queueOptimize([b.id]) }, 'Optimize'),
    optimizePanel(a, b),
    h('div', { class: 'checks' }, [['noPlan', 'Include in Plan'], ['noUpgrades', 'Show on Upgrades']].map(([k, l]) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked: !b[k], onchange: (e) => change(`${b.name}: ${l} ${e.target.checked ? 'on' : 'off'}`,
        (d) => { d.builds.find((x) => x.id === b.id)[k] = !e.target.checked; }, { quiet: true }) }), l)),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: taps(b), onchange: (e) => change(`${b.name}: tapping crosshairs ${e.target.checked ? 'on' : 'off'}`,
        (d) => { d.builds.find((x) => x.id === b.id).tap = e.target.checked; }, { quiet: true }) }), 'Tapping crosshairs',
        info('Tapping crosshairs', 'Turn this on if you tap crosshairs while running this build.', 'It changes the build’s rates, the optimizer, Upgrades and the Plan.', 'Your tapping rate is on the Crosshairs tab.'))),
    over.length ? h('p', { class: 'warn small' }, `Over the cap: ${over.map((s) => STAT_LABELS[s] || s).join(', ')}`) : null,
    capNote(a, b, caps),
    h('div', { class: 'stats' }, shown.map((s) => h('div', { class: 'stat' },
      h('div', { class: 'stat-left' }, h('span', { class: 'stat-name' }, STAT_LABELS[s]),
        stepper(b.stats[s] | 0, (v) => setStat(s, v), { max: caps[s], label: STAT_LABELS[s], cap: caps[s] })),
      h('div', { class: 'stat-fx' }, statEffects(a, s, b.stats[s] | 0).map((e) => h('div', {},
        `${e.name} ${effNum(e.per, e.pct)} `, h('span', { class: 'muted' }, `(${effNum(e.total, e.pct)})`))))))),
    foldSub(`rates-${b.id}`, 'upgrades', h('h3', {}, 'Rates'), ratesEl),
    h('div', { class: 'btn-row' },
      h('button', { class: 'secondary small-btn', onclick: () => {
        const name = prompt('Rename build', b.name);
        if (name && name.trim()) change(`Renamed to ${name.trim()}`, (d) => { d.builds.find((x) => x.id === b.id).name = name.trim(); });
      } }, 'Rename'),
      h('button', { class: 'secondary small-btn', onclick: () => change(`Copied ${b.name}`, (d) => {
        const src = d.builds.find((x) => x.id === b.id);
        d.builds.splice(d.builds.indexOf(src) + 1, 0, { ...newBuild(`${src.name} (copy)`, src.goal, src.stats, d.account), ...(src.tap !== undefined ? { tap: src.tap } : {}) });
      }) }, 'Copy'),
      h('button', { class: 'secondary small-btn danger', onclick: () => change(`Deleted ${b.name}`,
        (d) => { d.builds = d.builds.filter((x) => x.id !== b.id); }) }, 'Delete')));
}

// Cards that fold away. Which ones are folded is kept on this device (not part of your data).
const FOLD_KEY = 'archPlanner.folded';
const folded = new Set((() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY)) || []; } catch { return []; } })());
/** A section inside a card that folds the same way (remembered on this device). */
function foldSub(id, cls, head, ...body) {
  const el = h('details', { class: `fold-sub ${cls}`, open: !folded.has(id) }, h('summary', {}, head), ...body);
  el.addEventListener('toggle', () => {
    if (el.open) folded.delete(id); else folded.add(id);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch { /* not saved */ }
  });
  return el;
}
/** A card whose header row folds it: head is the header's contents, the rest is the body. */
function foldCard(id, cls, head, ...body) {
  const el = h('details', { id: `fold-${id}`, class: `card fold-card ${cls}`, open: !folded.has(id) },
    h('summary', { class: 'card-head' }, head), ...body);
  el.addEventListener('toggle', () => {
    if (el.open) folded.delete(id); else folded.add(id);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch { /* not saved */ }
  });
  return el;
}

const rateKey = (a, b) => getPool().prepare(buildState(a, b)).hash + '|' + D().settings.rateSeeds
  + '|' + a.current_exp + '|' + a.current_max_floor;

function fillRates(b, el) {
  const a = D().account;
  const r = ui.rates.get(rateKey(a, b));
  const show = r || ui.lastShown?.get(b.id);
  if (!show) { put(el, h('p', { class: 'muted small' }, 'Simulating…')); return; }
  if (r) ui.lastShown.set(b.id, r);
  const goal = b.goal;
  const row = (label, value, unit, range, hl) => h('tr', { class: hl ? 'hl' : '' },
    h('td', {}, label), h('td', { class: 'num' }, value, unit ? h('span', { class: 'unit' }, ` ${unit}`) : null),
    h('td', { class: 'num muted' }, range ? `±${range}` : ''));
  const group = (text) => h('tr', { class: 'group' }, h('th', { colSpan: 3 }, text));
  // Per 1,000 sec: Exp from per second, fragments from per hour.
  const k = (q, per) => [q.value > 0 && q.value * per < 0.005 ? '<0.01' : fmt(q.value * per, 2), '', relRange(q.half95, q.value)];
  const nl = show.nextLevel;
  const lvRange = nl.need > 0 && Number.isFinite(nl.high) ? relRange((nl.high - nl.low) / 2, nl.seconds) : null;
  put(el,
    r ? null : h('p', { class: 'muted tiny' }, 'Updating…'),
    h('table', { class: 'rates-table' }, h('tbody', {},
      group(['Per 1,000 sec ', info('Reading the rates', 'These are banked seconds.', '± is the 95% range: how far off the simulation could be.', 'The bold row is this build’s priority.')]),
      row(typeName('xp'), ...k(show.xp, 1000), goal === 'exp'),
      shownFrags(a).map((x) => row(typeName(x, `${CURRENCY_LABELS[x]} Fragment Gain`), ...k(show[x], 1000 / 3600), goal === x)),
      group('Next level and stage'),
      row('Time to Next Level', nl.need > 0 ? fmt(nl.seconds) : 'ready', nl.need > 0 ? 'sec' : '', lvRange, goal === 'exp'),
      row(`Chance to Push Stage ${show.reach.floor}`, pct(show.reach.value, 2), '',
        show.reach.value > 0 ? `${fmt(show.reach.half95 * 100, 2)} pts` : null, goal === 'floor'),
      group('Average run'),
      row('Length', fmt(show.runSeconds, 1), 'sec', null),
      row('Highest Stage', fmt(show.avgFloor, 2), '', null))),
    taps(b) ? h('p', { class: 'muted small tap-note' }, `Tapping about ${fmt(tapsPerRun(a, show))} crosshairs per run `,
      r ? h('button', { class: 'link small', onclick: () => addCount(b) }, 'Add a count') : null) : null,
    tapPanel(a, b));
}

// ---- Crosshair tapping ---------------------------------------------------------------------
const tapsPerRun = (a, r) => tapShare(a) * r.runSeconds / CROSSHAIR_SECONDS;

/** Asks how many crosshairs you tapped over a few runs, and sets the share of them you hit. */
/** Changes your crosshair counts and the rate that comes from them, without leaving a plan you're following that it doesn't touch. */
function changeCounts(label, fn, opts) {
  change(label, (d) => {
    const f = d.follow, b = f && d.builds.find((x) => x.id === f.buildId);
    const on = b && snapKey(d.account, b) === f.snap && !d.builds.some((x) => taps(x) && (x.id === b.id || f.steps.some((s) => s.buildId === x.id)));
    fn(d);
    useCounts(d);
    if (on) f.snap = snapKey(d.account, b);
  }, opts);
}

/** Adds crosshairs counted over some runs (or seconds) to your rate. */
async function addCount(first = null) {
  const d = D(), a = d.account;
  const build = h('select', {}, d.builds.map((x) => h('option', { value: x.id, selected: first ? x.id === first.id : taps(x) }, x.name)));
  const field = (label, ph = '') => h('label', { class: 'field' }, h('span', {}, label), h('input', { type: 'number', inputmode: 'numeric', min: 0, step: 1, value: '', placeholder: ph }));
  const tapped = field('Tapped'), missed = field('Missed', 'if you counted'), runs = field('Runs'), time = field('Or banked sec used');
  const num = (el) => { const x = parseInt(el.querySelector('input').value, 10); return Number.isFinite(x) && x >= 0 ? x : null; };
  const ok = await dialog('Add a crosshair count', h('div', {},
    h('p', { class: 'small' }, 'Count over a few whole runs. A miss is one whose block breaks first.'),
    h('label', { class: 'field' }, h('span', {}, 'Build'), build),
    h('div', { class: 'grid2' }, tapped, missed, runs, time)),
  [{ label: 'Cancel', value: '' }, { label: 'Add', value: 'ok', primary: true }]);
  if (ok !== 'ok') return;
  const n = num(tapped), m = num(missed), r = num(runs), b = d.builds.find((x) => x.id === build.value);
  let seconds = num(time);
  if (n == null || !(n + (m || 0) > 0) || !(r > 0 || seconds > 0) || !b) { toast('Enter the crosshairs, and the runs or banked seconds used.', { undo: false }); return; }
  if (!(seconds > 0)) {
    try { seconds = r * (ui.rates.get(rateKey(a, b)) || await buildRates(getPool(), a, b, d.settings.rateSeeds)).runSeconds; }
    catch (e) { toast(`Couldn’t work out how long a run takes: ${e.message}`, { undo: false }); return; }
  }
  changeCounts('Added a crosshair count', (dd) => dd.crosshairs.push({ id: newId(), date: new Date().toISOString().slice(0, 10), source: 'runs', build: b.name, ...(r > 0 ? { runs: r } : {}), seconds: Math.round(seconds), tapped: n, missed: m, whole: true }));
}

function crosshairsTab() {
  const d = D(), counts = d.crosshairs, r = crosshairRate(counts), mine = d.settings.tapMine !== false, w = r.spawn;
  const row = (label, value, note) => h('div', { class: 'rate' }, h('span', {}, label), h('span', { class: 'num' }, value, note ? h('span', { class: 'muted tiny' }, ` ${note}`) : null));
  const one = (x) => fmt(x, x < 10 ? 1 : 0);
  return [
    h('section', { class: 'card' }, h('h2', {}, 'Your Crosshairs ', info('Your crosshairs', 'Add counts here, or enter taps when you check in on a plan.', 'Counting misses too shows how often crosshairs appear.', 'The ranges narrow as you add counts.')),
      r.n || w ? null : h('p', { class: 'muted small' }, 'No counts yet.'),
      row('One appears every', w ? `${one(w.every)} sec` : '–', w ? `(${one(w.low)} to ${Number.isFinite(w.high) ? one(w.high) : '?'})` : 'needs a count with misses'),
      row('You hit', w ? pct(w.hit, 0) : '–', w ? `±${fmt(w.hitHalf * 100)}` : null),
      row('You tap, per 1,000 sec', r.tapped ? fmt(r.tapped / r.seconds * 1000) : '–', r.half ? `±${fmt(Math.min(1, r.half) * 100)}%` : null),
      r.n ? h('p', { class: 'muted tiny' }, `From ${fmt(r.seconds)} sec of watching, ${r.n} count${r.n > 1 ? 's' : ''}.`) : null,
      h('button', { onclick: () => addCount() }, 'Add a count')),
    h('section', { class: 'card' }, h('h2', {}, 'In the Simulations ', info('In the simulations', `There’s always one crosshair every ${CROSSHAIR_SECONDS} sec, which is a rough estimate.`, 'Your counts set how many of them you tap.')),
      h('label', { class: 'choice' }, h('input', { type: 'checkbox', checked: mine, disabled: r.share == null,
        onchange: (e) => changeCounts(e.target.checked ? 'Using your crosshair rate' : 'Using the default crosshair rate', (dd) => { dd.settings.tapMine = e.target.checked; }, { quiet: true }) }),
      h('span', {}, 'Use my rate for builds with Tapping crosshairs on')),
      h('div', { class: 'rate' }, h('span', {}, r.share == null || !mine ? 'Tapped per 1,000 sec (default)' : 'Tapped per 1,000 sec'), h('span', { class: 'num' }, fmt(tapShare(d.account) / CROSSHAIR_SECONDS * 1000))),
      r.raw > 1 ? h('p', { class: 'warn small' }, `You tap more than the simulation has (one every ${CROSSHAIR_SECONDS} sec), so it counts as tapping all of them.`) : null,
      ),
    h('section', { class: 'card' }, h('h2', {}, 'Counts'),
      counts.length ? counts.slice().reverse().map((c) => h('div', { class: 'log-entry' },
        h('div', { class: 'row' }, h('strong', {}, `${fmt(c.tapped)} tapped${c.missed != null ? `, ${fmt(c.missed)} missed` : ''}`),
          c.whole ? null : h('span', { class: 'chip chip-muted' }, 'not in your rate')),
        bullets([c.date, c.source === 'checkin' ? 'Plan check-in' : c.runs ? `${fmt(c.runs)} run${c.runs > 1 ? 's' : ''}` : 'Counted by time', c.build, secs(c.seconds)], 'cols muted small'),
        h('button', { class: 'secondary small-btn danger', onclick: () => changeCounts('Deleted a crosshair count', (dd) => { dd.crosshairs = dd.crosshairs.filter((x) => x.id !== c.id); }) }, 'Delete')))
        : h('p', { class: 'muted' }, 'No counts yet.')),
  ];
}

const tapCmp = new Map();   // key → effects(no tapping → tapping), null while running, or { error }
const tapStates = (a, b) => [engineState(a, b.stats), engineState(a, b.stats, tapShare(a))];
const tapKey = (a, b) => [...tapStates(a, b).map((s) => getPool().prepare(s).hash), a.current_max_floor, D().settings.rateSeeds].join('|');

/** What tapping does for a build, side by side. Worked out when opened; stage push builds start open. */
function tapPanel(a, b) {
  const id = `tap-${b.id}`, push = b.goal === 'floor';
  const body = h('div', {});
  const el = h('details', { class: 'tap-cmp', open: push ? !folded.has(id) : ui.open.has(id) }, h('summary', {}, 'What tapping crosshairs changes'), body);
  const load = async () => {
    const key = tapKey(a, b);
    fillTapCmp(body, a, tapCmp.get(key));
    if (tapCmp.get(key) !== undefined && !tapCmp.get(key)?.error) {
      if (tapCmp.get(key) !== null) return;
    } else {
      tapCmp.set(key, null);
      effects(getPool(), ...tapStates(a, b), D().settings.rateSeeds, (a.current_max_floor | 0) + 1)
        .then((x) => tapCmp.set(key, x), (e) => { if (e instanceof Cancelled) tapCmp.delete(key); else tapCmp.set(key, { error: e.message }); })
        .finally(() => document.dispatchEvent(new CustomEvent('tapcmp', { detail: key })));
    }
    // The card may have been redrawn by the time it's done: whichever copy is on the page fills itself.
    const done = (e) => { if (e.detail !== key) return; document.removeEventListener('tapcmp', done); if (body.isConnected) fillTapCmp(body, a, tapCmp.get(key)); };
    document.addEventListener('tapcmp', done);
  };
  el.addEventListener('toggle', () => {
    if (push) {
      if (el.open) folded.delete(id); else folded.add(id);
      try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch { /* not saved */ }
    } else if (el.open) ui.open.add(id); else ui.open.delete(id);
    if (el.open) load();   // also fires when it's drawn open
  });
  return el;
}

function fillTapCmp(el, a, x) {
  if (!x) { put(el, h('p', { class: 'muted small' }, 'Simulating…')); return; }
  if (x.error) { put(el, h('p', { class: 'warn small' }, `Simulation failed: ${x.error}`)); return; }
  const row = (label, off, on, diff, half, text) => h('tr', {}, h('td', {}, label), h('td', { class: 'num' }, off), h('td', { class: 'num' }, on),
    h('td', { class: `num ${diff == null || Math.abs(diff) <= half ? 'muted' : diff > 0 ? 'good' : 'bad'}` }, diff == null ? '' : `${diff < 0 ? '−' : '+'}${text(Math.abs(diff))}`));
  const rate = (label, k) => row(label, fmt(x[k].base * 1000, 2), fmt(x[k].cand * 1000, 2), x[k].rel, x[k].relHalf95, (v) => `${fmt(v * 100, 1)}%`);
  put(el, h('table', { class: 'cmp-table' },
    h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { class: 'num' }, 'No tapping'), h('th', { class: 'num' }, 'Tapping'), h('th', { class: 'num' }, 'Change'))),
    h('tbody', {}, rate(typeName('xp'), 'xp'), shownFrags(a).map((k) => rate(typeName(k), k)),
      row(`Stage ${(a.current_max_floor | 0) + 1} chance`, pct(x.reach.base, 2), pct(x.reach.cand, 2), x.reach.diff, x.reach.half95, (v) => `${fmt(v * 100, 2)} pts`))),
  h('p', { class: 'muted small center' }, `If you hit ${fmt(tapShare(a) * 100)}% of crosshairs`));
}

let ratesBusy = false;
async function queueRates() {
  if (ratesBusy) return;
  ratesBusy = true;
  try {
    for (;;) {
      const a = D().account;
      if (!a || ui.tab !== 'builds') break;
      const b = D().builds.find((x) => !ui.rates.has(rateKey(a, x)));
      if (!b) break;
      const key = rateKey(a, b);
      try {
        const r = await buildRates(getPool(), a, b, D().settings.rateSeeds);
        ui.rates.set(key, r);
      } catch (e) {
        if (e instanceof Cancelled) break;
        ui.rates.set(key, null);
        const el = ui.ratesEls.get(b.id);
        if (el) put(el, h('p', { class: 'warn small' }, `Simulation failed: ${e.message}`));
        continue;
      }
      const el = ui.ratesEls.get(b.id);
      const cur = D().builds.find((x) => x.id === b.id);
      if (el && cur && rateKey(D().account, cur) === key) fillRates(cur, el);
    }
  } finally { ratesBusy = false; }
}

// ---- Upgrades (global ROI) -----------------------------------------------------------------
const CURRENCY_ORDER = ['stat', 'com', 'rare', 'epic', 'leg', 'myth', 'div', 'gems'];   // Stat Points first
const FRAG_INDEX = { com: 1, rare: 2, epic: 3, leg: 4, myth: 5, div: 6 };
const rank = { key: null, results: null, running: null, progress: '', error: null, rates: null, all: new Set(), mode: 'pct' };

const activeBuild = () => {
  const d = D();
  return d.builds.find((b) => b.id === d.activeBuildId) || d.builds[0] || null;
};
const rankKey = (a, builds) => [builds.map((b) => `${b.id}:${getPool().prepare(buildState(a, b)).hash}:${b.goal}`).join(','),
  D().settings.maxSeeds, a.current_max_floor].join('|');

/** Ranks every build on its own goal; each row also carries its effect on every rate. */
async function runRank(key, a, builds) {
  const pool = getPool();
  rank.running = key; rank.error = null; rank.progress = 'Starting…';
  try {
    const results = {}, rates = {};
    for (const [i, b] of builds.entries()) {
      rates[b.id] = await buildRates(pool, a, b, D().settings.rateSeeds);
      if (rank.running !== key) return;
      results[b.id] = await rankAll(pool, a, b, b.goal, {
        maxSeeds: D().settings.maxSeeds, peek: true,
        onProgress: (phase, res) => {
          if (rank.running !== key) return;
          const done = res.filter((r) => r.status !== 'more').length;
          rank.progress = `${builds.length > 1 ? `${b.name} (${i + 1} of ${builds.length}): ` : ''}${phase === 'main'
            ? `${done} of ${res.length} options settled` : `checking +2 and +3 levels, ${done} of ${res.length}`}`;
          const el = document.getElementById('rank-status');
          if (el) el.textContent = rank.progress;
        },
      });
      if (rank.running !== key) return;
    }
    Object.assign(rank, { key, results, rates, running: null, progress: '' });
  } catch (e) {
    if (rank.running !== key) return;
    rank.running = null;
    if (!(e instanceof Cancelled)) rank.error = e.message;
  }
  if (ui.tab === 'upgrades') render();
}

/** Banked seconds until `c` is affordable at this build's rates, 0 if now, Infinity if never. */
function waitFor(c, a, rates) {
  const have = a.holdings[c.currency] || 0;
  if (have >= c.amount) return 0;
  const fi = FRAG_INDEX[c.currency];
  if (fi == null || !rates) return Infinity;       // gems aren't earned in Arch
  const perSec = rates[c.currency] ? rates[c.currency].value / 3600 : 0;
  return perSec > 0 ? (c.amount - have) / perSec : Infinity;
}

function gainText(r, metric) {
  const sg = r.gain < 0 ? '−' : '';
  if (metric.type === 'reach') return `${sg}${fmt(Math.abs(r.gain) * 100, 2)} pts`;
  if (r.relative) return `${sg}${fmt(Math.abs(r.gain) * 100, 2)}%`;
  return `${sg}${sig(Math.abs(r.gain) * 1000, 3)} per 1,000 sec`;
}
function rangeText(r, metric) {
  if (metric.type === 'reach') return `±${fmt(r.half95 * 100, 2)}`;
  if (r.relative) return `±${fmt(r.half95 * 100, 2)}`;
  return `±${sig(r.half95 * 1000, 1)}`;
}
function verdict(r) {
  if (r.clearLoss) return h('span', { class: 'chip chip-bad' }, 'worse');
  if (r.clearGain) return null;
  if (r.status === 'stopped') return h('span', { class: 'chip chip-muted' }, 'negligible');
  return h('span', { class: 'chip chip-muted' }, 'unclear');
}

function bought(row) {
  const a = D().account;
  const c = row.cost;
  const short = (c.currency !== 'gems' || showGems()) && (a.holdings[c.currency] || 0) < c.amount;
  const label = `Bought ${upgradeLabel(row.id)} ${row.to}`;
  change(label, (d) => {
    d.account.upgrade_levels[row.id] = row.to;
    const left = (d.account.holdings[c.currency] || 0) - c.amount;
    d.account.holdings[c.currency] = Math.max(0, c.currency === 'gems' ? Math.floor(left) : Math.round(left * 100) / 100);
    d.account.updated_at = new Date().toISOString();
  });
  if (short) toast(`${label} (you had less ${CURRENCY_LABELS[c.currency]} than it costs, so holdings are now 0)`);
}

function placed(row, b) {
  change(`${b.name}: placed a point in ${STAT_LABELS[row.stat]}`, (d) => {
    d.builds.find((x) => x.id === b.id).stats[row.stat] += 1;
  });
}

const FX_LABEL = { xp: 'Exp', ...Object.fromEntries(FRAG_KEYS.map((k) => [k, CURRENCY_LABELS[k]])) };
const pct2 = (v) => `${v < 0 ? '−' : ''}${fmt(Math.abs(v) * 100, 2)}%`;

/** ["x% Exp", "y% Common", …] for a timeline step, coloured the same way. */
function fxItems(fx, goal) {
  // Epic and rarer only where the change is clear (or it's the build's priority): a line, not a table.
  const keys = Object.keys(FX_LABEL).filter((k) => fx[k] && (['xp', 'com', 'rare', goal].includes(k) || fx[k].clear));
  return keys.map((k) => h('span', { class: !fx[k].clear ? '' : fx[k].gain > 0 ? 'good' : 'bad' }, `${pct2(fx[k].gain)} ${FX_LABEL[k]}`));
}

/** A round "per N" unit for a list of costs, so value-per-unit numbers are readable. */
function perUnit(rows) {
  const amts = rows.map((r) => r.cost.amount).filter((x) => x > 0).sort((x, y) => x - y);
  if (!amts.length) return 1;
  return Math.max(1, 10 ** Math.round(Math.log10(amts[Math.floor(amts.length / 2)])));
}

/** One build's ranking for one currency, as a table with every rate side by side. */
function rankTable(b, rows, c, ctx) {
  const { a, res, stale } = ctx;
  const isStat = c === 'stat';
  const metric = res.metric;
  const abs = rank.mode === 'abs';
  const fxKeys = ['xp', ...shownFrags(a)];
  const goalKey = b.goal === 'exp' ? 'xp' : b.goal;
  const unit = isStat ? 1 : perUnit(rows);
  const cur = isStat ? 'point' : CURRENCY_LABELS[c];
  const goalWord = metric.type === 'reach' ? `Stage ${metric.floor}` : metric.label;
  const best = rows.find((r) => r.clearGain && !r.locked);
  const buy = stale ? null : isStat ? (res.unassigned > 0 ? best : null)
    : c === 'gems' && !showGems() ? null
    : rows.find((r) => r.clearGain && !r.locked && (a.holdings[c] || 0) >= r.cost.amount);
  const showAll = rank.all.has(`${b.id}:${c}`);
  const shown = showAll ? rows : rows.slice(0, 5);
  const tone = (v, clear) => `num ${!clear ? 'muted' : v > 0 ? 'good' : 'bad'}`;
  const cell = (f) => (f ? h('td', { class: tone(f.gain, f.clear && !(abs && absTiny(f.abs))) }, abs ? absText(f.abs) : pctText(f.gain)) : h('td', { class: 'num muted' }, '–'));
  // Goal gained per `unit` of the currency: % of the rate, or the amount per 1,000 sec.
  const valueCell = (r) => {
    if (metric.type === 'reach') return h('td', { class: tone(r.perCost, r.clearGain || r.clearLoss) }, pctText(r.perCost * unit));
    const f = r.fx && r.fx[goalKey];
    const clear = r.clearGain || r.clearLoss;
    if (abs && f) { const v = f.abs / r.cost.amount * unit; return h('td', { class: tone(v, clear && !absTiny(v)) }, absText(v)); }
    return h('td', { class: tone(r.perCost, clear) }, pctText(r.perCost * unit));
  };

  const have = a.holdings[c] || 0;
  const costCell = (r) => h('td', { class: 'num cost' + (have >= r.cost.amount || (c === 'gems' && !showGems()) ? '' : ' muted') },
    c === 'gems' ? fmt(r.cost.amount) : fmt(r.cost.amount, 2));
  // Highlights: best value overall (blue), the best one you can afford now (green), or both (gold).
  const rowCls = (r) => (r === best && r === buy ? ' both' : r === buy ? ' buy' : r === best ? ' best' : '');

  const head = h('tr', {}, h('th', {}, isStat ? 'Stat' : 'Upgrade'),
    isStat ? null : h('th', { class: 'num' }, 'Cost'),
    fxKeys.map((k) => h('th', { class: 'num' + (k === goalKey ? ' goal' : '') }, typeName(k))),
    metric.type === 'reach' ? h('th', { class: 'num goal' }, goalWord) : null,
    isStat ? null : h('th', { class: 'num goal value' }, metric.type === 'reach' ? 'Stage' : goalWord, h('br'), `/${fmt(unit)}`));

  const body = shown.map((r) => h('tr', {
    class: 'tap' + rowCls(r) + (r.locked ? ' locked' : ''),
    onclick: () => rankDetail(r, b, ctx, { unit, cur, best }),
  },
  h('td', { class: 'rt-name' }, isStat ? STAT_LABELS[r.stat] : nameEl(r.id),
    h('div', { class: 'muted' }, `${r.from}→${r.to}`),
    r.locked ? h('span', { class: 'chip chip-muted' }, `Stage ${r.locked}`) : null),
  isStat ? null : costCell(r),
  fxKeys.map((k) => cell(r.fx && r.fx[k])),
  metric.type === 'reach' ? h('td', { class: `num ${r.clearGain ? 'good' : r.clearLoss ? 'bad' : 'muted'}` }, pctText(r.gain)) : null,
  isStat ? null : valueCell(r)));

  return foldSub(`rank-${c}-${b.id}`, 'rt', [h('h3', {}, b.name), h('span', { class: 'muted small' }, GOALS[b.goal].label)],
    h('div', { class: 'table-wrap' }, h('table', { class: 'rank-table' }, h('thead', {}, head), h('tbody', {}, body))),
    rows.length > 5 ? h('div', { class: 'rt-foot muted' }, h('button', { class: 'link', onclick: () => {
      const k = `${b.id}:${c}`; rank.all.has(k) ? rank.all.delete(k) : rank.all.add(k); render();
    } }, showAll ? 'Show top 5' : `Show all ${rows.length}`)) : null);
}
const pctText = (v) => (Math.abs(v) < 0.00005 ? '0' : `${v < 0 ? '−' : ''}${fmt(Math.abs(v) * 100, 2)}`);
/** A per-second change shown per 1,000 sec, to 2 places; under 0.01 shows as <0.01. */
const TINY = 0.005;
const absText = (perSec) => {
  const v = perSec * 1000, x = Math.abs(v);
  if (x < TINY) return '<0.01';
  return `${v < 0 ? '−' : ''}${fmt(x, 2)}`;
};
const absTiny = (perSec) => Math.abs(perSec * 1000) < TINY;

/** One option in full: cost, when, every rate with its range, +2/+3, and the Bought buttons. */
async function rankDetail(r, b, ctx, { unit, cur, best }) {
  const { a, res, rates } = ctx;
  const metric = res.metric;
  const isStat = r.kind === 'stat';
  const wait = isStat ? null : waitFor(r.cost, a, rates && rates[b.id]);
  const keys = ['xp', ...shownFrags(a)].filter((k) => r.fx && r.fx[k]);
  const line = (label, f) => h('tr', {}, h('td', {}, label),
    h('td', { class: `num ${!f.clear ? 'muted' : f.gain > 0 ? 'good' : 'bad'}` }, pct2(f.gain)),
    h('td', { class: 'num muted' }, `±${fmt(f.half95 * 100, 2)}%`),
    h('td', { class: 'num' }, absText(f.abs)));
  const look = (r.lookahead || []).filter((x) => x.clearGain && x.perCost > Math.max(0, r.perCost)
    && x.perCost >= (best ? best.perCost : 0) / 4);
  const body = h('div', {},
    bullets(isStat ? ['1 stat point'] : [cost(r.cost), r.cost.currency === 'gems' && !showGems() ? null : wait === 0 ? 'Affordable now'
      : Number.isFinite(wait) ? `Affordable in ${secs(wait)} on ${b.name}` : 'Not affordable yet']),
    h('table', { class: 'rank-table detail' },
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { class: 'num' }, 'Change'), h('th', { class: 'num' }, 'Range'), h('th', { class: 'num' }, 'Per 1,000 sec'))),
      h('tbody', {}, keys.map((k) => line(k === 'xp' ? 'Exp' : `${FX_LABEL[k]} Fragments`, r.fx[k])))),
    isStat ? null : h('p', { class: 'small' }, `${metric.label} per ${fmt(unit)} ${cur}: `,
      h('strong', {}, metric.type === 'reach' ? `${fmt(r.perCost * unit * 100, 2)} pts` : pct2(r.perCost * unit)),
      r === best ? ' (best value for this build)' : ''),
    r.locked ? h('p', { class: 'warn small' }, `Locked until max stage ${r.locked}.`) : null,
    r.status === 'stopped' ? h('p', { class: 'muted small' }, 'Negligible: too small to matter next to the best option.')
      : r.status === 'unclear' ? h('p', { class: 'muted small' }, `Unclear: can’t be told apart from no change for ${metric.label} within the run limit.`) : null,
    look.map((x) => h('p', { class: 'small' }, `+${x.levels} levels (to ${x.to}) is better value: ${gainText(x, metric)} ${metric.label} for ${cost(x.cost)}.`)));
  const buttons = [{ label: 'Close', value: '' },
    ...look.map((x) => ({ label: `Bought +${x.levels}`, value: `+${x.levels}` })),
    isStat ? (res.unassigned > 0 ? { label: 'Placed', value: 'place', primary: true } : null)
      : r.locked ? null : { label: 'Bought', value: 'buy', primary: true }].filter(Boolean);
  const title = isStat ? `+1 ${STAT_LABELS[r.stat]} on ${b.name}` : `${upgradeLabel(r.id)} ${r.from}→${r.to} on ${b.name}`;
  const v = await dialog(title, body, buttons);
  if (v === 'buy') bought(r);
  else if (v === 'place') placed(r, b);
  else if (v && v.startsWith('+')) bought(look.find((x) => `+${x.levels}` === v));
}

function rankTab() {
  const d = D(), a = d.account, builds = d.builds.filter((b) => !b.noUpgrades);
  if (!d.builds.length) return [h('section', { class: 'card' }, h('h2', {}, 'No builds yet'), h('p', { class: 'muted' }, 'Add or import a build first.'))];
  if (!builds.length) return [h('section', { class: 'card' }, h('h2', {}, 'No builds shown'), h('p', { class: 'muted' }, 'Tick “Show on Upgrades” on a build card (Builds tab).'))];
  const key = rankKey(a, builds);
  if (rank.key !== key && rank.running !== key) runRank(key, a, builds);
  const results = rank.results;
  const stale = rank.key !== key;

  const head = h('section', { class: 'card' },
    holdingFields(a),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Show gains as' },
      [['pct', '% gain'], ['abs', 'Amount gained']].map(([m, l]) => h('button', {
        type: 'button', class: rank.mode === m ? 'on' : '', 'aria-pressed': rank.mode === m ? 'true' : 'false',
        onclick: () => { rank.mode = m; render(); } }, l))),
    h('div', { class: 'keys' }, h('span', { class: 'key best' }, 'Best value'),
      h('span', { class: 'key buy' }, 'Best you can afford'), h('span', { class: 'key both' }, 'Both: buy it'),
      info('Reading the tables', 'Rows are sorted by the last column: how much of the build’s priority you gain per fragment spent.', 'Amount gained is per 1,000 sec.',
        'Green or red numbers are clear changes. Grey ones could be luck.', 'A Stage tag means it’s locked until that max stage.', 'Tap a row for more detail or to buy it.')),
    // Empty when there's nothing to say; runRank writes its progress here.
    h('p', { class: 'muted small center', id: 'rank-status' },
      rank.error ? `Simulation failed: ${rank.error}` : stale ? (rank.progress || 'Simulating…') : ''));

  if (!results || !builds.every((b) => results[b.id])) return [head, h('p', { class: 'muted center' }, 'Simulating…')];
  const groupsBy = Object.fromEntries(builds.map((b) => [b.id, byCurrency(results[b.id].rows)]));
  const anyPoint = builds.some((b) => results[b.id].unassigned > 0);
  const cards = CURRENCY_ORDER.filter((c) => builds.some((b) => groupsBy[b.id].has(c))).map((c) => {
    const isStat = c === 'stat';
    const title = isStat ? 'Stat Points' : c === 'gems' ? typeName(c, 'Gem Upgrades') : typeName(c, `${CURRENCY_LABELS[c]} Upgrades`);
    const have = isStat ? (anyPoint ? 'points to place' : 'next point')
      : c === 'gems' ? (showGems() ? fmt(a.holdings[c] || 0) : null) : held(a.holdings[c]);
    return foldCard(`rank-${c}`, stale ? 'stale' : '',
      [h('h2', {}, title), have === null ? null : h('span', { class: 'have' }, have)],
      builds.filter((b) => groupsBy[b.id].has(c)).map((b) => rankTable(b, groupsBy[b.id].get(c), c,
        { a, res: results[b.id], rates: stale ? null : rank.rates, stale })));
  });
  return [head,
    ...cards];
}

// ---- Plan: next target -----------------------------------------------------------------------
// One recommendation: which build (or builds, switching partway) to run next, and what to aim for.
// Fragment gain decides, unless an idol goal is close enough to save for (src/target.js).
const planState = { key: null, result: null, running: null, progress: '', frac: 0, error: null, chosen: null };
const PLAN_SEEDS = 10000;

/** The rates the Plan values options on (at least one), and the builds it plans. */
const planChoices = (a) => [...shownFrags(a), 'floor'];
/** Fragments count unless unticked, and stage push if ticked. (planSeen: the choices there were when
 *  you last changed one, so a fragment type that shows up later starts ticked.) */
const planKeys = (d) => {
  const { planFor, planSeen = ['com', 'rare', 'epic', 'floor'] } = d.settings;
  const k = planChoices(d.account).filter((x) => (planFor && planSeen.includes(x) ? planFor.includes(x) : x !== 'floor'));
  return k.length ? k : ['rare'];
};
const planBuilds = (d) => { const bs = d.builds.filter((b) => !b.noPlan); return bs.length ? bs : d.builds.slice(0, 1); };
/** The idol goal counts unless it's unticked; then the Plan works as if none were set. */
const planIdols = (d) => d.settings.planIdols !== false;
const planGoals = (a, d) => (planIdols(d) ? a.idol_goals : {});
const planKey = (a, d) => [planBuilds(d).map((b) => `${b.id}:${b.goal}:${getPool().prepare(buildState(a, b)).hash}`).join(','),
  planKeys(d).join('+'), a.banked_seconds, a.current_exp, JSON.stringify({ ...a.holdings, gems: 0 }), JSON.stringify(a.upgrade_levels), a.arch_level,
  a.current_max_floor, JSON.stringify([planGoals(a, d), a.idols, a.idol_costs, a.obelisk_level])].join('|');

async function runPaths(key, a, d) {
  planState.running = key; planState.error = null; planState.progress = 'Starting…'; planState.frac = 0;
  const onProgress = (msg, frac) => {
    if (planState.running !== key) return;
    planState.progress = msg; planState.frac = frac;
    const el = document.getElementById('plan-status');
    if (el) el.textContent = `${msg} (${Math.round(frac * 100)}%)`;
    const bar = document.getElementById('plan-bar');
    if (bar) bar.style.width = `${Math.round(frac * 100)}%`;
  };
  const t0 = performance.now();
  try {
    const result = await nextTarget(getPool(), { ...a, idol_goals: planGoals(a, d) }, planBuilds(d), {
      bank: a.banked_seconds, rateSeeds: PLAN_SEEDS, maxSeeds: PLAN_SEEDS, onProgress, keys: planKeys(d) });
    if (planState.running !== key) return;
    result.ms = performance.now() - t0;
    result.at = Date.now();
    Object.assign(planState, { key, result, running: null, progress: '', chosen: null });
  } catch (e) {
    if (planState.running !== key) return;
    planState.running = null;
    if (!(e instanceof Cancelled)) planState.error = e.message;
  }
  if (ui.tab === 'plan') render();
}

function levelledUp(step, b) {
  change(`Level ${step.level}${step.stat ? `, +1 ${STAT_LABELS[step.stat]}` : ''}`, (d) => {
    d.account.arch_level = step.level;
    d.account.current_exp = 0;
    for (const x of d.builds) x.reoptimize = true;
    const me = b && d.builds.find((x) => x.id === b.id);
    if (me && step.stat) me.stats[step.stat] += 1;
  });
}

const craftTitle = (s) => `Craft ${s.n} ${CURRENCY_LABELS[s.idol]} idol${s.n > 1 ? 's' : ''}`;
/** ["Cost: 25.30 Rare", "each craft is 1 in 3 for Minos"] */
const craftNote = (s) => [h('b', {}, `Cost: ${cost(s.cost)}`), s.odds.of ? s.odds.names.length >= s.odds.of ? `${s.n > 1 ? 'each craft counts' : 'counts'} towards your goal`
  : `${s.n > 1 ? 'each craft is ' : ''}${s.odds.names.length} in ${s.odds.of} for ${s.odds.names.join(' or ')}` : `towards unlocking ${s.odds.unlocks.join(' and ')}`];

/** A path to an idol goal with its crafts added to the steps; any other path as it is. */
function craftPlan(account, p, saving) {
  const save = (p.phases || []).find((x) => x.avoid.length);
  if (!save) return p;
  const seen = account.banked_seconds > 0 ? Math.min(p.end.t, account.banked_seconds) : p.end.t;
  return addCrafts(account, p, { from: saving ? 0 : save.from, gap: CRAFT_GAP * seen });
}
const crafted = new WeakMap();   // path → its plan with crafts, as of when it was planned
const craftsOf = (r, a) => { if (!crafted.has(r)) crafted.set(r, craftPlan(a, r.plan, r.saving)); return crafted.get(r); };

function stepRow(s, a, b) {
  const when = h('div', { class: 'step-t num' }, s.t < 0.5 ? 'now' : secs(s.t));
  const m = goalMetric(b ? b.goal : 'exp', a);
  if (s.type === 'switch') {
    return h('div', { class: 'step-row switch' }, when,
      h('div', { class: 'step-what' }, h('strong', {}, `Switch to ${s.build}`),
        bullets([`Respec from ${s.from} (free)`, ...(b ? splitItems(b.stats) : [])], 'fx')), h('span'));
  }
  if (s.type === 'point') {
    return h('div', { class: 'step-row' }, when,
      h('div', { class: 'step-what' }, h('strong', {}, `Place a point in ${STAT_LABELS[s.stat]}`),
        bullets(s.fx ? fxItems(s.fx, b && b.goal) : [gainText(s, m)], 'fx')),
      b && unassigned(a, b) > 0 ? h('button', { class: 'secondary small-btn', onclick: () => placed({ stat: s.stat }, b) }, 'Placed') : h('span'));
  }
  if (s.type === 'level') {
    return h('div', { class: 'step-row' }, when,
      h('div', { class: 'step-what' }, h('strong', {}, `Level ${s.level}`),
        bullets(s.stat ? [h('b', {}, `+1 ${STAT_LABELS[s.stat]}`), ...(s.fx ? fxItems(s.fx, b && b.goal) : [gainText(s, m)])] : ['No stat has room'], 'fx')),
      a.arch_level < s.level
        ? h('button', { class: 'secondary small-btn', disabled: a.arch_level !== s.level - 1, onclick: () => levelledUp(s, b) }, 'Levelled up')
        : h('span', { class: 'done-tick' }, '✓ Done'));
  }
  if (s.type === 'craft') {
    return h('div', { class: 'step-row' }, when,
      h('div', { class: 'step-what' }, h('strong', {}, craftTitle(s)), bullets(craftNote(s), 'fx')), h('span'));
  }
  const done = (a.upgrade_levels[s.id] | 0) >= s.to;
  const ready = (a.upgrade_levels[s.id] | 0) === s.from;
  return h('div', { class: 'step-row' + (done ? ' done' : '') }, when,
    h('div', { class: 'step-what' }, h('strong', {}, nameEl(s.id), ` ${s.from}→${s.to}`),
      bullets([h('b', {}, `Cost: ${cost(s.cost)}`), ...(s.fx ? fxItems(s.fx, b && b.goal) : [`${gainText(s, m)} ${m.label}`])], 'fx')),
    done ? h('span', { class: 'done-tick' }, '✓ Bought')
      : h('button', { class: 'secondary small-btn', disabled: !ready, onclick: () => bought(s) }, 'Bought'));
}

const pctSigned = (v) => `${v < 0 ? '−' : ''}${fmt(Math.abs(v) * 100, 1)}%`;
const KEY_LABEL = { ...Object.fromEntries(FRAG_KEYS.map((k) => [k, `${CURRENCY_LABELS[k]} Fragments`])), floor: 'Max Stage' };
/** A path's change in one rate: % for fragments, chance points per run for stage push. */
const valText = (k, v) => (k === 'floor' ? `${v < 0 ? '−' : '+'}${fmt(Math.abs(v) * 100, 2)} pts` : `${v < 0 ? '−' : '+'}${fmt(Math.abs(v) * 100, 1)}%`);

/** "Rare build, then Exp build" */
const pathName = (r) => r.legs.map((l) => l.build.name).join(', then ') + (r.saving ? ', saving up' : r.toGoal ? ', upgrades first' : '');
const pathEnd = (r) => r.legs[r.legs.length - 1].to;

/** When a path to an idol goal stops buying and saves: { t, names } (t 0 = from the start), or null. */
function savesFrom(r) {
  const x = r.toGoal && r.phases[r.phases.length - 1];
  return x && x.avoid.length ? { t: r.saving ? 0 : x.from, names: x.avoid.map((k) => `${CURRENCY_LABELS[k]} Fragments`).join(' and ') } : null;
}

/** What to do, in a line or two. */
function pathHow(r) {
  if (pathEnd(r) < 1) return null;
  const [x, ...more] = r.legs, s = savesFrom(r);
  const run = `Run ${x.build.name} for ${secs(x.to)}${more.map((y) => `, then switch to ${y.build.name} until ${secs(y.to)}`).join('')}.`;
  // The other fragments aren't needed for the idols, so spending them costs the goal nothing.
  const free = s ? [...new Set(r.plan.steps.filter((x) => x.type === 'buy' && x.t >= s.t && x.cost.currency !== 'gems').map((x) => CURRENCY_LABELS[x.cost.currency]))] : [];
  const rest = free.length ? `, and keep buying upgrades with ${free.join(' and ')} (see the timeline)` : '';
  return !s ? run : s.t > 0 ? `${run} Buy upgrades until ${secs(s.t)}, then keep your ${s.names} for idols, crafting as you go${rest}.`
    : `${run} Keep your ${s.names} for idols, crafting as you go${rest}.`;
}

const goalNames = (a, goals) => goals.flatMap((g) => shownIdols(a, g.type)
  .filter((i) => ((a.idol_goals || {})[i.id] | 0) > idolCount(a, i) && !g.blocked.some((x) => x.name === i.name))
  .map((i) => `${Math.min(i.cap, a.idol_goals[i.id])}× ${i.name}`)).join(', ');

/** The target as a headline, and when it comes. */
function targetText(a, r, res) {
  const t = targetOf(r, res);
  if (!t) return { title: `Farm on ${r.legs[0].build.name}`, when: null };
  if (t.kind === 'goal') return { title: goalNames(a, res.goal.goals), when: t.at < 0.5 ? 'You have enough on average: craft now.' : `Enough fragments (on average) at about ${secs(t.at)}.` };
  if (t.kind === 'level') {
    return { title: `Level ${t.level}${t.stat ? ` (+1 ${STAT_LABELS[t.stat]})` : ''}`,
      when: t.at > pathEnd(r) + 1 ? `About ${secs(t.at)} away on this path, so it comes after your bank ends.` : `At about ${secs(t.at)}.` };
  }
  return { title: `${upgradeLabel(t.id)} ${t.from}→${t.to}`, when: t.at < 1 ? 'Affordable now' : `Affordable at about ${secs(t.at)}` };
}

/** Why this path, in a few short lines. */
function whyPath(a, res) {
  const [best, ...rest] = res.paths;
  const lines = [];
  const goal = res.goal;
  if (res.aim === 'goal') {
    if (best.goalAt.avg < 0.5) return lines;
    const other = rest.filter((r) => r.saving !== best.saving).sort((x, y) => x.goalAt.avg - y.goalAt.avg)[0];
    const against = other && Number.isFinite(other.goalAt.avg) ? secs(other.goalAt.avg) : null;
    lines.push(best.saving ? `Your idol goal is close, and saving is the quickest way there${against ? `: spending ${goal.goals.filter((g) => g.avg > 0).map((g) => CURRENCY_LABELS[g.type]).join(' and ')} on upgrades first would take about ${against}` : ''}.`
      : `Your idol goal is close, and upgrades get you there sooner${against ? ` than saving from the start (about ${against})` : ''}.`);
    if (a.banked_seconds > 0 && best.goalAt.avg > a.banked_seconds + 1) lines.push(`Your bank covers the first ${secs(a.banked_seconds)}. The rest is real-time play, or your next bank.`);
    return lines;
  }
  if (res.aim === 'build') {
    const at = best.goalAt.avg;
    lines.push(!Number.isFinite(goal.save) && !Number.isFinite(at) ? 'None of your builds earns every fragment your idol goal needs yet, so this improves fragment gain.'
      : `Your idol goal is far off (about ${secs(goal.save)} if you only saved), so improving fragment gain comes first.`);
  }
  // The runner-up that's a real alternative: not the same path with a small switch added.
  const next = rest.filter((r) => !r.saving).sort((x, y) => y.score - x.score)[0];
  if (next) {
    const gap = best.score - next.score;
    lines.push(gap < 0.0075 ? `Close call: ${pathName(next)} comes out about the same (${valText('', next.score)} vs ${valText('', best.score)}).`
      : `It improves your fragment gain the most: ${valText('', best.score)} overall, against ${valText('', next.score)} for the next best (${pathName(next)}).`);
  }
  // The level, since a stat point is the other way to improve fragment gain.
  const quick = Object.entries(res.levelAt).filter(([, t]) => t != null).sort((x, y) => x[1] - y[1])[0];
  const qb = quick && D().builds.find((b) => b.id === quick[0]);
  if (qb && Number.isFinite(best.levelAt)) {
    lines.push(`Level ${res.level} comes at about ${secs(best.levelAt)} on this path`
      + (best.levelAt - quick[1] > 0.02 * quick[1] ? ` (${secs(quick[1])} on ${qb.name}).` : ', about as soon as any build gets there.')
      + ` Its stat point is worth about ${valText('', res.pointValue)} fragment gain.`);
  }
  return lines;
}

const idolNum = (x) => (Math.abs(x - Math.round(x)) < 0.05 ? fmt(Math.round(x)) : fmt(x, 1));

/** "9 Common idols (2.9 Athena, …)" lines for a set of fragments. */
function idolLines(a, frags) {
  const rows = craftable(a, frags);
  if (!rows.length) return [h('li', { class: 'muted' }, 'Not enough fragments for any idol')];
  return rows.map((r) => {
    const names = shownIdols(a, r.type).filter((i) => r.per[i.id] >= 0.05)
      .map((i) => `${idolNum(r.per[i.id])} ${i.name}`);
    const un = r.unlocks.map((u) => `${u.name} unlocks after ${u.after}`);
    return h('li', {}, h('strong', {}, typeName(r.type, `${fmt(r.crafts)} ${CURRENCY_LABELS[r.type]} idol${r.crafts > 1 ? 's' : ''}`)),
      bullets([...names, ...un, r.wasted > 0.05 ? `${idolNum(r.wasted)} with nothing left to craft` : null], 'cols'));
  });
}

/** What the fragments left at the end of a path would craft. */
function idolBlurb(r) {
  const a = D().account;
  return details('plan-idols', 'Potential craftable idols',
    h('p', { class: 'muted small' }, `On average, by the end of ${pathName(r)}`),
    h('ul', { class: 'bul' }, idolLines(a, r.plan.end.holdings)));
}

/** The idol goal on the Plan tab: the fragments it needs. */
function idolGoalCard(a) {
  const goals = idolGoals(a);
  if (!goals.length) return null;
  return foldCard('plan-goal', '', h('h2', {}, 'Idol Goal'), goals.map((g) => {
    const label = CURRENCY_LABELS[g.type], have = a.holdings[g.type] || 0;
    const wanted = shownIdols(a, g.type).filter((i) => ((a.idol_goals || {})[i.id] | 0) > idolCount(a, i))
      .map((i) => `${i.name} ${idolCount(a, i)}→${Math.min(i.cap, a.idol_goals[i.id])}`);
    return h('div', { class: 'goal-block' }, h('h3', {}, wanted.join(', '), ' ', typeName(g.type, `(${label})`)),
      bullets([g.avg > 0 ? [h('b', {}, `About ${fmt(g.avg, 1)} ${label}`), ` for ${fmt(g.crafts)} crafts`] : null,
        g.avg > 0 ? `${fmt(g.p90, 1)} ${label} or less, 90% of the time` : null,
        g.avg > 0 ? `You have ${held(have)}` : null,
        g.avg > 0 ? `Next craft costs ${fmt(craftCost(craftedFrom(typeCost(a, g.type))), 2)}` : null,
        ...g.blocked.map((b) => h('span', { class: 'warn-text' }, `${b.name}: ${b.why} first`))]));
  }));
}

/** A warning when an upgrade the next max stage unlocks would beat what the build can buy now. */
function lockedNote(o) {
  const b = o.legs[0].build, peek = (o.plan.peek || []);
  if (!peek.length) return null;
  const stage = peek[0].locked;
  return h('div', { class: 'warn small' },
    h('p', {}, h('strong', {}, `Better value opens at stage ${stage} `), info(`Stage ${stage} upgrades`, 'These beat anything the same fragments can buy now.', `Pushing to stage ${stage} is worth considering.`, 'The plan itself leaves them out.')),
    peek.map((r) => h('div', { class: 'peek' }, h('strong', {}, nameEl(r.id), ` ${r.from}→${r.to}`),
      bullets([h('b', {}, `Cost: ${cost(r.cost)}`), ...fxItems(r.fx, b.goal)], 'fx'))));
}

/** A gem upgrade that beats anything the plan buys, until it's dismissed or the tips are off. */
function gemNote(o, res, fresh) {
  const r = fresh && D().settings.gemTips !== false ? gemPick(o, res) : null;
  if (!r) return null;
  const id = `${r.id}:${r.to}`;
  if (D().settings.gemSkip === id || (D().account.upgrade_levels[r.id] | 0) !== r.from) return null;
  return h('section', { class: 'card gem-tip' },
    h('h3', {}, typeName('gems', 'Worth your gems? '), info('Gem upgrades', `These levels together add more than any one fragment upgrade in this plan, and more than your next stat point.`,
      'Digging doesn’t earn gems, so the plan never spends them. It’s your call whether they’re better used elsewhere.', 'You can turn these tips back on in Settings.')),
    h('strong', {}, nameEl(r.id), ` ${r.from}→${r.to}`),
    bullets([h('b', {}, `Cost: ${cost(r.cost)}`), ...fxItems(r.fx, o.legs[0].build.goal)], 'fx'),
    h('div', { class: 'row' },
      h('button', { class: 'small-btn', onclick: () => bought(r) }, 'Bought'),
      h('button', { class: 'secondary small-btn', onclick: () => change('Gem tip dismissed', (d) => { d.settings.gemSkip = id; }) }, 'Dismiss')),
    h('button', { class: 'link', onclick: () => change('Gem tips off', (d) => { d.settings.gemTips = false; }) }, 'Don’t suggest gem upgrades'));
}

/** What each ticked fragment counts for, as a list: "Common 12%", "Legendary 0% (from stage 17)". */
const weightItems = (a, res) => res.keys.filter((k) => k !== 'floor').map((k) => {
  const at = upgradesFrom(a, k);
  return [typeName(k), ` ${fmt(res.weights[k] * 100)}%`, at ? ` (from ${at})` : ''];
});

/** The best few paths side by side. Tap one to see its timeline. */
function pathTable(res, chosen) {
  const goal = !!res.goal, toGoal = res.aim === 'goal';
  const best = res.paths[0];
  const show = toGoal ? res.paths.slice(0, 5) : res.paths.slice();
  if (!show.includes(chosen)) show.push(chosen);
  const rare = (k) => (res.tooRare || []).includes(k);
  const goalIn = (r) => (Number.isFinite(r.goalAt.avg) ? secs(r.goalAt.avg) : 'not earned');
  return h('div', { class: 'table-wrap' }, h('table', { class: 'cmp-table path-table' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Path'), h('th', {}, toGoal ? 'Idol goal in' : 'Overall'),
      res.keys.map((k) => h('th', {}, typeName(k))), h('th', {}, toGoal ? 'Level' : `Level ${res.level} in`),
      goal && !toGoal ? h('th', {}, 'Idol goal in') : null)),
    h('tbody', {}, show.map((r) => h('tr', { class: (r === best ? 'best ' : '') + (r === chosen ? 'chosen' : ''),
      onclick: () => { planState.chosen = r.id; render(); } },
      h('td', { class: 'path-name' },
        h('button', { type: 'button', class: 'link path-pick', 'aria-pressed': r === chosen ? 'true' : 'false' }, pathName(r)),
        r === best ? h('span', { class: 'chip chip-ok' }, 'Best') : null),
      h('td', { class: 'num strong' }, toGoal ? goalIn(r) : valText('', r.score)),
      res.keys.map((k) => h('td', { class: `num${rare(k) ? ' muted' : ''}` }, rare(k) ? '–' : valText(k, r.value[k]))),
      h('td', { class: 'num' }, toGoal ? r.plan.end.level : Number.isFinite(r.levelAt) ? secs(r.levelAt) : 'never'),
      goal && !toGoal ? h('td', { class: 'num' }, goalIn(r)) : null)))));
}

/** Why the best path isn't the one with the highest Overall: a switch has to win by enough. */
function marginNote(res) {
  const [best, ...rest] = res.paths;
  if (res.aim === 'goal' || !rest.some((r) => r.score > best.score)) return null;
  return h('p', { class: 'muted small' }, `${pathName(best)} stays Best: a switch has to add at least ${fmt(SWITCH_MIN * 100, 2)}%.`);
}

/** Which builds a plan assumes you tap crosshairs on, or null. */
function tapNote(builds) {
  const names = [...new Set(builds.filter((b) => b && taps(b)).map((b) => b.name))];
  return names.length ? h('p', { class: 'muted small' }, `Tapping crosshairs on ${names.join(' and ')}`) : null;
}

function planTab() {
  const d = D(), a = d.account;
  if (!d.builds.length) return [h('section', { class: 'card' }, h('h2', {}, 'No builds yet'), h('p', { class: 'muted' }, 'Add or import a build first.'))];
  const key = planKey(a, d);
  const res = planState.result;
  const fresh = res && planState.key === key;
  const busy = planState.running === key;
  const keys = planKeys(d);
  const setKey = (k, on) => change('Plan priorities', (dd) => {
    const cur = planKeys(dd), all = planChoices(dd.account);
    dd.settings.planFor = all.filter((x) => (x === k ? on : cur.includes(x)));
    dd.settings.planSeen = all;
    if (!dd.settings.planFor.length) dd.settings.planFor = [k];
  }, { quiet: true });
  const included = planBuilds(d);

  const inputs = foldCard('plan-inputs', '',
    [h('h2', {}, 'This Bank'), h('span', { class: 'have when-shut' }, a.banked_seconds > 0 ? secs(a.banked_seconds) : 'No banked time')],
    h('div', { class: 'grid2' },
      bankField('Banked seconds', a.banked_seconds, (v) => setAcc('Banked seconds', (x) => { x.banked_seconds = v; })),
      expField(a)),
    holdingFields(a, { gems: false }),
    h('div', { class: 'field' }, h('h3', {}, 'What counts ', info('What counts', 'The plan improves everything ticked here.', 'Each fragment counts by how much of your upgrading it pays for.', 'Exp counts through the stat point the next level gives.')),
      h('div', { class: 'checks' }, idolGoals(a).length ? h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: planIdols(d),
          onchange: (e) => change(`Idol Goal: ${e.target.checked ? 'in' : 'left out of'} the Plan`, (dd) => { dd.settings.planIdols = e.target.checked; }, { quiet: true }) }), 'Idol Goal') : null,
      planChoices(a).map((k) => h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: keys.includes(k), disabled: keys.length === 1 && keys.includes(k),
          onchange: (e) => setKey(k, e.target.checked) }), KEY_LABEL[k])))),
    d.builds.length > 1 ? h('div', { class: 'field' }, h('h3', {}, 'Builds to plan'),
      h('div', { class: 'checks' }, d.builds.map((b) => h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: !b.noPlan, disabled: included.length === 1 && included[0] === b,
          onchange: (e) => change(`${b.name}: ${e.target.checked ? 'in' : 'left out of'} the Plan`, (dd) => {
            dd.builds.find((x) => x.id === b.id).noPlan = !e.target.checked; }, { quiet: true }) }), b.name)))) : null);

  if (d.follow) return followView(d, a);
  const stale = d.builds.filter((b) => needsOptimize(d.account, b));
  const out = [inputs];
  if (stale.length) out.push(h('p', { class: 'warn small' }, `Optimize ${stale.map((b) => b.name).join(' and ')} first: you’ve levelled up since.`));
  out.push(busy ? h('div', { class: 'fresh busy small' }, h('div', { id: 'plan-status' }, `${planState.progress || 'Planning…'} (${Math.round(planState.frac * 100)}%)`),
      h('div', { class: 'progress' }, h('div', { id: 'plan-bar', style: `width:${Math.round(planState.frac * 100)}%` })))
      : planState.error || fresh ? h('div', { class: `row plan-bar ${planState.error ? 'warn' : 'fresh'} small` },
        h('span', {}, planState.error ? `Planning failed: ${planState.error}`
          : `Up to date (${new Date(res.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`),
        h('button', { class: 'secondary small-btn', onclick: () => { runPaths(key, a, d); render(); } }, planState.error ? 'Try again' : 'Re-check'))
          : h('button', { class: 'hero-btn', onclick: () => { runPaths(key, a, d); render(); } }, res ? 'Update Plan' : 'Plan'));
  const goalCard = planIdols(d) ? idolGoalCard(a) : null;
  if (!res) { out.push(goalCard); return out; }

  const cls = 'card' + (fresh ? '' : ' stale');
  const best = res.paths[0];
  const chosen = res.paths.find((r) => r.id === planState.chosen) || best;
  const tg = targetText(a, best, res);
  out.push(h('section', { class: cls },
    h('p', { class: 'target-kicker' }, 'Next target'), h('h2', { class: 'target-title' }, tg.title),
    tg.when ? h('p', { class: 'target-when' }, tg.when) : null,
    h('p', { class: 'target-how' }, pathHow(best)),
    tapNote(best.legs.map((l) => d.builds.find((x) => x.id === l.build.id) || l.build)),
    bullets(whyPath(a, res), 'why small'),
    lockedNote(best)), gemNote(best, res, fresh));

  // Timeline for the chosen path.
  const p = craftsOf(chosen, a), end = Math.round(pathEnd(chosen));
  let b = d.builds.find((x) => x.id === chosen.legs[0].build.id) || chosen.legs[0].build;
  const first = splitItems(b.stats);
  const mark = (t, title, note) => ({ t, row: () => h('div', { class: 'step-row switch' }, h('div', { class: 'step-t num' }, secs(t)),
    h('div', { class: 'step-what' }, h('strong', {}, title), bullets([note], 'fx one')), h('span')) });
  const saveAt = savesFrom(chosen);
  // Things to know along the way that aren't steps.
  const marks = [saveAt && saveAt.t > 0 && saveAt.t < end ? mark(saveAt.t, `Keep your ${saveAt.names} for idols`, 'For your idol goal: no more upgrades that cost them') : null,
    a.banked_seconds > 0 && end > a.banked_seconds + 1 ? mark(a.banked_seconds, 'Your bank runs out', 'From here it’s real-time play, or your next bank') : null].filter(Boolean).sort((x, y) => x.t - y.t);
  const rows = [];
  for (const s of p.steps) {
    while (marks.length && marks[0].t < s.t) rows.push(marks.shift().row());
    if (s.type === 'switch') b = d.builds.find((x) => x.id === s.buildId) || b;
    rows.push(stepRow(s, a, b));
  }
  rows.push(...marks.map((m) => m.row()));
  const timeline = h('section', { class: cls }, h('h2', {}, `Timeline: ${pathName(chosen)}`),
    chosen !== best ? h('p', { class: 'small warn' }, 'Not the best path. ', h('button', { class: 'link', onclick: () => { planState.chosen = null; render(); } }, 'Show the best one')) : null,
    h('div', { class: 'start-on' }, h('strong', {}, `Start on ${chosen.legs[0].build.name}`), bullets(first, 'fx')),
    a.banked_seconds > 0 ? null : h('p', { class: 'muted small' }, 'No banked time: these are seconds of real-time play.'),
    rows.length ? rows : h('p', { class: 'muted' }, chosen.saving ? 'Nothing to buy: keep saving.' : 'Nothing to buy on the way.'),
    h('div', { class: 'step-row end' }, h('div', { class: 'step-t num' }, secs(end)),
      h('div', { class: 'step-what' }, h('strong', {}, chosen.toGoal && chosen.goalAt.avg <= end + 1 ? 'Idol goal reached (on average)' : p.end.level > a.arch_level ? `Level ${p.end.level} reached` : a.banked_seconds > 0 ? 'End of your bank' : 'End of the plan'),
        bullets([`Level ${p.end.level}`, `${fmt(p.end.exp)} Exp`, ...fragItems(shownFrags(a), p.end.holdings)], 'fx')), h('span')),
    a.banked_seconds > end + 1 ? h('p', { class: 'muted small' }, `Leaves about ${secs(a.banked_seconds - end)} of your bank`) : null,
    fresh && (end >= 1 || p.steps.some((s) => s.type === 'craft')) ? h('button', { class: 'hero-btn', onclick: () => startFollowing(chosen, res) }, 'Follow this plan') : null,
    idolBlurb(chosen));

  const paths = res.paths.length > 1 ? h('section', { class: cls }, h('h2', {}, 'Paths Compared ', info('Paths compared', 'Tap a path to see its timeline.', 'Overall is how much faster your fragments improve you by the end. It isn’t the other columns added up.',
      `Switching builds partway has to win by at least ${fmt(SWITCH_MIN * 100, 2)}% to be Best, since less could be luck.`, 'A dash means that fragment is too rare to measure.')),
    h('p', { class: 'muted small' }, res.aim === 'goal' ? 'Until you have the fragments for your idols, on average'
      : `Gains over the next ${secs(res.horizon)}`),
    pathTable(res, chosen), marginNote(res),
    res.aim === 'goal' ? null : details('target-help', 'What each fragment counts for', bullets(weightItems(a, res))),
    details('target-builds', 'Measured on', bullets(res.keys.map((k) => [typeName(k), `: ${res.valuers[k].name}`])))) : null;
  out.push(paths, timeline, goalCard);
  return out;
}

// ---- Following a plan (Active mode) ------------------------------------------------------------
// Buy & check in moves you along the plan with your actual numbers; anything else that changes the
// account is a deviation. Each counted check-in updates a Log entry for the session straight away.
const followUi = { running: false, recheck: null };   // background re-plan after a check-in
/** Fragment types to show while following: the account's, as far as the plan keeps track of them. */
const followFrags = (f, a) => shownFrags(a).filter((k) => fragsOf(f).includes(k));

const stepLabel = (s) => (!s ? 'nothing more in this plan' : s.type === 'buy' ? `${upgradeLabel(s.id)} ${s.from}→${s.to}`
  : s.type === 'craft' ? craftTitle(s).replace('Craft', 'craft') : s.type === 'switch' ? `switch to ${s.build}` : s.type === 'level' ? `Level ${s.level}${s.stat ? ` (+1 ${STAT_LABELS[s.stat]})` : ''}` : `a point in ${STAT_LABELS[s.stat]}`);

/** Active mode's plan for a path: its steps, and what a re-check needs to plan the rest of it. */
function followOf(account, build, plan, { horizon, level, keys, toGoal, saving }) {
  const f = { ...newFollow(account, build, craftPlan(account, plan, saving), { horizon, level }), keys, phases: plan.phases, toGoal: !!toGoal, saving: !!saving };
  // Past the end of the bank it's a new plan: from there it's real time, or your next bank.
  const cut = f.real || f.end.t <= f.base.bank + 1.5 ? f : cutAt(f, f.base.bank);
  return cut === f ? f : { ...cut, toGoal: false };
}
/** Fragments a followed plan keeps for idols ([] when it isn't on the way to an idol goal). */
const craftTypes = (f) => [...new Set((f.phases || []).flatMap((x) => x.avoid || []))];
/** What a new version of a followed plan keeps from the old one: when it started, and its Log entry. */
const keepLog = (F) => ({ started: F.started, checked: F.checked, clock: F.clock || 0, segClock: F.segClock || 0, seg: F.seg, segId: F.segId, segSteps: F.segSteps, segCraft: F.segCraft || {}, segTap: F.segTap || null });

/** The rest of a followed path, as legs to plan. (Plans followed before 2026-12-23.5 have no phases.) */
function followLegs(f) {
  const used = f.used || 0, end = f.horizon;
  const phases = f.phases || (f.switchTo ? [{ buildId: f.buildId, from: 0, to: f.switchTo.at, avoid: f.avoid }, { buildId: f.switchTo.buildId, from: f.switchTo.at, to: end, avoid: f.avoid }]
    : [{ buildId: f.buildId, from: 0, to: end, avoid: f.avoid }]);
  const switched = f.phases ? f.steps.slice(f.phasesFrom || 0, f.next).filter((s) => s.type === 'switch').length : 0;
  // On the way to an idol goal: on until there's enough for it, however long that now takes.
  const need = Object.fromEntries(craftTypes(f).length ? openGoals(D().account).map((g) => [g.type, g.avg]) : []);
  if (Object.keys(need).length) {
    return legsLeft(phases.map((x, i) => (i === phases.length - 1 ? { ...x, to: used + HORIZON_CAP } : x)), used, switched).map((x) => ({ ...x, hold: need }));
  }
  return legsLeft(phases.filter((x) => x.from < end).map((x) => ({ ...x, to: Math.min(x.to, end) })), used, switched);
}

function startFollowing(r, res) {
  const id = r.legs[0].build.id;
  change(`Following ${pathName(r)}`, (d) => {
    const x = d.builds.find((y) => y.id === id);
    d.follow = { ...followOf(d.account, x, r.plan, { horizon: Math.round(pathEnd(r)), level: res.level, keys: res.keys, toGoal: r.toGoal, saving: r.saving }),
      seg: startSnapshot(d.account, x), segId: null, segSteps: [], segCraft: {}, segTap: null };
  });
  followUi.recheck = null;
  window.scrollTo(0, 0);
}

/** The step just done was the plan's last, with no time left: leaves Active mode in that same change.
 *  An idol goal that's still open carries on, as the re-check plans the crafts left. */
function endIfOver(d) {
  const f = d.follow;
  if (planOver(f, d.account) && !(craftTypes(f).length && d.account.banked_seconds >= 1 && openGoals(d.account).length)) d.follow = null;
}

function stopFollowing(replan, label = 'Stopped following the plan') {
  change(label, (d) => { d.follow = null; });
  followUi.recheck = null;
  if (replan) { const d = D(); runPaths(planKey(d.account, d), d.account, d); }
}

const followBuild = (d) => d.follow && d.builds.find((x) => x.id === d.follow.buildId);
const followOff = (d) => { const b = followBuild(d); return !b || snapKey(d.account, b) !== d.follow.snap; };

/** "+120 sec" / "−3.20" with its %, green when better than the plan. */
function diffCell(k, x) {
  if (!x) return h('td', { class: 'num muted' }, '');
  const small = k === 'bank' ? Math.abs(x.diff) < 0.5 : k === 'xp' ? Math.abs(x.diff) < 0.5 : Math.abs(x.diff) < 0.005;
  if (small) return h('td', { class: 'num muted' }, '0');
  const tone = x.diff > 0 ? 'good' : 'bad';
  const sign = x.diff >= 0 ? '+' : '−';
  const amt = k === 'bank' ? `${sign}${fmt(Math.abs(x.diff))}` : k === 'xp' ? `${sign}${fmt(Math.abs(x.diff))}` : `${sign}${fmt(Math.abs(x.diff), 2)}`;
  return h('td', { class: `num ${tone}` }, amt, x.rel != null ? h('div', { class: 'tiny' }, `${sign}${fmt(Math.abs(x.rel) * 100, 1)}%`) : null);
}

function followView(d, a) {
  const f = d.follow;
  const b = followBuild(d);
  const off = followOff(d);
  const n = f.steps.length;
  const out = [];
  const ago = (Date.now() - Date.parse(f.checked)) / 3.6e6;

  if (off) {
    out.push(h('div', { class: 'warn small follow-bar' },
      h('p', {}, h('strong', {}, 'Deviated from the plan. '), b ? 'Something changed that wasn’t one of its steps.' : 'The build it follows is gone.'),
      h('div', { class: 'row wrap' },
        h('button', { class: 'small-btn', onclick: () => stopFollowing(true) }, 'Update plan'),
        h('button', { class: 'secondary small-btn', onclick: () => stopFollowing(false) }, 'Exit Active mode'))));
  } else {
    out.push(h('div', { class: 'fresh small row following' },
      h('span', {}, h('strong', { class: 'follow-name' }, f.build), f.next >= n ? 'All steps done' : `Step ${f.next + 1} of ${n}`),
      h('button', { class: 'secondary small-btn', onclick: () => stopFollowing(false) }, 'Exit Active mode')));
    out.push(tapNote([b]));
    if (ago > 2) {
      out.push(h('div', { class: 'warn small follow-bar' },
        h('p', {}, `Your last check-in was ${fmt(ago, ago < 10 ? 1 : 0)} hours ago. Check in before the next step.`),
        h('button', { class: 'small-btn', onclick: () => followCheckIn(null) }, 'Check in')));
    }
    if (followUi.running) out.push(h('p', { class: 'muted tiny' }, followUi.running === 'split' ? 'Checking your stat split for the plan…' : 'Re-checking the plan from your numbers…'));
    if (!followUi.running && f.split) {
      const g = f.split.gain;
      out.push(h('div', { class: 'warn small follow-bar' },
        h('p', {}, h('strong', {}, 'A better stat split: '), `${splitDiff(f.split.from, f.split.stats)} gives `,
          h('strong', {}, `${pctSigned(g.gain)} ${f.split.metric.type === 'reach' ? 'stage push' : f.split.metric.label}`),
          ` (±${fmt(g.half95 * 100, 1)}). Respec in game first, then Apply.`),
        h('div', { class: 'row wrap' },
          h('button', { class: 'small-btn', onclick: applySplit }, 'Apply'),
          h('button', { class: 'secondary small-btn', onclick: () => change('Kept the stat split', (dd) => { dd.follow.ignoredSplit = JSON.stringify(dd.follow.split.stats); dd.follow.split = null; }, { quiet: true }) }, 'Ignore'))));
    }
    if (followUi.running) { /* shown above */ } else if (f.alert) {
      out.push(h('div', { class: 'warn small follow-bar' },
        f.alert.got ? h('p', {}, h('strong', {}, `You got ${f.alert.got}! `), `Your goal is closer now${f.alert.eta == null ? '' : f.alert.eta < 1 ? ', and on average you already have enough fragments for it' : `: about ${secs(f.alert.eta)} from here on average`}. The plan has been re-checked from your numbers: switch to the new one.`)
          : h('p', {}, h('strong', {}, 'Your numbers changed the plan. '), stepLabel(f.alert.now) === stepLabel(f.alert.was) ? 'The steps after the next one are different now.' : `The next step is now ${stepLabel(f.alert.now)} (was ${stepLabel(f.alert.was)}).`),
        h('div', { class: 'row wrap' },
          h('button', { class: 'small-btn', onclick: () => change('Switched to the re-checked plan', (dd) => {
            dd.follow = { ...splice(dd.follow, dd.follow.alert.next), ...keepLog(dd.follow) };
          }) }, 'Use the new plan'),
          h('button', { class: 'secondary small-btn', onclick: () => change('Kept the plan', (dd) => { dd.follow.alert = null; }, { quiet: true }) }, 'Keep this plan'))));
    } else if (followUi.recheck === 'same') out.push(h('p', { class: 'muted tiny' }, 'Re-checked: same next step'));
    else if (followUi.recheck === 'same+split') out.push(h('p', { class: 'muted tiny' }, 'Re-checked: same next step, and your split is still best'));
    else if (followUi.recheck === 'crafted') out.push(h('p', { class: 'muted tiny' }, 'Re-planned from the idols you crafted'));
    else if (followUi.recheck === 'replanned') out.push(h('p', { class: 'muted tiny' }, 'Re-planned with the new split'));
  }

  // Your numbers at the last check-in, with how they compared with the plan.
  const Y = f.anchor ? { ...f.anchor, bank: f.base.bank - f.anchor.t } : f.last ? shown(f, f.last.actual) : { bank: f.base.bank, level: f.base.level, exp: f.base.exp, holdings: f.base.holdings };
  const dx = f.last ? diffs(f, f.last.expected, f.last.actual, f.last.from) : null;
  const expCell = Y.level !== f.base.level ? [h('div', { class: 'small' }, `Level ${Y.level}`), fmt(Y.exp)] : fmt(Y.exp);
  const frags = followFrags(f, a);
  const res = h('div', { class: 'table-wrap' }, h('table', { class: 'res-table' },
    h('thead', {}, h('tr', {}, [f.real ? 'Played sec' : 'Banked sec', typeName('xp'), ...frags.map((k) => typeName(k))].map((x) => h('th', { class: 'num' }, x)))),
    h('tbody', {},
      h('tr', {}, h('td', { class: 'num' }, fmt(f.real ? (f.used || 0) : Y.bank)), h('td', { class: 'num' }, expCell),
        frags.map((k) => h('td', { class: 'num' }, held(Y.holdings[k])))),
      dx ? h('tr', { class: 'diff' }, ['bank', 'xp', ...frags].map((k) => diffCell(k, dx[k]))) : null)));

  const used = f.used || 0;   // step times are shown from the last check-in
  const t0 = Date.parse(f.checked) - used * 1000;   // clock time at the plan's start
  const over = planOver(f, a);
  const quick = off ? 0 : buysNow(f, a);   // steps to buy on the spot, no check-in
  const rows = f.steps.map((s, i) => {
    const done = i < f.next, now = i === f.next && !off;
    const label = s.type === 'buy' ? (i < f.next + quick ? 'Buy' : 'Buy & check in') : s.type === 'craft' ? 'Craft & check in' : s.type === 'switch' ? 'Switch & check in' : s.type === 'level' ? 'Level up & check in' : 'Placed';
    const clock = f.real && !done ? h('div', { class: 'tiny muted' }, `~${new Date(t0 + s.t * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`) : null;
    return h('div', { class: `step-row ${s.type === 'switch' ? 'switch' : ''} ${done ? 'done' : ''}` }, h('div', { class: 'step-t num' }, done ? '' : s.t - used < 0.5 ? 'now' : secs(s.t - used), clock),
      h('div', { class: 'step-what' },
        h('strong', {}, s.type === 'buy' ? [nameEl(s.id), ` ${s.from}→${s.to}`] : s.type === 'craft' ? craftTitle(s) : s.type === 'switch' ? `Switch to ${s.build}` : s.type === 'level' ? `Level ${s.level}` : `Place a point in ${STAT_LABELS[s.stat]}`),
        bullets([...(s.type === 'switch' ? [`Respec from ${s.from} (free)`, ...splitItems((d.builds.find((y) => y.id === s.buildId) || { stats: {} }).stats)]
          : s.type === 'buy' ? [h('b', {}, `Cost: ${cost(s.cost)}`)] : s.type === 'craft' ? craftNote(s) : s.type === 'level' && s.stat ? [h('b', {}, `+1 ${STAT_LABELS[s.stat]}`)] : []),
        ...(s.fx ? fxItems(s.fx, b && b.goal) : [])], 'fx')),
      done ? h('span', { class: 'done-tick' }, '✓ Done')
        : h('button', { class: (now ? '' : 'secondary ') + 'small-btn', disabled: !now,
          onclick: () => (s.type === 'point' ? followPlaced(i) : quick ? followBuy() : followCheckIn(i)) }, label));
  });

  out.push(h('section', { class: 'card' + (off ? ' stale' : '') },
    h('h2', {}, `Timeline: ${f.build}`),
    h('h3', { class: 'center' }, f.last ? 'Your numbers vs the plan ' : 'Your numbers ', info('Your numbers', 'The top row is your numbers at your last check-in.', 'Under them is how far ahead or behind the plan you are.', 'Going past a step doesn’t count against you.', 'Step times count from your last check-in.')),
    res,
    f.real ? h('p', { class: 'muted small' }, 'No banked time: these are seconds of real-time play.') : null,
    rows.length ? rows : h('p', { class: 'muted' }, 'Nothing to buy on the way.'),
    h('div', { class: 'step-row end' }, h('div', { class: 'step-t num' }, secs(Math.max(0, f.horizon - used))),
      h('div', { class: 'step-what' }, h('strong', {}, f.toGoal ? 'Idol goal reached (on average)' : f.end.level > f.base.level ? `Level ${f.end.level} reached` : f.real ? 'End of the plan' : 'End of your bank'),
        bullets([`Level ${f.end.level}`, `${fmt(f.end.exp)} Exp`, ...fragItems(frags, f.end.holdings)], 'fx')),
      // Steps done, but time left to use: your numbers will change once more.
      f.next >= n && !over ? h('button', { class: 'small-btn', disabled: off, onclick: () => followCheckIn('end') }, 'Check in & finish') : h('span')),
    h('div', { class: 'row wrap' },
      h('button', { class: 'secondary small-btn', disabled: off, onclick: () => followCheckIn(null) }, 'Check in'),
      f.next < n ? h('button', { class: 'secondary small-btn', disabled: off || !!followUi.running, onclick: () => recheckFollow() }, 'Re-check plan') : null,
      over ? h('button', { class: 'small-btn', onclick: () => stopFollowing(false, 'Plan complete') }, 'Plan Complete') : null,
      h('button', { class: 'secondary small-btn', onclick: () => stopFollowing(false) }, 'Exit Active mode'))));
  return out;
}

function followPlaced(i) {
  change(`Placed a point in ${STAT_LABELS[D().follow.steps[i].stat]}`, (d) => {
    const F = d.follow, b = d.builds.find((x) => x.id === F.buildId);
    b.stats[F.steps[i].stat] += 1;
    F.next = i + 1;
    F.snap = snapKey(d.account, b);
    endIfOver(d);
  });
  if (!D().follow) toast('Plan complete!');
}

/** Buys a step you can afford right now: no check-in, as nothing else has changed. */
function followBuy() {
  const s = D().follow.steps[D().follow.next];
  change(`Bought ${upgradeLabel(s.id)} ${s.to} for ${cost(s.cost)}`, (d) => {
    d.follow = buyStep(d.follow, d.account);
    d.account.updated_at = new Date().toISOString();
    d.follow.snap = snapKey(d.account, followBuild(d));
    endIfOver(d);
  });
  if (!D().follow) { toast('Plan complete!'); return; }
  // Re-check once the last of them is bought. One already running was for the numbers before this.
  if (followUi.running) followUi.again = true;
  else if (!buysNow(D().follow, D().account)) recheckFollow();
}

/** Buy & check in (step i), or a check-in between steps (i = null). */
function followCheckIn(i) {
  const d = D(), a = d.account, f = d.follow;
  const end = i === 'end';   // the end of the stretch: final numbers, then plan the next target
  const s = i == null || end ? null : f.steps[i];
  const at = s || end;
  const done = s ? i + 1 : end ? f.steps.length + 1 : f.next;
  const P = points(f);
  const spent = { ...P[done].spent };
  // No bank: seconds played comes from the clock since the last check-in.
  const played = f.real ? Math.round((f.used || 0) + Math.max(0, Date.now() - Date.parse(f.checked)) / 1000) : null;
  const pre = f.real ? shown(f, at ? (played > expectedAt(f, done).t ? expectedAt(f, done, played) : expectedAt(f, done)) : expectedAt(f, f.next, played))
    : at ? shown(f, expectedAt(f, done))
      : { bank: a.banked_seconds || 0, level: a.arch_level, exp: a.current_exp || 0, holdings: Object.fromEntries(FRAG_KEYS.map((k) => [k, a.holdings[k] || 0])) };
  const v = { bank: f.real ? 0 : gameBank(Math.max(0, Math.round(pre.bank))), played, level: pre.level, exp: Math.round(pre.exp * 100) / 100,
    holdings: Object.fromEntries(followFrags(f, a).map((k) => [k, gameFrag(Math.max(0, pre.holdings[k]))])) };
  // Crafting: how many of each idol you own now, only for the types in the goal.
  const craft = s && s.type === 'craft' ? s : null;
  const idolTypes = craft || end ? craftTypes(f).filter((t) => (craft && craft.idol === t) || wantedIdols(a, t).length) : [];
  if (craft && !(craft.idol in v.holdings)) v.holdings[craft.idol] = Math.max(0, Math.round((craft.left || 0) * 100) / 100);
  const holdKeys = Object.keys(v.holdings), planned = { ...v.holdings }, typed = new Set(), inputs = {};
  const idols = idolTypes.map((type) => {
    const n = craft && craft.idol === type ? craft.n : 0;
    const list = shownIdols(a, type).filter((i) => idolCount(a, i) > 0 || idolState(a, i, typeTotal(a, type) + Math.max(n, 5)).open);
    return { type, n, n0: craftedFrom(typeCost(a, type)), list, own: Object.fromEntries(list.map((i) => [i.id, idolCount(a, i)])), cost: null, el: h('div', { class: 'idol-check' }) };
  });
  const gained = (g) => g.list.reduce((t, i) => t + g.own[i.id] - idolCount(a, i), 0);
  /** Crafted since the last check-in: from the craft cost if you typed it (tokens don't raise it), else from the counts. */
  const craftedNow = (g) => Math.max(0, g.cost != null ? craftedFrom(g.cost) - g.n0 : gained(g));
  function idolRows(g) {
    const label = CURRENCY_LABELS[g.type], got = gained(g), n = craftedNow(g);
    // The fragments left follow how many you crafted, until you type them yourself.
    if (!typed.has(g.type)) {
      const left = Math.max(0, planned[g.type] + (n || !g.n ? craftSpend(a, g.type, g.n) - craftSpend(a, g.type, n) : 0));
      v.holdings[g.type] = gameFrag(left);
      if (inputs[g.type]) inputs[g.type].value = v.holdings[g.type];
    }
    const costIn = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: 1, value: g.cost ?? Math.round(craftCost(g.n0 + n) * 100) / 100 });
    costIn.addEventListener('change', () => { const x = parseFloat(costIn.value); g.cost = x > 0 ? x : null; idolRows(g); check(); });
    put(g.el, h('p', { class: 'small' }, h('strong', {}, `${label} idols you own now `),
      h('span', { class: 'muted' }, g.n ? `(${got} of ${g.n} new entered)` : got ? `(${got} new)` : '(change any you crafted)')),
    h('div', { class: 'grid2' }, g.list.map((i) => {
      const was = idolCount(a, i), want = (a.idol_goals || {})[i.id] | 0;
      return h('div', { class: 'field' }, h('span', {}, i.name, want > 0 ? h('span', { class: 'muted tiny' }, ` goal ${Math.min(i.cap, want)}`) : null, g.own[i.id] !== was ? h('span', { class: 'good tiny' }, ` +${g.own[i.id] - was}`) : null),
        stepper(g.own[i.id], (x) => { g.own[i.id] = x; idolRows(g); check(); }, { min: was, max: i.cap, label: i.name }));
    }), h('label', { class: 'field' }, h('span', {}, `Next ${label} craft cost`), costIn)));
  }
  // The plan carries on from your numbers at the last check-in, so that's where both start.
  const prevA = f.anchor ? P[f.anchor.done] : expectedAt(f, 0);
  const bankRow = () => h('label', { class: 'field big-field' }, h('span', {}, 'Banked seconds'), bankInput(v.bank, { onInput: (x) => { v.bank = Math.max(0, x); check(); reTap(); } }));
  const field = (label, get, set, int) => {
    const input = h('input', { type: 'number', inputmode: int ? 'numeric' : 'decimal', step: int ? 1 : 'any', min: 0, value: get() });
    input.addEventListener('input', () => { const x = int ? parseInt(input.value, 10) : parseFloat(input.value); if (Number.isFinite(x)) { set(Math.max(0, x)); check(); } });
    const el = h('label', { class: 'field big-field' }, h('span', {}, label), input);
    el.input = input;
    return el;
  };
  const holdField = (k) => {
    const el = field(typeName(k), () => v.holdings[k], (x) => { v.holdings[k] = x; typed.add(k); }, false);
    inputs[k] = el.input;
    return el;
  };
  const warnEl = h('p', { class: 'warn small', hidden: true });
  const countBox = h('input', { type: 'checkbox', checked: true });
  let touched = false;
  countBox.addEventListener('change', () => { touched = true; });
  let A = null, E = null, rt = null, okBtn = null;
  // What gets saved: your numbers, or the plan's own where the game's rounding hides any difference.
  let real = v;
  // Crosshairs tapped since the last check-in, and what they'd earn on top of the plan (null: not worked out).
  const tap = { tapped: null, missed: null, boost: null, busy: 0, pending: false };
  const legSeconds = () => Math.max(0, A.t - prevA.t);
  const wholeBox = h('input', { type: 'checkbox' });
  let wholeSet = false;
  wholeBox.addEventListener('change', () => { wholeSet = true; });
  const tapNoteEl = h('p', { class: 'muted tiny' });
  function reTap() {
    const secsHere = legSeconds(), share = shareOf(tap.tapped || 0, secsHere), id = ++tap.busy;
    // You were most likely watching if you saw at least half of what the simulation has.
    if (!wholeSet) wholeBox.checked = secsHere > 0 && ((tap.tapped || 0) + (tap.missed || 0)) * CROSSHAIR_SECONDS >= 0.5 * secsHere;
    if (tap.tapped == null || !(secsHere > 0)) { tap.boost = null; tap.pending = false; clearTimeout(tap.timer); tapNoteEl.textContent = tap.tapped == null ? '' : 'No time has passed since your last check-in, so there’s nothing to compare these with.'; check(); return; }
    tapNoteEl.textContent = 'Working out what they earned…';
    tap.pending = true;   // Done waits for it, so your numbers are compared fairly
    check();
    clearTimeout(tap.timer);
    tap.timer = setTimeout(async () => {
      try {
        const boost = await tapBoost(getPool(), a, followBuild(d), share, PLAN_SEEDS);
        if (id !== tap.busy) return;
        tap.boost = boost;
        const x = (boost.xp - 1) * 100;
        tapNoteEl.textContent = `${fmt(tap.tapped)} in ${secs(secsHere)}: about ${x < 0 ? '−' : '+'}${fmt(Math.abs(x), 1)}% Exp against the plan`;
      } catch (e) { if (id === tap.busy) { tap.boost = null; tapNoteEl.textContent = e instanceof Cancelled ? '' : `Couldn’t work out what they earned: ${e.message}`; } }
      if (id === tap.busy) { tap.pending = false; check(); }
    }, 400);
  }
  const tapField = (label, k) => {
    const input = h('input', { type: 'number', inputmode: 'numeric', min: 0, step: 1, value: '' });
    input.addEventListener('input', () => { const x = parseInt(input.value, 10); tap[k] = Number.isFinite(x) ? Math.max(0, x) : null; reTap(); });
    return h('label', { class: 'field' }, h('span', {}, label), input);
  };
  const tapEl = h('details', { class: 'tap-in', open: taps(followBuild(d)) }, h('summary', {}, 'Crosshairs you tapped'),
    h('div', { class: 'grid2' }, tapField('Tapped', 'tapped'), tapField('Missed (if you counted)', 'missed')),
    h('label', { class: 'choice' }, wholeBox, h('span', {}, 'I was watching the whole time ', info('Watching the whole time', 'Tick this if you saw nearly every crosshair since your last check-in.', 'Then the count also improves your crosshair rate.', 'Tapping now and then would make your rate look too low.'), h('div', { class: 'muted tiny' }, 'Counts towards your crosshair rate'))),
    tapNoteEl);
  function check() {
    for (const g of idols) if (g.type in spent) spent[g.type] = P[done].spent[g.type] + craftSpend(a, g.type, craftedNow(g)) - (g.n ? craft.cost.amount : 0);
    // Nothing entered yet: Done waits for what you crafted.
    if (okBtn) okBtn.disabled = tap.pending || (!!craft && !idols.some((g) => g.n && gained(g) > 0));
    // Banked time first (it says how much of the plan to compare with), then the fragments.
    const bank = f.real ? v.bank : settleBank(v.bank, Math.max(0, Math.round(pre.bank)));
    A = actualPoint(f, { ...v, bank }, spent);
    // Overshot the step (more bank used than planned)? Compare at the time you actually used, so the
    // extra time's earnings don't read as being ahead. Bought early? Compare at the step itself.
    const atStep = at ? expectedAt(f, done) : null;
    E = !at ? expectedAt(f, f.next, A.t) : A.t > atStep.t ? expectedAt(f, done, A.t) : atStep;
    if (tap.boost) E = boosted(prevA, E, tap.boost);
    real = { ...v, bank, holdings: Object.fromEntries(Object.entries(v.holdings).map(([k, x]) => [k,
      k in E.gross ? Math.max(0, Math.round((settleFrag(x + spent[k], E.gross[k], x) - spent[k]) * 100) / 100) : x])) };
    A = actualPoint(f, real, spent);
    rt = realTimeGains(f, prevA, prevA, E, A);
    warnEl.hidden = !rt;
    if (rt && tap.tapped == null) tapEl.open = true;
    if (rt) warnEl.textContent = `You gained more ${rt.key === 'xp' ? 'Exp' : CURRENCY_LABELS[rt.key]} (${fmt(rt.actual, rt.key === 'xp' ? 0 : 2)}) than ${fmt(Math.max(0, A.t - prevA.t))} sec of banked time should give (about ${fmt(rt.expected, rt.key === 'xp' ? 0 : 2)}). ${tap.boost ? 'That’s more than the crosshairs you tapped explain, so it looks like the game also ran in real time. This one is left out of the Log.' : 'Did you tap crosshairs? Enter them below. If not, it looks like the game also ran in real time, and this one is left out of the Log.'}`;
    if (!touched) countBox.checked = !rt;
  }
  const body = h('div', { class: 'follow-dlg' },
    end ? h('p', { class: 'small' }, 'Enter your final numbers. Then you leave Active mode.') : null,
    h('p', { class: 'small muted' }, at || f.real ? 'What the plan expects. Change any that differ.' : 'Your numbers now.'),
    craft ? h('p', { class: 'small' }, `${craftTitle(craft)} in game for ${cost(craft.cost)}, then tap ▲ on the ones you got. Stop early if you reach your goal.`) : null,
    idols.map((g) => g.el),
    h('div', { class: 'grid2' },
      f.real ? field('Seconds played (since you started)', () => v.played, (x) => { v.played = x; reTap(); }, true)
        : bankRow(),
      field('Arch level', () => v.level, (x) => { v.level = Math.max(1, x); }, true)),
    field(typeName('xp', 'Current Exp'), () => Math.floor(v.exp), (x) => { v.exp = x; }, false),
    inRows(holdKeys.map(holdField)),
    warnEl, tapEl,
    h('label', { class: 'choice' }, countBox, h('span', {}, 'Count in the Log')));
  idols.forEach(idolRows);
  check();
  const title = craft ? `${craftTitle(craft)}: check in` : end ? 'Plan complete: check in' : !s ? 'Check in' : s.type === 'switch' ? `Switched to ${s.build}: check in` : s.type === 'level' ? `Level ${s.level}: check in` : `Bought ${upgradeLabel(s.id)} ${s.to}: check in`;
  const answer = dialog(title, body, [{ label: 'Cancel', value: '' }, { label: 'Done', value: 'ok', primary: true }]);
  okBtn = body.closest('dialog').querySelector('button[value="ok"]');
  check();
  answer.then((r) => {
    if (r !== 'ok') return;
    check();
    const w = real, leg = legSeconds();
    // Idols you were after, and whether that meets every goal crafting can reach.
    const got = idols.flatMap((g) => wantedIdols(a, g.type).filter((x) => (g.own[x.i.id] ?? 0) > x.have).map((x) => `${x.i.name} (${g.own[x.i.id]} of ${x.want})`));
    const hadGoal = idols.length > 0 && openGoals(a).length > 0;
    const offPlan = idols.some((g) => g.n && craftedNow(g) !== g.n);
    const counted = countBox.checked;
    const now = new Date().toISOString();
    change(end ? 'Checked in at the end of the plan' : s ? `Checked in: ${stepLabel(s)}` : 'Checked in', (dd) => {
      const x = dd.account, F = dd.follow, bb = dd.builds.find((y) => y.id === F.buildId);
      if (v.level > x.arch_level) for (const y of dd.builds) if (y.id !== bb.id) y.reoptimize = true;
      x.banked_seconds = w.bank; x.arch_level = v.level; x.current_exp = v.exp;
      for (const k of holdKeys) x.holdings[k] = w.holdings[k];
      for (const g of idols) {
        for (const i of g.list) {
          if (i.ext != null) x.external_levels = { ...x.external_levels, [i.ext]: g.own[i.id] };
          else x.idols = { ...(x.idols || {}), [i.id]: g.own[i.id] };
        }
        const n = craftedNow(g);
        if (n > 0) x.idol_costs = { ...(x.idol_costs || {}), [g.type]: g.cost ?? Math.round(craftCost(g.n0 + n) * 100) / 100 };
        F.segCraft = { ...(F.segCraft || {}), [g.type]: ((F.segCraft || {})[g.type] || 0) + craftSpend(a, g.type, n) };
      }
      if (s && s.type === 'buy') x.upgrade_levels[s.id] = Math.max(x.upgrade_levels[s.id] | 0, s.to);
      if (s && s.type === 'level' && s.stat) bb.stats[s.stat] += 1;
      x.updated_at = now;
      F.next = done;
      // Crosshairs: this stretch's count, and (watched all the way) one more for your rate.
      if (leg > 0) {
        const T = F.segTap || { any: 0, tapped: 0, seconds: 0 };
        F.segTap = { any: T.any + (tap.tapped || 0), known: T.known || tap.tapped != null, seconds: T.seconds + leg,
          tapped: T.tapped + (tap.tapped ?? (taps(bb) ? tapShare(a) * leg / CROSSHAIR_SECONDS : 0)) };
        if (tap.tapped != null) {
          dd.crosshairs.push({ id: newId(), date: now.slice(0, 10), source: 'checkin', build: bb.name, seconds: Math.round(leg), tapped: tap.tapped, missed: tap.missed, whole: wholeBox.checked });
          useCounts(dd);
        }
      }
      F.last = { expected: E, actual: A, from: prevA, at: now, step: i, counted };
      F.checked = now;
      F.clock = (F.clock || 0) + Math.max(0, A.t - (F.used || 0));
      F.used = A.t;
      F.alert = null;
      // The done step says what you really crafted.
      const made = craft ? idols.find((g) => g.n) : null, n = made ? craftedNow(made) : 0;
      if (n > 0) F.steps[i] = { ...F.steps[i], n, cost: { ...craft.cost, amount: craftSpend(a, made.type, n) } };
      if (!end) Object.assign(F, rebase(F, done, { t: A.t, level: v.level, exp: v.exp, holdings: w.holdings }));
      const label = end ? 'end of the plan' : s ? stepLabel(s) : 'check-in';
      if (counted) {
        F.segSteps = [...(F.segSteps || []), { label, seconds: A.t, expected: shown(F, E), actual: { bank: w.bank, level: v.level, exp: v.exp, holdings: { ...w.holdings } } }];
        const entry = finishEntry(F.seg, x, bb, { banked: w.bank, level: v.level, exp: v.exp, holdings: { ...w.holdings }, crafted: F.segCraft },
          `Active mode: ${F.segSteps.length} check-in${F.segSteps.length > 1 ? 's' : ''} (${F.segSteps.map((z) => z.label).join(', ')})`);
        if (F.real) entry.seconds = Math.round(F.clock - (F.segClock || 0));   // real-time play, not bank
        entry.id = F.segId || entry.id;
        entry.follow = F.segSteps;
        if (F.segTap && F.segTap.known) {
          // Predicted with what you really tapped, instead of what the build assumes.
          const share = shareOf(F.segTap.tapped, F.segTap.seconds);
          entry.tapped = F.segTap.any;
          entry.state = withTaps(entry.state, a, share);
          if (entry.end_state) entry.end_state = withTaps(entry.end_state, a, share);
        }
        F.segId = entry.id;
        const at = dd.log.findIndex((e) => e.id === entry.id);
        if (at >= 0) dd.log[at] = entry; else dd.log.push(entry);
      } else {
        // Left out: the next Log entry starts from these numbers.
        F.seg = startSnapshot(x, bb); F.segId = null; F.segSteps = []; F.segCraft = {}; F.segTap = null; F.segClock = F.clock;
      }
      if (s && s.type === 'switch') {
        // A different build from here, so the Log starts a new entry for it.
        const to = dd.builds.find((y) => y.id === s.buildId);
        F.buildId = to.id; F.build = to.name; F.switchTo = null; F.split = null;
        F.seg = startSnapshot(x, to); F.segId = null; F.segSteps = []; F.segCraft = {}; F.segTap = null; F.segClock = F.clock;
        F.snap = snapKey(x, to);
      } else F.snap = snapKey(x, bb);
      if (s) endIfOver(dd);
    });
    const over = !D().follow;
    if (counted || over) toast(`${over ? 'Plan complete! ' : ''}Checked in${counted ? ' and saved to the Log' : ''}`);
    // The goal is met: the same as finishing the plan.
    if (hadGoal && !openGoals(D().account).length) { stopFollowing(true); toast('Idol goal reached! Planning your next target.'); }
    else if (end) stopFollowing(false, 'Plan complete');
    else if (over) window.scrollTo(0, 0);
    else recheckFollow({ got: got.join(' and '), adopt: offPlan && !got.length ? 'crafted' : false });
  });
}

/** Smallest split gain worth offering mid-plan (relative; points of chance for stage push). */
const SPLIT_MIN_GAIN = 0.01;

/**
 * Re-plans from your numbers in the background; speaks up only if the next step changed. Then
 * checks the followed build's stat split (purchases like Flat Damage can make some points worth
 * moving) and offers a clearly better one. With adopt, the new plan replaces the old one at once.
 */
async function recheckFollow({ adopt = false, got = '' } = {}) {
  const d = D(), f = d.follow, b = followBuild(d);
  if (!f || !b || followUi.running) return;
  const used = f.used || 0;
  // To an idol goal, it's as long as the crafts take (or the bank lasts).
  const goal = craftTypes(f).length > 0 && openGoals(d.account).length > 0;
  // Otherwise to the level-up it was planned to, whenever that now comes (or the end of the bank).
  const toLevel = !goal && d.account.arch_level < f.level;
  const remaining = goal ? (f.real ? HORIZON_CAP : d.account.banked_seconds || 0) : f.horizon - used;
  if (!(remaining > 1)) return;
  const acc = d.account;
  const unchanged = () => { const cur = D().follow; return cur && cur.started === f.started && cur.snap === f.snap ? cur : null; };
  followUi.running = 'plan'; followUi.recheck = null;
  if (ui.tab === 'plan') render();
  try {
    if (adopt || got || f.next < f.steps.length) {
      // The rest of the same path: this build, then the switch if it's still to come.
      const legs = followLegs(f).filter((l) => d.builds.some((y) => y.id === l.buildId));
      if (!legs.length || legs[0].buildId !== b.id) legs.unshift({ buildId: b.id, seconds: legs.length ? 0 : remaining, avoid: [] });
      legs[legs.length - 1].seconds += 1;   // so something landing exactly on the end is included
      const keys = f.keys || planKeys(d);
      const all = [...new Set([b, ...legs.map((l) => d.builds.find((y) => y.id === l.buildId)), ...planBuilds(d)])];
      const ctx = await planContext(getPool(), acc, all, { keys, rateSeeds: PLAN_SEEDS, maxSeeds: PLAN_SEEDS });
      const p = toLevel ? await planToLevel(ctx, legs, f.level, f.real ? HORIZON_CAP : d.account.banked_seconds || remaining) : await planLegs(ctx, legs);
      const cur = unchanged();
      if (!cur) return;   // something changed meanwhile
      const next = followOf(acc, b, p, { horizon: goal || toLevel ? Math.round(p.end.t) : remaining, level: cur.level, keys, toGoal: goal && p.reachedAt != null, saving: f.saving });
      const now = next.steps[0] || null, was = cur.steps[cur.next] || null;
      if (adopt) {
        change(adopt === 'crafted' ? 'Re-planned from your crafts' : 'Re-planned with the new split', (dd) => {
          dd.follow = { ...splice(dd.follow, next), ...keepLog(dd.follow), split: null };
        }, { quiet: true, background: true });
        f.snap = D().follow.snap;
        followUi.recheck = adopt === 'crafted' ? 'crafted' : 'replanned';
      } else if (!got && sameNext(next.steps, cur.steps.slice(cur.next), sameStep)) {
        // The same way on: take its times and the steps after, which come from your numbers.
        change('Re-checked the plan', (dd) => { dd.follow = { ...splice(dd.follow, next), ...keepLog(dd.follow) }; }, { quiet: true, background: true });
        followUi.recheck = 'same';
      }
      else change('Re-checked the plan', (dd) => { dd.follow.alert = { now, was, next, ...(got ? { got, eta: goal && p.reachedAt != null ? p.end.t : null } : {}) }; }, { quiet: true, background: true });
    }
    if (adopt) return;   // the split was just chosen
    // The stat split: only moves that are clear and worth at least SPLIT_MIN_GAIN.
    followUi.running = 'split';
    if (ui.tab === 'plan') render();
    const o = await optimize(getPool(), acc, b, b.goal, { starts: [], maxSeeds: PLAN_SEEDS, timeLimitMs: 60000 });
    if (!unchanged()) return;
    // Not again for a split you've already turned down.
    const worth = o.gain && o.clear && o.gain.gain >= SPLIT_MIN_GAIN && D().follow.ignoredSplit !== JSON.stringify(o.best);
    change('Checked the stat split', (dd) => {
      dd.follow.split = worth ? { stats: { ...o.best }, from: { ...o.start }, gain: o.gain, goal: b.goal,
        metric: { type: o.metric.type, label: o.metric.label } } : null;
    }, { quiet: true, background: true });
    if (!worth && followUi.recheck === 'same') followUi.recheck = 'same+split';
  } catch (e) {
    if (!(e instanceof Cancelled)) console.error('Re-check failed', e);
  } finally {
    followUi.running = false;
    const again = followUi.again;
    followUi.again = false;
    if (again && D().follow) recheckFollow({ adopt, got });
    else if (ui.tab === 'plan') render();
  }
}

/** Moves the followed build to the suggested split, starts a new Log entry, and re-plans. */
function applySplit() {
  change('Moved stat points for the plan', (dd) => {
    const F = dd.follow, bb = dd.builds.find((y) => y.id === F.buildId);
    bb.stats = { ...F.split.stats }; bb.reoptimize = false; bb.made_at_level = dd.account.arch_level;
    F.split = null; F.alert = null;
    // A different build from here: the Log entry so far stays as it is; a new one starts now.
    F.seg = startSnapshot(dd.account, bb); F.segId = null; F.segSteps = []; F.segCraft = {}; F.segTap = null; F.segClock = F.clock || 0;
    F.snap = snapKey(dd.account, bb);
  });
  recheckFollow({ adopt: true });
}

// ---- Results log -----------------------------------------------------------------------------
const logPreds = new Map();   // entry id → prediction (or 'pending')
let logSeeding = false;

async function seedLog() {
  if (logSeeding) return;
  logSeeding = true;
  try {
    const rows = await fetch(new URL('../data/validation.json', import.meta.url)).then((r) => r.json());
    change('Added the validation rows', (d) => {
      const have = new Set(d.log.map((e) => e.id));
      d.log.push(...rows.filter((e) => !have.has(e.id)));
      d.settings.logSeeded = true;
    }, { quiet: true });
  } catch (e) { toast(`Couldn’t load the validation rows: ${e.message}`); }
  logSeeding = false;
}

function queuePredictions() {
  const n = D().settings.rateSeeds;
  for (const e of D().log) {
    const k = `${e.id}|${n}`;
    if (logPreds.has(k)) continue;
    logPreds.set(k, 'pending');
    predict(getPool(), e, n).then((p) => { logPreds.set(k, p); if (ui.tab === 'log') render(); })
      .catch((err) => { logPreds.set(k, { error: err.message }); if (ui.tab === 'log') render(); });
  }
}
const predOf = (e) => { const p = logPreds.get(`${e.id}|${D().settings.rateSeeds}`); return p && p !== 'pending' && !p.error ? p : null; };

const ratioText = (r) => (r == null ? '–' : `${fmt(r * 100, 1)}%`);

function trackCard(a, d) {
  const open = d.logOpen;
  if (!open) {
    const b = activeBuild();
    return h('section', { class: 'card' }, h('h2', {}, 'Track a Bank ', info('Track a bank', 'Enter your numbers first, then start and spend your bank.', 'Tap Bought in the app as you buy.', 'Then enter where you ended up.', 'Following a plan does all this for you.')),
      h('label', { class: 'field' }, h('span', {}, 'Build you’ll run'),
        h('select', { onchange: (e) => change('Switched build', (dd) => { dd.activeBuildId = e.target.value; }, { quiet: true }) },
          d.builds.map((x) => h('option', { value: x.id, selected: b && x.id === b.id }, x.name)))),
      h('button', { disabled: !b || !(a.banked_seconds > 0), onclick: () => change(`Started tracking ${b.name}`, (dd) => { dd.logOpen = startSnapshot(dd.account, b); }) },
        a.banked_seconds > 0 ? `Start with ${secs(a.banked_seconds)} banked` : 'Enter your banked seconds first'));
  }
  const b = d.builds.find((x) => x.id === open.buildId);
  const end = { banked: a.banked_seconds, level: a.arch_level, exp: a.current_exp || 0,
    holdings: Object.fromEntries(shownFrags(a).map((k) => [k, a.holdings[k] || 0])) };
  const bought = purchasesSince(open, a);
  const form = h('div', {},
    h('div', { class: 'grid2' },
      bankField('Banked seconds left', end.banked, (v) => setAcc('Banked seconds', (x) => { x.banked_seconds = v; })),
      bigField('Arch level', end.level, (v) => setAcc('Level', (x) => { x.arch_level = Math.max(1, v); }))),
    bigField(typeName('xp', 'Current Exp'), Math.floor(end.exp), (v) => setAcc('Exp', (x) => { x.current_exp = Math.max(0, v); }), { help: h('span', { class: 'muted tiny' }, `of ${fmt(expToNext(end.level))}`) }),
    inRows(shownFrags(a).map((k) => bigField(typeName(k), gameFrag(end.holdings[k]),
      (v) => setAcc(`${CURRENCY_LABELS[k]} held`, (x) => { x.holdings[k] = Math.max(0, v); }), { decimals: true }))));
  const noteEl = h('input', { type: 'text', placeholder: 'Note (optional)', class: 'note-input' });
  return h('section', { class: 'card' }, h('h2', {}, `Tracking ${open.build}`),
    h('h3', {}, 'Started with'),
    bullets([secs(open.banked), `Level ${open.level}`, `${fmt(open.exp)} Exp`, ...fragItems(shownFrags(a).filter((k) => open.holdings[k] != null), open.holdings), new Date(open.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })], 'cols small'),
    h('h3', {}, 'Where you are now'),
    form,
    bought.length ? h('div', {}, h('h3', {}, 'Bought'), bullets(bought.map((p) => `${upgradeLabel(p.id)} ${p.from}→${p.to}${p.cost ? ` (${cost(p.cost)})` : ''}`), 'small')) : null,
    noteEl,
    h('div', { class: 'row wrap' },
      h('button', { disabled: !(open.banked - end.banked > 0), onclick: () => {
        const entry = finishEntry(open, a, b || { name: open.build, stats: open.stats, tap: open.tap }, end, noteEl.value.trim());
        change('Saved a result', (dd) => { dd.log.push(entry); dd.logOpen = null; });
      } }, open.banked - end.banked > 0 ? `Save result (${secs(open.banked - end.banked)} used)` : 'Lower your banked seconds to save'),
      h('button', { class: 'secondary', onclick: () => change('Stopped tracking', (dd) => { dd.logOpen = null; }) }, 'Discard')));
}

function quickForm(a, d) {
  const b = activeBuild();
  const v = { seconds: 0, startLevel: a.arch_level, startExp: 0, endLevel: a.arch_level, endExp: 0, ...Object.fromEntries(FRAG_KEYS.map((k) => [k, null])) };
  const f = (label, k, opts = {}) => h('label', { class: 'field' }, h('span', {}, label),
    h('input', { type: 'number', inputmode: opts.decimals ? 'decimal' : 'numeric', value: v[k] ?? '', placeholder: opts.placeholder || '', step: opts.decimals ? 0.01 : 1, min: 0,
      oninput: (e) => { const x = parseFloat(e.target.value); v[k] = Number.isFinite(x) ? x : (opts.nullable ? null : 0); } }));
  let buildId = b && b.id;
  return details('log-quick', 'Add a past result',
    h('p', { class: 'muted small' }, 'For a bank without purchases'),
    h('label', { class: 'field' }, h('span', {}, 'Build'),
      h('select', { onchange: (e) => { buildId = e.target.value; } }, d.builds.map((x) => h('option', { value: x.id, selected: x.id === buildId }, x.name)))),
    h('div', { class: 'grid2' }, f('Banked seconds used', 'seconds')),
    h('div', { class: 'grid2' }, f('Level at start', 'startLevel'), f('Exp at start', 'startExp', { decimals: true })),
    h('div', { class: 'grid2' }, f('Level at end', 'endLevel'), f('Exp at end', 'endExp', { decimals: true })),
    h('div', { class: 'grid4 holdings' }, shownFrags(a).map((k) => f(`${CURRENCY_LABELS[k]} earned`, k, { decimals: true, nullable: true, placeholder: 'skip' }))),
    h('button', { class: 'secondary', onclick: () => {
      const bb = d.builds.find((x) => x.id === buildId);
      if (!bb || !(v.seconds > 0)) { toast('Enter the banked seconds used.'); return; }
      const entry = quickEntry(D().account, bb, v);
      if (!(entry.earned.xp >= 0)) { toast('The end is before the start.'); return; }
      change('Added a result', (dd) => { dd.log.push(entry); });
    } }, 'Add result'));
}

function entryCard(e, p) {
  const head = e.kind === 'level' ? `Level ${e.start.level} → ${e.end.level}` : `${fmt(e.earned.xp)} Exp`;
  const rows = LOG_KEYS.filter((k) => e.earned[k] != null).map((k) => {
    const q = p && p[k];
    const pred = !q ? '…' : q.high - q.low > q.value * 0.002
      ? `${fmt(q.low, k === 'xp' ? 0 : 2)}–${fmt(q.high, k === 'xp' ? 0 : 2)}` : fmt(q.value, k === 'xp' ? 0 : 2);
    return h('div', { class: 'log-line' },
      h('span', {}, typeName(k)),
      h('span', { class: 'num' }, fmt(e.earned[k], k === 'xp' ? 0 : 2)),
      h('span', { class: 'num muted' }, pred),
      h('span', { class: 'num strong' }, q ? ratioText(q.ratio) : ''));
  });
  return h('div', { class: 'log-entry' },
    h('div', { class: 'row' }, h('strong', { class: 'log-title' }, head),
      e.seeded ? h('span', { class: 'chip chip-muted' }, 'validation') : null),
    bullets([e.build, e.date, `${secs(e.seconds)} used`, e.tapped != null ? `${fmt(e.tapped)} crosshairs tapped` : null,
      p && p.secondsForExp && e.kind === 'level' ? `Predicted ${secs(p.secondsForExp)}` : null,
      ...e.purchases.map((x) => `Bought ${upgradeLabel(x.id)} ${x.from}→${x.to}`)], 'muted small'),
    e.note ? h('p', { class: 'muted tiny' }, e.note) : null,
    h('div', { class: 'log-line head' }, h('span', {}, ''), h('span', {}, 'Actual'), h('span', {}, 'Predicted'), h('span', {}, 'Ratio')),
    rows,
    h('button', { class: 'secondary small-btn danger', onclick: () => change('Deleted a result', (dd) => { dd.log = dd.log.filter((x) => x.id !== e.id); }) }, 'Delete'));
}

function logTab() {
  const d = D(), a = d.account;
  if (!d.settings.logSeeded) seedLog();
  queuePredictions();
  const entries = d.log.slice().reverse();
  const sum = summarize(d.log, new Map(d.log.map((e) => [e.id, predOf(e)])));
  const out = [trackCard(a, d)];
  out.push(h('section', { class: 'card' }, h('h2', {}, 'Actual vs Predicted ', info('Actual vs predicted', '100% means the prediction was spot on.', 'Above 100% means you earned more than predicted.')),
    LOG_KEYS.filter((k) => k === 'xp' || sum[k] || shownFrags(a).includes(k)).map((k) => h('div', { class: 'rate' }, h('span', {}, typeName(k)),
      h('span', { class: 'num' }, sum[k] ? `${ratioText(sum[k].ratio)}` : '–',
        h('span', { class: 'muted tiny' }, sum[k] ? ` over ${sum[k].n} result${sum[k].n > 1 ? 's' : ''}` : ' no results yet'))))));
  out.push(h('section', { class: 'card' }, h('h2', {}, 'Results'),
    entries.length ? entries.map((e) => entryCard(e, predOf(e))) : h('p', { class: 'muted' }, 'No results yet.'),
    quickForm(a, d),
    !d.log.some((e) => e.seeded) ? h('button', { class: 'secondary small-btn', onclick: seedLog }, 'Add the two validation rows') : null));
  return out;
}

// ---- Account ------------------------------------------------------------------------------
/** A number you can type with commas or a k ("25,398", "1.5k"), or NaN. */
const readNum = (text) => { const m = /^([\d.]+)(k?)$/i.exec(String(text).replace(/[\s,]/g, '')); return m ? parseFloat(m[1]) * (m[2] ? 1000 : 1) : NaN; };
const withCommas = (x, d = 0) => (Number.isFinite(x) ? x.toLocaleString('en-US', { maximumFractionDigits: d }) : '');

/** A big centred number with no box round it; the dotted line under it says you can change it. */
function bigField(label, value, onSet, { help = null, decimals = false } = {}) {
  const shown = withCommas(value, decimals ? 2 : 0);
  return h('label', { class: 'field big-field' }, h('span', {}, label),
    h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', value: shown,
      onchange: (e) => { const x = readNum(e.target.value); if (Number.isFinite(x)) onSet(decimals ? x : Math.round(x)); else e.target.value = shown; } }),
    help);
}

function numberField(label, value, onSet, { step = 1, min = 0, help = null, decimals = false } = {}) {
  return h('label', { class: 'field' }, h('span', {}, label),
    h('input', { type: 'number', inputmode: decimals ? 'decimal' : 'numeric', value, step, min,
      onchange: (e) => {
        const v = decimals ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
        if (Number.isFinite(v)) onSet(v);
      } }),
    help ? h('span', { class: 'muted tiny' }, help) : null);
}


/**
 * A box for banked seconds, with a k switch beside it: lit, the number is thousands ("114" k is
 * 114,000 sec); grey, it's plain seconds. It starts lit from 100,000, where the game shows k too.
 * A number of 1,000 or more is always plain seconds, so typing one in full turns k off.
 * The switch saves by itself: iPhones don't count a number a script changed as an edit.
 */
let kPick = null;   // { value, on }: k set by hand for this value, so a redraw keeps it
function bankInput(value, { onInput = null, onChange = null } = {}) {
  const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off' });
  const total = h('span', { class: 'muted tiny k-total' });
  const k = h('button', { type: 'button', class: 'k-btn', 'aria-label': 'Thousands of seconds' }, 'k');
  let now = value, pref = false, edited = false;
  const num = () => readNum(input.value.replace(/k/i, ''));
  const lit = () => pref && num() < 1000;
  const read = () => { const x = num(); return Number.isFinite(x) ? Math.round(x * (lit() ? 1000 : 1)) : NaN; };
  const paint = () => {
    const on = lit();
    k.classList.toggle('on', on);
    k.setAttribute('aria-pressed', on ? 'true' : 'false');
    total.textContent = on ? `${withCommas(edited ? read() : now)} sec` : '';
  };
  const show = (on) => { edited = false; pref = on; input.value = on ? withCommas((now >= 100000 ? gameBank(now) : now) / 1000, 3) : withCommas(now); paint(); };
  const save = () => {
    if (!edited) return;
    const x = read();
    if (!Number.isFinite(x)) { show(pref); return; }
    if (x === now) return;
    now = x; kPick = { value: x, on: lit() };
    if (onChange) onChange(x);
  };
  const flip = () => {
    const on = !lit(), x = num();
    // Typed a short number: k says what it means. Otherwise it's the same time, shown the other way.
    if (edited && x < 1000) { pref = on; paint(); if (onInput) onInput(read()); save(); return; }
    if (edited && Number.isFinite(x)) save();
    if (on && now >= 1e6) return;
    kPick = { value: now, on };
    show(on);
  };
  show(kPick && kPick.value === value ? kPick.on : value >= 100000 && value < 1e6);
  input.addEventListener('input', () => {
    edited = true;
    if (/k/i.test(input.value)) { pref = true; input.value = input.value.replace(/k/gi, ''); }
    paint();
    if (onInput && Number.isFinite(read())) onInput(read());
  });
  input.addEventListener('change', save);
  input.addEventListener('blur', save);
  // On release, before the box loses focus: that saves and redraws the page, and the tap would be lost.
  for (const t of ['pointerdown', 'mousedown']) k.addEventListener(t, (e) => e.preventDefault());
  k.addEventListener('pointerup', (e) => { e.preventDefault(); flip(); });
  k.addEventListener('click', (e) => { e.preventDefault(); if (e.detail === 0) flip(); });   // keyboard only
  const el = h('span', { class: 'with-k' }, input, k, total);
  el.input = input; el.read = () => (edited ? read() : now);
  return el;
}
const bankField = (label, value, onChange) => h('label', { class: 'field big-field' }, h('span', {}, label), bankInput(value, { onChange }));

function details(id, summary, ...kids) {
  const el = h('details', { open: ui.open.has(id) }, h('summary', {}, summary), ...kids);
  el.addEventListener('toggle', () => (el.open ? ui.open.add(id) : ui.open.delete(id)));
  return el;
}

const setAcc = (label, fn) => change(label, (d) => { fn(d.account); d.account.updated_at = new Date().toISOString(); }, { quiet: true });

/** Opens the Plan tab and (re)plans if anything changed. */
function goPlan() {
  ui.tab = 'plan';
  const d = D(), a = d.account;
  const key = planKey(a, d);
  if (planState.key !== key && planState.running !== key) runPaths(key, a, d);
  render();
  window.scrollTo(0, 0);
}

/** One field at a time: level, EXP, floor, banked seconds, fragments. Then saves and plans. */
function checkIn() {
  const a = D().account;
  const holdKeys = [...shownFrags(a), ...(showGems() ? ['gems'] : [])];
  const v = { level: a.arch_level, exp: a.current_exp || 0, floor: a.current_max_floor, banked: a.banked_seconds || 0,
    ...Object.fromEntries(holdKeys.map((k) => [k, a.holdings[k] || 0])) };
  const steps = [
    { k: 'level', label: 'Arch level', int: true, min: 1 },
    { k: 'exp', label: 'Current Exp', help: () => `of ${fmt(expToNext(v.level))} for level ${v.level + 1}` },
    { k: 'floor', label: 'Max stage reached', int: true, min: 1 },
    { k: 'banked', label: 'Banked seconds', int: true },
    ...holdKeys.map((k) => ({ k, label: `${CURRENCY_LABELS[k]} held`, int: k === 'gems' })),
  ];
  let i = 0;
  const dlg = h('dialog', { class: 'dlg checkin-dlg' });
  const close = () => { if (dlg.open) dlg.close(); dlg.remove(); };
  const save = () => {
    const up = v.level > a.arch_level;
    change('Checked in', (d) => {
      const x = d.account;
      if (v.level > x.arch_level) for (const b of d.builds) b.reoptimize = true;
      x.arch_level = v.level; x.current_exp = v.exp; x.current_max_floor = Math.max(1, v.floor); x.banked_seconds = v.banked;
      for (const k of holdKeys) x.holdings[k] = v[k];
      x.updated_at = new Date().toISOString();
    });
    close();
    if (up) { ui.tab = 'builds'; render(); window.scrollTo(0, 0); toast('Checked in. You levelled up, so re-optimize your builds next.'); }
  };
  const show = () => {
    const st = steps[i];
    const bank = st.k === 'banked', frag = FRAG_KEYS.includes(st.k);
    const box = bank ? bankInput(gameBank(v.banked)) : h('input', { type: 'number', inputmode: st.int ? 'numeric' : 'decimal', value: frag ? gameFrag(v[st.k]) : v[st.k], min: st.min ?? 0, step: st.int ? 1 : 'any' });
    const input = bank ? box.input : box;
    const read = () => {
      const x = bank ? box.read() : st.int ? parseInt(input.value, 10) : parseFloat(input.value);
      if (!Number.isFinite(x)) return;
      // Left as the game shows it: keep the exact number.
      v[st.k] = bank ? settleBank(x, v.banked) : frag ? settleFrag(x, v[st.k]) : Math.max(st.min ?? 0, x);
    };
    const next = () => { read(); if (i === steps.length - 1) save(); else { i++; show(); } };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); next(); } });
    put(dlg,
      h('p', { class: 'muted tiny' }, `${i + 1} of ${steps.length}`),
      h('label', { class: 'field' }, h('span', { class: 'big-label' }, st.label), box,
        st.help ? h('span', { class: 'muted tiny' }, st.help()) : null),
      h('div', { class: 'progress' }, h('div', { style: `width:${Math.round((i + 1) / steps.length * 100)}%` })),
      h('div', { class: 'row' },
        h('button', { class: 'secondary', onclick: () => { if (i === 0) close(); else { read(); i--; show(); } } }, i === 0 ? 'Cancel' : 'Back'),
        h('button', { onclick: next }, i === steps.length - 1 ? 'Done' : 'Next')));
    input.focus(); input.select();
  };
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  show();
}

/** Current Exp, with a bar for how far it is to the next level. */
function expField(a) {
  const need = expToNext(a.arch_level), share = need > 0 ? Math.min(1, (a.current_exp || 0) / need) : 0;
  return bigField(typeName('xp', 'Current Exp'), a.current_exp || 0, (v) => setAcc('Exp', (x) => { x.current_exp = v; }), { decimals: true,
    help: h('span', { class: 'exp-bar' }, h('span', { class: 'exp-track' }, h('span', { style: `width:${(share * 100).toFixed(1)}%` })),
      h('span', { class: 'muted small' }, `${fmt(need)} for level ${a.arch_level + 1}`)) });
}

function accountTab() {
  const a = D().account;
  const setLevel = (v) => change(`Level ${v}`, (d) => {
    if (v > d.account.arch_level) for (const b of d.builds) b.reoptimize = true;
    d.account.arch_level = v;
  }, { quiet: true });

  return [
    h('section', { class: 'card checkin' },
      h('div', { class: 'row' },
        h('button', { class: 'hero-btn', onclick: checkIn }, 'Check In'),
        h('button', { class: 'secondary hero-btn', onclick: goPlan }, 'Update Plan'))),
    h('section', { class: 'card' }, h('h2', {}, 'Progress'),
      h('div', { class: 'levels' },
        h('div', { class: 'field' }, h('span', {}, 'Arch level'),
          stepper(a.arch_level, setLevel, { min: 1, max: 999, label: 'Arch level' }),
          null),
        h('div', { class: 'field' }, h('span', {}, 'Max stage'),
          stepper(a.current_max_floor, (v) => setAcc(`Max stage ${v}`, (x) => { x.current_max_floor = v; }),
            { min: 1, max: 999, label: 'Max stage reached' })),
        h('div', { class: 'field' }, h('span', {}, 'Obelisk level'),
          stepper(a.obelisk_level, (v) => setAcc(`Obelisk level ${v}`, (x) => { x.obelisk_level = v; }),
            { min: 1, max: 999, label: 'Obelisk level' }))),
      bankField('Banked seconds', a.banked_seconds, (v) => setAcc('Banked seconds', (x) => { x.banked_seconds = v; })),
      expField(a)),
    h('section', { class: 'card' }, h('h2', {}, 'Holdings'),
      holdingFields(a)),
    idolsCard(a),
    upgradesCard(a),
    otherSettings(a),
  ];
}

const CARD_LEVELS = ['None', 'Regular', 'Gilded', 'Poly', 'Infernal'];
const ASC2_GROUPS = ['kromak', 'world_quest_22', 'challenge_14', 'challenge_17'];   // upstream clears these without Ascension 2

/** A checkbox row. */
function checkRow(label, checked, onSet, { disabled = false, help = null } = {}) {
  return h('label', { class: 'check' + (disabled ? ' muted' : '') },
    h('input', { type: 'checkbox', checked: !!checked, disabled, onchange: (e) => onSet(e.target.checked) }),
    h('span', {}, label, help ? h('span', { class: 'muted small sub-line' }, help) : null));
}

/** One bonus from outside Arch, with the control its kind needs (checkbox, rank, level). */
function extControl(a, g) {
  const ext = a.external_levels, v = ext[g.rows[0]] ?? 0;
  const setRows = (label, val, rows = g.rows) => setAcc(label, (x) => { for (const r of rows) x.external_levels[r] = val; });
  const ignored = g.rows.every((r) => IGNORED_EXTERNALS[r]) ? 'the engine ignores this' : null;
  if (g.ui_type === 'skill' || g.ui_type === 'bundle') {
    return checkRow(g.name, v >= 1, (on) => setRows(g.name, on ? 1 : 0), { help: ignored });
  }
  if (g.ui_type === 'pet') {
    const pet = g.name.replace(' Pet Quest Rank', ' Quest');
    return h('div', { class: 'ext' }, checkRow(`${pet} unlocked`, v >= 0, (on) => setRows(pet, on ? 0 : -1)),
      v >= 0 ? numberField('Quest rank', v, (n) => setRows(g.name, Math.min(g.max, Math.max(0, n))), { help: `0 to ${g.max}` }) : null);
  }
  if (g.id === 'geoduck') {
    return h('div', { class: 'ext' }, checkRow('Geoduck unlocked', a.geoduck_unlocked, (on) => setAcc('Geoduck unlocked', (x) => { x.geoduck_unlocked = on; })),
      a.geoduck_unlocked ? numberField('Geoduck Tribute', v, (n) => setRows(g.name, Math.min(g.max, Math.max(0, n)))) : null);
  }
  if (g.id === 'kromak') {
    const gilded = ext[g.rows[1]] ?? 0;
    return h('div', { class: 'ext' }, checkRow('Kromak Statue upgraded', v >= 1, (on) => setRows(g.name, on ? 1 : 0, [g.rows[0]]), { help: ignored }),
      v >= 1 ? numberField('W4 Statues Gilded', gilded, (n) => setRows('W4 Statues Gilded', Math.min(g.max, Math.max(0, n)), [g.rows[1]]), { help: `0 to ${g.max}` }) : null);
  }
  if (g.ui_type === 'card') {
    const top = a.hades_unlocked ? 4 : 3;
    return h('div', { class: 'ext' }, h('label', { class: 'field' }, h('span', {}, g.name),
      h('select', { onchange: (e) => setRows(g.name, parseInt(e.target.value, 10)) },
        CARD_LEVELS.slice(0, top + 1).map((l, i) => h('option', { value: i, selected: i === Math.min(v, top) }, l)))),
      v >= 4 && a.hades_unlocked ? numberField('Infernal cooldown bonus (%)', a.arch_ability_infernal_bonus_pct,
        (n) => setAcc('Infernal bonus', (x) => { x.arch_ability_infernal_bonus_pct = n; }), { decimals: true, step: 0.01 }) : null);
  }
  return numberField(g.name, v, (n) => setRows(g.name, Math.min(g.max ?? 9999, Math.max(0, n))),
    { help: [g.max != null ? `0 to ${fmt(g.max)}` : null, ignored].filter(Boolean).join(', ') || null });
}

/** Ascension, bonuses from outside Arch and cards: only what your progress can have. */
function otherSettings(a) {
  const groups = EXTERNAL_UI_GROUPS.filter((g) => g.id !== 'hestia' && g.id !== 'hades'   // on the Idols card
    && (a.asc2_unlocked || !ASC2_GROUPS.includes(g.id)));
  const cardOpen = (id) => (a.asc1_unlocked || !id.startsWith('div')) && (a.asc2_unlocked || !id.endsWith('4'));
  const top = a.hades_unlocked ? 4 : 3;
  return h('section', { class: 'card' }, h('h2', {}, 'Other Settings'),
    details('acc-asc', 'Ascension',
      checkRow('Ascension 1 unlocked', a.asc1_unlocked, (on) => setAcc('Ascension 1', (x) => { x.asc1_unlocked = on; if (!on) x.asc2_unlocked = false; })),
      checkRow('Ascension 2 unlocked', a.asc2_unlocked, (on) => setAcc('Ascension 2', (x) => { x.asc2_unlocked = on; }),
        { disabled: !a.asc1_unlocked, help: a.asc1_unlocked ? null : 'needs Ascension 1' }),
      numberField('Starting speed pool', a.starting_speed_pool, (v) => setAcc('Speed pool', (x) => { x.starting_speed_pool = v; }))),
    details('acc-ext', 'Bonuses from outside Arch',
      h('div', { class: 'ext-list' }, groups.map((g) => extControl(a, g)))),
    details('acc-cards', 'Cards',
      // One row per block type, tiers 1–4 across.
      // (With all four tiers the type's name goes on its own line, so the boxes keep their width.)
      h('div', { class: `card-row card-head-row${a.asc2_unlocked ? ' four' : ''}` }, h('span'), (a.asc2_unlocked ? [1, 2, 3, 4] : [1, 2, 3]).map((n) => h('span', {}, `Tier ${n}`))),
      ['dirt', 'com', 'rare', 'epic', 'leg', 'myth', 'div'].map((t) => {
        const ids = BLOCK_IDS.filter((id) => id.replace(/\d$/, '') === t);
        if (!ids.some(cardOpen)) return null;
        return h('div', { class: `card-row${a.asc2_unlocked ? ' four' : ''}` }, h('span', { class: 'card-type' }, t === 'dirt' ? 'Dirt' : typeName(t)),
          ids.filter((id) => a.asc2_unlocked || !id.endsWith('4')).map((id) => (cardOpen(id) ? h('label', { class: 'field' },
            h('select', { class: `card-lv lv-${Math.min(a.cards[id] | 0, top)}`, 'aria-label': `${t} tier ${id.slice(-1)}`, onchange: (e) => setAcc(`Card ${id}`, (x) => { x.cards[id] = parseInt(e.target.value, 10); }) },
              CARD_LEVELS.slice(0, top + 1).map((l, i) => h('option', { value: i, selected: i === Math.min(a.cards[id] | 0, top) }, l))))
            : h('span'))));
      }),
      a.hades_unlocked ? numberField('Total infernal cards', a.total_infernal_cards, (v) => setAcc('Infernal cards', (x) => { x.total_infernal_cards = v; }))
        : null));
}

/** A <details> that starts open or closed (remembers what you change). */
function fold(id, summary, startOpen, ...kids) {
  const isOpen = ui.open.has(id) || (startOpen && !ui.shut.has(id));
  const el = h('details', { open: isOpen }, h('summary', {}, summary), ...kids);
  el.addEventListener('toggle', () => {
    if (el.open) { ui.open.add(id); ui.shut.delete(id); } else { ui.open.delete(id); ui.shut.add(id); }
  });
  return el;
}

/** A goal box for one idol: how many you want (blank for no goal). */
function goalField(a, i) {
  const g = (a.idol_goals || {})[i.id];
  return h('label', { class: 'field' }, h('span', {}, 'Goal'),
    h('input', { type: 'number', inputmode: 'numeric', min: 0, max: i.cap, value: g || '', placeholder: 'none',
      onchange: (e) => {
        const v = parseInt(e.target.value, 10);
        setAcc(`${i.name} goal`, (x) => {
          const goals = { ...(x.idol_goals || {}) };
          if (Number.isFinite(v) && v > 0) goals[i.id] = Math.min(i.cap, v); else delete goals[i.id];
          x.idol_goals = goals;
        });
      } }));
}

/** "Goal: about 251 Rare (90% of the time ≤ 398), 33 crafts" for a type with goals. */
function goalLine(a, type) {
  const g = goalCost(a, type, a.idol_goals || {});
  if (!g) return null;
  const label = CURRENCY_LABELS[type];
  return bullets([g.avg > 0 ? [h('b', {}, 'Goal: '), `about ${fmt(g.avg, 1)} ${label}, ${fmt(g.crafts)} crafts`] : null,
    g.avg > 0 ? `${fmt(g.p90, 1)} ${label} or less, 90% of the time` : null,
    ...g.blocked.map((b) => h('span', { class: 'warn-text' }, `${b.name}: ${b.why} first`))], 'small goal-line');
}

/** "Current goal: 5× Minos (Rare)" with "You have 0" under it, for every idol with a goal, however deep its box is folded. */
function idolGoalText(a) {
  const goals = IDOL_TYPES.flatMap((type) => shownIdols(a, type)).filter((i) => ((a.idol_goals || {})[i.id] | 0) > 0).map((i) => {
    const want = Math.min(i.cap, a.idol_goals[i.id] | 0), have = idolCount(a, i);
    return h('p', { class: 'idol-goals' }, h('strong', {}, 'Current goal: '), `${fmt(want)}× ${i.name} `, typeName(i.type, `(${CURRENCY_LABELS[i.type]})`),
      h('span', { class: 'muted small' }, have >= want ? `Done: you have ${fmt(have)}` : `You have ${fmt(have)}`));
  });
  return goals.length ? goals : null;
}

/** Idols you own per type, the next craft cost from the game, and what's unlocked. */
function idolsCard(a) {
  const groups = IDOL_TYPES.map((type) => {
    const list = shownIdols(a, type);
    if (!list.length) return null;
    const total = typeTotal(a, type);
    const cost = typeCost(a, type);
    const n = craftedFrom(cost);
    const pool = list.filter((i) => idolState(a, i).open);
    const nextLock = list.map((i) => ({ i, s: idolState(a, i) })).find((x) => !x.s.open && !x.s.maxed);
    const label = CURRENCY_LABELS[type];
    // Only idols you can get now (or already have): locked ones would just be a wall of zeros.
    const open = list.filter((i) => { const st = idolState(a, i); return st.open || st.maxed || idolCount(a, i) > 0; });
    const hidden = list.length - open.length;
    const entered = (a.idol_costs || {})[type] > 0;
    const summary = h('span', { class: 'idol-sum' }, typeName(type), bullets([`${total} owned`, `Next craft ${fmt(cost, cost < 10 ? 2 : 1)}`,
      nextLock ? `${nextLock.i.name}: ${nextLock.s.why.replace(' to unlock', '')}` : null], 'muted small'));
    return fold(`idols-${type}`, summary, total > 0,
      h('div', { class: 'grid2' },
        numberField(['Next craft cost ', info('Next craft cost', 'Enter it as the game shows it.', 'It tells the planner how many you’ve crafted, as each craft raises it.')], (a.idol_costs || {})[type] || '', (v) => setAcc(`${label} idol cost`, (x) => {
          x.idol_costs = { ...(x.idol_costs || {}), [type]: v };
        }), { decimals: true, step: 0.01, help: `Next 5 cost ${fmt([0, 1, 2, 3, 4].reduce((s, k) => s + craftCost(n + k), 0), 1)}` }),
        h('div', { class: 'field' }, h('span', {}, 'Crafting pool'),
          bullets(pool.length ? pool.map((i) => i.name) : ['All locked or maxed'], 'small'))),
      bullets([`${fmt(n)} crafted${entered ? '' : ' (enter the craft cost)'}`, `${fmt(Math.max(0, total - n))} from Idol Tokens`], 'cols small'),
      goalLine(a, type),
      list.some((i) => i.id === 'hades') ? checkRow('Blackened Basker Legendary Fish T2 reached', a.hades_unlocked,
        (on) => setAcc('Hades fish', (x) => { x.hades_unlocked = on; }), { help: 'Hades needs it (with Arch level 85); it also allows Infernal cards' }) : null,
      h('div', { class: 'grid2 idol-grid' }, open.map((i) => {
        const s = idolState(a, i);
        return [numberField(`${i.name} (max ${fmt(i.cap)})`, idolCount(a, i), (v) => setAcc(`${i.name} idols`, (x) => {
          const val = Math.min(i.cap, Math.max(0, v));
          if (i.ext != null) x.external_levels = { ...x.external_levels, [i.ext]: val };
          else x.idols = { ...(x.idols || {}), [i.id]: val };
        }), { help: s.why }), goalField(a, i)];
      })),
      hidden ? fold(`idols-locked-${type}`, `${hidden} more locked${nextLock ? `. Next: ${nextLock.i.name} (${nextLock.s.why.replace(' to unlock', '')})` : ''}`, false,
        h('div', { class: 'grid2 idol-grid' }, list.filter((i) => !open.includes(i)).map((i) => [
          h('div', { class: 'field' }, h('span', {}, i.name), h('span', { class: 'muted tiny' }, idolState(a, i).why)), goalField(a, i)]))) : null);
  }).filter(Boolean);
  return foldCard('acc-idols', '', h('h2', {}, 'Idols'),
    idolGoalText(a),
    a.obelisk_level == null ? h('p', { class: 'warn small' }, 'Enter your Obelisk level under Progress.') : null,
    groups);
}

function upgradesCard(a) {
  const open = [], locked = [];
  for (const id of UPGRADE_IDS) {
    const lock = upgradeLock(id, a);
    if (lock && !(a.upgrade_levels[id] > 0)) locked.push([id, lock]); else open.push(id);
  }
  const setLvl = (id, v) => setAcc(`${upgradeLabel(id)} level ${v}`, (x) => { x.upgrade_levels[id] = v; });
  const row = (id) => {
    const lvl = a.upgrade_levels[id] | 0, cap = upgradeCap(id, a), nc = nextCost(id, a);
    return h('div', { class: 'upg' },
      h('div', { class: 'upg-name' }, nameEl(id),
        h('div', { class: 'muted small' }, nc ? `Next: ${cost(nc)}` : 'Maxed')),
      stepper(lvl, (v) => setLvl(id, v), { max: cap, label: upgradeName(id), cap }));
  };
  // Upgrade ids run in the game's own order: Gems first, then by the stage each one opens at.
  const byType = !!D().settings.upgradesByType;
  const typeOf = (id) => upgradeCurrency(id, a);
  const groups = ['gems', ...FRAG_KEYS].map((c) => [c, open.filter((id) => typeOf(id) === c)]).filter(([, ids]) => ids.length);
  return foldCard('acc-upgrades', '', h('h2', {}, 'Upgrades'),
    checkRow('Sort by fragment type', byType, (on) => change(on ? 'Upgrades sorted by fragment type' : 'Upgrades in the game’s order', (d) => { d.settings.upgradesByType = on; }, { quiet: true })),
    byType ? groups.map(([c, ids]) => foldSub(`acc-upg-${c}`, 'upgrades', h('h3', {}, typeName(c, c === 'gems' ? 'Gem' : null)), ids.map(row)))
      : h('div', { class: 'upgrades' }, open.map(row)),
    locked.length ? details('acc-locked', `Locked upgrades (${locked.length})`,
      h('ul', { class: 'small muted' }, locked.map(([id, why]) => h('li', {}, `${upgradeLabel(id)}: ${why}`)))) : null);
}

// ---- Settings ------------------------------------------------------------------------------
function settingsTab() {
  const d = D();
  const out = h('textarea', { readonly: true, rows: 4, placeholder: 'Your code appears here' });
  const copyBtn = h('button', { class: 'secondary', disabled: true, onclick: async () => {
    try { await navigator.clipboard.writeText(out.value); } catch { out.select(); document.execCommand('copy'); }
    copyBtn.textContent = 'Copied';
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
  } }, 'Copy');
  const seedsSel = (key, opts) => h('select', { onchange: (e) => change('Simulation setting',
    (dd) => { dd.settings[key] = +e.target.value; }, { quiet: true }) },
  opts.map((n) => h('option', { value: n, selected: d.settings[key] === n }, fmt(n))));
  return [
    syncCard(),
    h('section', { class: 'card' }, h('h2', {}, 'Move to another device'),
      h('p', { class: 'muted small' }, 'Make a code here, then paste it under Import there.'),
      h('button', { onclick: async () => { out.value = await makeCode(store.data); copyBtn.disabled = false; } }, 'Make code'),
      out, copyBtn),
    h('section', { class: 'card' }, h('h2', {}, 'Import'), importBox()),
    h('section', { class: 'card' }, h('h2', {}, 'Appearance'),
      h('label', { class: 'field' }, h('span', {}, 'Theme'),
        h('select', { onchange: (e) => change('Theme', (dd) => { dd.settings.theme = e.target.value; }, { quiet: true }) },
          [['dark', 'Dark'], ['light', 'Light'], ['auto', 'Auto (follow the phone)']].map(([v, l]) =>
            h('option', { value: v, selected: (d.settings.theme || 'dark') === v }, l))))),
    h('section', { class: 'card' }, h('h2', {}, typeName('gems')),
      checkRow('Show Gems in Holdings', showGems(), (on) => change(`Gems ${on ? 'shown' : 'hidden'}`, (dd) => { dd.settings.showGems = on; }, { quiet: true }),
        { help: 'Upgrades then marks the gem upgrades you can afford' }),
      checkRow('Suggest gem upgrades on the Plan', d.settings.gemTips !== false, (on) => change(`Gem tips ${on ? 'on' : 'off'}`, (dd) => { dd.settings.gemTips = on; dd.settings.gemSkip = null; }, { quiet: true }),
        { help: 'Only when one beats everything else in the plan' })),
    h('section', { class: 'card' }, h('h2', {}, 'Simulation'),
      h('label', { class: 'field' }, h('span', {}, 'Runs for build rates'), seedsSel('rateSeeds', [10000, 20000, 50000])),
      h('label', { class: 'field' }, h('span', {}, 'Most runs per comparison (rankings, planner, optimizer)'), seedsSel('maxSeeds', [10000, 20000, 40000])),
      h('label', { class: 'field' }, h('span', {}, 'Optimizer time limit (seconds)'), seedsSel('optSeconds', [60, 120, 300, 600])),
      h('p', { class: 'muted tiny' }, `${pool ? pool.size : Math.min(8, navigator.hardwareConcurrency || 4)} engine workers on this device.`)),
    h('section', { class: 'card' }, h('h2', {}, 'Reset'),
      h('button', { class: 'secondary danger', onclick: async () => {
        const ok = await dialog('Delete everything?', h('p', {}, 'Your account and all builds on this device will be deleted. You can undo right after, until you close the page.'
          + (syncOn() ? ' This also turns off sync on this device. The online copy and your other devices aren’t changed.' : '')),
          [{ label: 'Cancel', value: '' }, { label: 'Delete', value: 'ok', primary: true }]);
        if (ok === 'ok') { disconnect(); store.replaceAll('Reset all data', store.freshData()); ui.tab = 'setup'; toast('Reset all data'); }
      } }, 'Delete all data')),
  ];
}

// ---- How to use ----------------------------------------------------------------------------
/** Opens How to use at the section for a tab. */
function openHelp(id) {
  for (const k of [...ui.open]) if (k.startsWith('how-')) ui.open.delete(k);
  ui.open.add(`how-${id}`);
  ui.tab = 'help';
  render();
  window.scrollTo(0, 0);
  const el = document.getElementById(`how-${id}`);
  if (el) window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - document.querySelector('header').offsetHeight - 12);
}

function helpTab() {
  // [section id, title, ...[heading or null, ...points]]
  const sections = [
    ['start', 'Quick start',
      [null, 'Account: enter your numbers, or tap Check In after a session.',
        'Builds: tap Optimize All after every level-up.',
        'Plan: tap Plan for the best build to run next and what to buy on the way.',
        'Tap Follow this plan, then check in as you buy things in game.'],
      ['Good to know', 'Times are banked seconds: the Arch time a run uses up.',
        'Tap ? at the top of any tab to come back here.',
        'Almost every change can be undone from the message at the bottom.']],
    ['account', 'Account',
      ['Your numbers', 'Tap any number to change it. A dotted line under it means it’s editable.',
        'Check In goes through your level, Exp, stage, banked time and fragments one at a time.',
        'For banked seconds, the k button switches between thousands and plain seconds. Blue is on: 114 k is 114,000 sec.'],
      ['Fragments', 'Legendary shows from max stage 12, Mythic from 20 and Divine from 50.',
        'They show sooner if you hold some or have an idol goal that needs them.'],
      ['Idols', 'Enter how many of each you own, crafted or from tokens.',
        'Enter the next craft cost as the game shows it. It tells the planner how many you’ve crafted.',
        'Set a Goal on an idol and the Plan works towards it.'],
      ['Upgrades', 'They’re in the same order as in game. Tick Sort by fragment type to group them by what they cost.',
        'Changing a level here doesn’t touch your fragments. To spend them, buy from Upgrades or Plan.'],
      ['Cards and bonuses', 'Infernal cards need the Hades idol.', 'Divine cards need Ascension 1. Tier 4 cards need Ascension 2.',
        'Kromak Statue, World Quest 22 and Divine Challenges 14 and 17 show after Ascension 2.']],
    ['builds', 'Builds',
      ['Setting up', 'Priority is what a build is for. The optimizer and Upgrades both use it.',
        'Next to each stat: what one point gives, then the total in brackets.',
        'Include in Plan and Show on Upgrades choose where the build appears.'],
      ['Optimizing', 'Optimize looks for a better stat split near this one.',
        'Optimize All runs every build in turn. Results stay on each card until you apply or close them.',
        'Do it after each level-up, since there’s a new point to place.',
        'When a build’s main stat is at its cap, new points gain less. That’s often when farming starts to beat levelling.'],
      ['Tapping crosshairs', 'Turn it on if you tap while running this build. It starts on for Stage push builds.',
        'What tapping crosshairs changes compares the build with and without it.'],
      ['Rates', 'Tap the heading to fold them away on that build.', '± is the 95% range: how far off the simulation could be.',
        'Every build runs on the same simulated luck, so differences between builds are real.']],
    ['upgrades', 'Upgrades',
      ['Reading a table', 'Each row is one more level, or one stat point.',
        'Each build is ranked on its own priority. The other columns show what else changes.',
        'Amount gained is per 1,000 sec.',
        'Rows are sorted by the last column: priority gained per fragment spent.',
        'The Stage column is the percentage points added to your chance of reaching that stage.'],
      ['Colors', 'Green or red numbers are clear changes. Grey ones could be luck.',
        'Blue row: best value, even if you can’t afford it yet.',
        'Green row: best value you can afford now.',
        'Gold row: best value and affordable, so buy it.',
        'A grey cost is more than you have. A Stage tag means it’s locked until that max stage.'],
      ['Buying', 'Tap a row for more detail, then Bought. It raises the level and takes off the cost.'],
      ['Odd results', 'An upgrade can raise one rate and lower another. Longer runs can earn more Rare but less Common.',
        'Some upgrades, like Flat Damage, only pay off every 2 or 3 levels. Tap the row to see those.',
        'Unclear: can’t be told apart from no change. Negligible: too small to matter.']],
    ['plan', 'Plan',
      ['Making a plan', 'Tick what counts and which builds to use, then tap Plan. Fewer builds plan faster.',
        'Next target is the recommendation. Tap a path in the table to see its timeline.',
        'It ends at the next level-up, because your builds need optimizing again then, or when your bank runs out.'],
      ['How paths are compared', 'It tries each build alone, and switching between them partway.',
        'Overall is how much faster your fragments improve you by the end. It isn’t the other columns added up.',
        'Each fragment counts by how much of your upgrading it pays for. One no upgrade costs yet counts for nothing.',
        'A level counts for the stat point it gives.',
        'A dash means a fragment is too rare to measure.',
        `A switch has to win by at least ${fmt(SWITCH_MIN * 100, 2)}%, since less could be luck.`],
      ['Gems', 'The plan never spends them, since digging doesn’t earn any.',
        `It suggests a gem upgrade only when the next ${GEM_LEVELS} levels beat any one fragment upgrade in the plan and your next stat point.`,
        'Dismiss hides that one. Settings turns the tips off, and can show Gems in Holdings.'],
      ['Idol goals', 'A goal comes first when it’s within about 3 levels’ time. Until then, fragment gain does.',
        'Crafts are random picks, so amounts are averages. Idol Tokens aren’t counted.']],
    ['active', 'Active mode',
      ['Following a plan', 'Buy: you can afford it now, so one tap does it.',
        'Buy & check in: buy it in game, then correct any number that differs.',
        'Craft & check in also asks which idols you got.',
        'Times count from your last check-in.'],
      ['After a check-in', 'The plan carries on from your numbers and is re-checked. It speaks up only if the next step changes.',
        'Your stat split is checked too, and a better one is offered if it gains at least 1%.',
        'Going past a step is fine. You’re compared with what the time you really used should earn.',
        'Changing your numbers on another tab counts as leaving the plan.'],
      ['If your numbers look too high', 'If you tapped crosshairs, enter how many. That usually explains it.',
        'Otherwise the game probably ran in real time, and that check-in is left out of the Log.',
        'Rounding never sets it off: fragments over 100 and banked time over 100,000 are allowed for.'],
      ['Finishing', 'Doing the last step ends the plan and leaves Active mode.',
        'If there’s time left after it, Check in & finish takes your final numbers once you’ve used it.',
        'Optimize your builds if you levelled up, then plan again.',
        'Exit Active mode leaves without a check-in.'],
      ['Without banked time', 'The plan runs in real time. Check-ins fill in the seconds since your last one.']],
    ['log', 'Log',
      [null, 'It compares what you really earned with what was predicted. 100% is spot on, and higher means you earned more.',
        'Following a plan adds results by itself.'],
      ['Track a Bank', 'Enter your numbers, start, then spend your bank.',
        'Tap Bought in the app as you buy, so purchases are counted.',
        'Enter where you ended up and save. A fragment you leave unchanged isn’t counted.']],
    ['crosshairs', 'Crosshairs',
      [null, 'Count over a few whole runs, or enter taps when you check in on a plan.',
        'Counts add up, so your rate gets more accurate over time.',
        'Counting misses too shows how often crosshairs appear.',
        'A check-in only counts towards your rate if you were watching the whole time.'],
      ['In the simulations', `There’s always one crosshair every ${CROSSHAIR_SECONDS} sec, which is a rough estimate. Your counts set how many of them you tap.`]],
    ['settings', 'Settings and sync',
      [null, 'Sync keeps your devices the same through your own Google script.',
        'Treat the sync link like a password.',
        'Without sync, Make code copies everything. Paste it under Import on the other device. It’s also a backup.',
        'More simulated runs give steadier numbers but take longer.',
        'Everything is saved in this browser, and in your own Google script if sync is on. Nowhere else.']],
    ['notmodeled', 'What isn’t simulated',
      [null, 'Lynx Star, Kromak Statue, gilded W4 statues, World Quest 22, and Divine Challenges 14 and 17. If you have those, your real rates are a bit higher.']],
  ];
  return [
    ...sections.map(([id, title, ...parts]) => {
      const el = details(`how-${id}`, title, parts.map(([head, ...points]) => [head ? h('h3', {}, head) : null, bullets(points)]));
      el.id = `how-${id}`;
      el.classList.add('card', 'how');
      return el;
    }),
    h('section', { class: 'card prose' }, h('h2', {}, 'Credit'),
      h('p', {}, 'The simulation engine is from ',
        h('a', { href: 'https://github.com/lobogrande/IoM-Arch-Optimizer-Web', target: '_blank', rel: 'noopener' }, 'IoM Arch Optimizer'),
        ' by lobogrande, used under the MIT license (',
        h('a', { href: 'vendor/arch/LICENSE', target: '_blank' }, 'license'), '). Support the original: ',
        h('a', { href: 'https://ko-fi.com/lobogrande', target: '_blank', rel: 'noopener' }, 'ko-fi.com/lobogrande'), '.'),
      h('p', { class: 'muted small', id: 'engine-version' }, '')),
  ];
}

function applyTheme() {
  const t = D().settings.theme;
  const root = document.documentElement;
  if (t === 'light' || t === 'dark') root.dataset.theme = t; else delete root.dataset.theme;
  const dark = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.content = dark ? '#151517' : '#f6f5f2';
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

export function render() {
  applyTheme();
  if (!ui.tab || !tabs().some(([id]) => id === ui.tab)) ui.tab = D().account ? 'account' : 'setup';
  const y = window.scrollY;
  const fields = () => [...root.querySelectorAll('main input, main select, main textarea')];
  const focusTab = ui.tab, focusAt = fields().indexOf(document.activeElement);
  ui.ratesEls.clear();
  const body = { setup: setupTab, plan: planTab, log: logTab, crosshairs: crosshairsTab, builds: buildsTab, upgrades: rankTab, account: accountTab, settings: settingsTab, help: helpTab }[ui.tab]();
  const err = store.saveError();
  put(root, header(),
    err ? h('p', { class: 'warn' }, `Couldn’t save on this device: ${err.message}`) : null,
    h('main', {}, body));
  // The tab you're on stays in view: they don't all fit across a phone.
  const nav = root.querySelector('.tabs'), on = nav.querySelector('.on');
  if (on) nav.scrollLeft = on.offsetLeft - nav.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
  window.scrollTo(0, y);
  if (focusAt >= 0 && ui.tab === focusTab) { const el = fields()[focusAt]; if (el) el.focus({ preventScroll: true }); }
  if (ui.tab === 'help') {
    fetch('vendor/arch/VERSION').then((r) => r.text()).then((v) => {
      const el = document.getElementById('engine-version');
      if (el) el.textContent = `Engine: ${v.trim()}`;
    }).catch(() => {});
  }
}

// A change from a box fires as focus leaves it (Tab, or a tap elsewhere). Render once focus has
// moved, then put it back on the same box in the new page, so Tab goes on to the next box.
let renderQueued = false;
store.subscribe(() => {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; render(); }, 0);
});
startSync({ h, put, dialog, toast, render, openSettings: () => { ui.tab = 'settings'; render(); } });
// Plans followed before 2026-12-25.1 kept the original times after a check-in: carry on from your numbers.
if (D().follow && D().follow.last && !D().follow.anchor && !followOff(D())) {
  change('Updated the plan from your last check-in', (d) => {
    const F = d.follow, v = shown(F, F.last.actual);
    Object.assign(F, rebase(F, F.next, { t: F.used || 0, level: v.level, exp: v.exp, holdings: v.holdings }));
  }, { quiet: true });
}
render();
startUpdates({
  isBusy: () => !!(planState.running || optBusy() || rank.running || followUi.running),
  getTab: () => ui.tab,
});
