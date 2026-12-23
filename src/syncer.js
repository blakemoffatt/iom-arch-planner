// Keeps this device's data and the copy in the user's Google script the same. No DOM: the app
// passes in how to read, replace and remember things, so the test page can run two pretend devices.
import { makeCode, readText } from './codes.js';

// These suit the device (screen, speed), so each device keeps its own.
export const LOCAL_SETTINGS = ['theme', 'darkDefault', 'rateSeeds', 'maxSeeds', 'optSeconds'];

const sorted = (o) => (Array.isArray(o) ? o.map(sorted)
  : o && typeof o === 'object' ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sorted(o[k])])) : o);

/** The shared part of the data as text: equal text means there's nothing to sync. */
export function canon(data) {
  const settings = { ...(data.settings || {}) };
  for (const k of LOCAL_SETTINGS) delete settings[k];
  return JSON.stringify(sorted({ ...data, settings }));
}

/** Data from another device, with this device's own settings kept. */
export function withLocal(next, mine) {
  const settings = { ...next.settings };
  for (const k of LOCAL_SETTINGS) if (mine.settings && k in mine.settings) settings[k] = mine.settings[k];
  return { ...next, settings };
}

function hash(s) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677);
  }
  return `${s.length}.${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`;
}

/**
 * status: 'busy' | 'synced' | 'pending' (not saved yet) | 'waiting' (newer data, but the user is
 * mid-edit) | 'conflict' (both changed) | 'offline' | 'error'.
 *
 * state (remembered between visits): { url, rev, base, sent, at }. `base` is the data both sides
 * last agreed on, and `rev` its revision. `sent` marks saves whose answer hasn't been seen, so our
 * own save is never mistaken for another device's.
 */
export class Syncer {
  constructor({ api, state, persist, get, apply, upgrade, version = Infinity, canApply = () => true, device = '', onStatus = () => {} }) {
    Object.assign(this, { api, state, persist, get, apply, upgrade, version, canApply, device, onStatus });
    this.state.sent ||= [];
    // Through upgrade(), so fields added by a new release don't look like changes made here.
    this.base = null;
    if (state.base) { try { this.base = canon(upgrade(JSON.parse(state.base))); } catch { /* treated as never synced */ } }
    this.status = 'pending'; this.detail = null;
    this.running = null; this.again = false; this.stopped = false; this.ready = null;
  }

  #set(status, detail = null) { if (this.stopped) return; this.status = status; this.detail = detail; this.onStatus(this); }

  #agree(rev, text) {
    this.base = text;
    Object.assign(this.state, { rev, base: text, sent: [], at: Date.now() });
    this.persist(this.state);
  }

  #sending(text) {
    this.state.sent = [...this.state.sent, hash(text)].slice(-5);
    this.persist(this.state);
  }

  dirty() { const d = this.get(); return !!d.account && canon(d) !== this.base; }

  stop() { this.stopped = true; }

  /** Call after every change: gets the code ready, so it can still be sent if the app closes. */
  async touched() {
    if (!this.dirty()) return;
    if (['synced', 'pending'].includes(this.status)) this.#set('pending');
    const d = this.get(), text = canon(d);
    const code = await makeCode(d);
    this.ready = { text, code };
  }

  /** The page is closing or hidden: hand any unsaved change to the browser to send. */
  leave() {
    if (this.stopped || this.status === 'conflict' || this.state.rev == null || !this.dirty()) return false;
    const text = canon(this.get());
    if (!this.ready || this.ready.text !== text) return false;
    if (!this.api.saveOnLeave(this.state.url, { data: this.ready.code, base: this.state.rev, device: this.device })) return false;
    this.#sending(text);
    return true;
  }

  /** choice (after a conflict): { use: 'mine' | 'online', rev: the online revision the user saw }. */
  async sync(choice = null) {
    if (this.running && !choice) { this.again = true; return this.running; }
    while (this.running) await this.running;
    if (this.stopped) return undefined;
    this.running = (async () => {
      this.#set('busy');
      try {
        do { this.again = false; await this.#round(choice); choice = null; } while (this.again && !this.stopped && this.status !== 'conflict');
      } catch (e) {
        if (e instanceof TypeError || e.name === 'AbortError') this.#set('offline');
        else { console.error('Sync', e); this.#set('error', e.message); }
      }
    })();
    try { await this.running; } finally { this.running = null; }
    return undefined;
  }

  async #round(choice) {
    let online = await this.api.load(this.state.url);
    for (let i = 0; online && i < 4; i++) online = await this.#settle(online, choice);
    if (online) throw new Error('The online copy keeps changing. Try again in a moment.');
  }

  /** One look at the online copy. Returns a newer online copy if another device got in first. */
  async #settle(online, choice) {
    let theirs = null;
    if (online.data) {
      const read = await readText(online.data);
      if (read.kind !== 'planner') throw new Error('The online copy isn’t Arch Planner data.');
      if (read.data.version > this.version) throw new Error('The online copy is from a newer version of the app. Reload this page to update.');
      theirs = this.upgrade(read.data);
    }
    if (this.stopped) return null;
    const theirText = theirs && canon(theirs);
    if (theirs && online.rev !== this.state.rev && this.state.sent.includes(hash(theirText))) this.#agree(online.rev, theirText);

    const mine = this.get(), text = canon(mine);   // no waiting between here and apply()
    if (text === theirText) { this.#agree(online.rev, text); this.#set('synced'); return null; }
    const dirty = !!mine.account && text !== this.base;
    if (theirs && online.rev !== this.state.rev) {
      const use = choice && choice.rev === online.rev ? choice.use : null;
      if (!dirty || use === 'online') {
        if (!use && !this.canApply()) { this.#set('waiting'); return null; }
        this.apply(withLocal(theirs, mine), { device: online.device, chosen: !!use });
        this.#agree(online.rev, theirText);
        this.#set('synced');
        return null;
      }
      if (use !== 'mine') {
        this.#set('conflict', { rev: online.rev, device: online.device, savedAt: online.savedAt, data: theirs });
        return null;
      }
    } else if (theirs ? !dirty : !mine.account) { this.#set('synced'); return null; }

    const data = await makeCode(mine);
    if (this.stopped) return null;
    this.#sending(text);
    // Based on the revision just looked at, never forced: a save that lands in between is seen.
    const res = await this.api.save(this.state.url, { data, base: online.rev, device: this.device });
    if (this.stopped) return null;
    if (res.conflict) return res;
    this.#agree(res.rev, text);
    if (this.dirty()) this.again = true;
    this.#set(this.again ? 'busy' : 'synced');
    return null;
  }
}
