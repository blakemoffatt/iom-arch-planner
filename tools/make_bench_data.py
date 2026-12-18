"""Build the benchmark's test state from an Arch optimizer export, and the Python reference results.

The WASM engine is bit-identical to the Python engine for the same seed, so the benchmark page
checks its per-seed results against the rows written here.

Usage (from the repo root):
    python -I tools/make_bench_data.py <upstream public/ folder> <export.json> [seeds=200]

Writes bench/bench-data.json. Only game numbers go in: no profile names or ids.
"""
import json, os, random, sys

PUB, SAVE = sys.argv[1], sys.argv[2]
N = int(sys.argv[3]) if len(sys.argv) > 3 else 200
sys.path.insert(0, os.path.abspath(PUB))
from core.player import Player                      # noqa: E402
from engine.combat_loop import CombatSimulator      # noqa: E402


def engine_state(save):
    """Same rules the app will use: profile data for levels, top-level base_stats for stats."""
    prof = next(p for p in save['profiles'] if p['id'] == save['activeProfileId'])['data']
    ext = {int(k): int(v) for k, v in prof.get('external_levels', {}).items()}
    if not prof.get('geoduck_unlocked'):
        ext[8] = 0
    return {
        'asc1_unlocked': bool(prof.get('asc1_unlocked', False)),
        'asc2_unlocked': bool(prof.get('asc2_unlocked', False)),
        'arch_level': int(prof['arch_level']),
        'current_max_floor': int(prof['current_max_floor']),
        'hades_idol_level': ext.get(21, 0),
        'total_infernal_cards': int(prof.get('total_infernal_cards', 0)),
        'starting_speed_pool': int(prof.get('starting_speed_pool', 0)),
        'arch_ability_infernal_bonus': float(prof.get('arch_ability_infernal_bonus', 0) or 0) / 100.0,
        'base_stats': {k: int(v) for k, v in save.get('base_stats', prof['base_stats']).items()},
        'upgrade_levels': {str(k): int(v) for k, v in prof['upgrade_levels'].items()},
        'external_levels': {str(k): v for k, v in sorted(ext.items())},
        'cards': {k: int(v) for k, v in prof['cards'].items()},
    }


def player(s):
    """Mirrors sync_base_player in the upstream engine_worker.js."""
    p = Player()
    p.asc1_unlocked = s['asc1_unlocked']; p.asc2_unlocked = s['asc2_unlocked']
    p.arch_level = s['arch_level']; p.current_max_floor = s['current_max_floor']
    p.hades_idol_level = s['hades_idol_level']
    p.arch_ability_infernal_bonus = s['arch_ability_infernal_bonus']
    p.total_infernal_cards = s['total_infernal_cards']; p.starting_speed_pool = s['starting_speed_pool']
    for k, v in s['base_stats'].items(): p.base_stats[k] = v
    for k, v in s['upgrade_levels'].items(): p.set_upgrade_level(int(k), v)
    for k, v in s['external_levels'].items(): p.set_external_level(int(k), v)
    for k, v in s['cards'].items(): p.set_card_level(k, v)
    return p


def run(s, seed):
    p = player(s)
    random.seed(seed)                               # same order as upstream: build, seed, simulate
    r = CombatSimulator(p).run_simulation()
    frags = [r.total_frags.get(i, 0.0) for i in range(7)]
    return [r.total_time, r.total_xp] + frags + [r.highest_floor]


if __name__ == '__main__':
    state = engine_state(json.load(open(SAVE, encoding='utf-8')))
    rows = [run(state, seed) for seed in range(1, N + 1)]
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'bench', 'bench-data.json')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, 'w', encoding='utf-8') as f:
        json.dump({'columns': ['total_time', 'total_xp'] + [f'frag{i}' for i in range(7)] + ['highest_floor'],
                   'state': state, 'seeds': [1, N], 'rows': rows}, f)
    t = sum(r[0] for r in rows)
    print(f"{N} seeds: avg run {t / N:.1f}s, EXP/s {sum(r[1] for r in rows) / t:.5f}, "
          f"avg floor {sum(r[9] for r in rows) / N:.2f} -> {os.path.normpath(out)}")
