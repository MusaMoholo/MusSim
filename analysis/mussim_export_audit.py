"""Incremental MusSim export audit: what is exported must equal a full recompute.

Reads production snapshots, the master CSV and the match cache; writes only into a temporary
directory (exports, index cache and archive root all redirected). The newest SNAPSHOTS dates are
copied into a throw-away source and exported with a 2-date window, then the source is changed in
the ways a real night changes it (a new date, an edited old date, a pruned date) and every result
is compared with a from-scratch export of the same source. Both modes are covered: the default
single complete file (including folding in the update an earlier version left behind) and the
opt-in base + small update.

Run: .venv/bin/python analysis/mussim_export_audit.py        (about 8 minutes)
"""
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts import export_mussim as ex  # noqa: E402
from scripts import mussim_bundle as bundle  # noqa: E402

SNAPSHOTS = 7
WINDOW = 2
# These records embed a hash of the whole snapshot index, so adding a date changes them in old dates
# without changing any evidence. Everything else must match a full recompute exactly.
REVISION_ONLY = ('input_revision', 'input_files')


def sig(line):
    item = json.loads(line)
    return item['sha256'], item['status'], item['type']


def body(line):
    return json.loads(bundle.checked_body(json.loads(line)))


def strip(value):
    return {k: v for k, v in value.items() if k not in REVISION_ONLY} if isinstance(value, dict) else value


def lines_of(path):
    return dict(bundle.iter_record_lines(path))


def held(base_path):
    """What a device holds after importing the base and then the update beside it."""
    state = lines_of(base_path)
    update = bundle.update_path_for(base_path)
    if update.exists():
        header = bundle.read_header(update)
        for key in header['removed']:
            state.pop(key, None)
        state.update(lines_of(update))
    return state


def unreferenced(state):
    """Keys of retained facts that no date's fact index in this {key: line} state points to."""
    facts = {k for k in state if k.startswith('/material/facts/')}
    used = {'/material/facts/' + d for k, v in state.items() if k.startswith('/material/fact-index/') for d in body(v).values()}
    return facts - used


def after_import(device, update_path):
    """A device holding `device` ({key: line}) imports the update: the importer's merge."""
    header = bundle.read_header(update_path)
    incoming = lines_of(update_path)
    kept = {k: v for k, v in device.items() if k not in incoming and k not in set(header['removed'])}
    return {**kept, **incoming}


def compare(candidate, reference):
    """(problems, revision_only_keys): differences between two {key: line} states."""
    problems, revision_only = [], []
    missing, extra = sorted(set(reference) - set(candidate)), sorted(set(candidate) - set(reference))
    if missing:
        problems.append(('missing', missing[:3]))
    if extra:
        problems.append(('extra', extra[:3]))
    for key in sorted(set(candidate) & set(reference)):
        if sig(candidate[key]) != sig(reference[key]):
            if strip(body(candidate[key])) == strip(body(reference[key])):
                revision_only.append(key)
            else:
                problems.append(('content', key))
    return problems, revision_only


class Source:
    """A throw-away copy of the newest snapshots; the match cache is shared read-only."""

    def __init__(self, root, days):
        self.root = Path(root)
        (self.root / 'data/snapshots').mkdir(parents=True)
        shutil.copy2(ROOT / 'data/master_fixtures.csv', self.root / 'data/master_fixtures.csv')
        for name in ('fotmob', 'badges'):
            os.symlink(ROOT / 'data' / name, self.root / 'data' / name)
        self.index = {r['date']: r for r in json.loads((ROOT / 'data/snapshots/index.json').read_text())}
        self.days = []
        for day in days:
            self.add(day)

    def add(self, day):
        shutil.copytree(ROOT / 'data/snapshots' / day, self.root / 'data/snapshots' / day)
        self.days = sorted({*self.days, day})
        self.write_index()

    def drop(self, day):
        shutil.rmtree(self.root / 'data/snapshots' / day)
        self.days.remove(day)
        self.write_index()

    def write_index(self):
        (self.root / 'data/snapshots/index.json').write_text(json.dumps([self.index[d] for d in self.days]))

    def edit_matches(self, day):
        path = self.root / 'data/snapshots' / day / 'matches.json'
        value = json.loads(path.read_text())
        value['audit_marker'] = day
        path.write_text(json.dumps(value))


class Audit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        tmp = Path(cls.tmp.name)
        real = [r['date'] for r in json.loads((ROOT / 'data/snapshots/index.json').read_text())][-SNAPSHOTS:]
        assert len(real) == SNAPSHOTS, 'not enough retained snapshots to audit'
        cls.real, cls.tmp_path = real, tmp
        cls.source = Source(tmp / 'src', real[:-2])
        cls.cloud = tmp / 'cloud'
        cls.output = cls.cloud / 'MusSim.mussim.gz'
        cls.update = bundle.update_path_for(cls.output)
        cls.state, cls.archive = tmp / 'state', tmp / 'archive'
        cls.log = io.StringIO()

    def run_export(self, output=None, source=None, archive=None, **options):
        console = io.StringIO()
        with contextlib.redirect_stdout(console):
            header = ex.export_bundle(output or self.output, (source or self.source).root, window=WINDOW,
                                      archive_root=archive or self.archive, state_dir=self.state, **options)
        self.log.write(console.getvalue())
        return header, console.getvalue()

    def reference(self, name, source=None):
        """A from-scratch export of the current source, as a {key: line} state."""
        output = self.tmp_path / name / 'MusSim.mussim.gz'
        self.run_export(output, source, recompute=True)
        return held(output)

    def leftovers(self):
        return self.leftovers_in(self.cloud)

    @staticmethod
    def leftovers_in(folder):
        return [p.name for p in folder.iterdir() if p.name.endswith('.partial')]

    # The steps depend on each other, so they run in order inside one test.
    def test_small_update_mode_lifecycle(self):
        """`updates=True`: a rarely rewritten base and a small cumulative update beside it."""
        src, days = self.source, self.real
        export = lambda *a, **o: self.run_export(*a, updates=True, **o)
        # 1. first export: a complete base and an update that adds nothing
        header, out = export()
        self.assertIn('no usable previous export', out)
        base_header = bundle.read_header(self.output)
        self.assertEqual((base_header['kind'], base_header['version']), ('full', bundle.VERSION))
        update_header = bundle.read_header(self.update)
        self.assertEqual((update_header['kind'], update_header['base'], update_header['removed']), ('update', base_header['created'], []))
        self.assertEqual(lines_of(self.update), {})
        first_base = self.output.read_bytes()
        self.assertEqual(sorted(base_header['dates']), src.days)
        for day in src.days:
            self.assertIn(f'/api/snapshot?date={day}', held(self.output))
        self.assertEqual(self.leftovers(), [])
        devices = [(base_header['created'], held(self.output))]      # what a phone holds after each import

        # 2. nothing changed: the base is byte-identical, the update still empty, only the window recomputed
        _, out = export()
        self.assertEqual(self.output.read_bytes(), first_base)
        self.assertIn(f'recomputing {WINDOW}: {", ".join(src.days[-WINDOW:])}', out)
        self.assertEqual(lines_of(self.update), {})

        # 3. the index cache is only an optimisation: without it the destination files give the same answer
        shutil.rmtree(self.state)
        with patch.object(bundle, 'index_bundle', wraps=bundle.index_bundle) as rebuilt:
            export()
        self.assertGreaterEqual(rebuilt.call_count, 1, 'a missing cache is rebuilt from the files')
        real_index = bundle.index_bundle

        def never_the_base(path, **options):
            if Path(path).resolve() in (self.output.resolve(), self.update.resolve()):
                raise AssertionError('read ' + Path(path).name + ' despite a valid cache')
            return real_index(path, **options)               # the staged file is still verified
        with patch.object(bundle, 'index_bundle', never_the_base):
            export()
        self.assertEqual(self.output.read_bytes(), first_base)

        # 4. a new date: only it and the window change; older dates are neither recomputed nor re-sent
        src.add(days[-2])
        _, out = export()
        self.assertEqual(self.output.read_bytes(), first_base, 'the base is not rewritten for a new date')
        sent = lines_of(self.update)
        newest = set(src.days[-WINDOW:])
        stale = sorted(k for k in sent if bundle.date_of_key(k) and bundle.date_of_key(k) not in newest)
        self.assertEqual(stale, [], 'dates outside the window must not be re-sent')
        self.assertIn(f'/api/snapshot?date={days[-2]}', sent)
        self.assertIn('/api/meta', sent)
        problems, revision_only = compare(held(self.output), self.reference('full-a'))
        self.assertEqual(problems, [], 'base + update equals a full recompute')
        self.assertTrue(revision_only, 'frozen old dates differ from a recompute only in their input_revision')
        self.assertTrue(all(any(k.startswith(p) for p in ('/api/performance?', '/api/forecast-lab?')) for k in revision_only), revision_only[:3])
        devices.append((bundle.read_header(self.output)['created'], held(self.output)))

        # 5. a replaced date in the middle: it and every later date are recomputed (Performance and Forecast
        #    Lab read all earlier forecasts), earlier dates are not, and nothing differs from a recompute
        edited = src.days[2]
        src.edit_matches(edited)
        _, out = export()
        self.assertIn(f'recomputing {len(src.days) - 2}: {", ".join(src.days[2:])}', out)
        sent = lines_of(self.update)
        self.assertEqual(body(sent[f'/api/matches?date={edited}'])['audit_marker'], edited)
        untouched = [k for k in sent if bundle.date_of_key(k) not in (None, *src.days[2:])]
        self.assertEqual(untouched, [], 'dates before the replaced one are not re-sent')
        problems, revision_only = compare(held(self.output), self.reference('full-b'))
        self.assertEqual(problems, [])
        self.assertEqual(sorted({bundle.date_of_key(k) for k in revision_only} - {None}), src.days[:2],
                         'only the untouched earlier dates keep an older input_revision')
        devices.append((bundle.read_header(self.output)['created'], held(self.output)))

        # 6. a pruned date that only an update ever held: its records must still be removed, so a phone
        #    that imported the earlier update converges (the newest date leaves no older evidence behind)
        gone = src.days[-1]
        base_keys = set(lines_of(self.output))
        owned = sorted(k for k in held(self.output) if bundle.date_of_key(k) == gone)
        self.assertTrue(owned and not set(owned) <= base_keys, 'the date exists only in the update')
        src.drop(gone)
        export()
        self.assertEqual(bundle.read_header(self.update)['removed'], owned)
        self.assertFalse([k for k in held(self.output) if bundle.date_of_key(k) == gone])
        now = held(self.output)
        orphans = unreferenced(now)          # small updates keep facts nothing refers to until the next full file
        problems, _ = compare({k: v for k, v in now.items() if k not in orphans}, self.reference('full-c'))
        self.assertEqual(problems, [])
        # every phone that imported any earlier update (or only the base) ends with exactly the same records
        for created, device in devices:
            self.assertEqual(created, bundle.read_header(self.output)['created'])
            merged = after_import(device, self.update)
            self.assertEqual(set(merged), set(now), 'a phone holding an earlier update converges')
            self.assertEqual({k: sig(v) for k, v in merged.items()}, {k: sig(v) for k, v in now.items()})
        own = {d: ex.date_revision(src.root / 'data/snapshots' / d) for d in src.days}
        self.assertEqual(bundle.index_bundle(self.update)[0]['dates'], ex.chain_revisions([src.index[d] for d in src.days], own))

        # 7. a new base when too many dates differ: records are copied, the old base is archived,
        #    and the new update names the new base
        old_created, old_bytes = bundle.read_header(self.output)['created'], self.output.read_bytes()
        src.add(days[-1])
        _, out = export(rebase_after=0)
        self.assertIn('rewritten', out)
        new_header = bundle.read_header(self.output)
        self.assertNotEqual(new_header['created'], old_created)
        self.assertEqual(bundle.read_header(self.update)['base'], new_header['created'])
        self.assertEqual(lines_of(self.update), {})
        self.assertEqual((self.archive / ex.PREVIOUS_FOLDER / 'MusSim.mussim.gz').read_bytes(), old_bytes, 'the replaced base is kept')
        problems, _ = compare(held(self.output), self.reference('full-d'))
        self.assertEqual(problems, [], 'a new base equals a recompute exactly, with no unreferenced facts left')
        self.assertEqual(unreferenced(held(self.output)), set())
        self.assertEqual(self.leftovers(), [])

    def test_single_file_lifecycle(self):
        """The default: one complete file that is both what the phone imports and what the next
        export reads. Starts from the base + update an earlier version left in the folder."""
        cloud = self.tmp_path / 'single'
        output = cloud / 'MusSim.mussim.gz'
        update = bundle.update_path_for(output)
        archive = self.tmp_path / 'archive-single'
        previous = archive / ex.PREVIOUS_FOLDER / 'MusSim.mussim.gz'
        src, days = Source(self.tmp_path / 'src-single', self.real[:-2]), self.real
        export = lambda **options: self.run_export(output, src, archive, **options)
        revision_kinds = ('/api/performance?', '/api/forecast-lab?')

        # 1. the starting point: a base plus an update that holds records the base lacks
        export(updates=True)
        src.add(days[-2])
        export(updates=True)
        self.assertTrue(update.exists() and lines_of(update), 'the update carries the new date')
        base_bytes, update_bytes = output.read_bytes(), update.read_bytes()
        phone = held(output)                                     # what a phone that imported both holds
        _, out = export()
        self.assertFalse(update.exists(), 'the update is folded in and removed')
        self.assertIn('folded into the file', out)
        self.assertTrue(any(p.read_bytes() == update_bytes for p in archive.rglob('*MusSim-update.mussim.gz')), 'and archived first')
        self.assertEqual(previous.read_bytes(), base_bytes)
        header = bundle.read_header(output)
        self.assertEqual((header['kind'], header['version'], sorted(header['dates'])), ('full', bundle.VERSION, src.days))
        self.assertEqual({k: sig(v) for k, v in lines_of(output).items()}, {k: sig(v) for k, v in phone.items()},
                         'the file holds exactly what base + update held')
        problems, revision_only = compare(lines_of(output), self.reference('single-a', src))
        self.assertEqual(problems, [])
        self.assertTrue(all(k.startswith(revision_kinds) for k in revision_only), revision_only[:3])
        archives = sorted(p.name for p in archive.glob('archive_*'))

        # 2. nothing changed: nothing is written, and the backup is not disturbed
        first = output.read_bytes()
        _, out = export()
        self.assertIn('already current', out)
        self.assertEqual(output.read_bytes(), first)
        self.assertEqual(previous.read_bytes(), base_bytes)

        # 3. a new date: the file is rewritten, the file it replaced is the one backup, and it equals a recompute
        src.add(days[-1])
        _, out = export()
        self.assertNotEqual(output.read_bytes(), first)
        self.assertEqual(previous.read_bytes(), first)
        self.assertIn(f'/api/snapshot?date={days[-1]}', lines_of(output))
        problems, revision_only = compare(lines_of(output), self.reference('single-b', src))
        self.assertEqual(problems, [])
        self.assertTrue(all(k.startswith(revision_kinds) for k in revision_only), revision_only[:3])
        self.assertEqual(unreferenced(lines_of(output)), set())

        # 3b. a record that nothing needs is not carried forward, and alone is reason enough to rewrite: a
        #     retained fact no date refers to (its digest changed, or its dates were pruned), and a record a
        #     recomputed date no longer produces (a team that left its agenda); the file returns to what it was
        orphan, leftover = '/material/facts/' + '0' * 64, f'/api/team-fixtures?date={src.days[-1]}&team=Planted+FC'
        kept = {k: sig(v) for k, v in lines_of(output).items()}
        writer = bundle.BundleWriter(output, bundle.read_header(output))
        for key, line in bundle.iter_record_lines(output):
            writer.write_line(key, line)
        writer.write_record(ex.make_record(orphan, {'planted': 'a fact that nothing refers to'}))
        writer.write_record(ex.make_record(leftover, {'team': 'Planted FC', 'fixtures': []}))
        writer.finish(total=writer.count)
        self.assertEqual(unreferenced(lines_of(output)), {orphan})
        _, out = export()
        self.assertNotIn('already current', out)
        self.assertIn('1 stale records dropped', out)
        self.assertIn('1 unreferenced facts dropped', out)
        self.assertEqual({k: sig(v) for k, v in lines_of(output).items()}, kept)

        # 4. an edited date in the middle and a pruned date together
        edited, gone = src.days[2], src.days[-1]
        src.edit_matches(edited)
        src.drop(gone)
        _, out = export()
        self.assertIn(f'recomputing {len(src.days) - 2}: {", ".join(src.days[2:])}', out)
        state = lines_of(output)
        self.assertEqual(body(state[f'/api/matches?date={edited}'])['audit_marker'], edited)
        self.assertEqual([k for k in state if bundle.date_of_key(k) == gone], [], 'a pruned date leaves nothing behind')
        problems, _ = compare(state, self.reference('single-c', src))
        self.assertEqual(problems, [])

        # 5. --full rewrites an unchanged file: a new identity, the same records, the old file kept
        before, created = output.read_bytes(), bundle.read_header(output)['created']
        _, out = export(full=True)
        self.assertNotIn('already current', out)
        self.assertNotEqual(bundle.read_header(output)['created'], created)
        self.assertEqual({k: sig(v) for k, v in lines_of(output).items()}, {k: sig(v) for k, v in state.items()})
        self.assertEqual(previous.read_bytes(), before)

        # 6. a backup that does not match the file aborts the export with everything untouched
        src.add(gone)
        untouched = {p.name: p.read_bytes() for p in cloud.iterdir()}
        backup = previous.read_bytes()
        real_copy = shutil.copyfile

        def damaged_copy(origin, target, **options):
            real_copy(origin, target, **options)
            with open(target, 'r+b') as handle:
                handle.seek(64)
                handle.write(b'\xff')
            return target
        with patch.object(ex.shutil, 'copyfile', damaged_copy), self.assertRaisesRegex(OSError, 'backup verification failed'):
            export()
        self.assertEqual({p.name: p.read_bytes() for p in cloud.iterdir()}, untouched)
        self.assertEqual(previous.read_bytes(), backup)
        self.assertEqual(sorted(p.name for p in previous.parent.iterdir()), ['MusSim.mussim.gz'], 'no partial copy is left')

        # 7. every rewrite above reused the one backup: no further archive directory was created
        export()
        self.assertEqual(sorted(p.name for p in archive.glob('archive_*')), archives)
        self.assertEqual(self.leftovers_in(cloud), [])

    def test_unusable_previous_files_are_replaced_not_trusted(self):
        cloud = self.tmp_path / 'broken'
        output = cloud / 'MusSim.mussim.gz'
        cloud.mkdir()
        output.write_bytes(b'not a gzip file')
        source = Source(self.tmp_path / 'src-broken', self.real[-2:])
        backup = self.archive / ex.PREVIOUS_FOLDER / 'MusSim.mussim.gz'
        good_backup = backup.read_bytes() if backup.exists() else None
        _, out = self.run_export(output, source)
        self.assertIn('cannot be used as a starting point', out)
        self.assertEqual(bundle.read_header(output)['kind'], 'full')
        self.assertTrue(any(p.read_bytes() == b'not a gzip file' for p in self.archive.rglob('*MusSim.mussim.gz')), 'the unusable file is archived')
        self.assertEqual(backup.read_bytes() if backup.exists() else None, good_backup, 'a file that was not a usable export never replaces the backup')
        # another schema is also ignored rather than extended
        with patch.object(bundle, 'SCHEMA', 2), patch.object(ex, 'SCHEMA', 2):
            header, out = self.run_export(output, source)
        self.assertIn('cannot be used as a starting point', out)
        self.assertEqual(bundle.read_header(output)['schema'], 2)

    def test_a_new_content_revision_recomputes_every_date(self):
        """What an export derives from the same stored files can gain a field; older dates must pick it up by themselves."""
        output = self.tmp_path / 'revision' / 'MusSim.mussim.gz'
        archive = self.tmp_path / 'archive-revision'
        src = Source(self.tmp_path / 'src-revision', self.real[:-2])
        self.run_export(output, src, archive)
        before = dict(bundle.read_header(output)['dates'])
        _, out = self.run_export(output, src, archive)
        self.assertIn('already current', out)
        original = ex.CONTENT_REVISION
        ex.CONTENT_REVISION = original + '-next'
        try:
            header, out = self.run_export(output, src, archive)
        finally:
            ex.CONTENT_REVISION = original
        self.assertNotIn('already current', out)
        self.assertIn(f'recomputing {len(src.days)}:', out, 'every date, not only the newest window')
        self.assertTrue(len(src.days) > WINDOW and all(header['dates'][d] != before[d] for d in src.days))
        problems, revision_only = compare(lines_of(output), self.reference('revision-reference', src))
        self.assertEqual(problems, [])

    def test_the_positions_record_is_exported_and_follows_the_source(self):
        """The one global record that is rebuilt from raw lineups: it must be in the normal incremental export, equal the ledger built
        straight from the same source, stay put when nothing changed, and change when a played match leaves the master."""
        import csv
        from scripts import player_positions
        output = self.tmp_path / 'positions' / 'MusSim.mussim.gz'
        archive = self.tmp_path / 'archive-positions'
        src = Source(self.tmp_path / 'src-positions', self.real[:-2])
        state = self.tmp_path / 'state-positions'
        def exported():
            with contextlib.redirect_stdout(io.StringIO()):
                ex.export_bundle(output, src.root, window=WINDOW, archive_root=archive, state_dir=state)
            return body(lines_of(output)['/api/positions'])
        def direct():
            return player_positions.ledger(src.root / 'data/master_fixtures.csv', src.root / 'data/fotmob/matches')
        first = exported()
        self.assertEqual(first, direct())
        self.assertTrue(first['roles'] and first['players'] and first['role_codes'] == list(player_positions.ROLES))
        before = lines_of(output)['/api/positions']
        self.assertEqual(exported(), first)
        self.assertEqual(lines_of(output)['/api/positions'], before, 'nothing changed, so the stored record line is untouched')
        # A played match leaves the master: the ledger must lose exactly its listings.
        path = src.root / 'data/master_fixtures.csv'
        with path.open(encoding='utf-8-sig', newline='') as handle:
            rows = list(csv.DictReader(handle))
        fields = list(rows[0])
        known = set(first.get('players', {}))
        victim = next(r for r in reversed(rows) if str(r['played']).lower() == 'true' and (src.root / 'data/fotmob/matches' / f"{int(float(r['match_id']))}.json.gz").exists())
        victim['played'] = 'False'
        with path.open('w', encoding='utf-8', newline='') as handle:
            writer = csv.DictWriter(handle, fieldnames=fields)
            writer.writeheader()
            writer.writerows(rows)
        second = exported()
        self.assertEqual(second, direct())
        self.assertEqual(second['matches'], first['matches'] - 1)
        self.assertLess(second['listings'], first['listings'])

    def test_failures_leave_the_previous_export_untouched(self):
        cloud = self.tmp_path / 'atomic'
        output = cloud / 'MusSim.mussim.gz'
        source = Source(self.tmp_path / 'src-atomic', self.real[-3:])
        self.run_export(output, source)
        snapshot = {p.name: p.read_bytes() for p in cloud.iterdir()}
        source.add(self.real[-4])                                   # something to export

        original = ex.generate_records

        def fail_midway(*a, **k):
            for i, record in enumerate(original(*a, **k)):
                if i == 25:
                    raise RuntimeError('INJECTED failure part-way through an export')
                yield record
        with patch.object(ex, 'generate_records', fail_midway), self.assertRaises(RuntimeError):
            self.run_export(output, source)
        self.assertEqual({p.name: p.read_bytes() for p in cloud.iterdir()}, snapshot)

        def drift(*a, **k):
            for i, record in enumerate(original(*a, **k)):
                if i == 25:
                    path = source.root / 'data/master_fixtures.csv'
                    os.utime(path, ns=(path.stat().st_atime_ns, path.stat().st_mtime_ns + 1_000_000_000))
                yield record
        with patch.object(ex, 'generate_records', drift), self.assertRaisesRegex(ValueError, 'Data changed during the export'):
            self.run_export(output, source)
        self.assertEqual({p.name: p.read_bytes() for p in cloud.iterdir()}, snapshot)

    def test_comparison_detects_a_corrupted_record(self):
        """The equivalence check itself: change one stored record and it must be reported."""
        source = Source(self.tmp_path / 'src-fault', self.real[-2:])
        output = self.tmp_path / 'fault' / 'MusSim.mussim.gz'
        self.run_export(output, source)
        good = held(output)
        self.assertEqual(compare(good, dict(good))[0], [])
        key = next(k for k in good if k.startswith('/api/agenda?date='))
        value = body(good[key])
        value['audit_fault'] = True
        text = json.dumps(value, separators=(',', ':'), ensure_ascii=False)
        bad = dict(good)
        bad[key] = bundle.packed(bundle.portable_record({'key': key, 'body': text, 'status': 200, 'type': 'application/json',
                                                         'binary': False, 'sha256': hashlib.sha256(text.encode()).hexdigest()}))
        self.assertEqual(compare(bad, good)[0], [('content', key)])
        dropped = {k: v for k, v in good.items() if k != key}
        self.assertEqual(compare(dropped, good)[0], [('missing', [key])])


if __name__ == '__main__':
    unittest.main(verbosity=2)
