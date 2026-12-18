"""Reference Python engine calls shared by the tools. Mirrors upstream engine_worker.js."""
import os, random, sys


def use_upstream(public_dir):
    """Put the upstream repo's public/ folder on the path (engine source)."""
    sys.path.insert(0, os.path.abspath(public_dir))


def engine_state(save):
    """Same rules the app uses: profile data for levels, top-level base_stats for stats."""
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
    from core.player import Player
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


COLUMNS = ['total_time', 'total_xp'] + [f'frag{i}' for i in range(7)] + ['highest_floor']


def run(s, seed):
    """One run -> [total_time, total_xp, frag0..frag6, highest_floor]."""
    from engine.combat_loop import CombatSimulator
    p = player(s)
    random.seed(seed)                               # same order as upstream: build, seed, simulate
    r = CombatSimulator(p).run_simulation()
    return [r.total_time, r.total_xp] + [r.total_frags.get(i, 0.0) for i in range(7)] + [r.highest_floor]
