// Runs the sync round trip against a real deployed script, from whichever device opens this page.
import { syncUrl, load, save, saveOnLeave } from '../src/sync.js';
import { makeCode, readText } from '../src/codes.js';

const KEY = 'archPlanner.syncTestUrl';
const slot = 'test';
const input = document.getElementById('url'), out = document.getElementById('out'), run = document.getElementById('run');
const device = /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : /Android/.test(navigator.userAgent) ? 'Android' : 'Desktop';
input.value = localStorage.getItem(KEY) || '';

function line(ok, text) {
  const li = document.createElement('li');
  li.className = ok === null ? 'muted' : ok ? 'ok' : 'bad';
  li.textContent = `${ok === null ? '' : ok ? '✓ ' : '✗ '}${text}`;
  out.append(li);
}
// About the size of a real save, and different every time.
const sample = () => ({ app: 'arch-planner', version: 1, syncTest: true, stamp: `${device} ${new Date().toISOString()}`,
  filler: Array.from(crypto.getRandomValues(new Uint32Array(1500))) });
const secs = (t0) => `${((performance.now() - t0) / 1000).toFixed(1)} sec`;
const need = (ok, text) => { line(ok, text); if (!ok) throw new Error('stopped'); };

run.addEventListener('click', async () => {
  out.replaceChildren();
  const url = syncUrl(input.value);
  if (!url) { line(false, 'That isn’t a script web address. It starts with https://script.google.com/macros/s/ and ends in /exec.'); return; }
  localStorage.setItem(KEY, url);
  run.disabled = true;
  try {
    let t0 = performance.now();
    const before = await load(url, { slot });
    line(true, `Loaded in ${secs(t0)}`);
    line(null, before.data ? `Last test save: ${before.device}, ${new Date(before.savedAt).toLocaleString()}` : 'Nothing saved here yet');

    const mine = sample(), data = await makeCode(mine);
    t0 = performance.now();
    const saved = await save(url, { slot, data, base: before.rev, device });
    need(saved.ok, `Saved ${data.length.toLocaleString()} characters in ${secs(t0)}`);

    const back = await load(url, { slot });
    const same = back.data === data && (await readText(back.data)).data.stamp === mine.stamp;
    need(same, 'Loaded the same data back');

    const late = await save(url, { slot, data, base: before.rev, device });
    need(late.conflict === true && late.rev === back.rev, 'An out-of-date save is refused, not overwritten');

    const last = await makeCode(sample());
    const sent = saveOnLeave(url, { slot, data: last, base: back.rev, device });
    let got = false;
    for (let i = 0; sent && !got && i < 8; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      got = (await load(url, { slot })).data === last;
    }
    line(got, got ? 'Saving while the app closes works' : 'Saving while the app closes didn’t get through (the app would save sooner instead)');
    line(null, 'Done. Now run this on your other device: it should show this device as the last test save.');
  } catch (e) {
    if (e.message !== 'stopped') line(false, e instanceof TypeError ? 'Couldn’t reach the script. Check the connection and the address.' : e.message);
  } finally { run.disabled = false; }
});

// Fetched up front: iPhone only allows copying straight from the tap.
const copy = document.getElementById('copy');
fetch('../tools/sync-script.gs').then((r) => { if (!r.ok) throw new Error(); return r.text(); }).then((script) => {
  copy.disabled = false;
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(script); copy.textContent = 'Copied ✓'; } catch {
      const t = document.createElement('textarea');
      t.value = script; t.readOnly = true; t.rows = 8; t.style.width = '100%';
      copy.after(t); t.select();
      copy.textContent = 'Couldn’t copy: select the text below';
    }
  });
}).catch(() => { copy.textContent = 'Couldn’t load the script. Reload the page.'; });
