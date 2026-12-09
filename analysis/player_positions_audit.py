#!/usr/bin/env python3
"""Independent accounting for the player position ledger; reads the retained raw matches and the master CSV only.

The raw files are walked here with their own code (not `player_positions.listings`), then
  1. every squad listing with a valid position is in the ledger exactly once, per player and code, and nothing else is;
  2. unknown codes (-1) and the placeholder id 0 are absent, and counted;
  3. for several cutoffs, the usual position recomputed from raw matches played on or before the cutoff equals the
     ledger's, and a match after the cutoff changes nothing;
  4. every starter's role (from the formation slot, restated here as an explicit table) is in the ledger exactly once,
     and the usual role per cutoff equals the recount;
  5. deliberately damaged ledgers (a flipped code, a dropped listing, a listing moved past the cutoff, a flipped or
     dropped role) are caught.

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

# The formation-slot table, written out slot by slot (the module derives it from the digits). Wide midfield-line
# slots are a wing-back for a listed defender and a winger for anyone else.
SLOT_ROLE = {11: 'GK', **{s: 'CB' for s in (33, 34, 35, 36, 37)}, **{s: 'FB' for s in (31, 32, 38, 39, 51, 52, 58, 59)},
             **{s: 'DM' for s in (53, 54, 55, 56, 57, 63, 64, 65, 66, 67)}, **{s: 'CM' for s in (73, 74, 75, 76, 77)},
             **{s: 'AM' for s in (84, 85, 86, 91, 92, 94, 95, 96, 98, 99)},
             **{s: 'W' for s in (81, 82, 83, 87, 88, 89, 93, 97, 101, 102, 103, 107, 108, 109)},
             **{s: 'ST' for s in (104, 105, 106, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119)}}
WIDE_MID = (61, 62, 68, 69, 71, 72, 78, 79)


def slot_role(slot, usual):
    if slot in WIDE_MID:
        return 'FB' if usual == 1 else 'W'
    return SLOT_ROLE.get(slot)


def raw_listings(master_csv, cache):
    """[(day, match id, player id, code)] straight from the raw files, plus counts of what was left out."""
    days = {}
    with open(master_csv, encoding='utf-8-sig', newline='') as handle:
        for row in csv.DictReader(handle):
            if row['played'].lower() == 'true' and row['tbd'].lower() != 'true' and row['kickoff']:
                days[str(int(float(row['match_id'])))] = row['kickoff'][:10]
    rows, skipped, matches, starts = [], Counter(), 0, []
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
                    role = slot_role(entry.get('positionId'), code) if entry in (team.get('starters') or []) else None
                    if role:
                        starts.append((day, mid, str(pid), role))
    return rows, skipped, matches, starts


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


def reference_role(starts, cutoff, recent=pp.ROLE_RECENT):
    """Most common of a player's last `recent` starts with a role on or before the cutoff; a tie goes to the latest."""
    by_player = defaultdict(list)
    for day, mid, pid, role in sorted(starts):
        if day <= cutoff:
            by_player[pid].append(role)
    out = {}
    for pid, roles in by_player.items():
        window = roles[-recent:]
        top = max(Counter(window).values())
        out[pid] = next((r, len(window)) for r in reversed(window) if window.count(r) == top)
    return out


def role_problems(record, starts):
    found, dates = [], record['dates']
    got = Counter((dates[flat[i]], pid, record['role_codes'][flat[i + 1]]) for pid, flat in record.get('roles', {}).items() for i in range(0, len(flat), 2))
    want = Counter((day, pid, role) for day, _, pid, role in starts)
    if got != want:
        found.append(f'role entries differ: {sum((want - got).values())} missing, {sum((got - want).values())} extra')
    for cutoff in CUTOFFS:
        want_role = reference_role(starts, cutoff)
        have = {pid: pp.usual_role(flat, dates, cutoff) for pid, flat in record.get('roles', {}).items()}
        have = {pid: v for pid, v in have.items() if v}
        if have != want_role:
            found.append(f'usual role as of {cutoff}: {sum(have.get(p) != want_role.get(p) for p in set(have) | set(want_role))} players differ')
    return found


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
    rows, skipped, matches, starts = raw_listings(ROOT / 'data/master_fixtures.csv', ROOT / 'data/fotmob/matches')
    record = pp.ledger(ROOT / 'data/master_fixtures.csv', ROOT / 'data/fotmob/matches')
    problems = problems_in(record, rows, skipped, matches) + role_problems(record, starts)
    print(f'{matches:,} matches · {len(rows):,} listings · {len(record["players"]):,} players · left out: {dict(skipped)}')
    for cutoff in CUTOFFS:
        counts = Counter(v[0] for v in reference_position(rows, cutoff).values())
        role_counts = Counter(v[0] for v in reference_role(starts, cutoff).values())
        print(f'  as of {cutoff}: {dict(counts)} · roles {dict(role_counts)}')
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
    some_role = next(pid for pid, flat in record['roles'].items() if len(flat) >= 8)
    for kind in ('role flip', 'role drop'):
        damaged = json.loads(json.dumps(record))
        flat = damaged['roles'][some_role]
        if kind == 'role flip':
            flat[-1] = (flat[-1] + 1) % len(pp.ROLES)
        else:
            del flat[-2:]
        caught = role_problems(damaged, starts)
        print(f'  fault {kind}: {"caught" if caught else "ESCAPED"}')
        if not caught:
            problems.append('fault escaped: ' + kind)
    print('OK' if not problems else 'FAILED: ' + '; '.join(problems))
    return bool(problems)


if __name__ == '__main__':
    raise SystemExit(main())
