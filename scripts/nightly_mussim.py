#!/usr/bin/env python3
"""Owner-run nightly followed by an incremental, read-only MusSim export, only on success.

Defaults to iCloud Drive/MusSim/MusSim.mussim.gz: one complete file, always the same name. The
phone imports it as it is, and the exporter reads it to see which dates are already exported, so
only new and changed dates are recomputed. Remaining arguments go to nightly.py.
This wrapper never runs automatically and never changes scheduling or a running service.
"""
import argparse
from datetime import date
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from scripts.mussim_bundle import update_path_for  # noqa: E402

ICLOUD_DRIVE = Path.home() / 'Library/Mobile Documents/com~apple~CloudDocs'
DEFAULT_OUTPUT = ICLOUD_DRIVE / 'MusSim/MusSim.mussim.gz'
# Steps whose failure means the projection used older results than the date it is labelled with.
STALE_IF_FAILED = ('fotmob', 'opta', 'master', 'ratings', 'freshness')


def check_output_access(output):
    """Fail before collection if the previous export cannot be read or replaced.

    Never change the old files: the exporter still keeps the replaced file first. A leftover
    MusSim-update.mussim.gz (from the small-update mode) is probed too, as the exporter removes it.
    A short read checks access without loading the complete historical bundle; an iCloud file
    that has not been downloaded is reported here rather than after four minutes of collection.
    """
    output.parent.mkdir(parents=True, exist_ok=True)
    for path in (output, update_path_for(output)):
        if path.with_name('.' + path.name + '.icloud').exists():
            raise OSError(f'{path.name} is not downloaded from iCloud yet; open the folder in Finder and let it download')
        if path.exists():
            with path.open('rb') as previous:
                previous.read(1)
    with tempfile.TemporaryDirectory(prefix='.mussim-access-', dir=output.parent) as tmp:
        probe = Path(tmp) / 'probe'
        probe.write_bytes(b'MusSim access check')
        os.replace(probe, Path(tmp) / 'renamed')


def retry_command(output):
    return shlex.join([sys.executable, str(ROOT / 'scripts/nightly_mussim.py'),
                       '--export-only', '--output', str(output)])


def run_day(nightly_args):
    """The date nightly.py labels its run with."""
    for i, arg in enumerate(nightly_args):
        if arg == '--date' and i + 1 < len(nightly_args):
            return nightly_args[i + 1]
        if arg.startswith('--date='):
            return arg.split('=', 1)[1]
    return date.today().isoformat()


def failed_steps(day, root=ROOT):
    """(step, reason) for each step that failed in the run recorded for `day`; [] if none/unknown.

    nightly.py still projects from the last good inputs after a fetch fails and exits 0, so this
    is the only place the failure would otherwise scroll away unseen.
    """
    try:
        steps = json.loads((root / 'data/snapshots' / day / 'pipeline.json').read_text())['steps']
    except (OSError, ValueError, KeyError, TypeError):
        return []
    return [(s.get('step', '?'), str(s.get('detail') or '').strip()) for s in steps
            if isinstance(s, dict) and s.get('status') == 'failed']


def report_failures(day, failures):
    names = ', '.join(step for step, _ in failures)
    print(f'\n!! {len(failures)} nightly step{"s" if len(failures) > 1 else ""} failed for {day}: {names}', file=sys.stderr)
    for step, reason in failures:
        print(f'   {step}: {reason or "no detail recorded"}', file=sys.stderr)
    if any(step in STALE_IF_FAILED for step, _ in failures):
        print(f'   The {day} snapshot was projected from the last good inputs, so its results may be older than {day}.\n'
              f'   Details: data/snapshots/{day}/pipeline.log', file=sys.stderr)


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=DEFAULT_OUTPUT,
                        help='Optional override; default: iCloud Drive/MusSim/MusSim.mussim.gz')
    parser.add_argument('--repair-league-cup', action='store_true',
                        help='Only rebuild invalid 17–31 Dec 2026 League Cup dates at their original cutoffs, then export')
    parser.add_argument('--export-only', action='store_true',
                        help='Export completed snapshots without collection or simulation')
    parser.add_argument('--full-export', action='store_true',
                        help='Rewrite MusSim.mussim.gz even if nothing changed (existing records are copied, not recomputed)')
    parser.add_argument('--recompute-export', action='store_true',
                        help='Recompute every date instead of reusing the export (slow); after repairing old data')
    args, nightly_args = parser.parse_known_args()
    if args.repair_league_cup and (nightly_args or args.export_only):
        parser.error('--repair-league-cup runs separately from nightly and --export-only')
    if args.export_only and nightly_args:
        parser.error('--export-only cannot be combined with nightly options')
    if '--backfill' in nightly_args or '--refresh-players' in nightly_args:
        parser.error('Run historical repairs/refreshes separately; this wrapper is for normal nightly.')
    output = args.output.expanduser().absolute()
    if not output.name.endswith('.mussim.gz') or output.resolve().is_relative_to(ROOT / 'data'):
        parser.error('Choose a .mussim.gz destination outside production data.')
    if '--dry-run' not in nightly_args and output == DEFAULT_OUTPUT and not ICLOUD_DRIVE.is_dir():
        parser.error('Enable iCloud Drive on this Mac before running MusSim nightly.')
    return args, nightly_args, output


def destination_denied(output):
    """True (after saying why) when the destination cannot be used; no data job has started."""
    try:
        check_output_access(output)
    except OSError as error:
        print(f'MusSim export destination is inaccessible: {error}\n'
              'No data job was started; the previous export is unchanged.\n'
              'For iCloud, allow this terminal app access in macOS privacy settings '
              'and make the existing bundle available locally in Finder.\n'
              'To save an already completed nightly after restoring access, run:\n'
              + retry_command(output), file=sys.stderr)
        return True
    return False


def export(output, args):
    print('Exporting new snapshots to ' + str(output.parent), flush=True)
    command = [sys.executable, str(ROOT / 'scripts/export_mussim.py'), '--output', str(output)]
    command += ['--full'] * args.full_export + ['--recompute'] * args.recompute_export
    status = subprocess.run(command, cwd=ROOT).returncode
    if status:
        print('MusSim export failed. Completed nightly snapshots remain on this laptop.\n'
              'Retry export without collection or simulation:\n' + retry_command(output), file=sys.stderr)
    else:
        print(f'On the phone: import {output.name}.', flush=True)
    return status


def main():
    args, nightly_args, output = parse_arguments()
    dry_run = '--dry-run' in nightly_args
    if not dry_run and destination_denied(output):
        return 1
    day = run_day(nightly_args)
    if args.repair_league_cup:
        from scripts.repair_league_cup import repair
        repair()
        return export(output, args)
    if not args.export_only:
        status = subprocess.run([sys.executable, str(ROOT / 'scripts/nightly.py'), *nightly_args], cwd=ROOT).returncode
        if status:
            print('Nightly did not succeed; the previous MusSim export is unchanged.', file=sys.stderr)
            return status
    if dry_run:
        print('Dry run: no MusSim export written.')
        return 0
    status = export(output, args)
    failures = [] if args.export_only else failed_steps(day)
    if failures:
        report_failures(day, failures)
    return status


if __name__ == '__main__':
    raise SystemExit(main())
