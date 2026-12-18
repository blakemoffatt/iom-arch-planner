// UI: tabs, cards and dialogs. Plain DOM, re-rendered from the store on every change.
import * as store from './store.js';
import {
  STATS, STAT_LABELS, GOALS, CURRENCY_LABELS, HOLDING_KEYS, BLOCK_IDS, EXTERNAL_UI_GROUPS,
  UPGRADE_IDS, upgradeName, upgradeCap, upgradeLock, nextCost, statBudget, statCaps, expToNext,
  UPGRADE_COST_DATA,
} from '../src/gamedata.js';
import {
  newAccount, newBuild, unassigned, overCap, engineState, fromOptimizerExport, accountDiffs,
  adoptLevels, guessGoal, ignoredExternals,
} from '../src/account.js';
import { makeCode, readText } from '../src/codes.js';
import { SimPool, Cancelled } from '../src/sim.js';
import { buildRates } from '../src/rates.js';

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
const sig = (n, s = 4) => {
  if (!Number.isFinite(n)) return '–';
  if (n === 0) return '0';
  const d = Math.max(0, s - 1 - Math.floor(Math.log10(Math.abs(n))));
  return fmt(n, Math.min(d, 8));
};
const dur = (s) => {
  if (!Number.isFinite(s)) return '–';
  if (s < 90) return `${fmt(s)} s`;
  const hrs = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return hrs ? `${hrs} h ${m} min` : `${m} min`;
};
const pct = (p, d = 1) => `${fmt(p * 100, d)}%`;
const cost = (c) => (c ? `${c.currency === 'gems' ? fmt(c.amount) : fmt(c.amount, 2)} ${CURRENCY_LABELS[c.currency]}` : '');

// ---- UI state (not saved) -------------------------------------------------------------------
const ui = {
  tab: null,
  rates: new Map(),     // state hash + seeds -> rates result
  ratesEls: new Map(),  // build id -> element to fill
  lastShown: new Map(), // build id -> last rates shown (kept on screen while updating)
  open: new Set(),      // <details> ids left open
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
  toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
}
const change = (label, fn, { quiet = false } = {}) => {
  store.change(label, fn);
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

// ---- header and tabs -----------------------------------------------------------------------
function tabs() {
  const has = !!D().account;
  return has
    ? [['builds', 'Builds'], ['account', 'Account'], ['settings', 'Settings'], ['help', 'Help']]
    : [['setup', 'Setup'], ['settings', 'Settings'], ['help', 'Help']];
}

function header() {
  const a = D().account;
  const sub = a
    ? `Level ${a.arch_level} · max floor ${a.current_max_floor} · ${fmt(a.current_exp)} / ${fmt(expToNext(a.arch_level))} EXP`
    : 'Set up your account to start';
  return h('header', {},
    h('div', { class: 'title' }, h('h1', {}, 'Arch Planner'), h('p', { class: 'sub' }, sub)),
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
  const diffs = cur ? accountDiffs(cur, imp.account, upgradeName) : [];
  const goal = guessGoal(imp.stats);
  const taken = new Set(D().builds.map((b) => b.name));
  let name = `${GOALS[goal].short} build`;
  for (let i = 2; taken.has(name); i++) name = `${GOALS[goal].short} build ${i}`;

  const statLine = STATS.filter((s) => imp.stats[s]).map((s) => `${s} ${imp.stats[s]}`).join(' · ') || 'no stats';
  const nameIn = h('input', { value: name, required: true });
  const goalIn = h('select', {}, Object.entries(GOALS).map(([k, g]) => h('option', { value: k, selected: k === goal }, g.label)));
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
      : h('p', {}, `Account: level ${imp.account.arch_level}, max floor ${imp.account.current_max_floor}.`),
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
  for (const b of d.builds) out.push(buildCard(a, b));
  out.push(h('div', { class: 'row' },
    h('button', { class: 'secondary', onclick: () => {
      const name = prompt('Name for the new build', 'New build');
      if (name == null) return;
      change(`Added ${name}`, (dd) => { dd.builds.push(newBuild(name.trim() || 'New build', 'exp', {}, dd.account)); });
    } }, 'Add a blank build')));
  out.push(h('p', { class: 'muted small center' },
    `Rates use the same ${fmt(d.settings.rateSeeds)} simulated runs (seeds) for every build, so differences between builds aren’t luck.`));
  queueRates();
  return out;
}

function buildCard(a, b) {
  const caps = statCaps(a), left = unassigned(a, b), over = overCap(a, b);
  const shown = STATS.filter((s) => caps[s] > 0 || b.stats[s]);
  const setStat = (s, delta) => change(`${b.name}: ${s} ${delta > 0 ? '+' : '−'}1`,
    (d) => { d.builds.find((x) => x.id === b.id).stats[s] += delta; }, { quiet: true });
  const ratesEl = h('div', { class: 'rates' });
  ui.ratesEls.set(b.id, ratesEl);
  fillRates(b, ratesEl);

  return h('section', { class: 'card' },
    h('div', { class: 'card-head' },
      h('div', {}, h('h2', {}, b.name),
        h('p', { class: 'muted small' }, `Goal: ${GOALS[b.goal]?.label || b.goal}`,
          b.made_at_level && b.made_at_level !== a.arch_level ? ` · made at level ${b.made_at_level}` : '')),
      left !== 0 ? h('span', { class: 'chip ' + (left > 0 ? 'chip-accent' : 'chip-bad') },
        left > 0 ? `${left} point${left > 1 ? 's' : ''} to place` : `${-left} over budget`) : null),
    b.reoptimize ? h('p', { class: 'warn small' }, 'Re-optimize suggested: you’ve levelled up since this split was made.') : null,
    over.length ? h('p', { class: 'warn small' }, `Over the cap: ${over.join(', ')}`) : null,
    h('div', { class: 'stats' }, shown.map((s) => h('div', { class: 'stat' },
      h('span', { class: 'stat-name', title: STAT_LABELS[s] }, s),
      h('button', { class: 'step', 'aria-label': `${s} minus`, disabled: !(b.stats[s] > 0), onclick: () => setStat(s, -1) }, '−'),
      h('span', { class: 'stat-val' }, b.stats[s] | 0),
      h('button', { class: 'step', 'aria-label': `${s} plus`, disabled: left <= 0 || b.stats[s] >= caps[s], onclick: () => setStat(s, 1) }, '+'),
      h('span', { class: 'muted tiny' }, `/${caps[s]}`)))),
    ratesEl,
    h('div', { class: 'row wrap actions' },
      h('select', { 'aria-label': 'Goal', onchange: (e) => change(`${b.name}: goal ${GOALS[e.target.value].label}`,
        (d) => { d.builds.find((x) => x.id === b.id).goal = e.target.value; }, { quiet: true }) },
      Object.entries(GOALS).map(([k, g]) => h('option', { value: k, selected: k === b.goal }, g.label))),
      h('button', { class: 'secondary small-btn', onclick: () => {
        const name = prompt('Rename build', b.name);
        if (name && name.trim()) change(`Renamed to ${name.trim()}`, (d) => { d.builds.find((x) => x.id === b.id).name = name.trim(); });
      } }, 'Rename'),
      h('button', { class: 'secondary small-btn', onclick: () => change(`Copied ${b.name}`, (d) => {
        const src = d.builds.find((x) => x.id === b.id);
        d.builds.splice(d.builds.indexOf(src) + 1, 0, { ...newBuild(`${src.name} (copy)`, src.goal, src.stats, d.account) });
      }) }, 'Copy'),
      h('button', { class: 'secondary small-btn danger', onclick: () => change(`Deleted ${b.name}`,
        (d) => { d.builds = d.builds.filter((x) => x.id !== b.id); }) }, 'Delete')));
}

const rateKey = (a, b) => getPool().prepare(engineState(a, b.stats)).hash + '|' + D().settings.rateSeeds
  + '|' + a.current_exp + '|' + a.current_max_floor;

function fillRates(b, el) {
  const a = D().account;
  const r = ui.rates.get(rateKey(a, b));
  const show = r || ui.lastShown?.get(b.id);
  if (!show) { put(el, h('p', { class: 'muted small' }, 'Simulating…')); return; }
  if (r) ui.lastShown.set(b.id, r);
  const goal = b.goal;
  const line = (label, value, range, hl) => h('div', { class: 'rate' + (hl ? ' hl' : '') },
    h('span', {}, label), h('span', { class: 'num' }, value, range ? h('span', { class: 'muted tiny' }, ` ±${range}`) : null));
  const nl = show.nextLevel;
  put(el, 
    r ? null : h('p', { class: 'muted tiny' }, 'Updating…'),
    line('EXP per banked second', sig(show.xp.value), sig(show.xp.half95, 2), goal === 'exp'),
    line(`Level ${a.arch_level + 1} in`, nl.need > 0 ? dur(nl.seconds) : 'ready', null, goal === 'exp'),
    nl.need > 0 ? h('p', { class: 'muted tiny right' }, `${fmt(nl.need)} EXP to go · range ${dur(nl.low)} to ${dur(nl.high)} (banked)`) : null,
    line('Common per banked hour', sig(show.com.value), sig(show.com.half95, 2), goal === 'com'),
    line('Rare per banked hour', sig(show.rare.value), sig(show.rare.half95, 2), goal === 'rare'),
    line('Epic per banked hour', sig(show.epic.value), sig(show.epic.half95, 2), goal === 'epic'),
    line(`Runs reaching floor ${show.reach.floor}`, pct(show.reach.value, show.reach.value < 0.1 ? 2 : 1),
      pct(show.reach.half95, 2), goal === 'floor'),
    line('Average run · highest floor', `${fmt(show.runSeconds, 1)} s · ${fmt(show.avgFloor, 2)}`));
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

// ---- Account ------------------------------------------------------------------------------
function numberField(label, value, onSet, { step = 1, min = 0, help = null, decimals = false } = {}) {
  return h('label', { class: 'field' }, h('span', {}, label),
    h('input', { type: 'number', inputmode: decimals ? 'decimal' : 'numeric', value, step, min,
      onchange: (e) => {
        const v = decimals ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
        if (Number.isFinite(v)) onSet(v);
      } }),
    help ? h('span', { class: 'muted tiny' }, help) : null);
}

function details(id, summary, ...kids) {
  const el = h('details', { open: ui.open.has(id) }, h('summary', {}, summary), ...kids);
  el.addEventListener('toggle', () => (el.open ? ui.open.add(id) : ui.open.delete(id)));
  return el;
}

const setAcc = (label, fn) => change(label, (d) => { fn(d.account); d.account.updated_at = new Date().toISOString(); }, { quiet: true });

function accountTab() {
  const a = D().account;
  const need = expToNext(a.arch_level);
  const levelUp = (delta) => change(delta > 0 ? `Level ${a.arch_level + 1}` : `Level ${a.arch_level - 1}`, (d) => {
    d.account.arch_level = Math.max(1, d.account.arch_level + delta);
    if (delta > 0) for (const b of d.builds) b.reoptimize = true;
  });
  const usedCurrencies = new Set(UPGRADE_IDS.filter((id) => !upgradeLock(id, a))
    .map((id) => UPGRADE_COST_DATA[id].currency || 'com'));
  const holdingKeys = HOLDING_KEYS.filter((k) => ['com', 'rare', 'epic', 'gems'].includes(k)
    || usedCurrencies.has(k) || a.holdings[k] > 0);

  return [
    h('section', { class: 'card' }, h('h2', {}, 'Progress'),
      h('div', { class: 'field' }, h('span', {}, 'Arch level'),
        h('div', { class: 'row' },
          h('button', { class: 'step', onclick: () => levelUp(-1), disabled: a.arch_level <= 1 }, '−'),
          h('span', { class: 'big' }, a.arch_level),
          h('button', { class: 'step', onclick: () => levelUp(1) }, '+')),
        h('span', { class: 'muted tiny' }, `Stat points: ${statBudget(a)}`)),
      numberField('Current EXP', a.current_exp, (v) => setAcc('EXP', (x) => { x.current_exp = v; }),
        { decimals: true, help: `${fmt(need)} needed for level ${a.arch_level + 1}` }),
      numberField('Max floor reached', a.current_max_floor, (v) => setAcc('Max floor', (x) => { x.current_max_floor = Math.max(1, v); }),
        { min: 1, help: 'Unlocks upgrades and sets the floor-push target' }),
      numberField('Banked seconds', a.banked_seconds, (v) => setAcc('Banked seconds', (x) => { x.banked_seconds = v; }))),
    h('section', { class: 'card' }, h('h2', {}, 'Holdings'),
      h('div', { class: 'grid2' }, holdingKeys.map((k) => numberField(CURRENCY_LABELS[k], a.holdings[k],
        (v) => setAcc(`${CURRENCY_LABELS[k]} held`, (x) => { x.holdings[k] = v; }), { decimals: k !== 'gems', step: k === 'gems' ? 1 : 0.01 })))),
    upgradesCard(a),
    h('section', { class: 'card' }, h('h2', {}, 'Other settings'),
      details('acc-asc', 'Ascension and abilities',
        ['asc1_unlocked', 'asc2_unlocked', 'geoduck_unlocked', 'hades_unlocked'].map((k) => h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: !!a[k], onchange: (e) => setAcc(k, (x) => { x[k] = e.target.checked; }) }),
          { asc1_unlocked: 'Ascension 1 unlocked', asc2_unlocked: 'Ascension 2 unlocked',
            geoduck_unlocked: 'Geoduck unlocked', hades_unlocked: 'Hades unlocked' }[k])),
        numberField('Arch ability infernal bonus (%)', a.arch_ability_infernal_bonus_pct,
          (v) => setAcc('Infernal bonus', (x) => { x.arch_ability_infernal_bonus_pct = v; }), { decimals: true, step: 0.01 }),
        numberField('Total infernal cards', a.total_infernal_cards, (v) => setAcc('Infernal cards', (x) => { x.total_infernal_cards = v; })),
        numberField('Starting speed pool', a.starting_speed_pool, (v) => setAcc('Speed pool', (x) => { x.starting_speed_pool = v; }))),
      details('acc-ext', 'Bonuses from outside Arch',
        h('p', { class: 'muted tiny' }, 'Same rows as the Arch optimizer. Pet ranks use −1 for not unlocked.'),
        h('div', { class: 'grid2' }, EXTERNAL_UI_GROUPS.flatMap((g) => g.rows.map((row, i) => numberField(
          g.rows.length > 1 ? `${g.name} (${i + 1})` : g.name, a.external_levels[row] ?? 0,
          (v) => setAcc(g.name, (x) => { x.external_levels[row] = v; }), { min: -1 }))))),
      details('acc-cards', 'Cards',
        h('div', { class: 'grid4' }, BLOCK_IDS.map((id) => numberField(id, a.cards[id] | 0,
          (v) => setAcc(`Card ${id}`, (x) => { x.cards[id] = v; })))))),
  ];
}

function upgradesCard(a) {
  const open = [], locked = [];
  for (const id of UPGRADE_IDS) {
    const lock = upgradeLock(id, a);
    if (lock && !(a.upgrade_levels[id] > 0)) locked.push([id, lock]); else open.push(id);
  }
  const setLvl = (id, v) => setAcc(`#${id} level`, (x) => { x.upgrade_levels[id] = v; });
  return h('section', { class: 'card' }, h('h2', {}, 'Upgrades'),
    h('p', { class: 'muted small' }, 'Your current levels. Buying from the planner will update these for you later; for now, adjust them here.'),
    h('div', { class: 'upgrades' }, open.map((id) => {
      const lvl = a.upgrade_levels[id] | 0, cap = upgradeCap(id, a), nc = nextCost(id, a);
      return h('div', { class: 'upg' },
        h('div', { class: 'upg-name' }, h('span', { class: 'muted' }, `#${id} `), upgradeName(id),
          h('div', { class: 'muted tiny' }, nc ? `Next: ${cost(nc)}` : 'Maxed')),
        h('button', { class: 'step', disabled: lvl <= 0, onclick: () => setLvl(id, lvl - 1) }, '−'),
        h('span', { class: 'stat-val' }, lvl, h('span', { class: 'muted tiny' }, `/${cap}`)),
        h('button', { class: 'step', disabled: lvl >= cap, onclick: () => setLvl(id, lvl + 1) }, '+'));
    })),
    locked.length ? details('acc-locked', `Locked upgrades (${locked.length})`,
      h('ul', { class: 'small muted' }, locked.map(([id, why]) => h('li', {}, `#${id} ${upgradeName(id)}: ${why}`)))) : null);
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
    h('section', { class: 'card' }, h('h2', {}, 'Move to another device'),
      h('p', { class: 'muted small' }, 'Make a code, copy it (into a note or Google Doc), then paste it on the other device under Import.'),
      h('button', { onclick: async () => { out.value = await makeCode(store.data); copyBtn.disabled = false; } }, 'Make code'),
      out, copyBtn),
    h('section', { class: 'card' }, h('h2', {}, 'Import'), importBox()),
    h('section', { class: 'card' }, h('h2', {}, 'Simulation'),
      h('label', { class: 'field' }, h('span', {}, 'Runs for build rates'), seedsSel('rateSeeds', [10000, 20000, 50000])),
      h('label', { class: 'field' }, h('span', {}, 'Most runs per comparison (upgrade rankings, later steps)'), seedsSel('maxSeeds', [10000, 20000, 40000])),
      h('p', { class: 'muted tiny' }, `${pool ? pool.size : Math.min(8, navigator.hardwareConcurrency || 4)} engine workers on this device.`)),
    h('section', { class: 'card' }, h('h2', {}, 'Reset'),
      h('p', { class: 'muted small' }, 'Deletes the account and builds saved on this device. Make a code first if you want a backup.'),
      h('button', { class: 'secondary danger', onclick: async () => {
        const ok = await dialog('Delete everything?', h('p', {}, 'Your account and all builds on this device will be deleted. You can undo right after, until you close the page.'),
          [{ label: 'Cancel', value: '' }, { label: 'Delete', value: 'ok', primary: true }]);
        if (ok === 'ok') { store.replaceAll('Reset all data', store.freshData()); ui.tab = 'setup'; toast('Reset all data'); }
      } }, 'Delete all data')),
  ];
}

// ---- Help ----------------------------------------------------------------------------------
function helpTab() {
  return [
    h('section', { class: 'card prose' }, h('h2', {}, 'What this is'),
      h('p', {}, 'A planner for Idle Obelisk Miner’s Archaeology. It keeps one account (levels, upgrades, fragments, banked time) and any number of stat builds, and simulates each build with the Arch optimizer’s engine.'),
      h('p', {}, 'Times are in banked seconds: the Arch time a run uses up.'),
      h('h3', {}, 'Reading the numbers'),
      h('p', {}, 'The “±” after a number is its 95% range from the simulations. Every build is simulated on the same list of seeds, so the luck is the same for all of them and differences between builds are real.'),
      h('h3', {}, 'Not modeled'),
      h('p', {}, 'Manual crosshair taps. Also, the engine ignores Lynx Star, Kromak Statue, gilded W4 statues, World Quest 22 and Divine Challenges 14 and 17; if you have those, real rates are a bit higher.'),
      h('h3', {}, 'Privacy'),
      h('p', {}, 'Everything is saved in this browser only. Nothing is sent anywhere.')),
    h('section', { class: 'card prose' }, h('h2', {}, 'Credit'),
      h('p', {}, 'The simulation engine is from ',
        h('a', { href: 'https://github.com/lobogrande/IoM-Arch-Optimizer-Web', target: '_blank', rel: 'noopener' }, 'IoM Arch Optimizer'),
        ' by lobogrande, used under the MIT license (',
        h('a', { href: 'vendor/arch/LICENSE', target: '_blank' }, 'license'), '). Support the original: ',
        h('a', { href: 'https://ko-fi.com/lobogrande', target: '_blank', rel: 'noopener' }, 'ko-fi.com/lobogrande'), '.'),
      h('p', { class: 'muted small', id: 'engine-version' }, '')),
  ];
}

// ---- render --------------------------------------------------------------------------------
export function render() {
  if (!ui.tab || !tabs().some(([id]) => id === ui.tab)) ui.tab = D().account ? 'builds' : 'setup';
  const y = window.scrollY;
  ui.ratesEls.clear();
  const body = { setup: setupTab, builds: buildsTab, account: accountTab, settings: settingsTab, help: helpTab }[ui.tab]();
  const err = store.saveError();
  put(root, header(),
    err ? h('p', { class: 'warn' }, `Couldn’t save on this device: ${err.message}`) : null,
    h('main', {}, body));
  window.scrollTo(0, y);
  if (ui.tab === 'help') {
    fetch('vendor/arch/VERSION').then((r) => r.text()).then((v) => {
      const el = document.getElementById('engine-version');
      if (el) el.textContent = `Engine: ${v.trim()}`;
    }).catch(() => {});
  }
}

store.subscribe(() => render());
render();
