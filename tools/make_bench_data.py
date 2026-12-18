"""Build the benchmark's test state from an Arch optimizer export, and the Python reference results.

The WASM engine is bit-identical to the Python engine for the same seed, so the benchmark page
checks its per-seed results against the rows written here.

Usage (from the repo root):
    python -I tools/make_bench_data.py <upstream public/ folder> <export.json> [seeds=200]

Writes bench/bench-data.json. Only game numbers go in: no profile names or ids.
"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import refengine as ref                             # noqa: E402

if __name__ == '__main__':
    PUB, SAVE = sys.argv[1], sys.argv[2]
    N = int(sys.argv[3]) if len(sys.argv) > 3 else 200
    ref.use_upstream(PUB)
    state = ref.engine_state(json.load(open(SAVE, encoding='utf-8')))
    rows = [ref.run(state, seed) for seed in range(1, N + 1)]
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'bench', 'bench-data.json')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'columns': ref.COLUMNS, 'state': state, 'seeds': [1, N], 'rows': rows}, f)
    t = sum(r[0] for r in rows)
    print(f"{N} seeds: avg run {t / N:.1f}s, EXP/s {sum(r[1] for r in rows) / t:.5f}, "
          f"avg floor {sum(r[9] for r in rows) / N:.2f} -> {os.path.normpath(out)}")
