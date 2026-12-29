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
# Build viewer first
pnpm --filter viewer build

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

1. Dispatch the **Benchmark** workflow on `main` with `record_baseline`
   enabled (`gh workflow run benchmark.yml -f record_baseline=true`).
2. Download the `benchmark-baseline` artifact from the run.
3. Commit the refreshed `tests/benchmark/baseline.json` via a normal PR.

One run is one noisy sample: the slowest of 61 `main` runs took about twice as
long as the fastest. Prefer the per-metric median of many successful `main`
runs, taken from their `benchmark-results` artifacts, and say so in
`environment`. Medians are taken per metric, so they need not add up to one load.

The CI entries keep the older `geometry-pool` value of `firstBatchWaitMs`. The
fast-path wait is only a few milliseconds on FZK-Haus, so a +50% limit on it
would fire on normal runs.

Only the two CI fixtures (FZK-Haus + Snowdon) are refreshed this way; the
BWK-BIM / Holter Tower entries only serve local stress runs. They were
recorded locally on 2026-02-21 and carry no `environment` field.

### Local scratch baselines

To compare your own before/after runs at local machine speed, record and
check against an uncommitted scratch baseline:

```bash
VIEWER_BENCHMARK_FILES="..." pnpm test:benchmark:viewer
BENCHMARK_BASELINE=/tmp/my-baseline.json node scripts/update-benchmark-baseline.mjs
# ...make changes, rerun the benchmark...
BENCHMARK_BASELINE=/tmp/my-baseline.json pnpm benchmark:check
```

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

`.github/workflows/benchmark.yml` runs on PRs that touch performance-relevant
paths: it builds the viewer (production), benchmarks FZK-Haus + Snowdon with
the `viewer-benchmark-ci` Playwright project, and posts the per-metric delta
vs `baseline.json` as a sticky PR comment + step summary. The job is
**advisory** — it reports regressions but never fails the PR (promote to
blocking once runner noise is characterized). `VIEWER_BENCHMARK_ADVISORY=1`
is what keeps the spec's own threshold check from failing the run there.

To reproduce the CI mode locally:

```bash
node scripts/fixtures/fetch-fixtures.mjs "ara3d/AC20-FZK-Haus.ifc"
VIEWER_BENCHMARK_FILES="tests/models/ara3d/AC20-FZK-Haus.ifc" pnpm test:benchmark:viewer:ci
```

This runs headless Chrome with software rendering (`--use-angle=swiftshader`) and is useful for reproducible CI-style timing checks.

## Troubleshooting

**Benchmarks fail with "No baseline available"**:
- Fetch the fixtures you want to baseline, then run `VIEWER_BENCHMARK_FILES="..." pnpm test:benchmark:viewer` and `node scripts/update-benchmark-baseline.mjs` (use `BENCHMARK_BASELINE=...` for a local scratch baseline)

**Performance regressions detected**:
- Check if optimizations broke geometry (mesh count validation)
- Profile WASM with browser DevTools Performance tab
- Compare console logs between baseline and current run

**Geometry correctness warnings**:
- Verify cutouts are visible in FZK-Haus model
- Ensure CSG operations complete successfully
