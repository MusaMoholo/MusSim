"""Player positions as FotMob lists them, kept as a dated ledger so any snapshot date sees only the matches
played by then. Derived from the retained raw match responses; no fetching, model or snapshot writes.

FotMob's `usualPlayingPositionId` on every squad listing (starters and bench) is 0 goalkeeper, 1 defender,
2 midfielder, 3 forward (-1 unknown). The ledger keeps one entry per listing, dated by the fixture's kickoff
day in the master CSV, so the page can take "the usual position on date D" from the last RECENT listings up to
D without any later match. Unknown codes and the placeholder id 0 are never recorded.

Starters also carry FotMob's formation slot (`positionId`: tens digit = line, units digit = lateral slot; 11 is the
keeper). `role_of` turns it into a role (GK, CB, FB, DM, CM, AM, W, ST). The role is inferred from the slot, not
published by FotMob; it is dated like the position, and a player who never started has none.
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
ROLES = ("GK", "CB", "FB", "DM", "CM", "AM", "W", "ST")
ROLE_RECENT = 10               # starts that decide the usual role (modal; ties go to the latest)
SCHEMA = 1                     # the record's contract: `roles` is an additive field older readers ignore
STATE_SCHEMA = 2               # the per-match extraction cache (2: starters carry a role)


def role_of(slot: Any, usual: int) -> int:
    """Role index (into ROLES) for a starter's formation slot, or -1 when the slot says nothing.
    Wide slots are the outermost lateral ones (units 1, 2, 8, 9; for the advanced lines also 3 and 7). A wide
    midfield-line slot is a wing-back when FotMob lists the player as a defender, otherwise a winger."""
    if not isinstance(slot, int) or isinstance(slot, bool) or slot < 11:
        return -1
    if slot == 11:
        return 0
    tens, units = divmod(slot, 10)
    outer = units in (1, 2, 8, 9)
    if tens == 3:
        return 2 if outer else 1
    if tens == 5:
        return 2 if outer else 3
    if tens in (6, 7):
        if outer:
            return 2 if usual == 1 else 6
        return 3 if tens == 6 else 4
    if tens == 8:
        return 6 if outer or units in (3, 7) else 5
    if tens == 9:
        return 6 if units in (3, 7) else 5
    if tens == 10:
        return 6 if units in (1, 2, 3, 7, 8, 9) else 7
    if tens == 11:
        return 7
    return -1


def listings(detail: dict) -> list[tuple[str, int, int]]:
    """(player id, position code, role index or -1) for every squad listing of one raw match response; only a
    starter can have a role."""
    lineup = (detail.get("content") or {}).get("lineup") or {}
    found = []
    for side in ("homeTeam", "awayTeam"):
        team = lineup.get(side) or {}
        for group in ("starters", "subs"):
            for player in team.get(group) or []:
                pid, code = player.get("id"), player.get("usualPlayingPositionId")
                if (isinstance(pid, int) and not isinstance(pid, bool) and pid > 0
                        and isinstance(code, int) and not isinstance(code, bool) and 0 <= code < len(CODES)):
                    found.append((str(pid), code, role_of(player.get("positionId"), code) if group == "starters" else -1))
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
            if state.get("schema") != STATE_SCHEMA:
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
        staging.write_bytes(gzip.compress(json.dumps({"schema": STATE_SCHEMA, "matches": fresh}, separators=(",", ":")).encode(), compresslevel=6, mtime=0))
        os.replace(staging, target)
    return assemble({mid: (days[mid], entry[1]) for mid, entry in fresh.items()})


def assemble(matches: dict[str, tuple[str, Iterable[tuple[str, int, int]]]]) -> dict[str, Any]:
    """{match id: (kickoff day, [(player, code, role)])} -> the compact record the page reads."""
    dates = sorted({day for day, _ in matches.values()})
    index = {day: i for i, day in enumerate(dates)}
    players: dict[str, list[tuple[int, str, int, int]]] = {}
    for mid, (day, found) in matches.items():
        for pid, code, role in found:
            players.setdefault(pid, []).append((index[day], mid, code, role))
    packed, roles = {}, {}
    for pid in sorted(players, key=int):
        flat: list[int] = []
        starts: list[int] = []
        for position, _, code, role in sorted(players[pid]):
            flat += [position, code]
            if role >= 0:
                starts += [position, role]
        packed[pid] = flat
        if starts:
            roles[pid] = starts
    return {"schema": SCHEMA, "codes": list(CODES), "recent": RECENT, "dates": dates, "players": packed,
            "role_codes": list(ROLES), "role_recent": ROLE_RECENT, "roles": roles,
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


def usual_role(flat: list[int], dates: list[str], cutoff: str, recent: int = ROLE_RECENT) -> tuple[str, int] | None:
    """(role, starts counted) as of a calendar day: the most common of the last `recent` starts on or before it,
    ties to the most recent of the tied roles. None without a start by then. Reference for the page's reader."""
    window = [flat[i + 1] for i in range(0, len(flat), 2) if dates[flat[i]] <= cutoff][-recent:]
    if not window:
        return None
    counts = {role: window.count(role) for role in set(window)}
    best = max(counts.values())
    latest = next(role for role in reversed(window) if counts[role] == best)
    return ROLES[latest], len(window)


def renderer_fixture(record: dict[str, Any], as_of: str, other_cutoffs: tuple[str, ...] = ("2026-08-01", "2026-10-15"), every: int = 7) -> dict[str, Any]:
    """The ledger plus Python's answer for the page's reader to be held to: every player on `as_of`, a sample on others."""
    ordered = sorted(record["players"].items(), key=lambda item: int(item[0]))
    expected = {as_of: {pid: list(found) for pid, flat in ordered if (found := usual_position(flat, record["dates"], as_of))}}
    for cutoff in other_cutoffs:
        expected[cutoff] = {pid: list(found) for pid, flat in ordered[::every] if (found := usual_position(flat, record["dates"], cutoff))}
    roles = record.get("roles", {})
    expected_roles = {as_of: {pid: list(found) for pid, flat in roles.items() if (found := usual_role(flat, record["dates"], as_of))}}
    for cutoff in other_cutoffs:
        expected_roles[cutoff] = {pid: list(found) for pid, flat in list(roles.items())[::every] if (found := usual_role(flat, record["dates"], cutoff))}
    return {"ledger": record, "expected": expected, "expected_roles": expected_roles}
