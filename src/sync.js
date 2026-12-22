// Talks to the user's own Google Apps Script (tools/sync-script.gs), which keeps the export code.
// Requests are plain-text "simple" ones: Apps Script can't answer a CORS preflight.

/** The web address of a deployed script, tidied up, or null if it doesn't look like one. */
export function syncUrl(text) {
  const m = String(text || '').trim().match(/^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec/);
  return m ? m[0] : null;
}

async function answer(res) {
  let out;
  try { out = JSON.parse(await res.text()); } catch {
    // Google answers with a web page (not JSON) when the script isn't open to "Anyone".
    throw new Error('The address answered, but not as the sync script. Check it’s deployed with access set to Anyone.');
  }
  if (!out.ok && !out.conflict) throw new Error(out.error || 'The sync script reported a problem.');
  return out;
}

/** → { rev, data (null if nothing saved yet), dataRev, savedAt, device, copies } */
export async function load(url, { slot = 'main', rev = null } = {}) {
  const q = new URLSearchParams({ slot, t: Date.now(), ...(rev ? { rev } : {}) });
  return answer(await fetch(`${url}?${q}`, { credentials: 'omit', cache: 'no-store' }));
}

/** → { ok: true, rev } or { conflict: true, rev, data, … } with the copy that got there first. */
export async function save(url, { data, base, device = '', slot = 'main', force = false }) {
  const body = JSON.stringify({ slot, data, base, device, force });
  return answer(await fetch(url, { method: 'POST', body, credentials: 'omit' }));
}

/** Last-moment save while the page is being closed or hidden. True if the browser took it. */
export function saveOnLeave(url, { data, base, device = '', slot = 'main' }) {
  return navigator.sendBeacon(url, JSON.stringify({ slot, data, base, device }));
}
