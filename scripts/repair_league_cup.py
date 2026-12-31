"""One-off, owner-requested League Cup repair. No collection or changes to the normal nightly."""
import argparse
from datetime import date
import json
import os
from pathlib import Path
import shutil
import tempfile

import pandas as pd

from scripts import nightly
from scripts.ops_storage import archive_paths, atomic_write_files, publish_snapshot


def _cup(projection):
    [cup] = [c for c in projection['cups'] if c['competition'] == 'English League Cup']
    return cup


def _valid(cup):
    teams = cup['teams']
    return (cup['rounds'] == ['SF', 'F'] and len(teams) == 4
            and len({t['team'] for t in teams}) == 4
            and all(t['p_sf'] == 1 and 0 <= t['p_win'] <= t['p_f'] <= 1 for t in teams)
            and all(abs(sum(t[key] for t in teams) - total) < 0.00021
                    for key, total in [('p_win', 1), ('p_f', 2)]))


def plan(root):
    """Accept only the broken two-leg signature. A rerun skips already-correct dates."""
    for n in range(17, 32):
        day = f'2026-12-{n}'
        folder = root / day
        if not folder.exists():
            continue
        old = json.loads((folder / 'projection.json').read_bytes())
        cup = _cup(old)
        if _valid(cup):
            continue
        if not (old['snapshot'] == day and old['params']['season'] == 2026
                and old['version'] == 15 and old['model'] == '2026-10-23-cutoff'
                and date.fromisoformat(old['as_of']) <= date.fromisoformat(day)
                and cup['rounds'] == ['PR6', 'SF', 'F'] and len(cup['teams']) == 4
                and any(t['p_sf'] > 1 for t in cup['teams'])):
            raise ValueError(f'{day} does not match the League Cup defect')
        yield folder, old


def _verify(original, saved):
    def files(root):
        return {p.relative_to(root) for p in root.rglob('*') if p.is_file()}
    names = files(original)
    if names != files(saved) or any((original / f).read_bytes() != (saved / f).read_bytes() for f in names):
        raise OSError(f'Archive differs from {original}. Stopping before replacement.')


def _project(folder, old, stage):
    # Use the normal projection writer against a private directory. A failed run never
    # touches the retained day. Keep its collection report and any other local evidence.
    args = argparse.Namespace(date=folder.name, as_of=old['as_of'], season=2026,
                              worlds=old['worlds'], seed=old['params']['seed'],
                              processes=max(1, (os.cpu_count() or 4) - 4), only=['project'], dry_run=False)
    run = nightly.Run(args)
    run.dir = stage
    run.begin(folder.name, 'project')
    nightly.step_project(run)
    if run.steps[-1]['status'] != 'ok':
        raise RuntimeError(run.steps[-1]['detail'])
    for path in folder.iterdir():
        if not (stage / path.name).exists() and path.name not in ('gw.json', 'players.json', 'paths.json'):
            (shutil.copytree if path.is_dir() else shutil.copy2)(path, stage / path.name)


def _check(stage, old):
    nightly.validate_snapshot_bundle(stage)
    new = json.loads((stage / 'projection.json').read_bytes())
    if (any(new[k] != old[k] for k in ('snapshot', 'as_of', 'model', 'version', 'worlds'))
            or new['params'] != {**old['params'], 'as_of': old['as_of']}
            or not _valid(_cup(new))
            or {t['team'] for t in _cup(new)['teams']} != {t['team'] for t in _cup(old)['teams']}):
        raise ValueError(f"{old['snapshot']} failed League Cup, cutoff or settings checks")


def repair():
    root = nightly.SNAP_DIR
    jobs = list(plan(root))
    print(f'League Cup · {len(jobs)} dates to rebuild', flush=True)
    if jobs:
        archive, saved = archive_paths([folder for folder, _ in jobs], nightly.ARCHIVE_ROOT)
        for folder, _ in jobs:
            _verify(folder, saved[folder])
        print(f'Verified archive {archive}', flush=True)
        with tempfile.TemporaryDirectory(prefix='.league-cup-', dir=root) as tmp:
            for folder, old in jobs:
                stage = Path(tmp) / folder.name
                _project(folder, old, stage)
                _check(stage, old)
            for folder, _ in jobs:
                _verify(folder, saved[folder])
                publish_snapshot(Path(tmp) / folder.name, folder, nightly.ARCHIVE_ROOT)
    # Also finish a previously interrupted publication before allowing the export.
    if list(plan(root)):
        raise ValueError('League Cup repair is incomplete')
    nightly.write_index()
    track = root / 'track.json'
    if track.is_file():
        from scripts.track_record import build_track
        report = json.loads(track.read_bytes())
        if report['season'] == 2026:
            master = pd.read_pickle(nightly.MASTER_PKL)
            master.attrs = {}
            fresh = build_track(master, root, 2026, report['as_of'])
            atomic_write_files({track: json.dumps(fresh, allow_nan=False).encode()}, nightly.ARCHIVE_ROOT)
    print('League Cup checks passed.', flush=True)
