// Benchmark worker: loads the vendored WASM engine once, then runs seed ranges on request.
// Replies with a Float64Array of 10 numbers per seed:
// [total_time, total_xp, frag0..frag6, highest_floor]  (same columns as tools/make_bench_data.py)

importScripts('../vendor/arch/wasm_state_codec.js');
const codec = self.IoMWasmStateCodec;
const COLS = 10;
let engine = null;

async function load() {
  const res = await fetch(new URL('../vendor/arch/engine.wasm', self.location.href));
  if (!res.ok) throw new Error('engine.wasm: HTTP ' + res.status);
  const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {});
  const v = instance.exports.engine_schema_version();
  if (v !== codec.SCHEMA_VERSION) {
    throw new Error(`engine.wasm schema ${v} does not match codec schema ${codec.SCHEMA_VERSION}`);
  }
  engine = instance.exports;
}

function runRange(state, from, to) {
  const input = codec.packPlayerState(state);
  const ptr = engine.engine_alloc(codec.INPUT_SIZE);
  new Uint8Array(engine.memory.buffer, ptr, codec.INPUT_SIZE).set(input);
  const out = new Float64Array((to - from + 1) * COLS);
  try {
    for (let seed = from, row = 0; seed <= to; seed++, row += COLS) {
      const rp = engine.engine_run_simulation(ptr, codec.INPUT_SIZE, seed >>> 0);
      if (rp === 0) throw new Error('engine_run_simulation failed for seed ' + seed);
      // Result layout from wasm_state_codec.js decodeResult (schema 1).
      const dv = new DataView(engine.memory.buffer, rp, engine.engine_last_result_len());
      out[row] = dv.getFloat64(48, true);      // total_time
      out[row + 1] = dv.getFloat64(56, true);  // total_xp
      for (let i = 0; i < 7; i++) out[row + 2 + i] = dv.getFloat64(152 + i * 8, true);
      out[row + 9] = dv.getUint32(4, true);    // highest_floor
    }
  } finally {
    engine.engine_free(ptr, codec.INPUT_SIZE);
  }
  return out;
}

self.onmessage = async (e) => {
  const { id, cmd } = e.data;
  try {
    if (cmd === 'init') {
      const t = performance.now();
      await load();
      self.postMessage({ id, ok: true, ms: performance.now() - t });
    } else if (cmd === 'run') {
      const rows = runRange(e.data.state, e.data.from, e.data.to);
      self.postMessage({ id, ok: true, rows }, [rows.buffer]);
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
