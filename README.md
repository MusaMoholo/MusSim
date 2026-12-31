# MusSim

Football forecasts, match evidence and club/player analysis for the big-five leagues, domestic
cups and UEFA competitions. A laptop-run Python pipeline collects and models; the **PWA** is the
product: a static, offline-capable app for phones and computers.

- Source: https://github.com/MusaMoholo/MusSim
- App: https://musamoholo.github.io/MusSim/

The repository holds source code and verification scripts. Provider responses, datasets, forecasts,
data bundles and machine configuration are excluded; the hosted app contains only interface files
and you supply data by importing your own bundle. No account or public data API is involved.

## Install and use the app

On iPhone open the app address in Safari, choose Share → Add to Home Screen, then open the installed
icon (import inside the installed app: Safari and the installed app can keep separate storage). The
same app works on a laptop browser. Each device imports separately and browses offline afterwards.

1. **Offline data & installation → Update app** whenever it offers one (new interface code).
2. **Import data**, choose `MusSim.mussim.gz` from Files → iCloud Drive → MusSim, and keep the app
   open and the screen unlocked until it says "Saved through …". The app reads the whole file but
   stores only records it lacks; a failed import keeps the previous data.

Keep the source file as the backup: browser storage can be cleared. Wide tables and charts scroll
inside their panels. Touch marks show values on the first tap and act on the second.

In **Comps → league → Overview**, choose a race under **Columns**. Tap a club for a
points breakdown and **Club form**. Open a fixture, choose **Chances** and select a goal to
replay the score, shots and timeline. **Compare run-ins** opens the rival gap chart.

In **Scenario Lab**, pick results and **Adjust points** for up to six clubs. **Save A & edit B**
copies the case. Change a pick or deduction and compare both outcomes. Save the view
to keep both offline. Comparisons require matching league, snapshot and revision.

**Clubs → Lineups** includes **Usage** and **Partnerships**. Open **Timeline** for pre-match usage.
In **Knockout paths**, pick a round and opponent. Confirmed fixtures open Match Centre.

**Saved views & preferences → Implied odds** controls decimal estimates alongside probabilities.
Use fair odds, turn them off or edit the default margins of 5% for results, 5% for two-way
markets and 15% for season outcomes. The app calculates prices from its own forecasts.

## Nightly → iCloud → app

On a Mac with iCloud Drive:

```sh
.venv/bin/python scripts/nightly_mussim.py
```

This catches up every missing date, projects today and, after success, writes one complete
**`MusSim.mussim.gz`** to iCloud Drive/MusSim (same name each night; nothing else to copy, no
scheduler installed). Then import it in the app. Options: `--export-only` retries an export from
completed snapshots, `--full-export` rewrites the file, `--recompute-export` recomputes every date
(slow, after repairing old data), `--output DIR` chooses another folder.

The file is also the exporter's record of what it has exported: it recomputes the newest five dates
and any date whose sources changed, copies the rest and replaces the file atomically (about 90 s,
425 MB). The replaced file is kept once, verified, in `~/Football_archive_ops/mussim_export_previous/`.
A source failure (for example the FotMob fetch) does not stop projection from the last good
inputs; the run ends with a `!!` line naming failed steps. If macOS denies access to the existing
iCloud file, allow your terminal in System Settings → Privacy & Security.

### One-off League Cup repair

Use only for uncorrected December snapshots. Run once when other data jobs have finished.

```sh
.venv/bin/python scripts/nightly_mussim.py --repair-league-cup
```

This archives and verifies the affected 17–31 December 2026 folders, rebuilds their forecasts
at the original results cutoffs and checks all dates before replacing any. It skips corrected
dates and exports the complete file. **Import data** again. For links pinned to the previous
forecast, choose **Open current revision**.

## Build and publish the app shell

```sh
.venv/bin/python scripts/export_mussim.py --shell _site --base-path /MusSim/
```

The shell is HTML, native JavaScript modules, icons, manifest and service worker, never data. GitHub
Pages serves the prebuilt shell from the `gh-pages` branch (with `.nojekyll`): commit the build there
and push. Data travels through iCloud imports; interface code through Pages.

## Laptop setup (development)

Python 3.12 or newer and a virtual environment:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

NumPy and pandas are the numerical dependencies; Node is optional for render and browser checks.
Retained source data lives under `data/` and is required for the pipeline and data-dependent tests.
To browse retained snapshots on the laptop (not needed for the app): `.venv/bin/python
scripts/serve.py`, then open `http://127.0.0.1:8765`. Browsing never fits or simulates the model.

## Verify

```sh
.venv/bin/python scripts/smoke.py
.venv/bin/python scripts/uefa_bracket.py
.venv/bin/python scripts/cup_bracket.py
.venv/bin/python scripts/check_docs.py
```

Mobile acceptance covers narrow phones, both themes, touch, complete import and checksum/truncation
recovery. Historical invalid probabilities stay explicit and are never clamped. Retrospective
evaluation does not establish a prospective track record.

## Code map

| Location | Responsibility |
|---|---|
| `scripts/webapp/` | App interface, charts, routes and PWA runtime |
| `scripts/export_mussim.py`, `scripts/nightly_mussim.py` | App shell and data export; nightly with iCloud export |
| `scripts/dashboard_store.py` and evidence modules | Model-free retained-data services |
| `scripts/nightly.py`, `scripts/projection.py`, `scripts/simulate_season.py` | Collection, forecast worlds |
| `scripts/attack_defence_qt.py` | Chance-based strength model |
| `analysis/` | Research, independent audits, browser acceptance |
| `football_common.py` | Shared input handling and team identities |
