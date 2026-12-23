// Sync in the app: when to sync, the status line, and the Sync card. The rules are in src/syncer.js.
import * as store from './store.js';
import * as api from '../src/sync.js';
import { Syncer } from '../src/syncer.js';
import { DATA_VERSION } from '../src/account.js';

const KEY = 'archPlanner.sync';          // kept apart from the data, so codes never include the address
const TEST_KEY = 'archPlanner.syncTestUrl';
const ua = navigator.userAgent;
const DEVICE = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone'
  : /Windows/.test(ua) ? 'Windows computer' : /Mac/.test(ua) ? 'Mac' : 'Computer';

const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const persist = (state) => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* syncs from scratch next time */ } };

let syncer = null, timer = null, applying = false, lastTyped = 0, ui = null;

const midEdit = () => !!document.querySelector('dialog[open]')
  || (Date.now() - lastTyped < 20000 && /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || ''));

function begin(state) {
  syncer = new Syncer({
    api, state, persist, device: DEVICE, version: DATA_VERSION,
    get: () => store.data, upgrade: store.upgrade, canApply: () => !midEdit(),
    apply: (next, { device, chosen }) => {
      applying = true;
      try { store.replaceAll('Loaded the online copy', next); } finally { applying = false; }
      ui.toast(chosen ? 'Loaded the online copy' : `Loaded changes from your ${device || 'other device'}`, { undo: chosen });
    },
    onStatus: refresh,
  });
  return syncer.sync();
}

export function startSync(helpers) {
  ui = helpers;
  document.addEventListener('input', () => { lastTyped = Date.now(); }, true);
  store.subscribe(() => {
    if (!syncer || applying) return;
    syncer.touched();
    clearTimeout(timer);
    if (syncer.status !== 'conflict') timer = setTimeout(() => syncer?.sync(), 3000);
  });
  const auto = () => { if (syncer && syncer.status !== 'conflict' && document.visibilityState === 'visible') syncer.sync(); };
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? syncer?.leave() : auto()));
  addEventListener('pagehide', () => syncer?.leave());
  addEventListener('online', auto);
  setInterval(auto, 60000);
  setInterval(() => { if (syncer?.status === 'waiting') auto(); }, 5000);
  addEventListener('hashchange', openedLink);

  let state = null;
  try { state = JSON.parse(read(KEY)); } catch { /* not set up */ }
  if (state && api.syncUrl(state.url)) begin(state);
  openedLink();
}

/** Opened from a setup link: take the address out of the address bar, then ask. */
async function openedLink() {
  const url = api.syncAddress(location.href);
  if (!location.hash.startsWith('#sync=')) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (!url) return ui.toast('That sync link isn’t complete. Copy it again.', { undo: false });
  if (syncer && syncer.state.url === url) return ui.toast('Sync is already on', { undo: false });
  const ok = await ui.dialog('Turn on sync?',
    ui.h('p', {}, 'This link connects this device to an online copy of your data. Only continue if you made the link yourself.'),
    [{ label: 'Cancel', value: '' }, { label: 'Turn on', value: 'ok', primary: true }]);
  if (ok === 'ok') await connect(url);
}

async function connect(text) {
  const url = api.syncAddress(text);
  if (!url) return ui.toast('That isn’t a script web address or setup link', { undo: false });
  if (syncer) syncer.stop();
  const state = { url, rev: null, base: null, sent: [], at: null };
  persist(state);
  await begin(state);
  ui.render();
  if (syncer?.status === 'conflict') await choose();
}

/** Turns sync off on this device only. The online copy stays. */
export function disconnect() {
  if (!syncer) return;
  clearTimeout(timer);
  syncer.stop(); syncer = null;
  try { localStorage.removeItem(KEY); } catch { /* */ }
  refresh();
}

export const syncOn = () => !!syncer;

const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '–');

async function choose() {
  const c = syncer?.status === 'conflict' ? syncer.detail : null;
  if (!c) return;
  const { h } = ui, me = store.data, names = (d) => d.builds.map((b) => b.name).join(', ') || 'None';
  const row = (label, a, b) => h('tr', {}, h('th', {}, label), h('td', {}, a), h('td', {}, b));
  const pick = await ui.dialog('Which copy do you want?',
    h('div', {},
      h('p', {}, 'This device and the online copy have different changes. The one you pick replaces the other.'),
      h('table', { class: 'sync-pick' },
        h('tr', {}, h('th', {}), h('th', {}, 'This device'), h('th', {}, 'Online')),
        row('Saved from', DEVICE, c.device || '–'),
        row('Saved', 'Not saved yet', when(c.savedAt)),
        row('Level', me.account?.arch_level ?? '–', c.data.account?.arch_level ?? '–'),
        row('Exp', (me.account?.current_exp ?? 0).toLocaleString(), (c.data.account?.current_exp ?? 0).toLocaleString()),
        row('Builds', names(me), names(c.data)))),
    [{ label: 'Decide later', value: '' }, { label: 'Use online', value: 'online' }, { label: 'Keep this device’s', value: 'mine' }]);
  if (!pick || !syncer) return;
  await syncer.sync({ use: pick, rev: c.rev });
  // Another device saved while the question was open: ask again about the newer copy.
  if (syncer?.status === 'conflict' && syncer.detail.rev !== c.rev) await choose();
}

function words() {
  const s = syncer;
  return { busy: ['Syncing…', ''], synced: ['Synced', 'ok'], pending: ['Saving soon…', ''], waiting: ['Newer data waiting', ''],
    conflict: ['Sync: choose a copy', 'bad'], offline: ['Sync: offline', ''], error: ['Sync problem', 'bad'] }[s.status];
}

function fillChip(el) {
  el.hidden = !syncer;
  if (!syncer) return;
  const [text, tone] = words();
  el.textContent = text;
  el.className = `sync-chip ${tone}`;
}

/** The small status in the header. Tapping it opens Settings, or the choice if there is one. */
export function syncChip() {
  const el = ui.h('button', { id: 'sync-chip', type: 'button', onclick: () => (syncer?.status === 'conflict' ? choose() : ui.openSettings()) });
  fillChip(el);
  return el;
}

function statusBody() {
  const { h } = ui, s = syncer;
  const note = {
    busy: 'Checking the online copy…', synced: 'Everything is saved online.', pending: 'Changes here will be saved in a few seconds.',
    waiting: 'Another device saved changes. They’ll load when you finish editing.',
    conflict: 'This device and the online copy have different changes. Sync is paused until you choose one.',
    offline: 'Can’t reach your Google script. Changes are saved on this device and will sync when it’s back.', error: s.detail,
  }[s.status];
  return [
    h('p', { class: s.status === 'conflict' || s.status === 'error' ? 'warn' : '' }, note),
    s.state.at ? h('p', { class: 'muted small' }, `Last synced ${when(s.state.at)}`) : null,
    s.status === 'conflict' ? h('button', { onclick: choose }, 'Choose a copy')
      : h('button', { class: 'secondary', disabled: s.status === 'busy', onclick: () => s.sync() }, 'Sync now'),
  ];
}

function refresh() {
  const chip = document.getElementById('sync-chip'), body = document.getElementById('sync-status');
  if (chip) fillChip(chip);
  if (body && syncer) ui.put(body, statusBody());
}

export function syncCard() {
  const { h } = ui;
  if (syncer) {
    const linkBtn = h('button', { class: 'secondary', onclick: async () => {
      const link = api.setupLink(syncer.state.url, location.href);
      try { await navigator.clipboard.writeText(link); linkBtn.textContent = 'Copied ✓'; } catch {
        const box = h('input', { type: 'text', readonly: true, value: link });
        linkBtn.after(box); box.select(); linkBtn.textContent = 'Copy the link below';
      }
    } }, 'Copy setup link');
    return h('section', { class: 'card' }, h('h2', {}, 'Sync'),
      h('div', { id: 'sync-status' }, statusBody()),
      h('h3', {}, 'Add another device'),
      h('p', { class: 'muted small' }, 'Open this link on the other device, or paste it into Settings there. Treat it like a password: anyone who has it can read and change your saved data.'),
      linkBtn,
      h('button', { class: 'secondary danger', onclick: () => { disconnect(); ui.render(); ui.toast('Sync is off on this device', { undo: false }); } }, 'Turn off on this device'));
  }
  const known = api.syncUrl(read(TEST_KEY));
  const box = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, value: known || '',
    placeholder: 'Script web address or setup link', 'aria-label': 'Script web address or setup link' });
  const btn = h('button', { onclick: async () => {
    btn.disabled = true; btn.textContent = 'Connecting…';
    await connect(box.value);
    if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Turn on sync'; }
  } }, 'Turn on sync');
  return h('section', { class: 'card' }, h('h2', {}, 'Sync'),
    h('p', { class: 'muted small' }, 'Keeps your devices the same by saving to your own Google script.'),
    known ? h('p', { class: 'small' }, 'The address from your sync test is filled in.') : null,
    box, btn,
    h('p', { class: 'muted small' }, 'No script yet? ', h('a', { href: 'sync-test/', target: '_blank' }, 'Set one up'), '.'));
}
