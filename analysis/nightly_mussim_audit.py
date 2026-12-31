"""Isolated wrapper audit; all subprocesses mocked, no data jobs or cloud writes.

Run: .venv/bin/python analysis/nightly_mussim_audit.py
"""
import contextlib
import gzip
import io
import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts import nightly_mussim as wrapper


class WrapperChecks(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = Path(self.tmp.name) / 'cloud/MusSim.mussim.gz'

    def invoke(self, options=(), statuses=(0,), denied=False):
        console = io.StringIO()
        with patch.object(sys, 'argv', ['nightly_mussim.py', '--output', str(self.output), *options]), \
                patch.object(wrapper.subprocess, 'run', side_effect=[SimpleNamespace(returncode=s) for s in statuses]) as run, \
                contextlib.redirect_stdout(console), contextlib.redirect_stderr(console):
            if denied:
                with patch.object(wrapper, 'check_output_access', side_effect=PermissionError('INJECTED iCloud denial')):
                    status = wrapper.main()
            else:
                status = wrapper.main()
        return status, run.call_args_list, console.getvalue()

    def test_normal_pipeline_then_export(self):
        status, calls, _ = self.invoke(['--worlds', '10000'], (0, 0))
        self.assertEqual(status, 0)
        self.assertEqual([c.args[0] for c in calls], [
            [sys.executable, str(wrapper.ROOT / 'scripts/nightly.py'), '--worlds', '10000'],
            [sys.executable, str(wrapper.ROOT / 'scripts/export_mussim.py'), '--output', str(self.output)]])

    def test_success_names_the_one_file_to_import(self):
        with patch.object(wrapper, 'failed_steps', return_value=[]):
            _, _, message = self.invoke(statuses=(0, 0))
        self.assertIn('On the phone: import MusSim.mussim.gz.', message)
        self.assertNotIn('update', message)

    def test_export_retry_never_runs_nightly(self):
        status, calls, _ = self.invoke(['--export-only'])
        self.assertEqual(status, 0)
        self.assertEqual(len(calls), 1)
        self.assertTrue(calls[0].args[0][1].endswith('/export_mussim.py'))

    def test_repair_only_exports_after_success(self):
        with patch('scripts.repair_league_cup.repair') as repair:
            status, calls, _ = self.invoke(['--repair-league-cup'])
            repair.assert_called_once_with()
            self.assertEqual((status, len(calls)), (0, 1))
            self.assertTrue(calls[0].args[0][1].endswith('/export_mussim.py'))
            repair.reset_mock()
            self.assertEqual(self.invoke(['--repair-league-cup'], denied=True)[:2], (1, []))
            repair.assert_not_called()
            for flag in ('--export-only', '--backfill', '--dry-run'):
                with self.assertRaises(SystemExit):
                    self.invoke(['--repair-league-cup', flag])
            repair.side_effect = ValueError('bad archive')
            with self.assertRaisesRegex(ValueError, 'bad archive'):
                self.invoke(['--repair-league-cup'], statuses=())

    def test_repair_stages_every_date_and_keeps_cutoffs(self):
        from scripts import repair_league_cup as repair
        root = Path(self.tmp.name) / 'snapshots'
        archive = Path(self.tmp.name) / 'archive'
        dates = [f'2026-12-{day}' for day in range(17, 32)]
        for day in dates:
            folder = root / day
            folder.mkdir(parents=True)
            teams = [dict(team=t, p_sf=2, p_f=.5, p_win=.25) for t in 'ABCD']
            projection = dict(snapshot=day, model='2026-10-23-cutoff', version=15, worlds=10000,
                              params=dict(season=2026, seed=3, as_of=None),
                              as_of='2026-12-30' if day == dates[-1] else day,
                              cups=[dict(competition='English League Cup', rounds=['PR6','SF','F'], teams=teams)])
            (folder / 'projection.json').write_text(json.dumps(projection))
            (folder / 'pipeline.log').write_text(day)

        def project(run):
            day, stage = run.day, run.dir
            p = json.loads((root / day / 'projection.json').read_bytes())
            self.assertEqual((run.args.as_of,run.args.worlds,run.args.seed), (p['as_of'],10000,3))
            p['params']['as_of'] = run.args.as_of
            cup = p['cups'][0]
            cup['rounds'] = ['SF','F']
            for t in cup['teams']:
                t['p_sf'] = 1
            if faulty and day == dates[-1]:
                cup['teams'][0]['p_win'] = .6
            stage.mkdir()
            (stage / 'projection.json').write_text(json.dumps(p))
            (stage / 'matches.json').write_text('{}')
            for key in ('paths','gw','players'):
                data = dict(as_of=p['as_of'], season=2026, schema=2) if key == 'players' else {}
                (stage / (key + '.json.gz')).write_bytes(gzip.compress(json.dumps(data).encode()))
            run.record('project', 'ok')

        with patch.multiple(repair.nightly, SNAP_DIR=root, ARCHIVE_ROOT=archive, step_project=project), \
                contextlib.redirect_stdout(io.StringIO()):
            faulty = True
            with self.assertRaisesRegex(ValueError, dates[-1]):
                repair.repair()
            self.assertEqual(len(list(repair.plan(root))), 15)
            faulty = False
            repair.repair()
            self.assertEqual(list(repair.plan(root)), [])
            self.assertEqual((root / dates[-1] / 'pipeline.log').read_text(), dates[-1])
            saved = next(archive.glob('archive_*/*_' + dates[-1]))
            self.assertIn('PR6', (saved / 'projection.json').read_text())
            with self.assertRaisesRegex(OSError, 'Archive differs'):
                repair._verify(root / dates[-1], saved)
            with patch.object(repair.nightly, 'step_project', side_effect=AssertionError('unnecessary rerun')):
                repair.repair()

    def test_injected_denial_stops_before_any_job(self):
        status, calls, message = self.invoke(denied=True)
        self.assertEqual(status, 1)
        self.assertEqual(calls, [])
        self.assertIn('INJECTED iCloud denial', message)
        self.assertIn('--export-only', message)

    def test_unreadable_old_bundle_is_preserved(self):
        self.output.parent.mkdir()
        self.output.write_bytes(b'previous complete bundle')
        with patch.object(Path, 'open', side_effect=PermissionError('INJECTED read denial')):
            with self.assertRaises(PermissionError):
                wrapper.check_output_access(self.output)
        self.assertEqual(self.output.read_bytes(), b'previous complete bundle')

    def test_probe_preserves_file_and_cleans_up(self):
        self.output.parent.mkdir()
        self.output.write_bytes(b'previous complete bundle')
        wrapper.check_output_access(self.output)
        self.assertEqual(self.output.read_bytes(), b'previous complete bundle')
        self.assertEqual(list(self.output.parent.iterdir()), [self.output])

    def test_nightly_failure_does_not_export(self):
        status, calls, _ = self.invoke(statuses=(7,))
        self.assertEqual(status, 7)
        self.assertEqual(len(calls), 1)

    def test_export_failure_reports_retry(self):
        status, calls, message = self.invoke(statuses=(0, 3))
        self.assertEqual(status, 3)
        self.assertEqual(len(calls), 2)
        self.assertIn('Completed nightly snapshots remain', message)
        self.assertIn('--export-only', message)

    def test_dry_run_never_touches_cloud_or_exports(self):
        status, calls, _ = self.invoke(['--dry-run'])
        self.assertEqual(status, 0)
        self.assertEqual(len(calls), 1)
        self.assertFalse(self.output.parent.exists())

    def test_export_only_rejects_nightly_options(self):
        with self.assertRaises(SystemExit) as error:
            self.invoke(['--export-only', '--dry-run'])
        self.assertEqual(error.exception.code, 2)

    def test_export_options_reach_only_the_exporter(self):
        status, calls, _ = self.invoke(['--worlds', '10000', '--full-export', '--recompute-export'], (0, 0))
        self.assertEqual(status, 0)
        nightly, export = [c.args[0] for c in calls]
        self.assertEqual(nightly, [sys.executable, str(wrapper.ROOT / 'scripts/nightly.py'), '--worlds', '10000'])
        self.assertEqual(export, [sys.executable, str(wrapper.ROOT / 'scripts/export_mussim.py'),
                                  '--output', str(self.output), '--full', '--recompute'])

    def test_update_file_is_probed_before_any_job(self):
        self.output.parent.mkdir()
        update = wrapper.update_path_for(self.output)
        update.write_bytes(b'previous update')
        real_open = Path.open

        def guarded(path, *a, **k):
            if path == update:
                raise PermissionError('INJECTED update denial')
            return real_open(path, *a, **k)
        with patch.object(Path, 'open', guarded):
            status, calls, message = self.invoke()
        self.assertEqual((status, calls), (1, []))
        self.assertIn('INJECTED update denial', message)
        self.assertEqual(update.read_bytes(), b'previous update')

    def test_icloud_placeholder_stops_before_collection(self):
        self.output.parent.mkdir()
        (self.output.parent / ('.' + self.output.name + '.icloud')).write_bytes(b'')
        status, calls, message = self.invoke()
        self.assertEqual((status, calls), (1, []))
        self.assertIn('not downloaded from iCloud', message)

    def test_failed_source_step_is_reported_after_the_export(self):
        failures = [('fotmob', 'previous fixture/player CSVs retained'), ('freshness', '56 fixture(s) past kickoff')]
        with patch.object(wrapper, 'failed_steps', return_value=failures):
            status, calls, message = self.invoke(['--date', '2026-12-04'], (0, 0))
        self.assertEqual((status, len(calls)), (0, 2))
        tail = message[message.index('On the phone'):]
        self.assertIn('2 nightly steps failed for 2026-12-04: fotmob, freshness', tail)
        self.assertIn('last good inputs', tail)

    def test_other_failures_are_reported_without_a_staleness_claim(self):
        with patch.object(wrapper, 'failed_steps', return_value=[('badges', 'offline')]):
            status, _, message = self.invoke(statuses=(0, 0))
        self.assertEqual(status, 0)
        self.assertIn('badges: offline', message)
        self.assertNotIn('last good inputs', message)

    def test_export_only_does_not_report_an_old_pipeline(self):
        with patch.object(wrapper, 'failed_steps', side_effect=AssertionError('must not read')):
            status, calls, message = self.invoke(['--export-only'])
        self.assertEqual((status, len(calls)), (0, 1))
        self.assertNotIn('failed for', message)

    def test_failed_steps_reads_the_run_record(self):
        root = Path(self.tmp.name) / 'repo'
        folder = root / 'data/snapshots/2026-12-04'
        folder.mkdir(parents=True)
        self.assertEqual(wrapper.failed_steps('2026-12-04', root), [])          # nothing recorded
        (folder / 'pipeline.json').write_text('{"steps": [{"step": "fotmob", "status": "failed", "detail": " x "},'
                                              '{"step": "opta", "status": "ok"}]}')
        self.assertEqual(wrapper.failed_steps('2026-12-04', root), [('fotmob', 'x')])
        (folder / 'pipeline.json').write_text('not json')
        self.assertEqual(wrapper.failed_steps('2026-12-04', root), [])

    def test_run_day_follows_the_nightly_date_option(self):
        self.assertEqual(wrapper.run_day(['--date', '2026-01-02']), '2026-01-02')
        self.assertEqual(wrapper.run_day(['--worlds', '5', '--date=2026-01-03']), '2026-01-03')
        self.assertEqual(wrapper.run_day([]), wrapper.date.today().isoformat())


if __name__ == '__main__':
    unittest.main()
