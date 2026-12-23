# IoM Arch Planner

A personal planner for Idle Obelisk Miner's Archaeology: saved builds per goal, upgrade
rankings per currency, and a run planner over banked seconds. Plain HTML + JS, hosted on
GitHub Pages. Work in progress.

## Credit

The simulation engine is from [IoM Arch Optimizer](https://github.com/lobogrande/IoM-Arch-Optimizer-Web)
by lobogrande, used under the MIT license. Its files are in `vendor/arch/`, unchanged, with
their license and the upstream commit in `vendor/arch/VERSION`.

## Layout

- `index.html`, `app/`: the app (UI, saved state, engine worker).
- `src/`: the model, no DOM: account and builds, game rules, sim core (worker pool, cache,
  shared-seed comparisons), rates and ranges, export codes.
- `vendor/arch/`: the upstream engine (`engine.wasm`, `wasm_state_codec.js`, `game_data.js`).
- `test/`: test page checking the app against the Python engine (open `/test/`).
- `bench/`: engine benchmark (accuracy check, speed per worker count).
- `sync-test/`: setup steps and a check for optional sync through your own Google Apps Script
  (`tools/sync-script.gs`). The rules are in `src/syncer.js`, the app side in `app/syncing.js`.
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

To regenerate the test page's reference data (anonymized copies of exports plus Python results):

```
python -I tools/make_test_data.py <upstream>/public <saves folder> 5000
```

To regenerate the results log's two validation rows (`data/validation.json`, engine states only):

```
python -I tools/make_validation_log.py <upstream>/public <saves folder>
```

## Releasing

Change the id in `app/version.js` with every release. `sw.js` makes every load check the
server for new files, and an open page that sees a new id reloads itself when nothing is running.
