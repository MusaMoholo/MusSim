#!/usr/bin/env python3
"""Independent audit of the Match Centre head to head, venue form and rest days.

Both read paths (the laptop server's `meeting_context` in scripts/match_centre.py and the PWA's `meetingContext` in
scripts/webapp/head-to-head.mjs) are compared with a third route: pandas straight from data/master_fixtures.csv, read as raw strings
and filtered with vectorised masks (played, not tbd, day < the fixture's day, day <= the pre-match snapshot's as_of, exact club
names). For every sampled fixture (leagues, UEFA cross-league ties, cups, Arsenal, pairings with no earlier meeting, upcoming and
played) it recomputes the meeting list, the counts over ALL meetings, each side's last five at the venue and the rest days, then checks

  * the review server's /api/match-centre JSON (exact for integers and text, 1e-9 for xG), and
  * what the PWA draws, read over Chrome DevTools by analysis/h2h_driver.mjs (tally, meeting rows, chips, venue totals, rest days),

plus invariants (nothing at or after kickoff, newest first, <= 8 meetings and <= 5 venue matches, tally adds up) and a synthetic
Arsenal / "Arsenal (Coupe de France)" case run through BOTH implementations (the real master holds no row for the namesake).
Run from a sandbox clone (its data/ is the retained data), with the review server on 8791, the static shell on 8792 holding the
imported bundle and Chrome on 9291:   .venv/bin/python analysis/h2h_audit.py [--inject later-meeting|drop-meeting]
--inject corrupts the FIRST sampled fixture's payload as the audit receives it (a meeting dated after kickoff is added, or the newest
one is dropped; for the page the same in the driver) to prove the audit fails; run without it to pass.
"""
import argparse, json, os, subprocess, sys, tempfile, urllib.parse, urllib.request
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import match_centre  # noqa: E402

SERVER = os.environ.get('MUSSIM_SERVER', 'http://127.0.0.1:8791')
TRUE = {'1', 'true', 'yes'}
ORDER = ['kickoff', 'competition', 'home', 'away']
FIELDS = ['competition', 'home', 'away', 'kickoff', 'home_goals', 'away_goals', 'home_xg', 'away_xg', 'outcome']
ZONES = {'English Premier League': 'Europe/London', 'English FA Cup': 'Europe/London', 'English League Cup': 'Europe/London', 'German Bundesliga': 'Europe/Berlin',
         'German DFB Pokal': 'Europe/Berlin', 'Spanish La Liga': 'Europe/Madrid', 'Spanish Copa del Rey': 'Europe/Madrid', 'Italian Serie A': 'Europe/Rome',
         'Italian Coppa Italia': 'Europe/Rome', 'French Ligue 1': 'Europe/Paris', 'French Coupe de France': 'Europe/Paris', 'UEFA Champions League': 'Europe/Zurich',
         'UEFA Europa League': 'Europe/Zurich', 'UEFA Conference League': 'Europe/Zurich'}
failures, checks = [], [0]


def check(ok, what):
    checks[0] += 1
    if not ok:
        failures.append(what)
        print('  FAIL ' + what)
    return ok


def get(path):
    with urllib.request.urlopen(SERVER + path, timeout=120) as r:
        return json.load(r)


def frame(rows=None):
    df = pd.read_csv(ROOT / 'data/master_fixtures.csv', dtype=str, keep_default_na=False, encoding='utf-8-sig') if rows is None else pd.DataFrame(rows, dtype=str)
    df['day'] = df['kickoff'].str[:10]
    df['ok'] = df['played'].str.lower().isin(TRUE) & ~df['tbd'].str.lower().isin(TRUE)
    for c in ['home_goals', 'away_goals', 'home_xg', 'away_xg', 'season']:
        df['n_' + c] = pd.to_numeric(df[c], errors='coerce')
    return df


def whole_ok(s):
    return s.notna() & (s >= 0) & (s == s.round())


def expected(df, home, away, match_day, known, season):
    """Everything the panel shows for one fixture, from the raw table."""
    pool = df[df.ok & (df.day <= known) & (df.day < match_day)]
    pair = pool[((pool.home == home) & (pool.away == away)) | ((pool.home == away) & (pool.away == home))] if home != away else pool.iloc[0:0]
    pair = pair[whole_ok(pair.n_home_goals) & whole_ok(pair.n_away_goals)].sort_values(ORDER, ascending=False, kind='mergesort')
    mine = pair.n_home_goals.where(pair.home == home, pair.n_away_goals)
    theirs = pair.n_away_goals.where(pair.home == home, pair.n_home_goals)
    out = {'meetings': len(pair), 'home_wins': int((mine > theirs).sum()), 'draws': int((mine == theirs).sum()), 'away_wins': int((mine < theirs).sum()),
           'first_season': int(pair.n_season.min()) if len(pair) and pair.n_season.notna().any() else None, 'last': []}
    for _, r in pair.head(8).iterrows():
        out['last'].append({'competition': r.competition, 'season': int(r.n_season), 'kickoff': r.kickoff, 'home': r.home, 'away': r.away,
                            'home_goals': int(r.n_home_goals), 'away_goals': int(r.n_away_goals),
                            'home_xg': None if pd.isna(r.n_home_xg) else float(r.n_home_xg), 'away_xg': None if pd.isna(r.n_away_xg) else float(r.n_away_xg), 'outcome': r.outcome})
    out['venue'] = {side: pool[pool[side] == team].sort_values(ORDER, ascending=False, kind='mergesort').head(5) for side, team in [('home', home), ('away', away)]}
    out['pool'], out['season'] = pool, season
    return out


def result_of(r, team):
    gf, ga = (r.n_home_goals, r.n_away_goals) if r.home == team else (r.n_away_goals, r.n_home_goals)
    return 'W' if gf > ga else 'L' if gf < ga else 'D', int(gf), int(ga)


def venue_totals(rows, team):
    n = len(rows)
    results = [result_of(r, team) for r in rows.itertuples()]
    xf = [(r.n_home_xg, r.n_away_xg) if r.home == team else (r.n_away_xg, r.n_home_xg) for r in rows.itertuples()]
    complete = n == 5 and all(not pd.isna(a) and not pd.isna(b) for a, b in xf)
    return {'n': n, 'gf': sum(x[1] for x in results), 'ga': sum(x[2] for x in results), 'xgf': sum(a for a, _ in xf) / n if complete else None, 'xga': sum(b for _, b in xf) / n if complete else None}


def uk_day(row):
    naive = datetime.fromisoformat(row['kickoff'].replace(' ', 'T'))
    return naive.replace(tzinfo=ZoneInfo(ZONES.get(row['competition'], 'UTC'))).astimezone(ZoneInfo('Europe/London')).date()


def rest_days(exp, team, fixture):
    mine = exp['pool'][(exp['pool'].n_season == float(exp['season'])) & ((exp['pool'].home == team) | (exp['pool'].away == team))]
    if mine.empty:
        return None, None
    prev = mine.sort_values(ORDER, ascending=False, kind='mergesort').iloc[0]
    return (uk_day(fixture) - uk_day(prev)).days, prev.kickoff


def close(a, b):
    return (a is None and b is None) or (a is not None and b is not None and abs(float(a) - float(b)) <= 1e-9)


def compare_server(tag, data, exp, fixture):
    pm = data['pre_match']
    h, c = pm['h2h'], pm['context']
    day = fixture['kickoff'][:10]
    check(pm['as_of'] < day, f'{tag}: as_of {pm["as_of"]} precedes the match day')
    for k in ['meetings', 'home_wins', 'draws', 'away_wins', 'first_season']:
        check(h[k] == exp[k], f'{tag}: h2h.{k} server {h[k]} vs raw {exp[k]}')
    check(h['home_wins'] + h['draws'] + h['away_wins'] == h['meetings'] and len(h['last']) == min(8, h['meetings']), f'{tag}: tally adds up and the list is min(8, meetings)')
    check(all(m['kickoff'][:10] < day and m['kickoff'][:10] <= pm['as_of'] for m in h['last']), f'{tag}: no meeting on or after the match day / the snapshot cut')
    check(all(h['last'][i]['kickoff'] >= h['last'][i + 1]['kickoff'] for i in range(len(h['last']) - 1)), f'{tag}: meetings newest first')
    check(all({m['home'], m['away']} == {fixture['home'], fixture['away']} for m in h['last']), f'{tag}: every meeting is between exactly these two club names')
    check(len(h['last']) == len(exp['last']) and all(
        all((close(m[k], e[k]) if k.endswith('_xg') else m[k] == e[k]) for k in e) for m, e in zip(h['last'], exp['last'])), f'{tag}: the meeting list matches the raw rows field by field')
    for side, team in [('home', fixture['home']), ('away', fixture['away'])]:
        got, rows = c[team]['venue_form'], exp['venue'][side]
        want = [{f: r[f] for f in FIELDS} for _, r in rows.iterrows()]
        check(got == want, f'{tag}: {team} last {len(want)} {side} matches (server {len(got)}) match the raw rows')
        check(all(g[side] == team and g['kickoff'][:10] < day for g in got) and len(got) <= 5, f'{tag}: {team} venue form is at the right ground, before kickoff, <= 5')


def compare_page(tag, page, exp, fixture, server):
    p = page['panel']
    if not check(p is not None and p.get('centreH2h') == '1', f'{tag}: the page draws the panel'):
        return
    check(page['mode'] == server['mode'] and p['open'] == (page['mode'] == 'preview'), f'{tag}: open for an upcoming match, folded once played')
    for key, want in [('h2hMeetings', exp['meetings']), ('h2hHomeWins', exp['home_wins']), ('h2hDraws', exp['draws']), ('h2hAwayWins', exp['away_wins']), ('h2hFirstSeason', exp['first_season'] if exp['first_season'] is not None else '')]:
        check(p[key] == str(want), f'{tag}: page {key} {p[key]!r} vs raw {want!r}')
    rows = page['rows']
    check(len(rows) == len(exp['last']) and all(r['kickoff'] == e['kickoff'] and r['home'] == e['home'] and r['away'] == e['away'] and r['score'] == f"{e['home_goals']}-{e['away_goals']}"
                                               and ((r['xg'] == '') == (e['home_xg'] is None or e['away_xg'] is None)) and (r['xg'] == '' or all(close(a, b) for a, b in zip(r['xg'].split('|'), [e['home_xg'], e['away_xg']])))
                                               for r, e in zip(rows, exp['last'])), f'{tag}: page meeting rows match the raw rows')
    for side, team in [('home', fixture['home']), ('away', fixture['away'])]:
        block = next((b for b in page['chips'] if b['team'] == team and b['venue'] == side), None)
        rowsv = exp['venue'][side]
        if not check(block is not None, f'{tag}: page shows {team} {side} form'):
            continue
        want = [(r.kickoff, (r.away if r.home == team else r.home), *result_of(r, team)) for r in rowsv.itertuples()]
        got = [(c['kickoff'], c['opponent'], c['result'], *[int(x) for x in c['score'].split('-')]) for c in block['chips']]
        check(got == want, f'{tag}: page {team} {side} chips (W/D/L, score, opponent) match the raw rows')
        if len(rowsv):
            t, s = venue_totals(rowsv, team), block['summary']
            check(s.get('vfN') == str(t['n']) and s.get('vfGf') == str(t['gf']) and s.get('vfGa') == str(t['ga']), f'{tag}: page {team} goals for/against {s.get("vfGf")}-{s.get("vfGa")} vs raw {t["gf"]}-{t["ga"]}')
            check((s.get('vfXgf') == '') == (t['xgf'] is None) and (t['xgf'] is None or (close(s['vfXgf'], t['xgf']) and close(s['vfXga'], t['xga']))), f'{tag}: page {team} mean xG shown only when all five have it, and equal to the raw mean')
    for team in [fixture['home'], fixture['away']]:
        days, prev = rest_days(exp, team, fixture)
        got = next((r['days'] for r in page['rest'] if r['team'] == team), None)
        check(got == ('' if days is None else str(days)), f'{tag}: page rest days for {team} {got!r} vs raw {days!r} (previous {prev})')


def namesake():
    """Arsenal FC and Coupe de France's amateur "Arsenal (Coupe de France)" are different clubs: no result may cross over."""
    def row(comp, home, away, kickoff, hg, ag, season='2026'):
        return {'season': season, 'competition': comp, 'home': home, 'away': away, 'kickoff': kickoff, 'played': 'True', 'tbd': 'False', 'home_goals': str(float(hg)), 'away_goals': str(float(ag)),
                'home_xg': '1.2', 'away_xg': '0.4', 'outcome': 'fulltime'}
    rows = [row('French Coupe de France', 'Arsenal (Coupe de France)', 'Olympique Lyonnais', '2026-11-20 20:00:00', 2, 1), row('UEFA Champions League', 'Arsenal', 'Olympique Lyonnais', '2025-03-10 21:00:00', 1, 0, '2024'),
            row('UEFA Champions League', 'Olympique Lyonnais', 'Arsenal', '2025-03-17 21:00:00', 0, 0, '2024'), row('English FA Cup', 'Arsenal', 'Olympique Lyonnais', '2026-12-30 15:00:00', 3, 0),
            row('French Coupe de France', 'Arsenal (Coupe de France)', 'Paris Saint-Germain', '2026-10-10 15:00:00', 0, 4)]
    path = tempfile.mkdtemp() + '/rows.json'
    Path(path).write_text(json.dumps(rows))
    js = ("import {readFileSync} from 'node:fs';import {meetingContext} from process.argv[1];").replace('process.argv[1]', json.dumps((ROOT / 'scripts/webapp/head-to-head.mjs').as_uri()))
    js += "const rows=JSON.parse(readFileSync(process.argv[2],'utf8'));const f=JSON.parse(process.argv[3]);console.log(JSON.stringify(meetingContext(rows,f,process.argv[4])));"
    df = frame(rows)
    for home, away, day, meetings, venue_home in [('Arsenal (Coupe de France)', 'Olympique Lyonnais', '2027-01-05', 1, 2), ('Arsenal', 'Olympique Lyonnais', '2027-01-05', 3, 2), ('Arsenal (Coupe de France)', 'Arsenal', '2027-01-05', 0, 2), ('Olympique Lyonnais', 'Arsenal (Coupe de France)', '2026-11-20', 0, 1)]:
        fixture = {'home': home, 'away': away, 'kickoff': day + ' 20:00:00', 'competition': 'x'}
        exp = expected(df, home, away, day, '2026-12-31', 2026)
        py_h2h, py_venue = match_centre.meeting_context(rows, fixture, '2026-12-31')
        node = json.loads(subprocess.run(['node', '--input-type=module', '-e', js, '-', path, json.dumps(fixture), '2026-12-31'], capture_output=True, text=True, check=True).stdout)
        tag = f'namesake {home} v {away}'
        check(py_h2h['meetings'] == meetings == exp['meetings'] and len(py_venue['home']) == venue_home == len(exp['venue']['home']), f'{tag}: {meetings} meetings and {venue_home} home matches, nothing crossing from the other Arsenal')
        check(json.dumps(py_h2h, sort_keys=True) == json.dumps(node['h2h'], sort_keys=True) and json.dumps(py_venue, sort_keys=True) == json.dumps(node['venue'], sort_keys=True), f'{tag}: Python and JS give identical output')
        check(all(m['home_goals'] == e['home_goals'] and m['kickoff'] == e['kickoff'] for m, e in zip(py_h2h['last'], exp['last'])), f'{tag}: list equals the raw recomputation')


def is_cup(competition):
    return any(w in competition for w in ('Cup', 'Pokal', 'Coupe', 'Coppa', 'Copa'))


def sample(agenda, df):
    """Deterministic spread: leagues, UEFA, cups, Arsenal, upcoming and played, pairings without history."""
    def spread(items, n):
        return [items[round(i * (len(items) - 1) / max(n - 1, 1))] for i in range(min(n, len(items)))] if items else []
    fixtures = agenda['fixtures']
    played = [f for f in fixtures if f.get('result') and f.get('match_id')]
    upcoming = [f for f in fixtures if not f.get('result') and f.get('ladder')]
    chosen = []
    for comp in sorted({f['competition'] for f in fixtures}):
        chosen += spread([f for f in played if f['competition'] == comp], 1 if is_cup(comp) else 2) + spread([f for f in upcoming if f['competition'] == comp], 1)
    chosen += spread([f for f in played if 'Arsenal' in (f['home'], f['away'])], 3) + spread([f for f in upcoming if 'Arsenal' in (f['home'], f['away'])], 1)
    ok = df[df.ok]

    def never_met(f):
        pair = ((ok.home == f['home']) & (ok.away == f['away'])) | ((ok.home == f['away']) & (ok.away == f['home']))
        return not (pair & (ok.day < f['kickoff'][:10])).any()
    chosen += spread([f for f in played if (is_cup(f['competition']) or f['competition'].startswith('UEFA')) and never_met(f)], 3)
    return list({(f['competition'], f['home'], f['away'], f['kickoff'][:10]): f for f in chosen}.values())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--inject', choices=['later-meeting', 'drop-meeting'])
    ap.add_argument('--no-pwa', action='store_true')
    args = ap.parse_args()
    df = frame()
    meta = get('/api/meta')
    date = meta['snapshots'][-1]['date']
    agenda = get('/api/agenda?date=' + date)
    pr = agenda['source']['projection_sha256']
    print(f'snapshot {date} · master {len(df):,} rows ({int(df.ok.sum()):,} usable results)')
    namesake()
    compared, skipped, spec, server_payloads = [], 0, [], []
    for f in sample(agenda, df):
        q = urllib.parse.urlencode({'date': date, 'pr': pr, 'competition': f['competition'], 'home': f['home'], 'away': f['away'], 'day': f['kickoff'][:10]})
        data = get('/api/match-centre?' + q)
        if not data.get('pre_match'):
            skipped += 1
            continue
        if args.inject and not compared:
            h = data['pre_match']['h2h']
            if args.inject == 'later-meeting':
                h['last'].insert(0, {**(h['last'][0] if h['last'] else {'competition': f['competition'], 'season': 2026, 'home': f['home'], 'away': f['away'], 'home_goals': 1, 'away_goals': 0, 'home_xg': None, 'away_xg': None, 'outcome': 'fulltime'}), 'kickoff': '2027-06-01 15:00:00'})
                h['meetings'] += 1
                h['home_wins'] += 1
            elif h['last']:
                m = h['last'].pop(0)
                h['meetings'] -= 1
                key = 'draws' if m['home_goals'] == m['away_goals'] else 'home_wins' if (m['home'] == f['home']) == (m['home_goals'] > m['away_goals']) else 'away_wins'
                h[key] -= 1
        exp = expected(df, f['home'], f['away'], f['kickoff'][:10], data['pre_match']['as_of'], data['season'])
        compare_server(f"{f['competition']} {f['home']} v {f['away']} {f['kickoff'][:10]}", data, exp, f)
        compared.append((f, exp, data))
        spec.append({'competition': f['competition'], 'home': f['home'], 'away': f['away'], 'day': f['kickoff'][:10]})
    n_uefa = sum(1 for f, _, _ in compared if f['competition'].startswith('UEFA'))
    n_cup = sum(1 for f, _, _ in compared if is_cup(f['competition']))
    n_arsenal = sum(1 for f, _, _ in compared if 'Arsenal' in (f['home'], f['away']))
    n_played = sum(1 for f, _, _ in compared if f.get('result'))
    nohist = sum(1 for _, e, _ in compared if e['meetings'] == 0)
    print(f'server: {len(compared)} fixtures compared ({skipped} skipped: no stored pre-match forecast) · UEFA {n_uefa} · cups {n_cup} · Arsenal {n_arsenal} · played {n_played} · no earlier meeting {nohist}')
    check(len(compared) >= 25 and nohist >= 1 and n_uefa >= 4 and n_cup >= 4 and n_arsenal >= 2, 'the sample covers at least 25 fixtures incl. UEFA, cups, Arsenal and a pairing without history')
    if not args.no_pwa:
        path = tempfile.mkdtemp() + '/spec.json'
        Path(path).write_text(json.dumps(spec))
        cmd = ['node', str(ROOT / 'analysis/h2h_driver.mjs'), path] + ([f'--fault={args.inject}'] if args.inject else [])
        pages = json.loads(subprocess.run(cmd, capture_output=True, text=True, check=True).stdout)['fixtures']
        check(len(pages) == len(compared), 'the page answered every sampled fixture')
        for (f, exp, data), page in zip(compared, pages):
            compare_page(f"PWA {f['competition']} {f['home']} v {f['away']} {f['kickoff'][:10]}", page, exp, f, data)
        print(f'PWA: {len(pages)} fixtures read over CDP' + (f' (fault: {pages[0].get("injected")})' if args.inject else ''))
    print(f'{checks[0]} checks, {len(failures)} failed')
    print('FAIL' if failures else 'OK')
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
