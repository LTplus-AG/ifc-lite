# Performance Benchmarking Guide

This directory contains performance benchmarks for IFC-Lite geometry processing and rendering.

## Structural GPU count cohorts (#6993)

Set `VIEWER_BENCHMARK_GPU_UPLOADS=1` before running the viewer benchmark to
use per-mesh streaming fragments instead of time-dependent grouping. Each
flush is bounded by mesh count and index volume. The harness pins four
geometry workers (`VIEWER_BENCHMARK_GEOM_WORKERS`, 1-16 or `auto`) and, unless
`VIEWER_BENCHMARK_BATCH_SIZING` is set, fixed-size geometry jobs.
Run both FZK and Snowdon twice with the same build and settings and compare
the GPU allocation and `gpu.staticUpload` count/byte counters. The aggregate
`gpu.writeBytes` also includes mutable table updates and remains scheduling
dependent. Retain device-loss samples as
invalid observations; they cannot establish repeatability.

Count results carry `environment.uploadMode: "count"` and are written to
`benchmark-count-results/`. They describe a different transient upload
workload and cannot establish a latency win. The timing comparison, baseline
writer and cold A/B harness refuse count-mode samples. Normal runs keep the
time-budgeted policy. The viewer URL equivalent is
`?perfTrace=1&geomWorkers=4&perf.benchmarkUploads=1`.

## Quick Start

### Run Default Benchmark

```bash
# Build the viewer and the workspace packages it needs first
pnpm turbo build --filter=@ifc-lite/viewer

# Fetch one small fixture on demand (fixtures come from a GitHub Release,
# see tests/models/manifest.json — the repo no longer uses Git LFS)
node scripts/fixtures/fetch-fixtures.mjs "ara3d/AC20-FZK-Haus.ifc"

# Run a single small benchmark (headed browser for accurate GPU timing)
VIEWER_BENCHMARK_FILES="tests/models/ara3d/AC20-FZK-Haus.ifc" pnpm test:benchmark:viewer
```

### Run Additional Models

```bash
VIEWER_BENCHMARK_FILES="tests/models/ara3d/AC20-FZK-Haus.ifc" pnpm test:benchmark:viewer
```

You can provide a comma-separated list, but only after fetching the exact fixtures you want to test.

### Optional Stress Tests

The largest fixtures are intentionally opt-in because of their download size:

```bash
node scripts/fixtures/fetch-fixtures.mjs "various/O-S1-BWK-BIM architectural - BIM bouwkundig.ifc" "ara3d/ISSUE_053_20181220Holter_Tower_10.ifc"
VIEWER_BENCHMARK_FILES="tests/models/various/O-S1-BWK-BIM architectural - BIM bouwkundig.ifc,tests/models/ara3d/ISSUE_053_20181220Holter_Tower_10.ifc" pnpm test:benchmark:viewer
```

### Check for Regressions

```bash
# After running benchmarks, check against baseline
pnpm benchmark:check
```

On local hardware a check against the committed baseline is not evidence of
anything (the baseline is CI-recorded). Use a
[local scratch baseline](#local-scratch-baselines).

## Test Models

The benchmark suite includes 4 models covering different scenarios:

| Model | Size | Purpose | Key Metrics |
|-------|------|---------|-------------|
| **FZK-Haus** | 2.4MB | Cutout/boolean testing | Window/door openings must be visible |
| **Snowdon Towers** | 8.3MB | Structural elements | Fast loading baseline |
| **BWK-BIM** | 326.8MB | Large architectural | Optional stress test for streaming |
| **Holter Tower** | 169.2MB | Complex geometry | Optional stress test for crash prevention |

For day-to-day work, prefer `FZK-Haus` or `Snowdon Towers`. Reserve `BWK-BIM` and `Holter Tower` for intentional stress testing.

## Baseline Policy: the committed baseline is CI-recorded

The committed `baseline.json` holds numbers recorded on the CI runner
(GitHub-hosted `ubuntu-latest`, headless Chrome, SwiftShader, production
build) so the CI regression check diffs like-for-like. Local machines are a
different speed class — **never commit locally recorded numbers**.

### Refreshing the committed baseline

Only the two CI fixtures (FZK-Haus + Snowdon) are refreshed from CI. The
BWK-BIM / Holter Tower entries only serve local stress runs. They were
recorded locally on 2026-02-21 and carry no `environment` field.

#### Inputs and versions

| Item | Value | Defined in |
|------|-------|------------|
| Model files | the two CI fixtures, verified against their sha256 | `tests/models/manifest.json`, `.github/workflows/benchmark.yml:173-189` |
| Runner | `ubuntu-latest` (a moving label) | `.github/workflows/benchmark.yml:121` |
| Node | major 22 in CI; local range in `engines.node` | `.github/workflows/benchmark.yml:142`, `package.json:160` |
| pnpm | `packageManager` | `package.json:7` |
| Playwright | resolved `@playwright/test` version | `pnpm-lock.yaml:98-100` |
| Rust (only when wasm is built from source) | pinned nightly | `rust-toolchain.toml:2` |
| Browser | the runner's installed Chrome, not pinned | `playwright.config.ts`, project `viewer-benchmark-ci` |
| WASM | prebuilt from npm when the sources match the release, else built | `.github/workflows/benchmark.yml:131-171` |

Result files record the build mode, cache mode and upload mode, but no commit,
tool or browser version (`tests/benchmark/viewer-benchmark.spec.ts`, `result`).
Put the run ids and their commit SHAs in the PR.

#### Single CI run

One run is one noisy sample: the slowest of 61 `main` runs took about twice as
long as the fastest. Use it when a metric's meaning or route changed and older
runs no longer compare.

1. Dispatch the workflow on `main`
   (`.github/workflows/benchmark.yml:89-97`):

   ```bash
   gh workflow run benchmark.yml --ref main -f record_baseline=true
   ```

2. Download the baseline it produced
   (`.github/workflows/benchmark.yml:291-308`) and copy it into place:

   ```bash
   RUN_ID=...   # from: gh run list --workflow=benchmark.yml --event workflow_dispatch
   OUT=$(mktemp -d)
   gh run download "$RUN_ID" -n benchmark-baseline -D "$OUT"
   cp "$OUT/baseline.json" tests/benchmark/baseline.json
   ```

#### CI median (preferred)

Take the per-metric median of many successful `main` runs. Medians are taken
per metric, so they need not add up to one load. The workflow does not compute
a median and the repository has no script for it, so the block below does. It
writes median result files to a temporary directory and lets
`update-benchmark-baseline.mjs` write the baseline.

1. List candidate runs, then pick runs whose commits you want to represent.
   Exclude runs from before a change to the harness, a fixture or a metric.
   Result artifacts are kept for 30 days
   (`.github/workflows/benchmark.yml:265-276`).

   ```bash
   gh run list --workflow=benchmark.yml --branch main --event push \
     --status success --limit 100 --json databaseId,headSha,createdAt
   ```

2. Download each chosen run into its own directory:

   ```bash
   export WORK=$(mktemp -d)
   for id in RUN_ID_1 RUN_ID_2; do   # replace with the chosen ids
     gh run download "$id" -n benchmark-results -D "$WORK/runs/$id"
   done
   ```

3. From the repository root, compute the medians and write the baseline. The
   block skips samples that lost their GPU device and non-production builds,
   and takes `firstBatchWaitMs` from `geometry-pool` samples only:

   ```bash
   node --input-type=module <<'NODE'
   import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
   import { execFileSync } from 'node:child_process';
   import { join, basename } from 'node:path';
   import { firstBatchSource } from './scripts/lib/benchmark-first-batch.js';

   const work = process.env.WORK;
   if (!work) throw new Error('set WORK to the download directory');
   const wanted = ['AC20-FZK-Haus.ifc', '01_Snowdon_Towers_Sample_Structural(1).ifc'];
   const samples = readdirSync(join(work, 'runs'), { recursive: true })
     .filter((p) => /^viewer-.*\.json$/.test(basename(p)))
     .map((p) => ({ run: p.split(/[\\/]/)[0], ...JSON.parse(readFileSync(join(work, 'runs', p), 'utf8')) }))
     .filter((s) => s.gpuHealth?.contaminated !== true && s.environment?.buildMode === 'production');
   const median = (values) => {
     const v = [...values].sort((a, b) => a - b);
     return (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2;
   };
   mkdirSync(join(work, 'median'));
   const used = [];
   wanted.forEach((file, i) => {
     const set = samples.filter((s) => s.file === file)
       .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
     if (set.length === 0) throw new Error(`no usable sample for ${file}`);
     const last = set.at(-1);
     const metrics = { ...last.metrics };
     let source = 'not-applicable';
     for (const key of Object.keys(metrics)) {
       const pool = key === 'firstBatchWaitMs'
         ? set.filter((s) => firstBatchSource(s) === 'geometry-pool') : set;
       const values = pool.map((s) => s.metrics[key]).filter((v) => typeof v === 'number');
       if (values.length) metrics[key] = median(values);
       if (key === 'firstBatchWaitMs' && values.length) source = 'geometry-pool';
     }
     writeFileSync(join(work, 'median', `viewer-${i}.json`),
       JSON.stringify({ ...last, firstBatchWaitSource: source, metrics }));
     used.push(...set);
     console.log(`${file}: ${set.length} samples`);
   });
   const days = used.map((s) => s.timestamp.slice(0, 10)).sort();
   const environment = 'github-actions ubuntu-latest, viewer-benchmark-ci (headless Chrome, SwiftShader ANGLE), ' +
     `production build; per-metric median of ${new Set(used.map((s) => s.run)).size} main push runs, ` +
     `${days[0]} to ${days.at(-1)}`;
   execFileSync('node', ['scripts/update-benchmark-baseline.mjs', '--environment', environment], {
     stdio: 'inherit',
     env: { ...process.env, BENCHMARK_RESULTS_DIR: join(work, 'median') },
   });
   NODE
   ```

   If no sample of a model used the `geometry-pool` route, the previous
   `firstBatchWaitMs` is kept (`scripts/update-benchmark-baseline.mjs:92-97`).
   The fast-path wait is only a few milliseconds on FZK-Haus, so a +50% limit
   on it would fire on normal runs.

#### Regenerate, check and review

For timing-only changes, keep the diff to `tests/benchmark/baseline.json`
and go straight to the checks below.

If a code change explains a new mesh or entity count, verify the affected
geometry first. Start the refresh branch from freshly fetched main that
includes the measured commit. Commit the reviewed baseline locally, then
import the latest successful viewer run against that commit. The importer
reads the baseline from Git, so an unstaged or staged edit alone has no effect.

```bash
git commit -m "Refresh verified viewer coverage" -- tests/benchmark/baseline.json
python3 scripts/docs/refresh-viewer-ci.py --ref HEAD
pnpm docs:generate
python3 scripts/docs/refresh-viewer-ci.py --ref HEAD --check
```

If the new run does not match the reviewed counts, stop and investigate.
Include the updated `apps/landing/viewer-ci.json` and regenerated
`docs/guide/performance.md` in the same PR as the baseline. Review the full
branch diff against main, including the local baseline commit.

Run these checks for both paths.

```bash
pnpm docs:check-generated   # must report every region up to date
node --test scripts/update-benchmark-baseline.test.mjs scripts/check-benchmark-regression.test.mjs
git diff --stat origin/main
```

Before opening the PR, check that:

- only the two CI entries in the baseline changed, and each `environment` names the source and,
  for a median, the run count and date range;
- `totalMeshes` and `entityCount` changes are explained by a code change, since
  they are correctness counts, not timings;
- no number was typed or edited by hand.

### Viewer measurements for publication

The landing page and performance guide share `apps/landing/viewer-ci.json`.
Use Python 3 and authenticated GitHub CLI access to Actions artifacts.
Before a release, fetch main and check for a newer successful viewer run.

```bash
git fetch origin main
python3 scripts/docs/refresh-viewer-ci.py --check
```

If the snapshot differs, run the script without `--check`, then run
`pnpm docs:generate` and `pnpm docs:check-generated`. Review the JSON and
the guide together before publishing. A failed verification blocks refresh.
Never fill a missing measurement from a regression baseline or a previous run.

The importer checks the attempt, artifact digest, fixture manifest and
production environment. Both models must have rendered with the expected
mesh counts. Each record must explicitly report `gpuHealth.contaminated: false`.
A recovered canvas after device loss still disqualifies the entire pair.
First geometry and total load are elapsed times from load start,
not additive phases. A single run describes that build on the CI runner.
Use matched repeated measurements for comparative claims.

### Local reference runs

A local reference answers "how fast is this machine", and is not comparable
with the CI median. It needs a display and an installed Google Chrome: the
`viewer-benchmark` project is headed, uses the `chrome` channel and default
ANGLE (`playwright.config.ts`, project `viewer-benchmark`).

```bash
pnpm install --frozen-lockfile
pnpm build:wasm                 # or: pnpm build:wasm:fetch (no Rust; published wasm, not your rust/ edits)
node scripts/fixtures/fetch-fixtures.mjs "ara3d/AC20-FZK-Haus.ifc" "various/01_Snowdon_Towers_Sample_Structural(1).ifc"
node scripts/fixtures/fetch-fixtures.mjs --check "ara3d/AC20-FZK-Haus.ifc" "various/01_Snowdon_Towers_Sample_Structural(1).ifc"
pnpm turbo build --filter=@ifc-lite/viewer
export VIEWER_BENCHMARK_FILES="tests/models/ara3d/AC20-FZK-Haus.ifc,tests/models/various/01_Snowdon_Towers_Sample_Structural(1).ifc"
pnpm exec playwright test tests/benchmark/viewer-benchmark.spec.ts --project=viewer-benchmark --list   # lists, runs nothing
```

A server already listening on port 3000 is reused, even one from another
checkout; set `PLAYWRIGHT_PORT` to avoid that (`playwright.config.ts:12-18`).
Record the commit, machine, OS and `node -v`, `pnpm -v` and Chrome versions
with the results.

### Local scratch baselines

To compare your own before/after runs at local machine speed, record and
check against an uncommitted scratch baseline. After the setup above:

```bash
export VIEWER_BENCHMARK_BUILD_MODE=production   # label only; recorded as "dev" otherwise
export VIEWER_BENCHMARK_ADVISORY=1   # the spec's own thresholds read the committed baseline
export BENCHMARK_BASELINE="$(mktemp -d)/baseline.json"
rm -f tests/benchmark/benchmark-results/viewer-*.json   # old results would be merged in
pnpm test:benchmark:viewer
node scripts/update-benchmark-baseline.mjs
# ...make changes, rebuild...
rm -f tests/benchmark/benchmark-results/viewer-*.json
pnpm test:benchmark:viewer
pnpm benchmark:check
```

`pnpm benchmark:baseline` builds and runs the benchmark but writes no baseline
(`package.json:124`).

## Archived engine comparison

`apps/landing/bench-data.json` and its generated rows are retained for research.
They are excluded from the public viewer results. The historical engines
counted products differently, so the timings cannot establish a speed ranking.

The measuring harness is **not in this repository**. `bench-data.json` names it
in `meta.methodology`: `louistrue/profiling`, branch
`apples-to-apples-with-native`, with the commit used. Take its commands from
that commit. No script here converts its output to `bench-data.json`; produce
the file with a script and keep that script and the raw runs with the harness.
If that is not possible, do not refresh.

A refresh is apples-to-apples only if:

- every column is measured again on one machine, with `meta.hardware`,
  `meta.recorded` and the exact version of each engine in `meta.engines`;
- all engines get the same files (record a sha256 per file) and the same
  exclude sets, with one cold run per file, as the page states;
- both WebAssembly engines are timed up to per-element, JS-readable vertices
  (parse + geometry, in seconds), as `meta.methodology` describes;
- both IFClite entries name the same release, and the model with id `i053`
  stays (`facts.ts:52-56` fails the build otherwise);
- the difference in boolean handling (exact against approximate) stays stated.

The `ifcopenshell`, `iosmax` and `ios1c` values were published by a third party
from other hardware. They are not rendered in the table
(`generate-docs-sections.mjs:249`); do not compare them with the other columns.
`size` matches the manifest byte count divided by 1024 × 1024 for the files
whose names match. Some names in `bench-data.json` are not in
`tests/models/manifest.json`, so confirm those inputs by hash.

Then regenerate and check:

```bash
pnpm docs:generate
pnpm docs:check-generated
pnpm --filter @ifc-lite/landing typecheck
pnpm --filter @ifc-lite/landing test
```

Review that the diff is `bench-data.json` plus the generated rows, and read the
rendered page. Some wording is typed, not derived: the thread counts and "one
cold run" (`apps/landing/src/content/sheet-index.html:59-62`,
`apps/landing/src/content/stops/1-city.html`).

## Metrics Captured

Primary metrics captured in the current benchmark log format:

- **firstBatchWaitMs**: Time to the first batch received by the load. Normal
  loads count from `geometry.pool` start; a fast-path load counts from the
  fast-path claim (the spare worker may already have done work since the file
  pick). Those origins measure different intervals and are compared only with
  baselines carrying the same `firstBatchWaitSource`. Loads with no worker pool
  report this metric as not applicable. Existing baseline entries without a
  source default to `geometry-pool`; fast-path readings therefore remain
  un-compared until a baseline is refreshed with a fast-path reading.
  `firstVisibleGeometryMs` remains the separate user-visible milestone.
- **totalWallClockMs**: End-to-end load time for the model
- **totalMeshes**: Total mesh count (geometry correctness check)
- **fileSizeMB**: Model size used for comparisons
- **wasmWaitMs**: Total WASM processing wait time during geometry streaming
- **entityScanMs**: Fast entity scanning time
- **dataModelParseMs**: Data model parse time

Each result JSON also carries two #6993 blocks:

- **`gpuHealth`**: whether the sample lost its WebGPU device. `contaminated`
  is true when the renderer's device was lost (`gpu.deviceLost`, or the
  renderer's `[WebGPU] Device lost` line with any reason, including `destroyed`) or
  replaced by its own renderer (`gpu.deviceReplacements`, the recovery path
  that re-uploads the scene; two live renderers are not a replacement). The counters are session totals, so a loss before the load window
  opens counts too. `benchmark:check` excludes a contaminated sample instead
  of comparing it and says so at the top of the report; when every model is
  contaminated it reports "No verdict" and exits 0, because a runner's lost
  GPU is not a harness fault. `update-benchmark-baseline.mjs` never records
  one (all contaminated: every previous entry is kept, exit 0), and the
  cold A/B (`scripts/perf/browser-cold-ab.mts`) records it as a failed sample.
  Uncaptured errors and Dawn `Instance reference no longer exists` lines are
  always retained as evidence, even alongside a device-loss witness; they do
  not independently contaminate a sample. The message alone does not identify
  the affected device. In particular,
  `reason: destroyed` does not prove application teardown: Chromium also
  destroys devices when its GPU channel fails (#7655).
- **`interactionCommits`**: React commits caused by one hierarchy-row select,
  one pointer move onto the viewport centre and opening the Lens panel, each
  measured from a quiet page to the next quiet point after every timing has
  been taken. These counts repeat exactly between runs; per-load
  `react.commits` does not.

The loss is frequent on software GPUs. In the 20 main-branch Benchmark runs
before 2026-10-11 on GitHub's ubuntu SwiftShader runner, FZK-Haus lost its
device in 11, Snowdon in 15, and both in 8, so until #7164's root cause is
fixed each fixture is compared in only about half the runs. Locally on WSL
SwiftShader, FZK lost it in 7 of 9 fresh-page loads and Snowdon in none of 4;
refusing WebGL in the page (FZK shows a WebGL minimap) still lost it in 1 of
4, so the minimap is not the whole cause.

The #7655 isolated reproduction traced a failure to the launch configuration:
`--use-vulkan=swiftshader` selected the WebGPU backend while default ANGLE
failed to open an X display. Acquiring a canvas texture then failed Chromium's
shared-image allocation and closed the GPU channel. Selecting
`--use-angle=swiftshader` as well preserves pipeline creation, queue completion
and exact GPU-buffer readback. The renderer now distinguishes intentional
teardown by ownership lifetime, so browser-initiated destruction is recovered
and counted. Historical loss counts that excluded every `destroyed` reason
can undercount failures; they are not proof of healthy GPU execution.

Before selecting a file the BeginFrame rig waits for the empty viewport to
validate its opaque and transparent quantized pipelines (#13694). Otherwise a
fragment can upload as f32 while validation is pending and force a second
upload when the scene finalizes. Schema 3 records `quantizedReady` per attempt.
A failed probe fails the run. Normal viewer startup still defers compilation.
The measurement includes file selection, all geometry uploads and finalization.
Historical schema 2 artifacts lack this preparation step. Keep them separate
from schema 3 when comparing cohorts.

To investigate upload variability locally, set `FRAME_UPLOAD_TRACE=1` when
running `pnpm test:benchmark:frames`. Each streaming load writes a separate
`*.uploads.json` beside the results. Each write records its frame index, byte
count and index into `sites`. Compare the site totals by usage, buffer label
and caller on the same viewer build, alongside the renderer's `finalize`
counters for assembled and rebuilt batches. Both normal and diagnostic
recordings start the 30-frame idle window after observing `scene.finalize`.
Each subsequent presentation restarts the window. Only writes from joined frames count,
including between-frame writes attributed to the next frame. Stack capture
changes the workload, so these runs are ineligible for the ratchet.

The `Browser frames (deterministic rig)` workflow has explicit dispatch modes:
`instance` runs the isolated original/fixed comparison; `diagnostic-frames`
captures device identities, browser stderr and streaming upload sites.
`qualification-frames` runs
five normal FZK/Snowdon cohorts against one build and retains every attempt.
Diagnostic frame output is rejected by performance admission. The isolated
probe is `scripts/perf/diagnostics/swiftshader-instance.mts`; it requires the
Playwright headless shell and no viewer build or IFC fixture. See the initial
[hosted reproduction](https://github.com/LTplus-AG/ifc-lite/actions/runs/39803660353).

## Geometry Correctness Validation

The benchmark suite includes mesh count validation to detect geometry regressions:

- **Expected mesh counts** are defined in `viewer-benchmark.spec.ts`
- **Tolerance**: a count more than 5% below the expected value is flagged
- **Warning only**: the check logs a warning (may indicate missing cutouts); it does not fail the run, and a higher count is not flagged

## Performance Targets

This guide fixes no targets. The committed CI numbers are in `baseline.json`.
For current figures, see the [performance guide](../../docs/guide/performance.md).

## CI Integration

`.github/workflows/benchmark.yml` runs on pushes to `main` that touch
performance-relevant paths, weekly, on manual dispatch, and on non-draft PRs
carrying the `ci:benchmark` label (`.github/workflows/benchmark.yml:30-117`).
It builds the viewer (production), benchmarks FZK-Haus + Snowdon with the
`viewer-benchmark-ci` Playwright project, and writes the per-metric delta vs
`baseline.json` to the step summary, plus a sticky comment on PRs. Regressions
are **advisory**, but a harness fault (no baseline to compare with, or a lost
metric) fails the job (`scripts/check-benchmark-regression.js`, `main`).
`VIEWER_BENCHMARK_ADVISORY=1` is what keeps the spec's own threshold check from
failing the run there.

To reproduce the CI mode locally:

```bash
node scripts/fixtures/fetch-fixtures.mjs "ara3d/AC20-FZK-Haus.ifc"
VIEWER_BENCHMARK_FILES="tests/models/ara3d/AC20-FZK-Haus.ifc" pnpm test:benchmark:viewer:ci
```

This runs headless Chrome with software rendering (`--use-angle=swiftshader`) and is useful for reproducible CI-style timing checks.

## Troubleshooting

**Benchmarks fail with "No baseline available"**:
- The file `BENCHMARK_BASELINE` points to (default `baseline.json`) does not exist. Record one as in [Local scratch baselines](#local-scratch-baselines)

**Performance regressions detected**:
- Check if optimizations broke geometry (mesh count validation)
- Profile WASM with browser DevTools Performance tab
- Compare console logs between baseline and current run

**Geometry correctness warnings**:
- Verify cutouts are visible in FZK-Haus model
- Ensure CSG operations complete successfully
