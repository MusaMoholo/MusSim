#!/usr/bin/env python3
"""Accounting identities for every domestic-cup reach table, stored and rebuilt. Read-only.

A cup's reach table is a count of worlds, so it obeys identities no model can bend: each club's
reach is in [0, 1]; once a club has a positive reach it never rises from one round to the next;
and a round with a numeric tail label (F 2, SF 4, QF 8, R16 16 ...) seats exactly that many clubs,
so its column sums to it (the winner column to 1).

  1. STORED   every `data/snapshots/*/projection.json` cups block is checked against them.
  2. REBUILT  the cup structure today's code builds for each stored date's cutoff (round splitting,
              handover, slot resolution) is run through a few deterministic worlds, with no model
              fit: nobody may sit twice in one round and a tail round must hold its 2^k clubs.
              This is what shows whether re-projecting a stored date would repair it.

`--inject-fault` switches the 31 December League Cup fix off (the semi-final's two legs read as two
rounds again) and requires the rebuilt check to FAIL on it, then raises one stored reach to 1.5 and
requires the stored check to FAIL: the audit has to see the faults it exists for.

Exit 1 on a stored or rebuilt failure outside KNOWN (documented, deliberately not repaired).
    .venv/bin/python analysis/cup_reach_identity_audit.py [--root DIR] [--rebuilt all|N|d1,d2] [--inject-fault]
"""
import argparse
import copy
import dataclasses
import json
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import cup_bracket  # noqa: E402
from scripts.cup_bracket import cup_handovers  # noqa: E402
from scripts.projection import as_of_fixtures  # noqa: E402
from scripts.simulate_season import _Cup, _run_cup_round  # noqa: E402

TOL = 0.02      # a 199-club column rounded to 4 d.p. can sit 0.01 off its integer
SLOTS = {"F": 2, "SF": 4, "QF": 8, "R16": 16, "R32": 32, "R64": 64}
# Documented and deliberately not repaired. STORED: Coppa Italia is the early Coppa defect (FINDINGS,
# needs its own owner decision); the Coupe de France's stored tables (24 Oct-16 Dec) were built from
# rounds the fixture table no longer holds, so a re-projection could not reproduce them. REBUILT:
# older cutoffs are rewound from TODAY's fixture table, which keeps names written since, so the
# Copa del Rey flags there are artefacts (its stored tables are valid).
KNOWN = {"Italian Coppa Italia": ("2026-08-01", "2026-09-02"),
         "French Coupe de France": ("2026-10-24", "2026-12-16")}
KNOWN_REBUILT = {"Italian Coppa Italia": ("2026-08-01", "2026-09-02"),
                 "Spanish Copa del Rey": ("2026-08-01", "2026-10-28")}


def known(comp: str, day: str, table=None) -> bool:
    lo_hi = (KNOWN if table is None else table).get(comp)
    return bool(lo_hi and lo_hi[0] <= day <= lo_hi[1])


def check_block(block: dict) -> list:
    """Identity failures of one stored cup block: [(club or '*', message)]."""
    rounds = list(block["rounds"])
    cols = ["p_" + r.lower() for r in rounds] + ["p_win"]
    out = []
    for team in block["teams"]:
        seq = [team.get(c) for c in cols]
        for c, v in zip(cols, seq):
            if v is not None and not (-1e-9 <= v <= 1 + 1e-9):
                out.append((team["team"], f"{c} = {v}"))
        live = [v for v in seq if v is not None]
        started = False
        for prev, nxt in zip(live, live[1:]):
            started = started or prev > 0
            if started and nxt > prev + 1e-9:
                out.append((team["team"], f"reach rises {prev} -> {nxt}"))
                break
    for r, c in zip(rounds + ["win"], cols):
        want = SLOTS.get(r, 1 if r == "win" else None)
        if want is not None:
            got = sum(t.get(c) or 0 for t in block["teams"])
            if abs(got - want) > TOL:
                out.append(("*", f"{c} sums to {got:.3f}, a {r} seats {want}"))
    return out


def verify_reported_cups(snapshots, days, issues):
    """Both history views must report every raw invalid cup cell on the selected dates."""
    expected = []
    competitions = set()
    for day in days:
        source = json.loads((snapshots / day / 'projection.json').read_bytes())
        for cup in source.get('cups', []):
            competition = cup['competition']
            competitions.add(competition)
            for team in cup['teams']:
                for key, value in team.items():
                    if key.startswith('p_') and value is not None and not 0 <= value <= 1:
                        expected.append((day, competition, team['team'], key, value))
    actual = [(i['date'], i['competition'], i['team'], i['field'], i['value'])
              for i in issues if i['competition'] in competitions]
    assert sorted(actual) == sorted(expected), 'Cup warnings differ from stored probabilities'
    return len(actual)


def stored(root: Path):
    """[(date, competition, failures)] over every stored snapshot, and how many were read."""
    out, n = [], 0
    for d in sorted((root / "data/snapshots").iterdir()):
        f = d / "projection.json"
        if not f.is_file():
            continue
        n += 1
        for block in json.loads(f.read_text()).get("cups") or []:
            bad = check_block(block)
            if bad:
                out.append((d.name, block["competition"], bad))
    return out, n


class _World:
    """Every home side wins 1-0; the structure, not the result, is what is under test."""
    def __init__(self, seed):
        self.rng = np.random.default_rng(seed)
        self.rho = 0

    def play(self, *a, **k):
        return 1, 0, 1.3, 1.0

    def rates(self, *a, **k):
        return 0, 0, 1.3, 1.0

    def replay(self, row):
        pass

    def add_extra_time(self, *a):
        pass


def rebuilt(master: pd.DataFrame, asof: str, seeds: int = 3) -> list:
    """[(competition, failure)] for the structure today's code builds at this cutoff."""
    fixtures = as_of_fixtures(master[master.season == master.season.max()].copy(), asof)
    out = []
    for (comp, season), hand in cup_handovers(fixtures, master, np.random.default_rng(1)).items():
        rows = {(r.home, r.away): r for r in fixtures[fixtures.competition == comp].itertuples()}
        seen = set()
        for seed in range(seeds):
            cup = _Cup(comp, season, alive=list(hand.field))
            world = _World(seed)
            for rnd in hand.rounds:
                _run_cup_round(world, cup, rnd, 1, hand.rules, set(), rows, True)
                if rnd.two_leg:
                    _run_cup_round(world, cup, rnd, 2, hand.rules, set(), rows, True)
                got = cup.reached[rnd.label]
                twice = sorted(t for t, n in Counter(got).items() if n > 1)
                if twice and (rnd.label, "dup") not in seen:
                    seen.add((rnd.label, "dup"))
                    out.append((comp, f"{rnd.label}: {len(twice)} club(s) seated twice, e.g. {twice[0]}"))
                want = SLOTS.get(rnd.label)
                if want is not None and len(got) != want and (rnd.label, "size") not in seen:
                    seen.add((rnd.label, "size"))
                    out.append((comp, f"{rnd.label}: {len(got)} seats, a {rnd.label} has {want}"))
    return out


def snapshot_dates(root: Path) -> list:
    out = []
    for d in sorted((root / "data/snapshots").iterdir()):
        f = d / "projection.json"
        if f.is_file():
            out.append((d.name, json.loads(f.read_text()).get("as_of") or d.name))
    return out


def ranges(days: list) -> str:
    """'2026-12-17..2026-12-31 (15)' from sorted ISO dates, calendar-contiguous runs merged."""
    runs, cur = [], []
    for d in days:
        if cur and (pd.Timestamp(d) - pd.Timestamp(cur[-1])).days > 1:
            runs.append(cur)
            cur = []
        cur.append(d)
    if cur:
        runs.append(cur)
    return "; ".join(f"{r[0]}..{r[-1]} ({len(r)})" if len(r) > 1 else r[0] for r in runs)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--root", type=Path, default=ROOT)
    ap.add_argument("--rebuilt", default="0",
                    help="'all', a number (the latest N dates), or d1,d2 (cutoffs); default 0 = skip. "
                         "Cutoffs before the last fortnight are rewound from today's fixture table: "
                         "read their flags as leads, not as defects")
    ap.add_argument("--inject-fault", action="store_true")
    args = ap.parse_args()
    root = args.root
    bad = 0

    fails, n = stored(root)
    by = {}
    for day, comp, items in fails:
        by.setdefault(comp, []).append((day, items))
    print(f"STORED: {n} snapshots, cups identities (reach in [0,1], never rising, round sums)")
    for comp, rows in sorted(by.items()):
        unexpected = [r for r in rows if not known(comp, r[0])]
        worst = max(rows, key=lambda r: len(r[1]))
        tag = "KNOWN" if not unexpected else "FAIL"
        bad += bool(unexpected)
        print(f"  {tag}  {comp}: {ranges([r[0] for r in rows])}; e.g. {rows[-1][0]} "
              f"{worst[1][0][0]}: {worst[1][0][1]}")
    if not by:
        print("  all cup tables satisfy the identities")

    master = None
    if args.rebuilt != "0" or args.inject_fault:
        master = pd.read_pickle(root / "data/master_fixtures.pkl")
    if args.rebuilt != "0":
        dates = snapshot_dates(root)
        if args.rebuilt == "all":
            pick = dates
        elif args.rebuilt.isdigit():
            pick = dates[-int(args.rebuilt):]
        else:
            want = set(args.rebuilt.split(","))
            pick = [x for x in dates if x[0] in want or x[1] in want]
        flagged = {}
        for day, asof in pick:
            for comp, msg in rebuilt(master, asof):
                flagged.setdefault(comp, []).append((day, msg))
        print(f"REBUILT: today's code, {len(pick)} cutoffs, 3 deterministic worlds each")
        for comp, rows in sorted(flagged.items()):
            unexpected = [r for r in rows if not known(comp, r[0], KNOWN_REBUILT)]
            bad += bool(unexpected)
            print(f"  {'FAIL' if unexpected else 'KNOWN'}  {comp}: {ranges([r[0] for r in rows])}; "
                  f"e.g. {rows[-1][0]} {rows[-1][1]}")
        if not flagged:
            print("  every cup is built with each club seated once per round")

    if args.inject_fault:
        # (1) the root cause back in: the League Cup's semi-final legs read as two rounds again
        latest = snapshot_dates(root)[-1]
        old = cup_bracket.CUP_RULES["English League Cup"]
        cup_bracket.CUP_RULES["English League Cup"] = dataclasses.replace(
            old, two_leg_labels=frozenset())
        try:
            tripped = [m for c, m in rebuilt(master, "2026-12-30") if c == "English League Cup"]
        finally:
            cup_bracket.CUP_RULES["English League Cup"] = old
        # (2) one stored reach pushed above 1
        block = copy.deepcopy(json.loads(
            (root / "data/snapshots" / latest[0] / "projection.json").read_text())["cups"][0])
        block["teams"][0]["p_win"] = 1.5
        stored_trip = check_block(block)
        print(f"INJECT: League Cup legs read as two rounds -> {'caught: ' + tripped[0] if tripped else 'NOT CAUGHT'}")
        print(f"INJECT: one stored reach = 1.5 -> {'caught: ' + stored_trip[0][1] if stored_trip else 'NOT CAUGHT'}")
        bad += not (tripped and stored_trip)
    print("cup reach identity audit:", "FAILED" if bad else "OK")
    return int(bool(bad))


if __name__ == "__main__":
    raise SystemExit(main())
