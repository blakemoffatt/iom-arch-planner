// Engine benchmark (step 0). Plain script, no build step.
'use strict';

const BLOCK = 250;                 // seeds per task, like the app's planned seed blocks
const COLS = 10;
const $ = (id) => document.getElementById(id);
const fmt = (n, d = 0) => n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });

const hc = navigator.hardwareConcurrency || 0;
const maxWorkers = Math.min(12, Math.max(4, hc || 4));
const counts = [1, 2, 3, 4, 6, 8, 10, 12].filter((n) => n <= maxWorkers);

// ---- worker pool ------------------------------------------------------------
let seq = 0;
function call(w, msg, transfer) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    const onMsg = (e) => {
      if (e.data.id !== id) return;
      w.removeEventListener('message', onMsg);
      e.data.ok ? resolve(e.data) : reject(new Error(e.data.error));
    };
    w.addEventListener('message', onMsg);
    w.postMessage({ id, ...msg }, transfer || []);
  });
}

// Runs [from..to] in blocks of BLOCK across the given workers; returns rows in seed order.
async function runSeeds(workers, state, from, to, onBlock) {
  const blocks = [];
  for (let s = from; s <= to; s += BLOCK) blocks.push([s, Math.min(to, s + BLOCK - 1)]);
  const out = new Float64Array((to - from + 1) * COLS);
  let next = 0;
  await Promise.all(workers.map(async (w) => {
    while (next < blocks.length) {
      const [a, b] = blocks[next++];
      const { rows } = await call(w, { cmd: 'run', state, from: a, to: b });
      out.set(rows, (a - from) * COLS);
      onBlock && onBlock(b - a + 1);
    }
  }));
  return out;
}

// Keeps every worker busy with consecutive seed blocks until `seconds` have passed.
async function runFor(workers, state, startSeed, seconds, onBlock) {
  let nextSeed = startSeed, runs = 0;
  const t = performance.now();
  const until = t + seconds * 1000;
  await Promise.all(workers.map(async (w) => {
    while (performance.now() < until) {
      const a = nextSeed; nextSeed += BLOCK;
      await call(w, { cmd: 'run', state, from: a, to: a + BLOCK - 1 });
      runs += BLOCK;
      onBlock && onBlock();
    }
  }));
  return { runs, secs: (performance.now() - t) / 1000 };
}

// ---- page -------------------------------------------------------------------
function showDevice(extra = {}) {
  const items = {
    'Logical cores reported': hc || 'not reported',
    'Worker counts to test': counts.join(', '),
    ...extra,
  };
  $('device').innerHTML = Object.entries(items).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
}

function deviceSummary() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return ios ? 'iOS device' : (/Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : 'Other');
}

async function main() {
  const startBtn = $('start');
  startBtn.disabled = true;
  $('size').disabled = true;
  const perCount = parseFloat($('size').value);   // seconds per worker count
  const prog = $('prog');
  const status = (t) => { $('status').textContent = t; };
  prog.hidden = false;
  const report = [];
  const lowPowerHint = [];

  try {
    status('Loading test data...');
    const [data, version] = await Promise.all([
      fetch('bench-data.json').then((r) => r.json()),
      fetch('../vendor/arch/VERSION').then((r) => r.text()).catch(() => '?'),
    ]);
    $('ver').textContent = version.trim();

    status(`Starting ${maxWorkers} workers...`);
    const t0 = performance.now();
    const workers = Array.from({ length: maxWorkers }, () => new Worker('worker.js'));
    const inits = await Promise.all(workers.map((w) => call(w, { cmd: 'init' })));
    const bootMs = performance.now() - t0;
    showDevice({ 'Engine start (all workers)': fmt(bootMs) + ' ms',
                 'Engine start (one worker)': fmt(Math.min(...inits.map((i) => i.ms))) + ' ms' });

    // 1. Accuracy: seeds must match the Python engine exactly.
    status('Checking accuracy against the Python engine...');
    const [from, to] = data.seeds;
    const rows = await runSeeds(workers, data.state, from, to);
    let mismatches = 0, firstBad = null;
    data.rows.forEach((ref, i) => {
      for (let c = 0; c < COLS; c++) {
        if (rows[i * COLS + c] !== ref[c]) {
          mismatches++;
          if (!firstBad) firstBad = `seed ${from + i}, ${data.columns[c]}: engine ${rows[i * COLS + c]} vs Python ${ref[c]}`;
          break;
        }
      }
    });
    const nSeeds = to - from + 1;
    $('checkCard').hidden = false;
    $('check').innerHTML = mismatches === 0
      ? `<span class="ok">✓ All ${nSeeds} runs match the Python engine exactly.</span>`
      : `<span class="bad">✗ ${mismatches} of ${nSeeds} runs differ.</span> First: ${firstBad}`;
    report.push(`accuracy: ${mismatches === 0 ? 'all ' + nSeeds + ' match' : mismatches + '/' + nSeeds + ' differ; ' + firstBad}`);

    // Warm-up so the JIT has compiled everything before timing.
    status('Warming up...');
    await runSeeds(workers, data.state, 100001, 100000 + BLOCK * maxWorkers);

    // 2. Speed per worker count.
    $('speedCard').hidden = false;
    const tStart = performance.now();
    const total = counts.length * perCount * 1000;
    let base = null, best = null;
    for (const k of counts) {
      status(`Timing ${k} worker${k > 1 ? 's' : ''}...`);
      const { runs, secs } = await runFor(workers.slice(0, k), data.state, 1000001 + k * 10000000, perCount,
        () => { prog.value = Math.min(1, (performance.now() - tStart) / total); });
      const rate = runs / secs;
      if (base === null) base = rate;
      if (!best || rate > best.rate) best = { k, rate };
      const tr = document.createElement('tr');
      tr.dataset.k = k;
      tr.innerHTML = `<td>${k}</td><td>${fmt(rate)}</td><td>${fmt(1000 / rate * k, 3)}</td><td>${fmt(rate / base, 1)}×</td>`;
      $('speed').appendChild(tr);
      report.push(`workers ${k}: ${fmt(rate)} runs/s (${fmt(1000 / rate * k, 3)} ms/run per worker)`);
      if (document.hidden) lowPowerHint.push(k);
    }
    $('speed').querySelector(`tr[data-k="${best.k}"]`).classList.add('best');
    workers.forEach((w) => w.terminate());

    const n10k = 10000 / best.rate;
    status(`Done. Best: ${best.k} workers, ${fmt(best.rate)} runs/s. 10,000 runs take about ${n10k < 1 ? fmt(n10k * 1000) + ' ms' : fmt(n10k, 1) + ' s'}.`);
    if (lowPowerHint.length) report.push(`note: page was in the background during worker counts ${lowPowerHint.join(', ')}`);
    $('reportCard').hidden = false;
    $('report').value = [
      `Arch Planner benchmark (${new Date().toISOString().slice(0, 16)}Z)`,
      `device: ${deviceSummary()}; cores reported: ${hc || 'n/a'}; seconds per count: ${perCount}`,
      `engine: ${version.trim()}; start ${fmt(bootMs)} ms for ${maxWorkers} workers`,
      ...report,
      `best: ${best.k} workers, ${fmt(best.rate)} runs/s`,
      `ua: ${navigator.userAgent}`,
    ].join('\n');
  } catch (err) {
    status('');
    $('checkCard').hidden = false;
    $('check').innerHTML = `<span class="bad">Error: ${err.message}</span>`;
  } finally {
    prog.hidden = true;
    startBtn.disabled = false;
    $('size').disabled = false;
    startBtn.textContent = 'Run again';
  }
}

$('start').addEventListener('click', () => { $('speed').innerHTML = ''; main(); });
$('copy').addEventListener('click', async () => {
  const ta = $('report');
  try { await navigator.clipboard.writeText(ta.value); }
  catch { ta.select(); document.execCommand('copy'); }
  $('copy').textContent = 'Copied';
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
});
showDevice();
fetch('../vendor/arch/VERSION').then((r) => r.text()).then((v) => { $('ver').textContent = v.trim(); }).catch(() => {});
