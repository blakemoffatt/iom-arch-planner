// Talks to the user's own Google Apps Script (tools/sync-script.gs), which keeps the export code.
// Requests are plain-text "simple" ones: Apps Script can't answer a CORS preflight.

/** The web address of a deployed script, tidied up, or null if it doesn't look like one. */
export function syncUrl(text) {
  const m = String(text || '').trim().match(/^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec/);
  return m ? m[0] : null;
}

/** A link that connects another device. After the #, so it isn't sent to the site's server. */
export const setupLink = (url, page) => `${page.split('#')[0]}#sync=${url.split('/s/')[1].split('/')[0]}`;

/** The script's address from what was pasted or opened: the address itself or a setup link. */
export function syncAddress(text) {
  const m = String(text || '').trim().match(/#sync=([\w-]{20,})$/);
  return m ? `https://script.google.com/macros/s/${m[1]}/exec` : syncUrl(text);
}

// A phone can freeze a request when the app goes to the background, so give up after a while.
async function request(url, options) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 30000);
  try { return await answer(await fetch(url, { ...options, credentials: 'omit', signal: stop.signal })); }
  finally { clearTimeout(timer); }
}

async function answer(res) {
  const text = await res.text();
  let out;
  try { out = JSON.parse(text); } catch {
    // Google answers with a web page (not JSON) when the script isn't open to "Anyone".
    throw new Error('The address answered, but not as the sync script. Check it’s deployed with access set to Anyone.');
  }
  if (!out.ok && !out.conflict) throw new Error(out.error || 'The sync script reported a problem.');
  return out;
}

/** → { rev, data (null if nothing saved yet), dataRev, savedAt, device, copies } */
export async function load(url, { slot = 'main', rev = null } = {}) {
  const q = new URLSearchParams({ slot, t: Date.now(), ...(rev ? { rev } : {}) });
  return request(`${url}?${q}`, { cache: 'no-store' });
}

/** → { ok: true, rev } or { conflict: true, rev, data, … } with the copy that got there first. */
export async function save(url, { data, base, device = '', slot = 'main', force = false }) {
  const body = JSON.stringify({ slot, data, base, device, force });
  return request(url, { method: 'POST', body });
}

/** Last-moment save while the page is being closed or hidden. True if the browser took it. */
export function saveOnLeave(url, { data, base, device = '', slot = 'main' }) {
  return navigator.sendBeacon(url, JSON.stringify({ slot, data, base, device }));
}
