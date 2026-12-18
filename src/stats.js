// Rates and ranges from sim rows. Rows are a flat Float64Array, COLS numbers per run:
// [total_time, total_xp, frag0..frag6, highest_floor]. Arithmetic order follows tools/roi.py
// ratio_diff so results can be checked against Python.

export const COLS = 10;
export const COL = { time: 0, xp: 1, frag: (i) => 2 + i, floor: 9 };
export const Z95 = 1.96;
export const Z99 = 2.576;

/** Rate = sum(col) / sum(time) over the first n runs, with the 95% half-range (ratio estimator). */
export function rate(rows, col, n) {
  let sx = 0, st = 0;
  for (let i = 0; i < n; i++) { sx += rows[i * COLS + col]; st += rows[i * COLS]; }
  const r = sx / st, mt = st / n;
  let sz = 0;
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) { z[i] = (rows[i * COLS + col] - r * rows[i * COLS]) / mt; sz += z[i]; }
  const m = sz / n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (z[i] - m) * (z[i] - m);
  const se = Math.sqrt(ss / (n - 1)) / Math.sqrt(n);
  return { value: r, se, half95: Z95 * se };
}

/**
 * Paired change in rate (candidate - baseline) on the same seeds 1..n, with its standard error
 * (ratio estimator, linearized). Same formula as tools/roi.py ratio_diff.
 */
export function rateDiff(base, cand, col, n) {
  let sb = 0, tb = 0, sc = 0, tc = 0;
  for (let i = 0; i < n; i++) { sb += base[i * COLS + col]; tb += base[i * COLS]; }
  for (let i = 0; i < n; i++) { sc += cand[i * COLS + col]; tc += cand[i * COLS]; }
  const rb = sb / tb, rc = sc / tc;
  const z = new Float64Array(n);
  let sz = 0;
  for (let i = 0; i < n; i++) {
    const k = i * COLS;
    z[i] = (cand[k + col] - rc * cand[k]) / (tc / n) - (base[k + col] - rb * base[k]) / (tb / n);
    sz += z[i];
  }
  const m = sz / n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (z[i] - m) ** 2;
  const se = Math.sqrt(ss / (n - 1)) / Math.sqrt(n);
  return { base: rb, cand: rc, diff: rc - rb, se, half95: Z95 * se };
}

/** Share of runs whose highest floor reaches `floor`, with a 95% half-range. */
export function reach(rows, floor, n) {
  let k = 0;
  for (let i = 0; i < n; i++) if (rows[i * COLS + 9] >= floor) k++;
  const p = k / n;
  const se = Math.sqrt(Math.max(p * (1 - p), 0) / n);
  return { value: p, count: k, se, half95: Z95 * se };
}

/** Paired change in the chance of reaching `floor`, same seeds 1..n. */
export function reachDiff(base, cand, floor, n) {
  let sd = 0;
  const d = new Int8Array(n);
  for (let i = 0; i < n; i++) {
    d[i] = (cand[i * COLS + 9] >= floor) - (base[i * COLS + 9] >= floor);
    sd += d[i];
  }
  const m = sd / n;
  let ss = 0;
  for (let i = 0; i < n; i++) ss += (d[i] - m) ** 2;
  const se = Math.sqrt(ss / (n - 1)) / Math.sqrt(n);
  let pb = 0;
  for (let i = 0; i < n; i++) if (base[i * COLS + 9] >= floor) pb++;
  return { base: pb / n, cand: pb / n + m, diff: m, se, half95: Z95 * se };
}

/** Plain mean of a column over the first n runs. */
export function mean(rows, col, n) {
  let s = 0;
  for (let i = 0; i < n; i++) s += rows[i * COLS + col];
  return s / n;
}

/** Column totals over the first n runs, summed in seed order (for exact checks against Python). */
export function sums(rows, n) {
  const out = new Array(COLS).fill(0);
  for (let i = 0; i < n; i++) for (let c = 0; c < COLS; c++) out[c] += rows[i * COLS + c];
  return out;
}
