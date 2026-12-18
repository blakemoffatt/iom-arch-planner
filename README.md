# IoM Arch Planner

A personal planner for Idle Obelisk Miner's Archaeology: saved builds per goal, upgrade
rankings per currency, and a run planner over banked seconds. Plain HTML + JS, hosted on
GitHub Pages. Work in progress.

## Credit

The simulation engine is from [IoM Arch Optimizer](https://github.com/lobogrande/IoM-Arch-Optimizer-Web)
by lobogrande, used under the MIT license. Its files are in `vendor/arch/`, unchanged, with
their license and the upstream commit in `vendor/arch/VERSION`.

## Layout

- `vendor/arch/`: the upstream engine (`engine.wasm`, `wasm_state_codec.js`, `game_data.js`).
- `bench/`: step 0 benchmark page (accuracy check against the Python engine, speed per worker count).
- `tools/`: desktop-only Python scripts, not part of the site.

## Running locally

```
python -m http.server 8000
```

then open http://localhost:8000/. (The engine loads over http, so opening the file directly won't work.)

To regenerate the benchmark's reference data from an export (needs a checkout of the upstream repo):

```
python -I tools/make_bench_data.py <upstream>/public <export.json> 200
```
