"""Player positions as FotMob lists them, kept as a dated ledger so any snapshot date sees only the matches
played by then. Derived from the retained raw match responses; no fetching, model or snapshot writes.

FotMob's `usualPlayingPositionId` on every squad listing (starters and bench) is 0 goalkeeper, 1 defender,
2 midfielder, 3 forward (-1 unknown). The ledger keeps one entry per listing, dated by the fixture's kickoff
day in the master CSV, so the page can take "the usual position on date D" from the last RECENT listings up to
D without any later match. Unknown codes and the placeholder id 0 are never recorded.
"""
from __future__ import annotations

import csv
import gzip
import json
import os
from pathlib import Path
from typing import Any, Iterable

CODES = ("GK", "DF", "MF", "FW")
RECENT = 15                    # squad listings that decide the usual position (modal; ties go to the latest)
SCHEMA = 1


def listings(detail: dict) -> list[tuple[str, int]]:
    """(player id, position code) for every squad listing of one raw match response."""
    lineup = (detail.get("content") or {}).get("lineup") or {}
    found = []
    for side in ("homeTeam", "awayTeam"):
        team = lineup.get(side) or {}
        for group in ("starters", "subs"):
            for player in team.get(group) or []:
                pid, code = player.get("id"), player.get("usualPlayingPositionId")
                if (isinstance(pid, int) and not isinstance(pid, bool) and pid > 0
                        and isinstance(code, int) and not isinstance(code, bool) and 0 <= code < len(CODES)):
                    found.append((str(pid), code))
    return found


def played_days(master_csv: str | Path) -> dict[str, str]:
    """match id -> kickoff day, for finished fixtures only (the same rows the player totals use)."""
    days = {}
    with Path(master_csv).open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            if str(row.get("played")).lower() not in {"true", "1"} or str(row.get("tbd")).lower() in {"true", "1"}:
                continue
            try:
                mid = str(int(float(row["match_id"])))
            except (TypeError, ValueError, KeyError):
                continue
            if row.get("kickoff"):
                days[mid] = row["kickoff"][:10]
    return days


def _signature(path: Path) -> list[int]:
    stat = path.stat()
    return [stat.st_size, stat.st_mtime_ns]


def ledger(master_csv: str | Path, cache_dir: str | Path, state_file: str | Path | None = None) -> dict[str, Any]:
    """The whole ledger. `state_file` keeps each raw file's extraction between runs (keyed by size and mtime),
    so a later run reads only matches that are new or replaced."""
    days, cache_dir = played_days(master_csv), Path(cache_dir)
    state: dict[str, Any] = {}
    if state_file and Path(state_file).is_file():
        try:
            state = json.loads(gzip.decompress(Path(state_file).read_bytes()))
            if state.get("schema") != SCHEMA:
                state = {}
        except (OSError, ValueError, EOFError):
            state = {}
    known: dict[str, Any] = state.get("matches", {})
    fresh: dict[str, Any] = {}
    for mid in sorted(days):
        path = cache_dir / f"{mid}.json.gz"
        if not path.is_file():
            continue
        signature = _signature(path)
        held = known.get(mid)
        if held and held[0] == signature:
            fresh[mid] = held
            continue
        try:
            found = listings(json.loads(gzip.decompress(path.read_bytes())))
        except (OSError, ValueError, EOFError):
            continue
        fresh[mid] = [signature, found]
    if state_file and fresh != known:
        target = Path(state_file)
        target.parent.mkdir(parents=True, exist_ok=True)
        staging = target.with_name(target.name + f".{os.getpid()}.partial")
        staging.write_bytes(gzip.compress(json.dumps({"schema": SCHEMA, "matches": fresh}, separators=(",", ":")).encode(), compresslevel=6, mtime=0))
        os.replace(staging, target)
    return assemble({mid: (days[mid], entry[1]) for mid, entry in fresh.items()})


def assemble(matches: dict[str, tuple[str, Iterable[tuple[str, int]]]]) -> dict[str, Any]:
    """{match id: (kickoff day, [(player, code)])} -> the compact record the page reads."""
    dates = sorted({day for day, _ in matches.values()})
    index = {day: i for i, day in enumerate(dates)}
    players: dict[str, list[tuple[int, str, int]]] = {}
    for mid, (day, found) in matches.items():
        for pid, code in found:
            players.setdefault(pid, []).append((index[day], mid, code))
    packed = {}
    for pid in sorted(players, key=int):
        flat: list[int] = []
        for position, _, code in sorted(players[pid]):
            flat += [position, code]
        packed[pid] = flat
    return {"schema": SCHEMA, "codes": list(CODES), "recent": RECENT, "dates": dates, "players": packed,
            "matches": len(matches), "listings": sum(len(p) for p in players.values())}


def usual_position(flat: list[int], dates: list[str], cutoff: str, recent: int = RECENT) -> tuple[str, int] | None:
    """(code, listings counted) as of a calendar day: the most common of the last `recent` listings on or before it,
    ties to the most recent of the tied codes. None without any listing by then. Reference for the page's reader."""
    seen = [(dates[flat[i]], flat[i + 1]) for i in range(0, len(flat), 2) if dates[flat[i]] <= cutoff]
    window = [code for _, code in seen][-recent:]
    if not window:
        return None
    counts = {code: window.count(code) for code in set(window)}
    best = max(counts.values())
    latest = next(code for code in reversed(window) if counts[code] == best)
    return CODES[latest], len(window)


def renderer_fixture(record: dict[str, Any], as_of: str, other_cutoffs: tuple[str, ...] = ("2026-08-01", "2026-10-15"), every: int = 7) -> dict[str, Any]:
    """The ledger plus Python's answer for the page's reader to be held to: every player on `as_of`, a sample on others."""
    ordered = sorted(record["players"].items(), key=lambda item: int(item[0]))
    expected = {as_of: {pid: list(found) for pid, flat in ordered if (found := usual_position(flat, record["dates"], as_of))}}
    for cutoff in other_cutoffs:
        expected[cutoff] = {pid: list(found) for pid, flat in ordered[::every] if (found := usual_position(flat, record["dates"], cutoff))}
    return {"ledger": record, "expected": expected}
