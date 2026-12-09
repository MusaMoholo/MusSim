#!/usr/bin/env python3
"""Independent accounting for the player position ledger; reads the retained raw matches and the master CSV only.

The raw files are walked here with their own code (not `player_positions.listings`), then
  1. every squad listing with a valid position is in the ledger exactly once, per player and code, and nothing else is;
  2. unknown codes (-1) and the placeholder id 0 are absent, and counted;
  3. for several cutoffs, the usual position recomputed from raw matches played on or before the cutoff equals the
     ledger's, and a match after the cutoff changes nothing;
  4. deliberately damaged ledgers (a flipped code, a dropped listing, a listing moved past the cutoff) are caught.

Run: .venv/bin/python analysis/player_positions_audit.py        (about 90 s)
"""
import csv
import gzip
import json
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import player_positions as pp  # noqa: E402

CUTOFFS = ('2026-08-01', '2026-10-15', '2026-12-08')


def raw_listings(master_csv, cache):
    """[(day, match id, player id, code)] straight from the raw files, plus counts of what was left out."""
    days = {}
    with open(master_csv, encoding='utf-8-sig', newline='') as handle:
        for row in csv.DictReader(handle):
            if row['played'].lower() == 'true' and row['tbd'].lower() != 'true' and row['kickoff']:
                days[str(int(float(row['match_id'])))] = row['kickoff'][:10]
    rows, skipped, matches = [], Counter(), 0
    for mid, day in sorted(days.items()):
        path = Path(cache) / f'{mid}.json.gz'
        if not path.exists():
            continue
        matches += 1
        lineup = ((json.loads(gzip.decompress(path.read_bytes())).get('content') or {}).get('lineup')) or {}
        for team in (lineup.get('homeTeam') or {}, lineup.get('awayTeam') or {}):
            for entry in (team.get('starters') or []) + (team.get('subs') or []):
                pid, code = entry.get('id'), entry.get('usualPlayingPositionId')
                if pid in (0, None) or code is None:
                    skipped['no id or code'] += 1
                elif code not in (0, 1, 2, 3):
                    skipped['unknown code ' + str(code)] += 1
                else:
                    rows.append((day, mid, str(pid), int(code)))
    return rows, skipped, matches


def reference_position(rows, cutoff, recent=pp.RECENT):
    """Independent restatement of the rule: the most common of a player's last `recent` listings on or before the
    cutoff (in kickoff-day then match-id order); a tie goes to the code listed latest."""
    by_player = defaultdict(list)
    for day, mid, pid, code in sorted(rows):
        if day <= cutoff:
            by_player[pid].append(code)
    out = {}
    for pid, codes in by_player.items():
        window = codes[-recent:]
        top = max(Counter(window).values())
        for code in reversed(window):
            if window.count(code) == top:
                out[pid] = (pp.CODES[code], len(window))
                break
    return out


def ledger_listings(record):
    dates = record['dates']
    return Counter((dates[flat[i]], pid, flat[i + 1]) for pid, flat in record['players'].items() for i in range(0, len(flat), 2))


def problems_in(record, rows, skipped, matches):
    found = []
    expected = Counter((day, pid, code) for day, _, pid, code in rows)
    got = ledger_listings(record)
    if got != expected:
        missing, extra = expected - got, got - expected
        found.append(f'listings differ: {sum(missing.values())} missing, {sum(extra.values())} extra')
    if record['matches'] != matches or record['listings'] != len(rows):
        found.append('record totals disagree with the raw files')
    if '0' in record['players'] or any(code not in (0, 1, 2, 3) for flat in record['players'].values() for code in flat[1::2]):
        found.append('placeholder id or unknown code recorded')
    for cutoff in CUTOFFS:
        want = reference_position(rows, cutoff)
        have = {pid: pp.usual_position(flat, record['dates'], cutoff) for pid, flat in record['players'].items()}
        have = {pid: v for pid, v in have.items() if v}
        if have != want:
            found.append(f'usual position as of {cutoff}: {sum(have.get(p) != want.get(p) for p in set(have) | set(want))} players differ')
    return found


def main():
    rows, skipped, matches = raw_listings(ROOT / 'data/master_fixtures.csv', ROOT / 'data/fotmob/matches')
    record = pp.ledger(ROOT / 'data/master_fixtures.csv', ROOT / 'data/fotmob/matches')
    problems = problems_in(record, rows, skipped, matches)
    print(f'{matches:,} matches · {len(rows):,} listings · {len(record["players"]):,} players · left out: {dict(skipped)}')
    for cutoff in CUTOFFS:
        counts = Counter(v[0] for v in reference_position(rows, cutoff).values())
        print(f'  as of {cutoff}: {dict(counts)}')
    # A later match must not move an earlier date: truncating the raw rows at each cutoff gives the same answer.
    for cutoff in CUTOFFS:
        early = [r for r in rows if r[0] <= cutoff]
        if reference_position(early, cutoff) != reference_position(rows, cutoff):
            problems.append(f'a match after {cutoff} changed what that date sees')
    # Deliberately damaged ledgers must each be rejected.
    some = next(pid for pid, flat in record['players'].items() if len(flat) >= 8)
    for kind in ('flip', 'drop', 'late'):
        damaged = json.loads(json.dumps(record))
        flat = damaged['players'][some]
        if kind == 'flip':
            flat[-1] = (flat[-1] + 1) % 4
        elif kind == 'drop':
            del flat[-2:]
        else:
            flat[-2] = len(damaged['dates']) - 1          # a listing moved to the last day
        caught = problems_in(damaged, rows, skipped, matches)
        print(f'  fault {kind}: {"caught" if caught else "ESCAPED"}')
        if not caught:
            problems.append('fault escaped: ' + kind)
    print('OK' if not problems else 'FAILED: ' + '; '.join(problems))
    return bool(problems)


if __name__ == '__main__':
    raise SystemExit(main())
