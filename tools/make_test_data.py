"""Build the test page's fixtures and Python reference results.

Copies Arch optimizer exports into test/fixtures/ with profile names and ids replaced, then runs
the Python engine on them so test/ can check the app's importer and sim core against it.

Usage (from the repo root):
    python -I tools/make_test_data.py <upstream public/ folder> <saves folder> [seeds=5000]
"""
import json, math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import refengine as ref                             # noqa: E402

FIXTURES = {   # fixture name -> export file in the saves folder
    'lvl30_exp': '2026-12-17_lvl30_exp_build.json',
    'lvl30_rare': '2026-12-17_lvl30_rare_build.json',
    'lvl26_exp_validation_a': '2026-12-16_lvl26_exp_build_VALIDATION_A.json',
    'lvl26_rare_stale_profile_stats': '2026-12-16_lvl26_rare_build_top_level_stats_differ_from_profile.json',
}
PAIRS = [   # (name, fixture, change, column) -> paired ratio difference like tools/roi.py ratio_diff
    ('exp30 Flat Damage #9 +1, EXP', 'lvl30_exp', {'upgrade': [9, 1]}, 1),
    ('rare30 Str +1, Rare', 'lvl30_rare', {'stat': ['Str', 1]}, 4),
]


def nsum(xs):
    """Plain left-to-right float sum. Python 3.12+ sum() compensates rounding, JS doesn't."""
    t = 0.0
    for x in xs:
        t += x
    return t


def anonymize(save):
    save = json.loads(json.dumps(save))
    for i, p in enumerate(save.get('profiles', [])):
        new_id = f'prof_test_{i + 1}'
        if p['id'] == save.get('activeProfileId'):
            save['activeProfileId'] = new_id
        p['id'] = new_id
        p['name'] = f'Test profile {i + 1}'
    return save


def ratio_diff(b, c, col):
    """Same formula and order as tools/roi.py ratio_diff, per second (no *60)."""
    n = len(b)
    sb, tb = nsum(x[col] for x in b), nsum(x[0] for x in b)
    sc, tc = nsum(x[col] for x in c), nsum(x[0] for x in c)
    rb, rc = sb / tb, sc / tc
    z = [(c[i][col] - rc * c[i][0]) / (tc / n) - (b[i][col] - rb * b[i][0]) / (tb / n) for i in range(n)]
    m = nsum(z) / n
    sd = math.sqrt(nsum((x - m) ** 2 for x in z) / (n - 1))
    return {'diff': rc - rb, 'se': sd / math.sqrt(n), 'half95': 1.96 * (sd / math.sqrt(n)), 'base': rb, 'cand': rc}


if __name__ == '__main__':
    PUB, SAVES = sys.argv[1], sys.argv[2]
    N = int(sys.argv[3]) if len(sys.argv) > 3 else 5000
    ref.use_upstream(PUB)
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'test')
    os.makedirs(os.path.join(root, 'fixtures'), exist_ok=True)
    seeds = range(1, N + 1)
    out = {'seeds': [1, N], 'columns': ref.COLUMNS, 'fixtures': {}, 'pairs': []}
    rows = {}
    for name, fn in FIXTURES.items():
        save = anonymize(json.load(open(os.path.join(SAVES, fn), encoding='utf-8')))
        with open(os.path.join(root, 'fixtures', name + '.json'), 'w', encoding='utf-8') as f:
            json.dump(save, f, indent=1)
        state = ref.engine_state(save)
        rows[name] = [ref.run(state, s) for s in seeds]
        target = state['current_max_floor'] + 1
        out['fixtures'][name] = {
            'state': state,
            'sums': [nsum(r[c] for r in rows[name]) for c in range(len(ref.COLUMNS))],
            'reach_target_floor': target,
            'reach_count': sum(1 for r in rows[name] if r[9] >= target),
        }
        print(f"{name}: EXP/s {out['fixtures'][name]['sums'][1] / out['fixtures'][name]['sums'][0]:.5f}")
    for label, fx, change, col in PAIRS:
        state = json.loads(json.dumps(out['fixtures'][fx]['state']))
        if 'upgrade' in change:
            u, d = change['upgrade']; state['upgrade_levels'][str(u)] = state['upgrade_levels'].get(str(u), 0) + d
        if 'stat' in change:
            st, d = change['stat']; state['base_stats'][st] += d
        cand = [ref.run(state, s) for s in seeds]
        r = ratio_diff(rows[fx], cand, col)
        out['pairs'].append({'label': label, 'fixture': fx, 'change': change, 'column': col, **r})
        print(f"{label}: {r['diff'] / r['base'] * 100:+.2f}% ± {r['half95'] / r['base'] * 100:.2f}%")
    with open(os.path.join(root, 'reference.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f, indent=1)
