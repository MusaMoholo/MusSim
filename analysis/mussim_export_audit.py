"""Incremental MusSim export audit: base + update must equal a full recompute.

Reads production snapshots, the master CSV and the match cache; writes only into a temporary
directory (exports, index cache and archive root all redirected). The newest SNAPSHOTS dates are
copied into a throw-away source and exported with a 2-date window, then the source is changed in
the ways a real night changes it (a new date, an edited old date, a pruned date) and every result
is compared with a from-scratch export of the same source.

Run: .venv/bin/python analysis/mussim_export_audit.py        (about 5 minutes)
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

    def run_export(self, output=None, source=None, **options):
        console = io.StringIO()
        with contextlib.redirect_stdout(console):
            header = ex.export_bundle(output or self.output, (source or self.source).root, window=WINDOW,
                                      archive_root=self.archive, state_dir=self.state, **options)
        self.log.write(console.getvalue())
        return header, console.getvalue()

    def reference(self, name):
        """A from-scratch export of the current source, as a {key: line} state."""
        output = self.tmp_path / name / 'MusSim.mussim.gz'
        self.run_export(output, recompute=True)
        return held(output)

    def leftovers(self):
        return [p.name for p in self.cloud.iterdir() if p.name.endswith('.partial')]

    # The steps depend on each other, so they run in order inside one test.
    def test_incremental_export_lifecycle(self):
        src, days = self.source, self.real
        # 1. first export: a complete base and an update that adds nothing
        header, out = self.run_export()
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
        _, out = self.run_export()
        self.assertEqual(self.output.read_bytes(), first_base)
        self.assertIn(f'recomputing {WINDOW}: {", ".join(src.days[-WINDOW:])}', out)
        self.assertEqual(lines_of(self.update), {})

        # 3. the index cache is only an optimisation: without it the destination files give the same answer
        shutil.rmtree(self.state)
        with patch.object(bundle, 'index_bundle', wraps=bundle.index_bundle) as rebuilt:
            self.run_export()
        self.assertGreaterEqual(rebuilt.call_count, 1, 'a missing cache is rebuilt from the files')
        real_index = bundle.index_bundle

        def never_the_base(path, **options):
            if Path(path).resolve() in (self.output.resolve(), self.update.resolve()):
                raise AssertionError('read ' + Path(path).name + ' despite a valid cache')
            return real_index(path, **options)               # the staged file is still verified
        with patch.object(bundle, 'index_bundle', never_the_base):
            self.run_export()
        self.assertEqual(self.output.read_bytes(), first_base)

        # 4. a new date: only it and the window change; older dates are neither recomputed nor re-sent
        src.add(days[-2])
        _, out = self.run_export()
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
        _, out = self.run_export()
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
        self.run_export()
        self.assertEqual(bundle.read_header(self.update)['removed'], owned)
        self.assertFalse([k for k in held(self.output) if bundle.date_of_key(k) == gone])
        problems, _ = compare(held(self.output), self.reference('full-c'))
        self.assertEqual(problems, [])
        # every phone that imported any earlier update (or only the base) ends with exactly the same records
        now = held(self.output)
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
        _, out = self.run_export(rebase_after=0)
        self.assertIn('new base', out)
        new_header = bundle.read_header(self.output)
        self.assertNotEqual(new_header['created'], old_created)
        self.assertEqual(bundle.read_header(self.update)['base'], new_header['created'])
        self.assertEqual(lines_of(self.update), {})
        self.assertTrue(any(p.read_bytes() == old_bytes for p in self.archive.rglob('*MusSim.mussim.gz')), 'the replaced base is archived')
        problems, _ = compare(held(self.output), self.reference('full-d'))
        self.assertEqual(problems, [])
        self.assertEqual(self.leftovers(), [])

    def test_unusable_previous_files_are_replaced_not_trusted(self):
        cloud = self.tmp_path / 'broken'
        output = cloud / 'MusSim.mussim.gz'
        cloud.mkdir()
        output.write_bytes(b'not a gzip file')
        source = Source(self.tmp_path / 'src-broken', self.real[-2:])
        _, out = self.run_export(output, source)
        self.assertIn('cannot be used as a starting point', out)
        self.assertEqual(bundle.read_header(output)['kind'], 'full')
        # another schema is also ignored rather than extended
        with patch.object(bundle, 'SCHEMA', 2), patch.object(ex, 'SCHEMA', 2):
            header, out = self.run_export(output, source)
        self.assertIn('cannot be used as a starting point', out)
        self.assertEqual(bundle.read_header(output)['schema'], 2)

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
