#!/usr/bin/env python3
"""Export model-free MusSim browsing data and/or its data-free static PWA shell.

No collection, simulation, snapshot replacement or production writes. The data export is
one file, `MusSim.mussim.gz`, always complete: the phone imports it as it is, and it is also
the record of what has been exported. Each run reads it (headers and record indexes only) to see
which dates it holds, recomputes only new, changed and the newest few dates, copies every other
record across from it, and publishes the result in its place. Nothing is written when nothing
changed. The file being replaced is kept once outside the folder (`mussim_export_previous`
under the archive root). `--updates` instead keeps a rarely rewritten base and writes a small
cumulative `MusSim-update.mussim.gz` beside it. See scripts/mussim_bundle.py for the format.
Files are staged, verified record by record, and published atomically; a source change during
the export aborts it with the previous files untouched.
"""
from __future__ import annotations

import argparse
import base64
import csv
import gzip
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import sys
import tempfile
import time
import zlib
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from scripts.dashboard_store import Snapshots
from scripts import player_positions
from scripts.match_centre import MatchCentre, key as fixture_key, profile_table
from scripts.time_machine import TimeMachine
from scripts.performance_studio import PerformanceStudio
from scripts.forecast_lab import ForecastLab
from scripts.explore_visuals import ExploreVisuals
from scripts.mussim_bundle import (  # noqa: F401  (re-exported: other tools import these names)
    FORMAT, SCHEMA, STATE_DIR, VERSION, BundleWriter, apply_update, cached_index, checked_body,
    date_of_key, index_bundle, iter_record_lines, packed, portable_record, publish_file,
    remember_index, update_path_for,
)

WEB = ROOT / 'scripts/webapp'
publish_export = publish_file

# Dates recomputed on every export, however old their files: late results and late xG revise
# the evidence of the last few days. Anything older is reused from the files already exported.
EXPORT_WINDOW = 5
# When more dates than this differ from the base, the update would rival a full file: write a
# fresh base instead (by copying existing records, not recomputing them).
REBASE_AFTER = 21
# Where the one previous copy of a replaced export is kept, under the archive root.
PREVIOUS_FOLDER = 'mussim_export_previous'
# Retained facts are content-addressed and reached only through each date's fact index.
FACTS, FACT_INDEX = '/material/facts/', '/material/fact-index/'


def repack_bundle(source, output, archive_root=None):
    """Upgrade an existing verified export without reading production data."""
    output = Path(output).expanduser().resolve()
    if not output.name.endswith('.mussim.gz') or output.is_relative_to(ROOT / 'data'):
        raise ValueError('Choose a .mussim.gz destination outside production data.')
    output.parent.mkdir(parents=True, exist_ok=True)
    if output.exists():
        from scripts.ops_storage import archive_paths
        archive_paths([output], archive_root)
    descriptor, staging = tempfile.mkstemp(prefix='.mussim-', suffix='.partial', dir=output.parent)
    os.close(descriptor)
    try:
        count, ended = 0, False
        with gzip.open(source, 'rt', encoding='utf-8') as old, gzip.open(staging, 'wt', encoding='utf-8', compresslevel=6) as new:
            header = json.loads(next(old))
            assert header['format'] == 'mussim' and header['version'] in (1, 2)
            new.write(packed({**header, 'version': 2}) + '\n')
            for line in old:
                assert not ended
                record = json.loads(line)
                if record.get('end'):
                    assert record['records'] == count
                    ended = True
                else:
                    body = checked_body(record).decode()
                    record = portable_record({**{k: v for k, v in record.items() if k not in ('body_gzip', 'packed_sha256')}, 'body': body})
                    count += 1
                new.write(packed(record) + '\n')
            assert ended
        # Verify every rewritten payload before replacing the previous export.
        with gzip.open(staging, 'rt', encoding='utf-8') as check:
            assert json.loads(next(check))['version'] == 2
            actual = 0
            for line in check:
                record = json.loads(line)
                if record.get('end'):
                    assert record['records'] == actual == count
                else:
                    checked_body(record)
                    actual += 1
        publish_export(staging, output)
        print(f'Repacked: {output} · {count:,} unchanged records · {output.stat().st_size / 1e6:.1f} MB', flush=True)
    finally:
        Path(staging).unlink(missing_ok=True)


def context_projection(p):
    """Only the fields read by Match Centre's retained pre/post-match context adapter.

    Full projections remain separate /api/snapshot records for every browsing date.
    """
    out = {k: p.get(k) for k in ('params', 'as_of', 'model', 'version', 'source')}
    for category in ('leagues', 'uefa', 'cups'):
        out[category] = [{'competition': b['competition'], 'teams': [
            {k: v for k, v in t.items() if k == 'team' or k.startswith('p_')}
            for t in b['teams']]} for b in p.get(category, [])]
    ratings = p.get('ratings') or {}
    out['ratings'] = {'rel': ratings.get('rel'), 'teams': [
        {k: t.get(k) for k in ('team', 'elo', 'att', 'def')} for t in ratings.get('teams', [])]}
    out['profile'] = profile_table(p)       # predicted-game percentile pairs; the PWA cannot read `real` from the slim rows
    return out


def context_rounds(gw):
    if gw is None:
        return None
    return {category: {comp: {k: block.get(k) for k in ('fixtures', 'stakes_of')}
                       for comp, block in gw.get(category, {}).items()}
            for category in ('leagues', 'phases')}


def portable_revision(value):
    """An export's evidence revision must not depend on its temporary read-copy path."""
    if isinstance(value, dict) and 'input_revision' in value and 'input_files' in value:
        return {**value, 'input_revision': hashlib.sha256(
            json.dumps(value['input_files'], sort_keys=True, separators=(',', ':')).encode()).hexdigest()}
    return value


def build_shell(destination, archive_root=None, base_path='/'):
    """Create a clean deploy directory; never copy football data or repository secrets."""
    destination = Path(destination)
    base_path = '/' + base_path.strip('/') + '/' if base_path.strip('/') else '/'
    if not re.fullmatch(r'/(?:[A-Za-z0-9_-]+/)*', base_path):
        raise ValueError('Base path must contain only simple URL directory names.')
    if destination.exists() and any(destination.iterdir()):
        from scripts.ops_storage import archive_paths
        archive, saved = archive_paths([destination], archive_root)
        # Directory archives receive the same complete-byte verification as file archives.
        for path in destination.rglob('*'):
            if path.is_file():
                assert path.read_bytes() == (saved[destination] / path.relative_to(destination)).read_bytes()
        print(f'Previous shell archived: {archive}', flush=True)
        shutil.rmtree(destination)
    (destination / 'assets').mkdir(parents=True, exist_ok=True)
    html = (WEB / 'index.html').read_text()
    assert html.count('\nboot();\n') == 1
    html = html.replace('\nboot();\n', '\n// Static boot is owned by pwa.mjs.\n')
    html = html.replace('</head>', f'<link rel="manifest" href="{base_path}manifest.webmanifest"><link rel="apple-touch-icon" href="{base_path}apple-touch-icon.png"><link rel="icon" href="{base_path}icon.svg"></head>')
    html = html.replace('</body>', '<script type="module">import {start} from "/assets/pwa.mjs"; await start(boot);</script>\n</body>')
    html = html.replace('/assets/', base_path + 'assets/').replace('/badges/', base_path + 'badges/')
    (destination / 'index.html').write_text(html)
    for path in WEB.glob('*.mjs'):
        if path.name != 'render_check.mjs':
            shutil.copy2(path, destination / 'assets' / path.name)
    for name in ('sw.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'):
        shutil.copy2(WEB / name, destination / name)
    manifest = json.loads((destination / 'manifest.webmanifest').read_text())
    for key in ('id', 'start_url', 'scope'):
        manifest[key] = base_path
    for icon in manifest['icons']:
        icon['src'] = base_path + icon['src'].lstrip('/')
    (destination / 'manifest.webmanifest').write_text(json.dumps(manifest, indent=2) + '\n')
    (destination / '.nojekyll').touch()
    # A content-derived shell version invalidates caches on every real app change.
    version = hashlib.sha256(b''.join(p.read_bytes() for p in sorted(destination.rglob('*')) if p.is_file())).hexdigest()[:20]
    sw = destination / 'sw.js'
    sw.write_text(sw.read_text().replace('__SHELL_VERSION__', version))
    (destination / '_headers').write_text(f'{base_path}sw.js\n  Cache-Control: no-cache\n{base_path}manifest.webmanifest\n  Cache-Control: no-cache\n/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n')
    print(f'Static shell: {destination} · version {version}', flush=True)


class FrozenSnapshots(Snapshots):
    """Bounded to one export; immutable reads avoid repeatedly decoding every projection."""
    def __init__(self, root, master):
        super().__init__(root, master)
        self.memo = {}
        self._listed = None

    def list(self):
        # services ask for the catalogue constantly (~100k reads in a full export)
        if self._listed is None:
            self._listed = super().list()
        return self._listed

    def cached(self, name, day, read):
        day = day or self.list()[-1]['date']
        k = name, day
        if k not in self.memo:
            self.memo[k] = read(day)
        return self.memo[k]

    def load(self, day=None):
        return self.cached('projection', day, super().load)

    def matches(self, day=None):
        return self.cached('matches', day, super().matches)

    def gw(self, day=None):
        return self.cached('gw', day, super().gw)


# --------------------------------------------------------------------------- records
def make_record(key, value, status=200, content_type='application/json', binary=False):
    body = base64.b64encode(value).decode() if binary else packed(value)
    return {'key': key, 'body': body, 'status': status, 'type': content_type, 'binary': binary,
            'sha256': hashlib.sha256(body.encode()).hexdigest()}


def optional_record(key, value):
    return make_record(key, value if value is not None else {'error': 'This detail was not retained for this snapshot.'},
                       200 if value is not None else 404)


# Bump when what an export derives from the same stored files changes (a new field in a record): every
# date is then recomputed once by the next export, so older games gain it without a manual flag.
CONTENT_REVISION = 'positions-profile-stats-lineups-2026-12-09'


def signature(record):
    return record['sha256'], record['status'], record['type']


def file_records(snaps, day):
    """The records read straight from a date's stored files (no service computation)."""
    return [optional_record(f'/api/{endpoint}?date={day}', value) for endpoint, value in
            [('snapshot', snaps.load(day)), ('matches', snaps.matches(day)), ('gw', snaps.gw(day)),
             ('paths', snaps.paths(day)), ('players', snaps.players(day)), ('pipeline', snaps.pipeline(day))]]


def date_revision(folder):
    """Content revision of everything stored for one snapshot date."""
    digest = hashlib.sha256()
    for path in sorted(Path(folder).iterdir()):
        if path.is_file() and not path.name.startswith('.') and not path.name.endswith('.partial'):
            digest.update(path.name.encode())
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def chain_revisions(listed, own):
    """The revision that decides whether a date's exported records may be reused.

    It covers the date's own files and those of every earlier date of its season, because
    Performance and Forecast Lab read every earlier forecast: replacing or inserting an old date
    changes what the later dates say. A date of another season, or a later one, does not.
    """
    running, out = {}, {}
    for row in sorted(listed, key=lambda r: r['date']):
        digest = running.setdefault(row.get('season'), hashlib.sha256(CONTENT_REVISION.encode()))
        digest.update(row['date'].encode())
        digest.update(own[row['date']].encode())
        out[row['date']] = digest.copy().hexdigest()
    return out


def generate_records(snaps, source, listed, selected, material_dates, api_dates, held_keys=(), state_dir=None):
    """Yield every record for the global families and for the given dates.

    `material_dates` get the compact cross-date material; `api_dates` get the full per-date
    endpoints. A content-addressed retained-facts record is skipped when `held_keys` has it.
    """
    centre = MatchCentre(snaps, source / 'data/fotmob/matches')
    tm, performance, lab, explore = TimeMachine(snaps), PerformanceStudio(snaps), ForecastLab(snaps), ExploreVisuals(snaps)
    seen = set()

    def emit(key, value, **kw):
        record = make_record(key, value, **kw)
        if key in seen:
            raise ValueError('Duplicate export key: ' + key)
        seen.add(key)
        return record

    def optional(key, value):
        record = optional_record(key, value)
        if key in seen:
            raise ValueError('Duplicate export key: ' + key)
        seen.add(key)
        return record

    yield emit('/api/meta', {'defaults': {}, 'snapshots': selected, 'pipeline': snaps.pipeline(), 'model_loaded': False, 'static': True})
    yield emit('/material/index', listed)
    # One global record: every squad listing's position, dated, so any browsing date reads only matches played by then.
    yield emit('/api/positions', player_positions.ledger(
        snaps.master_csv, source / 'data/fotmob/matches', (Path(state_dir) if state_dir is not None else STATE_DIR) / 'positions.json.gz'))
    badges = source / 'data/badges'
    yield emit('/api/badges', json.loads((badges / 'index.json').read_text()) if (badges / 'index.json').exists() else {})
    for file in sorted(badges.glob('*.png')):
        if file.stem.isdigit():
            yield emit('/badges/' + file.name, file.read_bytes(), content_type='image/png', binary=True)
    seasons = sorted({r['season'] if 'season' in r else snaps.load(r['date'])['params']['season'] for r in listed})
    for season in seasons:
        yield emit(f'/api/history?season={season}', snaps.history(season))
        yield optional(f'/api/track?season={season}', snaps.track(season))
    # Historical projections/round ledgers stay available for arbitrary date pairs and
    # retained pre-match contexts, whichever dates a bundle browses.
    for day in material_dates:
        projection = snaps.load(day)
        yield emit('/material/projection/' + day, context_projection(projection))
        yield optional('/material/matches/' + day, snaps.matches(day))
        yield optional('/material/gw/' + day, context_rounds(snaps.gw(day)))
        yield emit('/material/compact/' + day, tm._archive(day, projection['source']['projection_sha256'])[0][day])
    with snaps.master_csv.open(encoding='utf-8-sig', newline='') as handle:
        master = list(csv.DictReader(handle))
    yield emit('/material/master', [{k: r.get(k) for k in ('season', 'played', 'tbd', 'competition', 'home', 'away', 'kickoff', 'home_goals', 'away_goals', 'home_xg', 'away_xg', 'outcome')} for r in master])
    emitted_facts = {k[len('/material/facts/'):] for k in held_keys if k.startswith('/material/facts/')}
    from urllib.parse import urlencode
    for i, day in enumerate(api_dates, 1):
        p = snaps.load(day)
        revision = p['source']['projection_sha256']
        print(f'Export {i}/{len(api_dates)} · {day}', flush=True)
        for record in file_records(snaps, day):
            if record['key'] in seen:
                raise ValueError('Duplicate export key: ' + record['key'])
            seen.add(record['key'])
            yield record
        agenda = centre.agenda(day)
        yield emit(f'/api/agenda?date={day}', agenda)
        for name, service in [('performance', lambda: performance.read(day, revision)),
                              ('performance-all', lambda: performance.read(day, revision, all_competitions=True)),
                              ('forecast-lab', lambda: lab.read(day, revision)),
                              ('explore-visuals', lambda: explore.read(day, revision))]:
            endpoint = 'performance' if name == 'performance-all' else name
            key = f'/api/{endpoint}?date={day}' + ('&scope=all' if name == 'performance-all' else '')
            try:
                yield emit(key, portable_revision(service()))
            except ValueError as error:
                yield emit(key, {'error': str(error)}, status=getattr(error, 'status', 409))
        facts = {}
        for f in agenda['fixtures']:
            if not f.get('result') or f['kickoff'][:10] > agenda['as_of']:
                continue
            value = centre.retained_facts(agenda, f)
            digest = hashlib.sha256(packed(value).encode()).hexdigest()
            if digest not in emitted_facts:
                yield emit('/material/facts/' + digest, value)
                emitted_facts.add(digest)
            facts[fixture_key(f)] = digest
        yield emit('/material/fact-index/' + day, facts)
        for team in sorted({f[s] for f in agenda['fixtures'] for s in ('home', 'away')}):
            # URLSearchParams-compatible canonical keys are also used by the browser.
            yield optional('/api/team-fixtures?' + urlencode({'date': day, 'team': team}), snaps.team_fixtures(team, day))


# --------------------------------------------------------------------------- export
def inventory(source):
    files = [source / 'data/master_fixtures.csv']
    for rel in ('data/snapshots', 'data/fotmob/matches', 'data/badges'):
        if (source / rel).exists():
            files.extend(p for p in (source / rel).rglob('*') if p.is_file())
    return {str(p.relative_to(source)): (p.stat().st_size, p.stat().st_mtime_ns) for p in files}


def now_iso():
    return datetime.now(timezone.utc).isoformat()


class Stopwatch:
    """Seconds spent in each phase of one export, shown on the closing line."""

    def __init__(self):
        self.last = time.monotonic()
        self.laps = []

    def lap(self, name):
        now = time.monotonic()
        self.laps.append((name, now - self.last))
        self.last = now

    def text(self):
        return ' · '.join(f'{name} {seconds:.0f}s' for name, seconds in self.laps if seconds >= 0.5)


def legacy_revisions(snaps, listed, base_header, held, revisions):
    """Dates of an older base (no per-date revisions recorded) whose stored-file records are
    unchanged since it was exported, and so are those of every earlier date of their season.
    Slow (re-reads each date's files), so done once: the next export keeps the result."""
    exported = set(base_header['snapshots'])
    listed = sorted(listed, key=lambda r: r['date'])
    plain = Snapshots(snaps.root, snaps.master_csv)      # not memoised: this reads every date once
    gone = sorted(exported - {r['date'] for r in listed})
    broken, unchanged = set(), {}
    for row in listed:
        day, season = row['date'], row.get('season')
        if gone and day > gone[0]:
            broken.add(season)                           # a date it was built with has since vanished
        if season in broken:
            continue
        if day in exported and all(held.get(r['key']) == signature(r) for r in file_records(plain, day)):
            unchanged[day] = revisions[day]
        else:
            broken.add(season)
    return unchanged


def unusable(error, what):
    if isinstance(error, PermissionError):
        raise error
    print(f'  ! {what} cannot be used as a starting point ({type(error).__name__}: {error}); recomputing every date', flush=True)


def load_previous(output, update_path, state_dir):
    """Header and record index of the base and of its update, as the files in the destination
    folder stand. Anything unreadable, foreign or written under another schema is ignored
    (and so replaced), never silently trusted."""
    placeholder = output.with_name('.' + output.name + '.icloud')
    if placeholder.exists():
        raise OSError(f'The existing export is not downloaded from iCloud yet: {output.name}. Open the folder in Finder and let it download, then retry.')
    base = update = None
    if output.exists():
        try:
            header, keys = cached_index(output, state_dir)
            if header.get('kind', 'full') != 'full' or header.get('schema', SCHEMA) != SCHEMA:
                raise ValueError('a different kind or schema of bundle')
            base = (header, keys)
        except (OSError, ValueError, EOFError, zlib.error, KeyError, TypeError) as error:
            unusable(error, output.name)
    if base and update_path.exists():
        try:
            header, keys = cached_index(update_path, state_dir)
            if header.get('kind') != 'update' or header.get('base') != base[0]['created'] or header.get('schema', SCHEMA) != SCHEMA:
                raise ValueError('it does not belong to the current base')
            update = (header, keys)
        except (OSError, ValueError, EOFError, zlib.error, KeyError, TypeError) as error:
            if isinstance(error, PermissionError):
                raise
            print(f'  note: {update_path.name} is replaced ({error})', flush=True)
    return base, update


def export_bundle(output, source, dates=None, archive_root=None, *, window=EXPORT_WINDOW, full=False,
                  recompute=False, rebase_after=REBASE_AFTER, state_dir=None, updates=False):
    """Write only what the file already in the destination does not hold.

    `MusSim.mussim.gz` is always complete and is the source of truth: the records of dates whose
    stored files are unchanged and older than `window` are copied from the previous copy, never
    recomputed, and nothing is written when nothing changed. A `MusSim-update.mussim.gz` left by
    the small-update mode is folded in and removed. A recomputed date is replaced as a whole, and
    facts that no date refers to are let go, whenever the file is rewritten. With `updates=True`
    the full file is instead rewritten rarely and a small cumulative update beside it carries the
    difference; until the next full file such an update keeps records a recomputed date no longer
    produces, and unreferenced facts. No production writes.
    """
    source = Path(source).resolve()
    output = Path(output).expanduser().resolve()
    if output.is_relative_to(source / 'data'):
        raise ValueError('Export destination must be outside production data.')
    if not output.name.endswith('.mussim.gz'):
        raise ValueError('Use a .mussim.gz export filename.')
    output.parent.mkdir(parents=True, exist_ok=True)
    state_dir = Path(state_dir) if state_dir is not None else STATE_DIR
    started = datetime.now()
    clock = Stopwatch()
    before = inventory(source)
    snaps = FrozenSnapshots(source / 'data/snapshots', source / 'data/master_fixtures.csv')
    listed = snaps.list()
    if not listed:
        raise ValueError('No snapshots to export.')
    listed_dates = [r['date'] for r in listed]
    if dates:
        if set(dates) - set(listed_dates):
            raise ValueError('Requested snapshot is unavailable.')
        return export_selected(output, source, snaps, listed, dates, before, archive_root, state_dir)
    revisions = chain_revisions(listed, {d: date_revision(snaps.root / d) for d in listed_dates})
    clock.lap('hash dates')
    update_path = update_path_for(output)
    base, update = (None, None) if recompute else load_previous(output, update_path, state_dir)
    clock.lap('read previous')

    base_header = base_keys = held = held_dates = base_dates = None
    if base:
        base_header, base_keys = base
        held = apply_update(base_keys, update[0], update[1]) if update else dict(base_keys)
        base_dates = base_header.get('dates')
        if base_dates is None and update:
            base_dates = update[0].get('base_dates')        # recorded by the export that verified it
        if base_dates is None:
            print('  note: the existing export predates per-date revisions; verifying its stored-file records once', flush=True)
            base_dates = legacy_revisions(snaps, listed, base_header, base_keys, revisions)
            clock.lap('verify old base')
        held_dates = update[0]['dates'] if update else base_dates
    newest = set(listed_dates[-window:]) if window else set()
    if base:
        todo = [d for d in listed_dates
                if d in newest or held_dates.get(d) != revisions[d] or f'/api/snapshot?date={d}' not in held]
        drift = [d for d in listed_dates if base_dates.get(d) != revisions[d]]
    else:
        todo, drift = list(listed_dates), list(listed_dates)
    rebase = base is None or full or len(drift) > rebase_after or not updates
    listed_set = set(listed_dates)
    # Removals are cumulative like the update itself: a device that imported an earlier update
    # may hold records that exist in no base, and must still drop them once their date is gone.
    candidates = {*(base_keys or ()), *(update[1] if update else ()), *(update[0].get('removed', ()) if update else ())}
    removed = sorted(k for k in candidates if date_gone(k, listed_set))

    if base:
        print(f'Export: {len(listed_dates) - len(todo)} of {len(listed_dates)} dates reused from {output.name}; '
              f'recomputing {len(todo)}: {", ".join(todo[:6])}{" …" if len(todo) > 6 else ""}', flush=True)
    else:
        print(f'Export: no usable previous export; computing all {len(todo)} dates (one-off, slow)', flush=True)

    created = now_iso()
    common = {'format': FORMAT, 'version': VERSION, 'schema': SCHEMA, 'latest': listed_dates[-1],
              'snapshots': listed_dates, 'dates': revisions}
    fresh = {}                      # key -> portable line, for records that differ from what is held
    stale = set()                   # held records of a recomputed date that it no longer produces
    writer = None
    try:
        if base is None:
            # No starting point: stream everything straight into the new base.
            writer = BundleWriter(output, {**common, 'kind': 'full', 'created': created})
            for record in generate_records(snaps, source, listed, listed, listed_dates, todo, (), state_dir):
                writer.write_record(record)
        else:
            generated = set()
            for record in generate_records(snaps, source, listed, listed, todo, todo, held, state_dir):
                generated.add(record['key'])
                if held.get(record['key']) != signature(record):
                    fresh[record['key']] = packed(portable_record(record))
            # A recomputed date is replaced as a whole: a record it used to have and no longer produces
            # (a team that left its agenda, a file that is gone) must not survive beside the new ones.
            recomputed = set(todo)
            stale = {k for k in held if date_of_key(k) in recomputed and k not in generated}
        if before != inventory(source):
            raise ValueError('Data changed during the export. Retry after nightly finishes; the previous export is unchanged.')
        clock.lap('recompute')

        # A file that is rewritten carries every record forward, so it must also let go of facts that
        # no date refers to any more (a fact whose digest changed, or whose only dates were pruned).
        dropped, orphans = {*removed, *stale}, set()
        if base and rebase:
            orphans = unreferenced_facts(kept_lines(output, update_path, update, fresh, dropped, listed_set))
            clock.lap('check facts')

        if (not updates and base and not full and not fresh and not dropped and not orphans and not update
                and base_header.get('dates') == revisions and base_header.get('snapshots') == listed_dates):
            print(f'Export done in {(datetime.now() - started).total_seconds():.0f}s ({clock.text()}) · '
                  f'{output.name} is already current ({len(listed_dates)} dates, latest {listed_dates[-1]}); nothing written', flush=True)
            return base_header

        if base is None:
            archive_replaced(output, archive_root)
            keys = writer.finish(total=writer.count)
            writer = None
            full_header = {**common, 'kind': 'full', 'created': created}
            remember_index(output, full_header, keys, state_dir)
            settle_update(update_path, updates, common, created, keys, state_dir, archive_root)
            clock.lap('write')
            summarise(output, update_path, started, f'new file, {len(keys)} records', clock)
            return full_header

        if rebase:
            writer = BundleWriter(output, {**common, 'kind': 'full', 'created': created})
            for key, line in kept_lines(output, update_path, update, fresh, dropped, listed_set):
                if key not in orphans:
                    writer.write_line(key, line)
            keep_previous(output, archive_root)
            keys = writer.finish(total=writer.count)
            writer = None
            full_header = {**common, 'kind': 'full', 'created': created}
            remember_index(output, full_header, keys, state_dir)
            settle_update(update_path, updates, common, created, keys, state_dir, archive_root)
            clock.lap('write')
            summarise(output, update_path, started,
                      f'rewritten: {len(fresh)} records recomputed, {len(keys) - len(fresh)} copied from the previous file'
                      + (f', {len(stale)} stale records dropped' if stale else '')
                      + (f', {len(orphans)} unreferenced facts dropped' if orphans else ''), clock)
            return full_header

        # The usual night: a cumulative update over the unchanged base.
        carried = {}
        if update:
            for key, line in iter_record_lines(update_path):
                if key not in fresh and not date_gone(key, listed_set):
                    carried[key] = line
        lines = {**carried, **fresh}
        # an old base has no per-date revisions of its own: keep the verified ones with the update
        old_base = {} if base_header.get('dates') is not None else {'base_dates': base_dates}
        header = write_update(update_path, {**common, **old_base, 'kind': 'update', 'base': base_header['created'], 'created': created},
                              removed, lines, base_keys, state_dir)
        clock.lap('write')
        summarise(output, update_path, started, f'{len(fresh)} changed records over the base of {base_header["latest"]}', clock)
        return header
    finally:
        if writer is not None:
            writer.abort()


def date_gone(key, listed_set):
    day = date_of_key(key)
    return bool(day) and day not in listed_set


def kept_lines(output, update_path, update, fresh, dropped, listed_set):
    """(key, line) for every record the next full file holds: those of the previous file, then
    of its update, that were not recomputed or dropped, then the recomputed ones."""
    update_keys = update[1] if update else {}
    for key, line in iter_record_lines(output):
        if key not in fresh and key not in update_keys and key not in dropped:
            yield key, line
    if update:
        for key, line in iter_record_lines(update_path):
            if key not in fresh and key not in dropped and not date_gone(key, listed_set):
                yield key, line
    yield from fresh.items()


def unreferenced_facts(lines):
    """Keys of the retained-fact records that no date's fact index points to."""
    present, referenced = set(), set()
    for key, line in lines:
        if key.startswith(FACTS):
            present.add(key)
        elif key.startswith(FACT_INDEX):
            referenced.update(FACTS + digest for digest in json.loads(checked_body(json.loads(line))).values())
    return present - referenced


def write_update(path, header, removed, lines, base_keys, state_dir):
    """Publish an update. `header` names its base and creation time; `lines` maps each record
    key to its portable line. An update written beside a just-written base carries no records,
    so a device that imports both ends up with the same data as one that imports the base."""
    header = {**header, 'removed': removed}
    writer = BundleWriter(path, header)
    try:
        for key, line in lines.items():
            writer.write_line(key, line)
        state = apply_update(base_keys, header, writer.keys)
        keys = writer.finish(total=len(state))
        writer = None
        remember_index(path, header, keys, state_dir)
    finally:
        if writer is not None:
            writer.abort()
    return header


def archive_replaced(path, archive_root):
    """Keep a file about to be replaced outside the destination (verified), in an archive of its
    own. For files that are not a usable previous export, which are rare and must never be lost."""
    if path.exists():
        from scripts.ops_storage import archive_paths
        archive_paths([path], archive_root)


def keep_previous(path, archive_root):
    """Keep the usable export about to be replaced, verified, outside the destination: a single
    copy that the next export replaces, so a nightly rewrite does not add a 425 MB archive a night."""
    from scripts.ops_storage import DEFAULT_ARCHIVE_ROOT
    folder = Path(archive_root if archive_root is not None else DEFAULT_ARCHIVE_ROOT).expanduser() / PREVIOUS_FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    staging = folder / (path.name + '.partial')
    try:
        shutil.copyfile(path, staging)
        with open(path, 'rb') as original, open(staging, 'rb') as copy:
            if hashlib.file_digest(original, 'sha256').digest() != hashlib.file_digest(copy, 'sha256').digest():
                raise OSError(f'backup verification failed: {path.name}')
        os.replace(staging, folder / path.name)
    finally:
        staging.unlink(missing_ok=True)


def settle_update(update_path, updates, common, created, keys, state_dir, archive_root):
    """Beside a file just written. With small updates, an empty update that names it, so devices
    that import both end up with the same data as devices that import the file alone. Otherwise
    nothing: an update left by that mode is archived (verified) and removed, because a stale
    update beside a complete file would only confuse."""
    if updates:
        write_update(update_path, {**common, 'kind': 'update', 'base': created, 'created': now_iso()}, [], {}, keys, state_dir)
    elif update_path.exists():
        from scripts.ops_storage import archive_paths
        archive, _ = archive_paths([update_path], archive_root)
        update_path.unlink()
        print(f'  note: {update_path.name} is folded into the file and removed (a verified copy is in {archive})', flush=True)


def summarise(output, update_path, started, what, clock):
    seconds = (datetime.now() - started).total_seconds()
    files = [p for p in (output, update_path) if p.exists()]
    print(f'Export done in {seconds:.0f}s ({clock.text()}) · {what} · '
          + ' · '.join(f'{p.name} {p.stat().st_size / 1e6:.1f} MB' for p in files), flush=True)


def export_selected(output, source, snaps, listed, dates, before, archive_root, state_dir=None):
    """A complete bundle that browses only the chosen dates (review use). Always computed afresh."""
    selected = [r for r in listed if r['date'] in dates]
    listed_dates = [r['date'] for r in listed]
    revisions = chain_revisions(listed, {d: date_revision(snaps.root / d) for d in listed_dates})
    header = {'format': FORMAT, 'version': VERSION, 'schema': SCHEMA, 'kind': 'full', 'created': now_iso(),
              'latest': selected[-1]['date'], 'snapshots': [r['date'] for r in selected],
              'dates': {r['date']: revisions[r['date']] for r in selected}}
    writer = BundleWriter(output, header)
    try:
        for record in generate_records(snaps, source, listed, selected, listed_dates, [r['date'] for r in selected], (), state_dir):
            writer.write_record(record)
        if before != inventory(source):
            raise ValueError('Data changed during the export. Retry after nightly finishes; the previous export is unchanged.')
        archive_replaced(output, archive_root)
        writer.finish(total=writer.count)
        writer = None
        print(f'Bundle: {output} · {output.stat().st_size / 1e6:.1f} MB', flush=True)
        return header
    finally:
        if writer is not None:
            writer.abort()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--shell', type=Path, help='Build data-free PWA into a new/empty directory')
    parser.add_argument('--base-path', default='/', help='Hosting directory, e.g. /MusSim/ for GitHub Pages')
    parser.add_argument('--output', type=Path, help='The export, a .mussim.gz file, always complete (with --updates, the base). iCloud Drive is supported')
    parser.add_argument('--repack', type=Path, help='Upgrade an existing export for phone import; requires --output, reads no production data')
    parser.add_argument('--source', type=Path, default=ROOT)
    parser.add_argument('--archive-root', type=Path, help='Override archive root (tests/review only)')
    parser.add_argument('--state-dir', type=Path, help='Override the index cache directory (tests/review only)')
    parser.add_argument('--date', action='append', help='Write a complete bundle that browses only these dates (review use; history stays available)')
    parser.add_argument('--window', type=int, default=EXPORT_WINDOW, help=f'Newest dates recomputed every export (default {EXPORT_WINDOW})')
    parser.add_argument('--full', action='store_true', help='Rewrite the file even if nothing changed, copying existing records (with --updates, a fresh base that devices import once)')
    parser.add_argument('--recompute', action='store_true', help='Ignore the existing export and recompute every date (slow); needed after repairing old data')
    parser.add_argument('--updates', action='store_true', help='Keep the file as a rarely rewritten base and write a small cumulative -update file beside it (the phone then imports whichever is newer)')
    parser.add_argument('--rebase-after', type=int, default=REBASE_AFTER, help=f'With --updates: write a fresh base when more than this many dates differ from it (default {REBASE_AFTER})')
    args = parser.parse_args()
    if args.repack and (not args.output or args.date):
        parser.error('--repack requires --output and cannot use --date')
    if not args.shell and not args.output:
        parser.error('Provide --shell and/or --output')
    if args.date and (args.full or args.recompute or args.updates):
        parser.error('--date writes a complete selected bundle; --full/--recompute/--updates do not apply')
    if args.shell:
        build_shell(args.shell, args.archive_root, args.base_path)
    if args.output:
        if args.repack:
            repack_bundle(args.repack, args.output, args.archive_root)
        else:
            export_bundle(args.output, args.source, args.date, args.archive_root, window=args.window, full=args.full,
                          recompute=args.recompute, rebase_after=args.rebase_after, state_dir=args.state_dir,
                          updates=args.updates)


if __name__ == '__main__':
    main()
