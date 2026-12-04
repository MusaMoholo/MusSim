# MusSim

Football forecasts, match evidence and club/player analysis for the big-five leagues,
domestic cups and UEFA competitions. MusSim combines a laptop-run Python data/model pipeline
with a static, offline-capable dashboard for phones and computers.

- Personal project: https://github.com/MusaMoholo/MusSim
- PWA: https://musamoholo.github.io/MusSim/

The public repository contains source code and analysis/verification scripts. Collected provider
responses, datasets, generated forecasts, data bundles, machine configuration and local operation
logs are excluded. The hosted PWA contains only interface files; you supply its data by importing
your own bundle. There is no public football-data API or account requirement for browsing the PWA.

## Install the dashboard

On iPhone, open the PWA address in Safari, choose Share → Add to Home Screen, then open the
installed icon. Choose **Offline data & installation → Import data** and select a `.mussim.gz`
bundle from Files/iCloud Drive. Import inside the installed app: Safari and the installed app
may keep separate storage. Browsing works offline after app setup and a successful import.

The same PWA works on a laptop. Each device imports separately. Imported data stays on the device;
keep the source bundle as a backup because browser storage can be cleared. Charts and wide tables
scroll inside their panels. Touch marks show values on the first tap and their linked action on
the second. Live forecasts and Scenario Lab computations remain laptop/Python operations.

Keep MusSim open and the screen unlocked while importing; the app requests a screen wake lock
where supported. New exports contain precompressed records to reduce phone processing and storage.
Imports check the complete bundle but save only new or changed content, reusing existing records.
The previous complete dataset remains available if an update fails. Older bundles remain readable;
an older installation builds the reusable storage layout on its first successful updated import.

## Laptop setup

Use Python3.12 or newer and a virtual environment:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

NumPy and pandas are the numerical dependencies. Node is optional for browser/render checks and
is not needed to run the dashboard. Bring your own retained source data under `data/`; the full
forecast pipeline and data-dependent tests require those inputs. A fresh source clone can build
the static app shell without any datasets or numerical packages.

To run the Python dashboard against retained snapshots:

```sh
.venv/bin/python scripts/serve.py
```

Open `http://127.0.0.1:8765`. Normal snapshot browsing does not fit or simulate the model.

## Nightly → iCloud → PWA

On a Mac with iCloud Drive enabled, run:

```sh
.venv/bin/python scripts/nightly_mussim.py
```

This runs the normal nightly pipeline (catch up every missing date, then project today) and, after success, exports to
**iCloud Drive/MusSim/**. macOS syncs the folder to your other devices. There is no separate manual
export/copy step, and no scheduler is installed by this command. Usual nightly options can follow
the command; `--output` optionally chooses another export destination. Failed/dry runs preserve the last export.

| File | Holds | Changes |
|---|---|---|
| `MusSim-update.mussim.gz` | everything newer than the base (a few MB) | every night |
| `MusSim.mussim.gz` | the complete data, the base | rarely: first run, `--full-export`, or when many dates differ from it |

In each PWA choose **Import data** and select `MusSim-update.mussim.gz`: it is merged over what the
device already holds, so only the newest dates are read. Each update is cumulative, so a device
that missed several nights still needs only the newest one. If the app says it needs the full file
first (a new device, or a new base was written), import `MusSim.mussim.gz` once, then the update.
Update the app itself first (Offline data & installation → Update app) so it understands update files.

The exporter does not recompute dates it has already exported. It reads the files in that folder
(the source of truth, not a hidden cache) to see which dates they hold, then recomputes only the
newest five dates (late results/xG revise the last few days) plus any date whose stored files, or
those of an earlier date of its season, changed, and publishes the difference. A normal night's
export takes about a minute and writes a few MB; rebuilding every date took many minutes and
rewrote 425 MB. When more than 21 dates differ from the base, the next export writes a fresh base
by copying existing records (still not recomputing). `nightly_mussim.py --full-export` does that
on demand; `--recompute-export` ignores the folder and recomputes every date (slow; only after
repairing old data). The first run after upgrading treats the existing `MusSim.mussim.gz` as the
base, verifying its stored-file records once (about 45 s), so phones that already imported it need
only the update.

If a source step fails (for example the FotMob fetch), nightly still projects from the last good
inputs; the wrapper ends with a `!!` summary naming the failed steps so it cannot scroll past unseen.

The wrapper checks destination access before starting nightly. If macOS denies access to the
existing iCloud bundle, allow your terminal app access in System Settings → Privacy & Security
and make the file available locally in Finder. It never deletes an unreadable previous export.
The freshness check can report overdue results while projections continue; the warning remains
in the exported pipeline report. A fixture still without a result 14 days after kickoff (the
source never publishes some lower-league ties) is named in that report instead of counted, so the
step fails only for staleness that a rerun can fix.

To retry a failed export using completed snapshots, without collection or simulation:

```sh
.venv/bin/python scripts/nightly_mussim.py --export-only
```

Exports retain source revisions and historical availability. Every file is staged, verified record
by record and published atomically; a source change during the export aborts it with the previous
files untouched. A replaced base is archived under `~/Football_archive_ops/`; updates are cumulative
and are simply replaced. The laptop retains working inputs for subsequent collection/model runs.

Latest documentation archive: `/private/tmp/Football_archive_incremental_export_dsAa3XkP`.

## Build and publish the static PWA

```sh
.venv/bin/python scripts/export_mussim.py --shell _site --base-path /MusSim/
```

Serve `_site` at `/MusSim/`, or build with `--base-path /` for hosting at a domain root. The build
contains HTML, native JavaScript modules, icons, the web manifest and a service worker. Never put
datasets or `.mussim.gz` bundles in the deployment directory.

GitHub Pages serves the prebuilt shell from the `gh-pages` branch, including `.nojekyll`.
Build app-code changes locally, commit the resulting shell to that branch and push it to publish.
The optional manual Actions workflow is an alternative that requires selecting GitHub Actions
in Pages settings and an account able to run Actions. Data updates go through iCloud imports;
app-code updates go through GitHub Pages. No ChatGPT/work account is used by the dashboard.

## Code map

| Location | Responsibility |
|---|---|
| `scripts/webapp/` | Dashboard, charts, routes, mobile controls and PWA runtime |
| `scripts/dashboard_store.py` and evidence modules | Model-free retained-data services |
| `scripts/export_mussim.py` | Static shell and portable data export |
| `scripts/nightly.py`, `scripts/nightly_mussim.py` | Collection/model orchestration and iCloud export |
| `scripts/projection.py`, `scripts/simulate_season.py` | Forecast worlds and aggregation |
| `scripts/attack_defence_qt.py` | Chance-based strength model |
| `analysis/` | Research, independent audits and browser acceptance scripts |
| `football_common.py` | Shared input handling and team identities |

## Verification

With the required retained inputs available:

```sh
.venv/bin/python scripts/smoke.py
.venv/bin/python scripts/uefa_bracket.py
.venv/bin/python scripts/cup_bracket.py
```

Mobile/offline acceptance includes narrow phones, landscape, both themes, touch interactions,
complete bundle import and checksum/truncation recovery. The renderer and both bracket suites
pass on the retained acceptance inputs. Full smoke currently stops at a pre-existing Scenario Lab
lifecycle catalogue assertion. Historical invalid probabilities remain explicit; no automatic
clamping or historical repair is performed. Retrospective evaluation does not establish a
prospective published track record. Real iPhone installation/storage still requires a device check.
