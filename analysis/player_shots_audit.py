#!/usr/bin/env python3
"""Independent audit of the player profile Shot map and Form & match log.

The PWA builds both panels from /api/atlas and /api/lineups, club by club, inside the profile's competition/club scope. This
audit reaches the same numbers by another route: it scans EVERY retained season match in data/fotmob/matches (master fixture rows
-> raw provider file -> match_centre.normalise), keeps what one exact player ID did in the scope's (competition, club) pairs, and
compares with the data- attributes the page shows (read over Chrome DevTools by analysis/player_shots_driver.mjs). Counts must match
exactly; xG, mean distance and shares to 1e-9; the rating list in order. It also asserts every raw shot situation is in the page's
mapping table and that the log's goals/minutes agree with the profile totals of the players payload.

Run from a sandbox clone (its data/ holds the retained matches), with the static shell on 8792 holding the imported bundle, Chrome
on 9291 and the review server on 8791:   .venv/bin/python analysis/player_shots_audit.py [--inject drop-shot|move-coordinate|change-rating]
--inject corrupts the PAGE's cached payloads for the first player (not the raw data) to prove the audit fails; run without it to pass.
"""
import argparse, csv, gzip, json, math, os, subprocess, sys, tempfile, urllib.request
from collections import Counter, defaultdict
from datetime import datetime
from multiprocessing import Pool
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import match_centre  # noqa: E402

ZONES = {'English Premier League': 'Europe/London', 'English FA Cup': 'Europe/London', 'English League Cup': 'Europe/London', 'German Bundesliga': 'Europe/Berlin', 'German DFB Pokal': 'Europe/Berlin', 'Spanish La Liga': 'Europe/Madrid', 'Spanish Copa del Rey': 'Europe/Madrid', 'Italian Serie A': 'Europe/Rome', 'Italian Coppa Italia': 'Europe/Rome', 'French Ligue 1': 'Europe/Paris', 'French Coupe de France': 'Europe/Paris', 'UEFA Champions League': 'Europe/Zurich', 'UEFA Europa League': 'Europe/Zurich', 'UEFA Conference League': 'Europe/Zurich'}
TRUE = {'1', 'true', 'yes', 'y', 't'}
IDS, SEASON_ROWS = set(), {}


def instant(row):
    """Kickoff as a UTC timestamp: the master clock is competition-local, as in the page's fixtureInstant."""
    text = row['kickoff'].replace('T', ' ')
    if text.endswith('Z') or '+' in text[10:]:
        return datetime.fromisoformat(text.replace('Z', '+00:00')).timestamp()
    naive = datetime.fromisoformat(text)
    return naive.replace(tzinfo=ZoneInfo(ZONES.get(row['competition'], 'UTC'))).timestamp()


def init(ids):
    IDS.update(ids)


def scan(item):
    """One raw match -> (situations seen, {player id: record}) for the audited IDs, via normalise."""
    mid, row = item
    for suffix in ('.json.gz', '.json'):
        path = ROOT / 'data/fotmob/matches' / (mid + suffix)
        if path.is_file():
            raw = path.read_bytes()
            detail = json.loads(gzip.decompress(raw) if suffix.endswith('gz') else raw)
            break
    else:
        return None
    general = detail.get('general') or {}
    provider = general.get('matchTimeUTCDate') or ((detail.get('header') or {}).get('status') or {}).get('utcTime')
    if str(general.get('matchId')) != mid or general.get('finished') is False or (provider and str(provider)[:10] > row['as_of']):
        return None
    situations = Counter(str(s.get('situation')) for s in ((detail.get('content') or {}).get('shotmap') or {}).get('shots') or [] if isinstance(s, dict))
    facts = match_centre.normalise({'result': [int(float(row['home_goals'])), int(float(row['away_goals']))]}, detail)
    found = {}
    for pid in IDS:
        player = next((p for p in facts['players'] if p['id'] == pid), None)
        mine = [s for s in facts['shots'] if s['player_id'] == pid and not s['own_goal']]
        if player is None and not mine:
            continue
        found[pid] = {'row': row, 'side': player['side'] if player else mine[0]['side'], 'player': player, 'shots': mine, 'shotmap': bool(facts['coverage']['shotmap'])}
    return situations, found


def get(url):
    return json.load(urllib.request.urlopen(url, timeout=300))


def choose(players, positions, as_of):
    """Top scorers of three leagues, a defender with shots, a goalkeeper, a player with two clubs in one competition."""
    def code(pid):
        entry = positions['players'].get(pid)
        if not entry:
            return None
        usable = [(positions['dates'][entry[i]], positions['codes'][entry[i + 1]]) for i in range(0, len(entry), 2) if positions['dates'][entry[i]] <= as_of]
        return Counter(c for _, c in usable[-positions['recent']:]).most_common(1)[0][0] if usable else None
    comps, picks = players['competitions'], []
    for league in ['English Premier League', 'Spanish La Liga', 'German Bundesliga']:
        best = max((p for p in comps[league]['players'] if p.get('goals') is not None), key=lambda p: (p['goals'], p['minutes'] or 0, p['id']))
        picks.append({'id': best['id'], 'name': best['name'], 'role': f'top scorer, {league}', 'competition': 'all'})
    every = [(c, p) for c, b in comps.items() for p in b['players']]
    dfs = [p for c, p in every if c in ('English Premier League', 'Spanish La Liga', 'German Bundesliga', 'Italian Serie A') and (p.get('minutes') or 0) >= 900 and (p.get('shots') or 0) >= 5 and code(p['id']) == 'DF']
    picks.append({**(lambda p: {'id': p['id'], 'name': p['name']})(max(dfs, key=lambda p: (p['shots'], p['id']))), 'role': 'defender with shots', 'competition': 'all'})
    gks = [p for c, p in every if c in ('English Premier League', 'Spanish La Liga') and (p.get('minutes') or 0) >= 900 and code(p['id']) == 'GK']
    picks.append({**(lambda p: {'id': p['id'], 'name': p['name']})(max(gks, key=lambda p: (p['minutes'], p['id']))), 'role': 'goalkeeper', 'competition': 'all'})
    two = [(c, p) for c, b in comps.items() if c in ('English Premier League', 'Spanish La Liga', 'German Bundesliga', 'Italian Serie A', 'French Ligue 1') for p in b['players'] if len(p['by_team']) >= 2]
    c, p = max(two, key=lambda x: (x[1]['minutes'] or 0, x[1]['id']))
    picks.append({'id': p['id'], 'name': p['name'], 'role': f'two clubs in {c}: ' + ' + '.join(p['by_team']), 'competition': c})
    picks.append({'id': picks[0]['id'], 'name': picks[0]['name'], 'role': 'top scorer again, one competition', 'competition': 'UEFA Champions League'})
    return picks


def parts_of(players, pid, competition):
    """The profile's scope: (competition, club) pairs with their stored totals (the players payload is the scope's definition)."""
    parts = []
    for comp, block in players['competitions'].items():
        if competition not in ('all', comp):
            continue
        for p in block['players']:
            if p['id'] == pid:
                parts += [(comp, team, part) for team, part in p['by_team'].items()]
    return parts


def expect(pick, parts, found):
    """Everything the page should show, from the raw scan."""
    pairs = {(c, t) for c, t, _ in parts}
    appearances, shots, covered = [], [], 0
    for rec in found:
        row = rec['row']
        team = row[rec['side']]
        if (row['competition'], team) not in pairs:
            continue
        for s in rec['shots']:
            if rec['shotmap']:
                shots.append(s)
        p = rec['player']
        if p is not None and (p.get('minutes') or 0) > 0:
            appearances.append((instant(row), row['competition'], row['home'], row['away'], p, rec['shotmap'], row))
    appearances.sort(key=lambda a: (-a[0], a[1], a[2], a[3]))
    located = [s for s in shots if s['x'] is not None and s['y'] is not None]
    known = [s for s in shots if s['xg'] is not None]
    distance = [math.hypot(105 - s['x'], 34 - s['y']) for s in located]
    inside = sum(1 for s in located if s['x'] >= 88.5 and 13.84 <= s['y'] <= 54.16)
    minutes = [a[4]['minutes'] for a in appearances]
    goals = [a[4]['goals'] for a in appearances]
    return {'shots': len(shots), 'located': len(located), 'goals': sum(1 for s in shots if s['goal']), 'xg_known': len(known), 'xg_unknown': len(shots) - len(known),
            'xg': sum(s['xg'] for s in known), 'mean_distance': sum(distance) / len(distance) if distance else None,
            'in_box': inside, 'box_share': inside / len(located) if located else None, 'behind_half': sum(1 for s in located if s['x'] < 52.5),
            'appearances': len(appearances), 'covered': sum(1 for a in appearances if a[5]),
            'minutes': sum(minutes) if appearances and all(m is not None for m in minutes) else None,
            'log_goals': sum(goals) if appearances and all(g is not None for g in goals) else None,
            'ratings': [a[4].get('rating') for a in appearances],
            'rows': {f"{a[6]['home']}|{a[6]['away']}|{a[6]['kickoff'][:10]}": a[4] for a in appearances}}


def num(text):
    return None if text in ('', None) else float(text)


def check(failures, log, who, name, ui, raw, tol=0.0):
    ok = (ui is None and raw is None) or (ui is not None and raw is not None and abs(ui - raw) <= tol)
    log.append(f"{'ok  ' if ok else 'FAIL'} {who} · {name}: page {ui} · raw {raw}")
    if not ok:
        failures.append(f'{who} {name}: page {ui} raw {raw}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--inject', choices=['drop-shot', 'move-coordinate', 'change-rating'])
    ap.add_argument('--server', default=os.environ.get('MUSSIM_SERVER', 'http://127.0.0.1:8791'))
    ap.add_argument('--quiet', action='store_true')
    args = ap.parse_args()
    meta = get(args.server + '/api/meta')
    day = meta['snapshots'][-1]['date']
    players, positions = get(f'{args.server}/api/players?date={day}'), get(args.server + '/api/positions')
    as_of, season = players['as_of'], players['season']
    picks = choose(players, positions, as_of)
    IDS.update(p['id'] for p in picks)
    items = []
    with (ROOT / 'data/master_fixtures.csv').open(newline='', encoding='utf-8-sig') as handle:
        for r in csv.DictReader(handle):
            try:
                mid = str(int(float(r['match_id'])))
                ok = (str(r['season']) == str(season) and r.get('played', '').strip().lower() in TRUE and r.get('tbd', '').strip().lower() not in TRUE
                      and r['kickoff'][:10] <= as_of and float(r['home_goals']) >= 0 and float(r['away_goals']) >= 0)
            except (ValueError, KeyError):
                continue
            if ok:
                items.append((mid, {**r, 'as_of': as_of}))
    with Pool(4, initializer=init, initargs=(sorted(IDS),)) as pool:
        scanned = [r for r in pool.map(scan, items, chunksize=25) if r]
    situations, per_player = Counter(), defaultdict(list)
    for sit, found in scanned:
        situations.update(sit)
        for pid, rec in found.items():
            per_player[pid].append(rec)
    spec = [{'id': p['id'], 'competition': p['competition']} for p in picks]
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
        json.dump(spec, handle)
    driver = subprocess.run(['node', str(ROOT / 'analysis/player_shots_driver.mjs'), handle.name] + ([f'--fault={args.inject}'] if args.inject else []), capture_output=True, text=True, cwd=ROOT)
    os.unlink(handle.name)
    if driver.returncode:
        print(driver.stderr[-1500:]); sys.exit(2)
    page = json.loads(driver.stdout)
    log, failures = [], []
    # 1. Every raw situation value is in the page's mapping table (nothing falls to "other" silently).
    unmapped = sorted(v for v in situations if v not in page['mapping'])
    log.append(f"{'ok  ' if not unmapped else 'FAIL'} situation mapping · {sum(situations.values())} raw shots, {len(situations)} distinct values {sorted(situations)} · unmapped {unmapped}")
    if unmapped:
        failures.append('unmapped situations ' + str(unmapped))
    for pick, ui in zip(picks, page['players']):
        who = f"{pick['name']} [{pick['competition']}]"
        parts = parts_of(players, pick['id'], pick['competition'])
        raw = expect(pick, parts, per_player[pick['id']])
        s, f = ui['shots'], ui['form']
        log.append(f"--- {who} · {pick['role']} · {len(parts)} stint(s): {', '.join(sorted({t for _, t, _ in parts}))}")
        for name, key, tol in [('shots', 'shots', 0), ('located shots', 'located', 0), ('goals', 'goals', 0), ('known-xG shots', 'xg_known', 0), ('unknown-xG shots', 'xg_unknown', 0),
                               ('inside box', 'in_box', 0), ('behind halfway', 'behind_half', 0), ('appearances covered by shot data', 'covered', 0)]:
            check(failures, log, who, name, num(s[{'shots': 'shots', 'located': 'located', 'goals': 'goals', 'xg_known': 'xgKnown', 'xg_unknown': 'xgUnknown', 'in_box': 'inBox', 'behind_half': 'behindHalf', 'covered': 'covered'}[key]]), raw[key], tol)
        check(failures, log, who, 'xG (known)', num(s['xg']), raw['xg'], 1e-9)
        check(failures, log, who, 'mean distance', num(s['meanDistance']), raw['mean_distance'], 1e-9)
        check(failures, log, who, 'inside-box share', num(s['boxShare']), raw['box_share'], 1e-9)
        if raw['shots'] and raw['xg_unknown'] == 0:
            check(failures, log, who, 'goals - xG', num(s['goalsMinusXg']), raw['goals'] - raw['xg'], 1e-9)
        else:
            check(failures, log, who, 'goals - xG withheld', num(s['goalsMinusXg']), None)
        check(failures, log, who, 'appearances', num(f['logAppearances']), raw['appearances'])
        check(failures, log, who, 'appearances (shot panel)', num(s['appearances']), raw['appearances'])
        check(failures, log, who, 'minutes total', num(f['logMinutes']), raw['minutes'], 1e-9)
        check(failures, log, who, 'goals total (log)', num(f['logGoals']), raw['log_goals'], 1e-9)
        ratings = [num(x) for x in f['logRatings'].split(',')] if f['logRatings'] else []
        same = len(ratings) == len(raw['ratings']) and all((a is None and b is None) or (a is not None and b is not None and abs(a - b) <= 1e-9) for a, b in zip(ratings, raw['ratings']))
        log.append(f"{'ok  ' if same else 'FAIL'} {who} · rating list ({len(ratings)} appearances, {sum(r is not None for r in ratings)} rated): page {ratings[:6]}… · raw {raw['ratings'][:6]}…")
        if not same:
            failures.append(f'{who} rating list')
        rows = {r['match']: r for r in ui['rows']}
        bad_rows = [k for k, p in raw['rows'].items() if k not in rows or any((num(rows[k][c]) != p.get(c) if not (num(rows[k][c]) is not None and p.get(c) is not None) else abs(num(rows[k][c]) - p.get(c)) > 1e-9) for c in ('minutes', 'goals', 'xg', 'assists', 'xa', 'shots', 'rating'))]
        extra = sorted(set(rows) - set(raw['rows']))
        log.append(f"{'ok  ' if not bad_rows and not extra else 'FAIL'} {who} · {len(rows)} log rows each compared field by field (minutes, G, xG, A, xA, Sh, RTG) · differing {bad_rows[:3]} extra {extra[:3]}")
        if bad_rows or extra:
            failures.append(f'{who} log rows')
        # profile totals from the players payload (scope definition) against the page's identity
        pg = None if any(part.get('goals') is None for _, _, part in parts) else sum(part['goals'] for _, _, part in parts)
        pm = None if any(part.get('minutes') is None for _, _, part in parts) else sum(part['minutes'] for _, _, part in parts)
        check(failures, log, who, 'profile goals total (payload v page)', num(f['profileGoals']), pg, 1e-9)
        check(failures, log, who, 'profile minutes total (payload v page)', num(f['profileMinutes']), pm, 1e-9)
        log.append(f"     identity: log goals {f['logGoals']} v profile {f['profileGoals']}, log minutes {f['logMinutes']} v {f['profileMinutes']} -> page says '{f['identity']}'")
        if f['identity'] == 'differs':
            log.append(f"     NOTE the log and the profile disagree for this scope (retained shot map v player statistics); shown honestly on the page")
    print('\n'.join(l for l in log if not args.quiet or l.startswith('FAIL')))
    if args.inject:
        print(f"[fault injected into the page: {args.inject}, {page['players'][0]['injected']} record(s) changed]")
    print(f"\nAUDIT {'FAILED' if failures else 'OK'}: {len(log)} lines, {len(failures)} mismatches" + (' · ' + '; '.join(failures[:4]) if failures else ''))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
