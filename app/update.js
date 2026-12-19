// Loads new releases on its own: a service worker makes every load fresh, and an open page
// checks app/version.js when it comes back on screen (and every 10 minutes), reloading when
// it's safe (nothing running, not typing).
import { VERSION } from './version.js';

const TAB_KEY = 'archPlanner.tab';

export function startUpdates({ isBusy, getTab }) {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch(() => {});
  }
  let pending = null;
  const tryReload = () => {
    if (!pending) return;
    const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (isBusy() || typing || document.querySelector('dialog[open]')) return;
    if (sessionStorage.getItem('archPlanner.reloadedFor') === pending) return;   // no loops
    sessionStorage.setItem('archPlanner.reloadedFor', pending);
    sessionStorage.setItem(TAB_KEY, getTab() || '');
    location.reload();
  };
  const check = async () => {
    try {
      const text = await fetch(new URL('./version.js', import.meta.url), { cache: 'no-store' }).then((r) => r.text());
      const m = text.match(/VERSION\s*=\s*'([^']+)'/);
      if (m && m[1] !== VERSION) pending = m[1];
    } catch { /* offline */ }
    tryReload();
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  setInterval(check, 10 * 60 * 1000);
  setInterval(tryReload, 15 * 1000);
  check();
}

/** The tab that was open before an update reload, once. */
export function restoredTab() {
  const t = sessionStorage.getItem(TAB_KEY);
  sessionStorage.removeItem(TAB_KEY);
  return t || null;
}
