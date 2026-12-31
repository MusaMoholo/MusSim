#!/usr/bin/env python3
"""Independent audit of the club Lineups view (Clubs -> club -> Lineups).

The PWA builds the view from /api/lineups (stored match records, club by club) inside the club's competition scope. This audit
reaches the same numbers by another route: master fixture rows -> the raw provider file in data/fotmob/matches ->
match_centre.normalise, then recomputes in Python, from the written definitions (header of scripts/webapp/lineups.mjs):
coverage, usual XI (formation, the 11 players, starts, mean places and ratings), formation rows (matches, W-D-L, points, goals,
last used, xG difference), the season grid (starts, subs, role-unknown appearances, minutes, ratings, every cell) and rotation.
It compares with the data- attributes the page shows (read over Chrome DevTools by analysis/club_lineups_driver.mjs): integers
exactly, rates to 1e-9.

Identities asserted on top of the comparison:
  1. formation rows' matches sum to the scope matches that have a formation;   2. W + D + L of every row equals its matches;
  3. the page's total W-D-L equals the club's results from /api/team-fixtures for the same scope (a second route to the results);
  4. formation rows + the "no formation" row add up to the total row;   5. grid Starts equal the usual XI's season starts for
  those players (page v page, and v raw).

Run from a sandbox clone (its data/ holds the retained matches), with the static shell on 8792 holding the imported bundle, Chrome
on 9291 and the review server on 8791:   .venv/bin/python analysis/club_lineups_audit.py [--inject drop-match|change-result]
--inject corrupts the PAGE's cached payload for the first club (not the raw data) to prove the audit fails; run without it to pass.
"""
import argparse, csv, gzip, json, os, subprocess, sys, tempfile, urllib.parse
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
sys.path.insert(0, str(ROOT / 'analysis'))
import match_centre  # noqa: E402
from player_shots_audit import TRUE, get, instant  # noqa: E402  (kickoff instants and the master played-row rule, shared with the shot audit)

SPECS = [('Arsenal', 'all', 'big club with UEFA'), ('Arsenal', 'English Premier League', 'one league'), ('Arsenal', 'UEFA Champions League', 'one UEFA competition'),
         ('Getafe CF', 'all', 'smaller league club, one partly placed lineup'), ('Montpellier Hérault SC', 'all', 'cup-only club, two of three matches without lineups'),
         ('Le Mans FC', 'all', 'club with starters lacking minutes and ratings')]
MIN_PLACED, XI = 7, 11


def num(text):
    return None if text in ('', None) else float(text)


def facts_of(row, as_of):
    """normalise() of the retained provider file, under the same guards as MatchCentre.retained_facts; None = unavailable."""
    mid = str(int(float(row['match_id'])))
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
    if str(general.get('matchId')) != mid or general.get('finished') is False or (provider and str(provider)[:10] > as_of):
        return None
    return match_centre.normalise({'result': [int(float(row['home_goals'])), int(float(row['away_goals']))]}, detail)


def raw_matches(rows, team, scope, as_of):
    """The club's played season matches in scope, oldest first, each with its own side's lineup facts."""
    out = []
    for r in rows:
        if team not in (r['home'], r['away']) or (scope != 'all' and r['competition'] != scope):
            continue
        side = 'home' if r['home'] == team else 'away'
        hg, ag = int(float(r['home_goals'])), int(float(r['away_goals']))
        gf, ga = (hg, ag) if side == 'home' else (ag, hg)
        facts = facts_of(r, as_of)
        mine = [p for p in facts['players'] if p['side'] == side] if facts else []
        formation = ((facts['formations'].get(side) or '').strip() or None) if facts else None
        xg = [num(r['home_xg']), num(r['away_xg'])]
        out.append({'row': r, 'id': f"{r['competition']}|{r['home']}|{r['away']}|{r['kickoff'][:10]}", 't': instant(r), 'side': side, 'gf': gf, 'ga': ga,
                    'res': 'W' if gf > ga else 'L' if gf < ga else 'D', 'pts': 3 if gf > ga else 1 if gf == ga else 0, 'available': facts is not None,
                    'xgd': (xg[0] - xg[1] if side == 'home' else xg[1] - xg[0]) if None not in xg and min(xg) >= 0 else None,
                    'formation': formation, 'players': mine, 'starters': [p for p in mine if p.get('starter') is True]})
        out[-1]['placed'] = [p for p in out[-1]['starters'] if isinstance(p.get('at'), list)]
    out.sort(key=lambda m: (m['t'], m['row']['competition'], m['row']['home'], m['row']['away']))
    return out


def mean(values):
    return sum(values) / len(values) if values else None


def expected(ms):
    """Everything the view should show, recomputed from the written definitions."""
    e = {'coverage': {'scope': len(ms), 'lineup': sum(1 for m in ms if m['starters']), 'placed': sum(1 for m in ms if len(m['placed']) >= MIN_PLACED),
                      'playerLines': sum(1 for m in ms if m['players']), 'unavailable': sum(1 for m in ms if not m['available']),
                      'withFormation': sum(1 for m in ms if m['formation'])}}
    # usual XI
    pool = [m for m in ms if m['formation'] and len(m['placed']) >= MIN_PLACED]
    e['usual'] = None
    if pool:
        count, latest = Counter(m['formation'] for m in pool), {}
        for m in pool:
            latest[m['formation']] = max(latest.get(m['formation'], 0), m['t'])
        formation = sorted(count, key=lambda f: (-count[f], -latest[f], f))[0]
        fm = [m for m in pool if m['formation'] == formation]
        occupied, who = Counter(), defaultdict(dict)
        for m in fm:
            seen = set()
            for p in m['placed']:
                slot = p.get('slot')
                if not isinstance(slot, int) or slot in seen:
                    continue
                seen.add(slot)
                occupied[slot] += 1
                c = who[slot].setdefault(p['id'], {'id': p['id'], 'name': p['name'], 'starts': 0, 'minutes': 0.0, 'at': [], 'ratings': []})
                c['starts'] += 1
                c['minutes'] += p['minutes'] if isinstance(p.get('minutes'), (int, float)) else 0
                c['at'].append(p['at'])
                if isinstance(p.get('rating'), (int, float)):
                    c['ratings'].append(p['rating'])
        slots = sorted(occupied, key=lambda s: (-occupied[s], s))[:XI]
        cands = {s: sorted(who[s].values(), key=lambda c: (-c['starts'], -c['minutes'], c['name'], c['id'])) for s in slots}
        taken, xi = set(), {}
        for s in sorted(slots, key=lambda s: (-cands[s][0]['starts'], s)):
            pick = next((c for c in cands[s] if c['id'] not in taken), None)
            if pick:
                taken.add(pick['id'])
                xi[pick['id']] = {'slot': s, 'starts': pick['starts'], 'n': len(fm), 'x': mean([a[0] for a in pick['at']]), 'y': mean([a[1] for a in pick['at']]),
                                  'rating': mean(pick['ratings']), 'rated': len(pick['ratings'])}
        e['usual'] = {'formation': formation, 'pool': len(pool), 'formationMatches': len(fm), 'xi': xi}
    # formations
    rows = {}
    for m in ms:
        if m['formation']:
            r = rows.setdefault(m['formation'], {'matches': 0, 'w': 0, 'd': 0, 'l': 0, 'points': 0, 'gf': 0, 'ga': 0, 'last': '', 'lastT': 0, 'xgds': []})
            r['matches'] += 1
            r[m['res'].lower()] += 1
            r['points'] += m['pts']
            r['gf'] += m['gf']
            r['ga'] += m['ga']
            r['xgds'].append(m['xgd'])
            if m['t'] >= r['lastT']:
                r['lastT'], r['last'] = m['t'], m['row']['kickoff'][:10]
    for r in rows.values():
        r['xgd'] = sum(r['xgds']) / r['matches'] if None not in r['xgds'] else None
    e['formations'] = rows
    e['order'] = sorted(rows, key=lambda f: (-rows[f]['matches'], -rows[f]['lastT'], f))

    def record(sub):
        r = {'matches': len(sub), 'w': 0, 'd': 0, 'l': 0, 'points': 0, 'gf': 0, 'ga': 0}
        for m in sub:
            r[m['res'].lower()] += 1
            r['points'] += m['pts']
            r['gf'] += m['gf']
            r['ga'] += m['ga']
        return r
    e['total'], e['unrecorded'] = record(ms), record([m for m in ms if not m['formation']])
    # grid
    grid = {}
    for i, m in enumerate(ms):
        for p in m['players']:
            role = 'start' if p.get('starter') is True else (('sub' if p.get('starter') is False else 'unknown') if (p.get('minutes') or 0) > 0 else None)
            if role is None:
                continue
            g = grid.setdefault(p['id'], {'cells': {}, 'starts': 0, 'subs': 0, 'unknown': 0, 'minutes': [], 'ratings': []})
            if i in g['cells']:
                continue
            g['cells'][i] = {'match': m['id'], 'cell': role, 'minutes': p.get('minutes'), 'rating': p.get('rating') if isinstance(p.get('rating'), (int, float)) else None}
            g['starts' if role == 'start' else 'subs' if role == 'sub' else 'unknown'] += 1
            g['minutes'].append(p.get('minutes'))
            if g['cells'][i]['rating'] is not None:
                g['ratings'].append(g['cells'][i]['rating'])
    for g in grid.values():
        known = [v for v in g['minutes'] if v is not None]
        g['apps'], g['minutesKnown'], g['minutesCount'] = len(g['minutes']), sum(known), len(known)
        g['minutesTotal'] = sum(known) if len(known) == len(g['minutes']) else None
        g['rating'], g['rated'] = mean(g['ratings']), len(g['ratings'])
    e['grid'] = grid
    # rotation
    covered = [m for m in ms if len(m['starters']) == XI]
    changes = [len({p['id'] for p in b['starters']} - {p['id'] for p in a['starters']}) for a, b in zip(covered, covered[1:])]
    e['rotation'] = {'used': len(grid), 'regulars': sum(1 for g in grid.values() if g['starts'] >= 10), 'covered': len(covered), 'pairs': len(changes),
                     'changesMean': mean(changes), 'unchanged': sum(1 for c in changes if c == 0)}
    return e


def check(failures, log, who, name, ui, raw, tol=0.0):
    ui, raw = (None if v in ('', None) else float(v) for v in (ui, raw))
    ok = (ui is None and raw is None) or (ui is not None and raw is not None and abs(ui - raw) <= tol)
    log.append(f"{'ok  ' if ok else 'FAIL'} {who} · {name}: page {ui} · raw {raw}")
    if not ok:
        failures.append(f'{who} {name}: page {ui} raw {raw}')
    return ok


def audit_view(view, ms, ex, results, failures, log, who):
    c, p = view['coverage'], ex['coverage']
    for name, key, raw in [('matches in scope', 'luScope', 'scope'), ('with a lineup', 'luLineup', 'lineup'), ('with starting places', 'luPlaced', 'placed'),
                           ('with player lines', 'luPlayerLines', 'playerLines'), ('without a retained record', 'luUnavailable', 'unavailable'), ('with a formation', 'luFormation', 'withFormation')]:
        check(failures, log, who, 'coverage · ' + name, c[key], p[raw])
    # usual XI
    u, x = view['usual'], ex['usual']
    if x is None:
        ok = view['noPitch'] and not view['dots']
        log.append(f"{'ok  ' if ok else 'FAIL'} {who} · usual XI: raw has no pool (no match with a formation and 7 placed starters) · page draws no pitch and says why: {ok}")
        if not ok:
            failures.append(f'{who} usual XI should be absent')
    else:
        same = u['luFormationName'] == x['formation']
        log.append(f"{'ok  ' if same else 'FAIL'} {who} · usual XI formation: page {u['luFormationName']} · raw {x['formation']}")
        if not same:
            failures.append(f'{who} formation')
        check(failures, log, who, 'usual XI · pool matches', u['luPool'], x['pool'])
        check(failures, log, who, 'usual XI · matches in the formation', u['luFormationMatches'], x['formationMatches'])
        check(failures, log, who, 'usual XI · players drawn', u['luXiSize'], len(x['xi']))
        check(failures, log, who, 'usual XI · dots on the pitch', len(view['dots']), len(x['xi']))
        page_ids, raw_ids = {r['xiRow'] for r in view['xiRows']}, set(x['xi'])
        log.append(f"{'ok  ' if page_ids == raw_ids else 'FAIL'} {who} · usual XI players: page {sorted(page_ids)} · raw {sorted(raw_ids)}")
        if page_ids != raw_ids:
            failures.append(f'{who} XI players differ')
        rows = {r['xiRow']: r for r in view['xiRows']}
        dots = {d['xiPlayer']: d for d in view['dots']}
        for pid, r in x['xi'].items():
            if pid not in rows:
                continue
            w = f'{who} [{pid}]'
            check(failures, log, w, 'slot', rows[pid]['slot'], r['slot'])
            check(failures, log, w, 'starts in slot', rows[pid]['starts'], r['starts'])
            check(failures, log, w, 'matches in formation', rows[pid]['n'], r['n'])
            check(failures, log, w, 'mean rating there', rows[pid]['rating'], r['rating'], 1e-9)
            check(failures, log, w, 'rated starts', rows[pid]['rated'], r['rated'])
            d = dots.get(pid)
            if d:
                check(failures, log, w, 'mean place x (0-1)', d['xiX'], r['x'], 1e-9)
                check(failures, log, w, 'mean place y (0-1)', d['xiY'], r['y'], 1e-9)
                check(failures, log, w, 'drawn at x (metres, 2 dp)', d['cx'], r['x'] * 105, 0.0051)
                check(failures, log, w, 'drawn at y (metres, 2 dp)', d['cy'], r['y'] * 68, 0.0051)
            # identity 5: grid Starts = the XI's season starts (page v page and v raw)
            g_page = next((g for g in view['gridRows'] if g['gridRow'] == pid), None)
            check(failures, log, w, 'identity 5 · XI season starts v grid starts (page)', rows[pid]['seasonStarts'], g_page['starts'] if g_page else None)
            check(failures, log, w, 'identity 5 · XI season starts v raw starts', rows[pid]['seasonStarts'], ex['grid'][pid]['starts'])
    # formations
    fr = {r['formation']: r for r in view['formationRows']}
    same = list(fr) == ex['order']
    log.append(f"{'ok  ' if same else 'FAIL'} {who} · formation rows and their order: page {list(fr)} · raw {ex['order']}")
    if not same:
        failures.append(f'{who} formation rows differ')
    for f, r in ex['formations'].items():
        if f not in fr:
            continue
        w = f'{who} [{f}]'
        for name, key in [('matches', 'matches'), ('won', 'w'), ('drawn', 'd'), ('lost', 'l'), ('points', 'points'), ('goals for', 'gf'), ('goals against', 'ga')]:
            check(failures, log, w, name, fr[f][key], r[key])
        log.append(f"{'ok  ' if fr[f]['last'] == r['last'] else 'FAIL'} {w} · last used: page {fr[f]['last']} · raw {r['last']}")
        if fr[f]['last'] != r['last']:
            failures.append(f'{w} last used')
        if fr[f]['xgd'] != '':
            check(failures, log, w, 'xG difference per match (page shows it)', fr[f]['xgd'], r['xgd'], 1e-9)
        elif r['xgd'] is not None:
            log.append(f"note {w} · master has xG for every match here (xGD {r['xgd']:+.3f}) but the page's fixture feed does not: page shows a dash, never a made-up value")
    tot, none = view['total'], view['unrecorded']
    for name, key in [('matches', 'matches'), ('won', 'w'), ('drawn', 'd'), ('lost', 'l'), ('points', 'points'), ('goals for', 'gf'), ('goals against', 'ga')]:
        check(failures, log, who, 'total row · ' + name, tot[key], ex['total'][key])
        check(failures, log, who, 'no-formation row · ' + name, none[key] if none else 0, ex['unrecorded'][key])
    # identities 1-4
    sum_rows = sum(int(r['matches']) for r in view['formationRows'])
    check(failures, log, who, 'identity 1 · formation rows sum v scope matches with a formation', sum_rows, p['withFormation'])
    bad = [r['formation'] for r in view['formationRows'] if int(r['w']) + int(r['d']) + int(r['l']) != int(r['matches'])]
    log.append(f"{'ok  ' if not bad else 'FAIL'} {who} · identity 2 · W+D+L = matches in every row ({len(view['formationRows'])} rows) · bad {bad}")
    if bad:
        failures.append(f'{who} W+D+L rows {bad}')
    check(failures, log, who, 'identity 3 · total wins v /api/team-fixtures', tot['w'], results['w'])
    check(failures, log, who, 'identity 3 · total draws v /api/team-fixtures', tot['d'], results['d'])
    check(failures, log, who, 'identity 3 · total defeats v /api/team-fixtures', tot['l'], results['l'])
    check(failures, log, who, 'identity 3 · total matches v /api/team-fixtures', tot['matches'], results['matches'])
    for k in ('matches', 'w', 'd', 'l', 'gf', 'ga'):
        check(failures, log, who, 'identity 4 · rows + no-formation row = total · ' + k, sum(int(r[k]) for r in view['formationRows']) + (int(none[k]) if none else 0), tot[k])
    # grid
    cols, rows = view['columns'], {r['gridRow']: r for r in view['gridRows']}
    same = cols == [m['id'] for m in ms]
    log.append(f"{'ok  ' if same else 'FAIL'} {who} · grid columns = scope matches, oldest first ({len(cols)} columns)")
    if not same:
        failures.append(f'{who} grid columns')
    same = set(rows) == set(ex['grid'])
    log.append(f"{'ok  ' if same else 'FAIL'} {who} · grid players: page {len(rows)} · raw {len(ex['grid'])}" + ('' if same else f" · only page {sorted(set(rows) - set(ex['grid']))[:3]} · only raw {sorted(set(ex['grid']) - set(rows))[:3]}"))
    if not same:
        failures.append(f'{who} grid players')
    order = [(int(r['starts']), float(r['minutesKnown'])) for r in view['gridRows']]
    log.append(f"{'ok  ' if order == sorted(order, reverse=True) else 'FAIL'} {who} · grid rows sorted by starts, then minutes")
    if order != sorted(order, reverse=True):
        failures.append(f'{who} grid order')
    cell_bad = 0
    for pid, g in ex['grid'].items():
        if pid not in rows:
            continue
        r = rows[pid]
        for name, key, raw in [('starts', 'starts', g['starts']), ('subs', 'subs', g['subs']), ('role unknown', 'unknown', g['unknown']), ('appearances', 'apps', g['apps']),
                               ('minutes total (dash if any unknown)', 'minutes', g['minutesTotal']), ('known minutes', 'minutesKnown', g['minutesKnown']),
                               ('appearances with minutes', 'minutesCount', g['minutesCount']), ('rated appearances', 'rated', g['rated'])]:
            if not check(failures, [], f'{who} [{pid}]', name, r[key], raw):
                log.append(f"FAIL {who} [{pid}] · {name}: page {r[key]} · raw {raw}")
        if not check(failures, [], f'{who} [{pid}]', 'average rating', r['rating'], g['rating'], 1e-9):
            log.append(f"FAIL {who} [{pid}] · average rating: page {r['rating']} · raw {g['rating']}")
        page_cells = {c['match']: c for c in r['cells']}
        raw_cells = {c['match']: c for c in g['cells'].values()}
        diff = [k for k in set(page_cells) | set(raw_cells) if k not in page_cells or k not in raw_cells or page_cells[k]['cell'] != raw_cells[k]['cell']
                or (num(page_cells[k]['minutes']) != raw_cells[k]['minutes']) or (num(page_cells[k]['rating']) is None) != (raw_cells[k]['rating'] is None)
                or (raw_cells[k]['rating'] is not None and abs(num(page_cells[k]['rating']) - raw_cells[k]['rating']) > 1e-9)]
        if diff:
            cell_bad += 1
            failures.append(f'{who} [{pid}] grid cells differ at {diff[:2]}')
            log.append(f"FAIL {who} [{pid}] · grid cells differ at {diff[:2]}")
    cells = sum(len(g['cells']) for g in ex['grid'].values())
    log.append(f"{'ok  ' if not cell_bad else 'FAIL'} {who} · {len(ex['grid'])} grid rows x {len(cols)} columns, {cells} filled cells compared (role, minutes, rating) and every row's totals · players differing {cell_bad}")
    # rotation
    rot, x = view['rotation'], ex['rotation']
    for name, key, raw in [('players used', 'rotUsed', x['used']), ('players with 10+ starts', 'rotRegulars', x['regulars']), ('matches naming 11 starters', 'rotCovered', x['covered']),
                           ('pairs', 'rotPairs', x['pairs']), ('unchanged XI pairs', 'rotUnchanged', x['unchanged'])]:
        check(failures, log, who, 'rotation · ' + name, rot[key], raw)
    check(failures, log, who, 'rotation · changes per match', rot['rotChangesMean'], x['changesMean'], 1e-9)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--inject', choices=['drop-match', 'change-result'])
    ap.add_argument('--server', default=os.environ.get('MUSSIM_SERVER', 'http://127.0.0.1:8791'))
    ap.add_argument('--quiet', action='store_true')
    args = ap.parse_args()
    meta = get(args.server + '/api/meta')
    day = meta['snapshots'][-1]['date']
    players = get(f'{args.server}/api/players?date={day}')
    as_of, season = players['as_of'], players['season']
    rows = []
    with (ROOT / 'data/master_fixtures.csv').open(newline='', encoding='utf-8-sig') as handle:
        for r in csv.DictReader(handle):
            try:
                int(float(r['match_id']))
                ok = (str(r['season']) == str(season) and r.get('played', '').strip().lower() in TRUE and r.get('tbd', '').strip().lower() not in TRUE
                      and r['kickoff'][:10] <= as_of and float(r['home_goals']) >= 0 and float(r['away_goals']) >= 0)
            except (ValueError, KeyError):
                continue
            if ok:
                rows.append(r)
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
        json.dump([{'club': c, 'scope': s} for c, s, _ in SPECS], handle)
    driver = subprocess.run(['node', str(ROOT / 'analysis/club_lineups_driver.mjs'), handle.name] + ([f'--fault={args.inject}'] if args.inject else []), capture_output=True, text=True, cwd=ROOT)
    os.unlink(handle.name)
    if driver.returncode:
        print(driver.stderr[-1500:])
        sys.exit(2)
    page = json.loads(driver.stdout)
    log, failures = [], []
    for (team, scope, why), view in zip(SPECS, page['views']):
        who = f'{team} [{scope}]'
        ms = raw_matches(rows, team, scope, as_of)
        ex = expected(ms)
        fixtures = get(f'{args.server}/api/team-fixtures?team={urllib.parse.quote(team)}&date={day}')['fixtures']
        mine = [f for f in fixtures if f.get('result') and (scope == 'all' or f['competition'] == scope)]
        results = {'matches': len(mine), 'w': 0, 'd': 0, 'l': 0}
        for f in mine:
            gf, ga = f['result'] if f['home'] == team else f['result'][::-1]
            results['w' if gf > ga else 'l' if gf < ga else 'd'] += 1
        log.append(f"--- {who} · {why} · {len(ms)} matches, {ex['coverage']['lineup']} with a lineup, {ex['coverage']['placed']} placed, {ex['coverage']['unavailable']} unavailable")
        if (view['section'], view['focus'], view['scope']) != ('lineups', team, scope):
            failures.append(f'{who}: the page did not open this view ({view["section"]}, {view["focus"]}, {view["scope"]})')
        log.append(f"{'ok  ' if not view['overflowX'] else 'FAIL'} {who} · no horizontal page overflow")
        if view['overflowX']:
            failures.append(f'{who} overflow')
        audit_view(view, ms, ex, results, failures, log, who)
    print('\n'.join(l for l in log if not args.quiet or l.startswith('FAIL')))
    if args.inject:
        print(f"[fault injected into the page: {args.inject}, {page['views'][0]['injected']} record(s) changed]")
    print(f"\nAUDIT {'FAILED' if failures else 'OK'}: {len(log)} lines, {len(failures)} mismatches" + (' · ' + '; '.join(failures[:4]) if failures else ''))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
