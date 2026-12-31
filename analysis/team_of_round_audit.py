#!/usr/bin/env python3
"""Independent audit of Comps -> competition -> Team of the Round.

The PWA builds the view from the snapshot's fixture list (round picker), /api/lineups?competition=&round= (the round's played
fixtures with their player lines) and the dated position ledger. This audit reaches the same numbers by another route: master fixture
rows (season, competition, round, played) -> the raw provider file in data/fotmob/matches -> match_centre.normalise, positions from the
Python reader of the ledger (scripts/player_positions.usual_position over /api/positions of the review server), then recomputes in
Python from the written definitions (header of scripts/webapp/lineups.mjs, "Team of the Round"): the round list and labels, the default
round, the counts (matches, no lineup, lines, rated, 60+ minutes, no position, eligible), the XI (1 GK, 4 DF, 3 MF, 3 FW by rating, then
minutes, then goals + assists, then name), its drawing order and the top ten. It compares with the data- attributes the page shows (read
over Chrome DevTools by analysis/team_of_round_driver.mjs): player ids in order and every integer exactly, ratings, minutes, goals, xG,
assists and xA exactly.

Identities asserted on top of the comparison, on what the PAGE shows:
  1. exactly 11 distinct players with counts 1/4/3/3 (fewer only in a group the page says is short, and then only when the raw round
     really has fewer eligible players);   2. every pick is at least as good, by the stated order, as every eligible player of his group
     that was not picked (so each group's best rating is in the XI);   3. every pick comes from a fixture of the selected round;
  4. the table is the ten best of all groups, ratings never rising down the rows;   5. no pick played under 60 minutes.

Run from a sandbox clone (its data/ holds the retained matches), with the static shell on 8792 holding the imported bundle, Chrome on
9291 and the review server on 8791:   .venv/bin/python analysis/team_of_round_audit.py [--inject swap-pick|minutes59]
--inject corrupts the PAGE's cached payload for the first view (not the raw data) to prove the audit fails; run without it to pass.
"""
import argparse, csv, json, math, os, subprocess, sys, tempfile, unicodedata
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
sys.path.insert(0, str(ROOT / 'analysis'))
import player_positions  # noqa: E402
from club_lineups_audit import facts_of  # noqa: E402  (raw provider file -> match_centre.normalise under the retained_facts guards)
from player_shots_audit import TRUE, get, instant  # noqa: E402

LEAGUES = ['English Premier League', 'Spanish La Liga']
UEFA = 'UEFA Champions League'
# (competition, round); round None = the page's own default. Premier League: early, middle and the default. La Liga: round 8 (9 of 10 played, a
# postponed match), 14, 23 (only 2 of 10 played) and the default. Champions League matchday 4 and the default. Conference League matchday 1: a
# forwards group where a pick has no place in his match (a substitute), so that group is drawn evenly spaced and the page says so.
SPECS = [(LEAGUES[0], 3), (LEAGUES[0], 11), (LEAGUES[0], None), (LEAGUES[1], 8), (LEAGUES[1], 14), (LEAGUES[1], 23), (LEAGUES[1], None), (UEFA, 4), (UEFA, None), ('UEFA Conference League', 1)]
SLOTS = [('GK', 1), ('DF', 4), ('MF', 3), ('FW', 3)]
MIN_MINUTES, TOP = 60, 10
MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']


def isnum(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def fold(s):
    return ''.join(c for c in unicodedata.normalize('NFD', s or '') if not '\u0300' <= c <= '\u036f').lower()


def london_day(row):
    return datetime.fromtimestamp(instant(row), ZoneInfo('Europe/London')).strftime('%Y-%m-%d')


def day_text(d):
    return f'{int(d[8:10])} {MONTHS[int(d[5:7]) - 1]}'


def span(first, last):
    if first == last:
        return day_text(first)
    return f'{int(first[8:10])}–{day_text(last)}' if first[:7] == last[:7] else f'{day_text(first)}–{day_text(last)}'


def round_of(row):
    try:
        return int(float(row['round']))
    except (ValueError, KeyError, TypeError):
        return None


def load_rows(season, as_of):
    played, scheduled = [], []
    with (ROOT / 'data/master_fixtures.csv').open(newline='', encoding='utf-8-sig') as handle:
        for r in csv.DictReader(handle):
            if str(r['season']) != str(season) or r.get('tbd', '').strip().lower() in TRUE:
                continue
            scheduled.append(r)
            try:
                int(float(r['match_id']))
                ok = r.get('played', '').strip().lower() in TRUE and r['kickoff'][:10] <= as_of and float(r['home_goals']) >= 0 and float(r['away_goals']) >= 0
            except (ValueError, KeyError):
                continue
            if ok:
                played.append(r)
    return played, scheduled


def rounds_of(played, comp):
    """{round: [played master rows]} for the competition, from the master rows only."""
    by = defaultdict(list)
    for r in played:
        if r['competition'] == comp and round_of(r) is not None:
            by[round_of(r)].append(r)
    return dict(sorted(by.items()))


def default_round(by, totals):
    done = [n for n, rows in by.items() if len(rows) == totals.get(n, len(rows))]
    return (done or list(by))[-1]


def expected_round(rows, ledger, as_of):
    """The whole view for one round from the raw match files and the ledger."""
    day = max(r['kickoff'][:10] for r in rows)
    n = dict(matches=len(rows), noLineup=0, noRatings=0, lines=0, rated=0, qualified=0, noPosition=0, duplicates=0)
    lines, fixtures = [], {}
    for r in rows:
        facts = facts_of(r, as_of)
        players = facts['players'] if facts else []
        fixtures[f"{r['home']}|{r['away']}|{r['kickoff'][:10]}"] = r
        if not players:
            n['noLineup'] += 1
            continue
        any_rated = False
        for p in players:
            n['lines'] += 1
            if not isnum(p.get('rating')):
                continue
            any_rated = True
            n['rated'] += 1
            if not isnum(p.get('minutes')) or p['minutes'] < MIN_MINUTES or p.get('side') not in ('home', 'away'):
                continue
            n['qualified'] += 1
            flat = ledger['players'].get(p['id'])
            found = player_positions.usual_position(flat, ledger['dates'], day) if flat else None
            if not found:
                n['noPosition'] += 1
                continue
            goals = p['goals'] if isnum(p.get('goals')) else None
            assists = p['assists'] if isnum(p.get('assists')) else None
            at = p.get('at') if isinstance(p.get('at'), list) and len(p['at']) == 2 and all(isnum(v) for v in p['at']) else None
            lines.append(dict(id=p['id'], name=p.get('name') or '', group=found[0], team=r[p['side']], minutes=p['minutes'], rating=p['rating'], goals=goals, assists=assists,
                              xg=p['xg'] if isnum(p.get('xg')) else None, xa=p['xa'] if isnum(p.get('xa')) else None, ga=(goals or 0) + (assists or 0), at=at,
                              match=f"{r['home']}|{r['away']}|{r['kickoff'][:10]}"))
        if not any_rated:
            n['noRatings'] += 1
    lines.sort(key=order_key)
    seen, cands = set(), []
    for c in lines:
        if c['id'] in seen:
            n['duplicates'] += 1
            continue
        seen.add(c['id'])
        cands.append(c)
    groups = []
    for code, slots in SLOTS:
        picks = [c for c in cands if c['group'] == code][:slots]
        placed = bool(picks) and all(c['at'] for c in picks)
        drawn = sorted(range(len(picks)), key=lambda i: (picks[i]['at'][1], i)) if placed else list(range(len(picks)))
        draw = {i: pos for pos, i in enumerate(drawn)}
        for i, c in enumerate(picks):
            c['rank'], c['draw'] = i, draw[i]
        groups.append(dict(code=code, slots=slots, picks=picks, placed=placed, eligible=sum(1 for c in cands if c['group'] == code)))
    return dict(day=day, counts={**n, 'eligible': len(cands)}, groups=groups, xi=[c for g in groups for c in g['picks']], top=cands[:TOP], cands=cands, fixtures=fixtures)


def order_key(c):
    return (-c['rating'], -c['minutes'], -c['ga'], fold(c['name']), c['name'], c['id'])


def num(text):
    return None if text in ('', None) else float(text)


def check(failures, log, who, what, page, raw, tol=0.0):
    same = page == raw if not (isnum(page) and isnum(raw)) else abs(page - raw) <= tol
    if not same:
        failures.append(f'{who} {what}')
        if log is not None:
            log.append(f'FAIL {who} · {what}: page {page} · raw {raw}')
    return same


def audit_view(view, ex, by, totals, default, want, failures, log, who):
    root = view['root'] or {}
    c = ex['counts']
    if view['view'] != 'totr' or not root:
        failures.append(f'{who}: the page did not open Team of the Round')
        log.append(f'FAIL {who} · the page did not open the view ({view["view"]})')
        return
    log.append(f"{'ok  ' if not view['overflowX'] else 'FAIL'} {who} · no horizontal page overflow")
    if view['overflowX']:
        failures.append(f'{who} overflow')
    # route state
    rnd = want if want is not None else default
    check(failures, log, who, 'selected round in the picker', num(view['selected']), float(rnd))
    check(failures, log, who, 'round on the page', num(root['totrRound']), float(rnd))
    if want is not None:
        check(failures, log, who, 'round kept in the URL hash', f'round={want}' in view['hash'], True)
    check(failures, log, who, 'view kept in the URL hash', 'view=totr' in view['hash'], True)
    # picker: every round with a played fixture, labels from the master rows (played) and the server's agenda (total), London dates
    rounds = list(by)
    opts = [(int(o['value']), o['text']) for o in view['options']]
    check(failures, log, who, 'picker rounds', [r for r, _ in opts], rounds)
    word = 'Matchday' if view['competition'].startswith('UEFA ') else 'Round'
    labels_bad = 0
    for r, text in opts:
        days = sorted(london_day(x) for x in by[r])
        raw = f'{word} {r} · {len(by[r])} of {totals[r]} played · {span(days[0], days[-1])}'
        if text != raw:
            labels_bad += 1
            failures.append(f'{who} label round {r}')
            log.append(f'FAIL {who} · picker label: page "{text}" · raw "{raw}"')
    log.append(f"{'ok  ' if not labels_bad else 'FAIL'} {who} · picker: {len(opts)} rounds, labels (played of total, London dates) compared, selected {rnd} (default would be {default})")
    # counts and ids
    for name, key, raw in [('matches played', 'totrPlayed', c['matches']), ('matches with no lineup data', 'totrNolineup', c['noLineup']), ('matches without ratings', 'totrNoratings', c['noRatings']),
                           ('player lines', 'totrLines', c['lines']), ('rated lines', 'totrRated', c['rated']), ('rated with 60+ minutes', 'totrQualified', c['qualified']),
                           ('left out for no listed position', 'totrNopos', c['noPosition']), ('eligible players', 'totrEligible', c['eligible']), ('duplicate ids', 'totrDupes', c['duplicates'])]:
        check(failures, log, who, name, int(root[key]), raw)
    check(failures, log, who, 'ledger day', root['totrDay'], ex['day'])
    short = ','.join(f"{g['code']}:{len(g['picks'])}/{g['slots']}" for g in ex['groups'] if len(g['picks']) < g['slots'])
    check(failures, log, who, 'short groups', root['totrShort'], short)
    xi_raw, top_raw = ','.join(x['id'] for x in ex['xi']), ','.join(x['id'] for x in ex['top'])
    ok_xi = check(failures, log, who, 'XI player ids in order', root['totrXi'], xi_raw)
    ok_top = check(failures, log, who, 'top ten player ids in order', root['totrTop'], top_raw)
    # dots: group, rank, drawing order, rating, minutes, goals, assists, match, team, place; vertical order follows the draw index
    dots = {d['totrPlayer']: d for d in view['dots']}
    dot_bad = 0
    for x in ex['xi']:
        d = dots.get(x['id'])
        if not d:
            dot_bad += 1
            continue
        mismatch = [n for n, a, b in [('group', d['totrGroup'], x['group']), ('rank', int(d['totrRank']), x['rank']), ('draw', int(d['totrDraw']), x['draw']), ('rating', num(d['totrRating']), x['rating']),
                                      ('minutes', num(d['totrMinutes']), x['minutes']), ('goals', num(d['totrGoals']), x['goals']), ('assists', num(d['totrAssists']), x['assists']),
                                      ('match', d['totrMatch'], x['match']), ('team', d['totrTeam'], x['team']), ('placed', d['totrPlaced'], '1' if x['at'] else '0'),
                                      ('scored ring', d.get('totrScored') == '1', bool(x['goals'] and x['goals'] > 0))] if a != b]
        if mismatch:
            dot_bad += 1
            failures.append(f"{who} dot {x['id']} {mismatch}")
            log.append(f"FAIL {who} · dot {x['name']} [{x['id']}] differs in {mismatch}")
    for code, _ in SLOTS:
        ys = [(int(d['totrDraw']), float(d['cy'])) for d in view['dots'] if d['totrGroup'] == code]
        if [y for _, y in sorted(ys)] != sorted(y for _, y in ys):
            dot_bad += 1
            failures.append(f'{who} {code} column is not drawn in draw order')
    log.append(f"{'ok  ' if not dot_bad and ok_xi else 'FAIL'} {who} · pitch: {len(view['dots'])} dots vs {len(ex['xi'])} expected, group, rank, draw order, rating, minutes, goals, assists, match, team compared exactly")
    # table rows
    rows = view['rows']
    row_bad = 0
    if [r['totrRow'] for r in rows] != [x['id'] for x in ex['top']]:
        row_bad += 1
        failures.append(f'{who} table rows are not the expected top ten in order')
        log.append(f"FAIL {who} · table rows {[r['totrRow'] for r in rows]} · raw {[x['id'] for x in ex['top']]}")
    by_id = {x['id']: x for x in ex['top']}
    for r in rows:
        x = by_id.get(r['totrRow'])
        if x is None:
            continue
        for name, a, b in [('group', r['group'], x['group']), ('rating', num(r['rating']), x['rating']), ('minutes', num(r['minutes']), x['minutes']), ('goals', num(r['goals']), x['goals']),
                           ('xg', num(r['xg']), x['xg']), ('assists', num(r['assists']), x['assists']), ('xa', num(r['xa']), x['xa']), ('match', r['totrMatch'], x['match'])]:
            if a != b:
                row_bad += 1
                failures.append(f"{who} row {x['id']} {name}")
                log.append(f"FAIL {who} · row {x['name']} [{x['id']}] · {name}: page {a} · raw {b}")
        cells = r['cells']  # Player, Match, MIN, G, xG, A, xA, RTG: displayed text agrees with the exact values
        shown = [(2, x['minutes'], 0), (3, x['goals'], 0), (4, x['xg'], 0.0051), (5, x['assists'], 0), (6, x['xa'], 0.0051), (7, x['rating'], 0.0051)]
        for i, raw, tol in shown:
            text = cells[i]
            same = (text == '—') if raw is None else text != '—' and abs(float(text) - raw) <= tol
            if not same:
                row_bad += 1
                failures.append(f"{who} row {x['id']} shown column {i}")
                log.append(f"FAIL {who} · row {x['name']} · shown column {i}: page '{text}' · raw {raw}")
    log.append(f"{'ok  ' if not row_bad and ok_top else 'FAIL'} {who} · top performers: {len(rows)} rows vs {len(ex['top'])} expected, ids in order, values and shown text compared")
    # identities on what the page shows
    page_xi = root['totrXi'].split(',') if root['totrXi'] else []
    count = Counter(d['totrGroup'] for d in view['dots'])
    want_counts = {g['code']: min(g['slots'], g['eligible']) for g in ex['groups']}
    ok = len(set(page_xi)) == len(page_xi) == len(view['dots']) and all(count.get(k, 0) == v for k, v in want_counts.items())
    full = all(g['eligible'] >= g['slots'] for g in ex['groups'])
    if full:
        ok = ok and len(page_xi) == 11 and dict(count) == {'GK': 1, 'DF': 4, 'MF': 3, 'FW': 3}
    if not ok:
        failures.append(f'{who} identity 1 (11 distinct players 1/4/3/3)')
        log.append(f"FAIL {who} · identity 1: {len(page_xi)} picks, groups {dict(count)}, distinct {len(set(page_xi))}")
    cand = {x['id']: x for x in ex['cands']}
    id2 = 0
    for code, slots in SLOTS:
        picked = [cand[i] for i in page_xi if i in cand and cand[i]['group'] == code]
        rest = [x for x in ex['cands'] if x['group'] == code and x['id'] not in {p['id'] for p in picked}]
        if any(order_key(q) < order_key(p) for p in picked for q in rest):
            id2 += 1
        if picked and rest and max(p['rating'] for p in picked) < max(q['rating'] for q in rest):
            id2 += 1
    if id2:
        failures.append(f'{who} identity 2 (a better player of a group was left out)')
        log.append(f'FAIL {who} · identity 2: a group left out a better player than one it picked')
    foreign = [i for i in page_xi if i in cand and cand[i]['match'] not in ex['fixtures']]
    unknown = [i for i in page_xi if i not in cand]
    if foreign or unknown:
        failures.append(f'{who} identity 3 (pick not from this round, or not eligible in the raw data)')
        log.append(f'FAIL {who} · identity 3: picks outside the round {foreign} or not eligible in the raw data {unknown}')
    top_ratings = [num(r['rating']) for r in rows]
    if top_ratings != sorted(top_ratings, reverse=True) or len(rows) != min(TOP, c['eligible']):
        failures.append(f'{who} identity 4 (top ten)')
        log.append(f'FAIL {who} · identity 4: top ten ratings {top_ratings}')
    under = [d['totrPlayer'] for d in view['dots'] if num(d['totrMinutes']) < MIN_MINUTES]
    raw_under = [i for i in page_xi if i in cand and cand[i]['minutes'] < MIN_MINUTES] + [i for i in page_xi if i not in cand]
    if under or raw_under:
        failures.append(f'{who} identity 5 (a pick played under 60 minutes in the raw data)')
        log.append(f'FAIL {who} · identity 5: picks under 60 minutes {under or raw_under}')
    note = ' · '.join(view['notes'])
    if "FotMob's published 0–10 values" not in note or 'not a forecast' not in note or 'left out for having no listed position' not in note:
        failures.append(f'{who} honest notes missing')
        log.append(f'FAIL {who} · the honest notes are not all on the page')
    check(failures, log, who, 'no-position note count', f"{c['noPosition']} rated player" in note, True)
    check(failures, log, who, 'unplaced-group note', ('evenly spaced' in note) == any(g['picks'] and not g['placed'] for g in ex['groups']), True)
    check(failures, log, who, 'matches-without-lineups note', ('no retained lineup data' in note) == bool(c['noLineup']), True)
    log.append(f"ok   {who} · identities 1-5 and the honest notes checked (eligible {c['eligible']}, no position {c['noPosition']}, no lineup {c['noLineup']}, no ratings {c['noRatings']})")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--inject', choices=['swap-pick', 'minutes59'])
    ap.add_argument('--server', default=os.environ.get('MUSSIM_SERVER', 'http://127.0.0.1:8791'))
    ap.add_argument('--quiet', action='store_true')
    args = ap.parse_args()
    meta = get(args.server + '/api/meta')
    day = meta['snapshots'][-1]['date']
    players = get(f'{args.server}/api/players?date={day}')
    as_of, season = players['as_of'], players['season']
    ledger = get(args.server + '/api/positions')
    played, scheduled = load_rows(season, as_of)
    agenda = get(f'{args.server}/api/agenda?date={day}')
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
        json.dump([{'competition': c, 'round': r} for c, r in SPECS], handle)
    driver = subprocess.run(['node', str(ROOT / 'analysis/team_of_round_driver.mjs'), handle.name] + ([f'--fault={args.inject}'] if args.inject else []), capture_output=True, text=True, cwd=ROOT)
    os.unlink(handle.name)
    if driver.returncode:
        print(driver.stderr[-1500:])
        sys.exit(2)
    page = json.loads(driver.stdout)
    log, failures = [], []
    if page['source']['as_of'] != as_of:
        failures.append(f"the page shows data through {page['source']['as_of']}, the sandbox through {as_of}")
    for (comp, want), view in zip(SPECS, page['views']):
        by = rounds_of(played, comp)
        totals = Counter(f['round'] for f in agenda['fixtures'] if f['competition'] == comp and f.get('round') is not None)
        default = default_round(by, totals)
        rnd = want if want is not None else default
        who = f"{comp.replace('UEFA ', '').replace('English ', '').replace('Spanish ', '')} {'matchday' if comp.startswith('UEFA') else 'round'} {rnd}{'' if want is not None else ' (default)'}"
        ex = expected_round(by[rnd], ledger, as_of)
        c = ex['counts']
        log.append(f"--- {who} · {c['matches']} of {totals[rnd]} played, {c['noLineup']} without lineups, {c['lines']} lines, {c['rated']} rated, {c['qualified']} with 60+ minutes, {c['noPosition']} without a position, {c['eligible']} eligible, ledger day {ex['day']}")
        audit_view(view, ex, by, totals, default, want, failures, log, who)
    print('\n'.join(l for l in log if not args.quiet or l.startswith('FAIL')))
    if args.inject:
        print(f"[fault injected into the page: {args.inject} -> {page['views'][0]['injected']}]")
    print(f"\nAUDIT {'FAILED' if failures else 'OK'}: {len(log)} lines, {len(failures)} mismatches" + (' · ' + '; '.join(failures[:4]) if failures else ''))
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
