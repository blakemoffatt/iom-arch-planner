"""Writes data/validation.json: the two validation rows (HANDOFF.md 6.1) as results-log entries.

Engine states only (no profile names). Usage:
  python -I tools/make_validation_log.py ../IoM-Arch-Optimizer-Web/public local/arch-planner-handoff-2/saves
"""
import json, os, sys, copy
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import refengine

pub, saves = sys.argv[1], sys.argv[2]
refengine.use_upstream(pub)
load = lambda f: json.load(open(os.path.join(saves, f), encoding='utf-8'))
a = refengine.engine_state(load('2026-12-16_lvl26_exp_build_VALIDATION_A.json'))
b = refengine.engine_state(load('2026-12-16_lvl27_exp_build_VALIDATION_B.json'))
b_end = copy.deepcopy(b)
b_end['upgrade_levels']['11'] = 11
b_end['upgrade_levels']['15'] = 2

def exp_to_next(level):
    return 10 * 1.2 ** (level + 1)

entries = [
    {'id': 'validation-a', 'date': '2026-12-16', 'build': 'EXP build (validation A)', 'kind': 'level', 'seeded': True,
     'seconds': 18513, 'start': {'level': 26, 'exp': 200}, 'end': {'level': 27, 'exp': 0},
     'earned': {'xp': exp_to_next(26) - 200, 'com': None, 'rare': None, 'epic': None},
     'purchases': [], 'state': a, 'end_state': None,
     'note': 'Started with about 200 EXP, no tapping, no purchases.'},
    {'id': 'validation-b', 'date': '2026-12-16', 'build': 'EXP build (validation B)', 'kind': 'level', 'seeded': True,
     'seconds': 23207, 'start': {'level': 27, 'exp': 0}, 'end': {'level': 28, 'exp': 0},
     'earned': {'xp': exp_to_next(27), 'com': None, 'rare': None, 'epic': None},
     'purchases': [{'id': 11, 'from': 7, 'to': 11}, {'id': 15, 'from': 1, 'to': 2}], 'state': b, 'end_state': b_end,
     'note': 'Bought Exp Gain 7→11 and Flat Damage #15 1→2 during the push; starting EXP unknown (probably some left over).'},
]
os.makedirs('data', exist_ok=True)
with open('data/validation.json', 'w', encoding='utf-8') as f:
    json.dump(entries, f, indent=1)
print('wrote data/validation.json', [round(e['earned']['xp'], 1) for e in entries])
