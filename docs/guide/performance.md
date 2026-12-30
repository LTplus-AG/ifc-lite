# Performance

IFClite is designed to be fast and lightweight. This page covers bundle size, parsing speed, rendering performance, and how the architecture keeps things efficient.

## Inspect GPU pass timing

The viewer's `?perf.gpuFrameTiming=1` flag enables timestamp queries on the
actual renderer device. Its existing `__ifc_lite_render_stats__()` diagnostic
includes `gpuTiming`: resolved per-pass samples, mode, dropped history, skipped
frames, errors, and a resource epoch. Samples are bounded and asynchronous;
frames arriving during readback are skipped. `unsupported` carries no fabricated
GPU duration. Queue completion latency remains a separate measurement.

SDK consumers can call `renderer.setGpuFrameTiming(true)` and
`renderer.getGpuFrameTiming()`; see the renderer package README. Device loss
clears previous samples and cancels pending readback before loss observers run.
Recovery preserves the setting and advances the epoch. Turn timing off to free
its query and readback resources. Instrumentation changes the workload, so use
the same setting when comparing measurements.

`__ifc_lite_render_stats__().gpu.renderTargets` (SDK:
`renderer.getRenderTargetBytes()`) reports the screen-sized attachments the
renderer holds, by owner: the multisampled main-pass colour, object-id and depth
surfaces, the GPU picker's targets (allocated on the first GPU pick), the
post-pass targets, and the shadow map. `gpu.total` stays the geometry sum. The
figures come from texture descriptors, so they are a lower bound on what the
driver allocates, and the canvas swap chain is not included.

## Bundle Size

The client-side engine (parser, exact CSG geometry kernel and the built-in exporters) ships as one WASM module, `packages/wasm/pkg/ifc-lite_bg.wasm`. The engine module's raw size is held by the `bundle/engine-wasm-bytes` ceiling in `tests/perf-ratchets/bundle.json` (see [Perf ratchet ceilings](#perf-ratchet-ceilings)), and the ratchet report lists its brotli size beside it. It is loaded once, lazily, and cached by the browser. The Rhino `.3dm` and CityJSON exporters are the exception: `exportRhinoScene` and `exportCityJson` load a second module, `@ifc-lite/wasm/rhino` (`packages/wasm/pkg-rhino/`), on first use, and that ceiling does not cover it. GeoParquet export (`exportGeoParquet`) likewise loads its own module, `@ifc-lite/wasm/geoparquet` (`packages/wasm/pkg-geoparquet/`). Optional heavyweight features stay out of the bundle: DuckDB-WASM for SQL queries is only downloaded on the first `sql()` call, and only if you install it.

You can reproduce the measurement with `scripts/measure-bundle-size.sh`.

## Parsing and Geometry

The streaming pipeline processes geometry in batches, so the first triangles appear on screen while the rest of the file is still being meshed. The batch size scales with file size (from about 100 meshes for small files up to a few thousand for very large ones) to balance first-paint latency against per-batch overhead.

Two properties of the pipeline dominate throughput:

- **Entity scanning is SIMD-accelerated** (memchr-based) in Rust, so the STEP walk itself is rarely the bottleneck on geometry-heavy files.
- **Exact CSG void-cutting is the dominant geometry cost** on models with many openings. IFClite uses one exact cut per opening; per-element budgets and watchdogs keep pathological models from hanging the pipeline.

### Viewer Benchmark Reference

These numbers are stamped from the committed benchmark baseline so they cannot drift from what CI actually records. The two largest fixtures are optional stress tests and should be fetched on demand.

<!-- BEGIN GENERATED: perf-numbers -->
| Model | File size | Entities | Meshes | Total load | Recorded |
|-------|-----------|----------|--------|-----------|----------|
| AC20-FZK-Haus | 2.4 MB | 44,249 | 317 | 1.5 s | 2026-12-28 |
| 01_Snowdon_Towers_Sample_Structural(1) | 8.3 MB | 147,142 | 17,380 | 2.9 s | 2026-12-28 |
| ISSUE_053_20181220Holter_Tower_10 | 169.2 MB | 2,807,815 | 108,551 | 11.0 s | 2026-02-21 |
| O-S1-BWK-BIM architectural - BIM bouwkundig | 326.8 MB | 4,411,807 | 39,146 | 11.9 s | 2026-02-21 |

Source: `tests/benchmark/baseline.json`, the committed viewer-benchmark regression baseline. Rows recorded on 2026-12-28 come from the CI runner (GitHub Actions `ubuntu-latest`, headless Chrome + SwiftShader, production build); the other rows are reference runs on faster local hardware, so the two groups are not directly comparable. Refresh with `pnpm docs:generate` after recording a new baseline.
<!-- END GENERATED: perf-numbers -->

## WASM-to-GPU Transfer Pipeline

The rendering pipeline minimizes unnecessary copies between WASM, workers, and the GPU:

- **Typed-array extraction and worker transfer**: WASM mesh getters copy geometry buffers into JS typed arrays (`Float32Array` / `Uint32Array`), which worker pools transfer to the main thread via `ArrayBuffer` transfer lists without extra copying
- **Direct GPU buffer upload**: `@ifc-lite/renderer` uploads those buffers to WebGPU with `queue.writeBuffer` (a CPU-to-GPU copy, not a zero-copy mapping), and opt-in compact GPU records (`@ifc-lite/geometry/compact`) quantize flat vertices into 12-byte records to cut transfer and upload volume further; measured load times are in the [benchmark table](#viewer-benchmark-reference)

## On-Demand Property Extraction

When using `@ifc-lite/parser` in the browser, properties are not all parsed upfront. Instead:

- Properties and quantities are extracted lazily when you access them
- The initial parse skips expensive property table building
- Large files stream geometry while data loads in the background
- This keeps the UI responsive even for very large models

## Architecture Choices That Matter

These design decisions have the biggest impact on performance:

- **Streaming first**: Geometry is parsed and rendered incrementally. You see the model building up, not a loading spinner followed by everything at once.
- **Web Workers**: When the browser supports cross-origin isolation and SharedArrayBuffer, the data model parses in a dedicated Web Worker; it only falls back to the main thread when SharedArrayBuffer is unavailable. Geometry is meshed by a pool of workers for files of any size, with the pool size chosen by job count and available memory rather than a fixed file-size threshold.
- **Columnar storage**: Data is stored by type (IDs, types, names as separate arrays) for cache-efficient access patterns.
- **Zero-copy ArrayBuffer transfer**: Buffers are transferred between worker and main thread, not copied.

Worker tracing must publish before terminal messages: the main thread may
terminate a worker as soon as its completion event arrives. A
`createWorkerTraceHost` handler calls `flush(completedSpanName)` before sending
that event to complete and publish its named span along with pending counters.
Plain `flush()` publishes only spans that have already ended. The geometry
prepass follows this contract so its scan remains visible in load traces.

Worker trace factories also accept `endpoint: () => self` for sender-side
message accounting. Each thread publishes `msg.worker.out.transferBytes`
from its actual transfer lists before buffers detach and before the host can
terminate it. Received buffer bytes alone cannot distinguish transfers from
clones; structured-clone byte counts remain estimates. Parser WASM scans
report typed-array ingress through the same counter registry, while an
entity-index handoff avoids that scan.

Timing consumers check every present upload-mode declaration; a timed
environment tag cannot override a legacy count declaration in imported data.

Structural GPU cohorts can enable `?perf.benchmarkUploads=1` before loading a
model. The viewer then calls `SceneContents.flushPending` with its optional
`deterministicUploads` argument: each mesh produces its own streaming fragment,
and each frame is bounded by mesh count and index volume. This removes arrival
timing from fragment grouping. The ordinary time-budgeted policy remains the
default. Count cohorts have a different transient upload workload, so their
latency metrics cannot be compared with timing runs or recorded as a timing
baseline. Device-loss samples still require the existing contamination checks.

When a device is replaced during a load, the viewer retries retained source
geometry and pending instanced shards even if no later source update arrives.
A stream that ends while the device is absent is finalized after recovery.
Already uploaded streaming fragments can recover when their original CPU owners
remain retained. Replacement pipelines and geometry are staged before the device
becomes available to frame or stream-end consumers; the pending cursor resumes
once after that commit. A source clear, replacement, active finalizer or released
CPU geometry prevents this retained-stream recovery. With performance tracing
enabled, `gpu.recovery.outcome.*` counters and a categorical recovery console
message record the actual result, even when the load span has already ended.
Queued moves, rotations, colours, removals and remeshed slots also retry.
Independent annotation, alignment and grid lines, annotation fills and texts
retain their CPU inputs for the same recovery retry. A failed symbolic upload
is contained and its partial GPU layer is cleared instead of unmounting the
viewport.
Recovery restores renderability; a device-loss run remains contaminated and
cannot serve as a timing baseline.

## Client vs Server Performance

| | Client (WASM) | Server (Rust) |
|---|---|---|
| **Threading** | Web Workers (data-model worker, geometry worker pool) | Multi-threaded (Rayon) |
| **Memory** | WASM 4 GB limit | System RAM |
| **Caching** | Browser IndexedDB | Content-addressable disk cache |
| **Format** | Raw geometry | Apache Parquet (much smaller than JSON) |
| **Best for** | Privacy, offline, simple apps | Teams, large files, production |

For large files or team scenarios, the server processes everything in parallel and caches the result. Repeat visits skip parsing entirely.

## Running Benchmarks

You can run the benchmarks on your own hardware. Fixtures are fetched on demand from a GitHub Release (see `tests/models/manifest.json`; the repo no longer uses Git LFS):

```bash
pnpm --filter @ifc-lite/viewer build
node scripts/fixtures/fetch-fixtures.mjs "ara3d/AC20-FZK-Haus.ifc"
VIEWER_BENCHMARK_FILES="tests/models/ara3d/AC20-FZK-Haus.ifc" pnpm test:benchmark:viewer
```

For the large stress fixtures such as `BWK-BIM` and `Holter Tower`, fetch those files explicitly before running the benchmark suite:

```bash
node scripts/fixtures/fetch-fixtures.mjs "various/O-S1-BWK-BIM architectural - BIM bouwkundig.ifc" "ara3d/ISSUE_053_20181220Holter_Tower_10.ifc"
```

Results are saved to `tests/benchmark/benchmark-results/` with automatic regression detection. See the [benchmark README](https://github.com/LTplus-AG/ifc-lite/tree/main/tests/benchmark) for details on test models, metrics, and CI integration.

## Perf ratchet ceilings

Some performance numbers are deterministic enough to block a merge on: byte sizes, structural counts, instruction counts. Those are held by a ratchet. Each family keeps its ceilings in `tests/perf-ratchets/<family>.json`, and the `Perf ratchet ceilings` job in `test.yml` fails a PR when a measured value goes above its ceiling plus tolerance. Families: `native-instructions` and `native-instructions-large` hold callgrind instruction counts per pipeline phase of ifc-lite's own code (`scripts/perf/instructions.sh`, tolerance 0.05%; the self cost of the probe binary's functions, without libc and the other system libraries, whose string routines retire an alignment-dependent number of instructions, so binary layout alone moved the old whole-process counts; those are still reported as information) for FZK-Haus (every Rust-affecting PR) and ISSUE_129 (daily lowering job only, about 2.5 minutes under callgrind); they gate kernel and parse work, not scheduling or browser effects. `browser-frames` holds the repeatable rows of the nightly frame rig (below). The first family is `bundle`: the raw size of the engine WASM (`engine-wasm-bytes`), of the viewer's main entry chunk (`viewer-entry-js-bytes`), of every JS file `index.html` loads eagerly (`viewer-eager-js-bytes`) and of the parser worker's own chunk, which every cold load fetches before it can parse (`viewer-parser-worker-js-bytes`). The brotli sizes (quality 11) are reported beside them, not gated.

**Reading a ceiling.** Each entry has an `id`, the `metric` it measures, the `ceiling`, a `tolerance`, and `provenance` (the `main` commit and time it was measured at). An `exact` tolerance means any rise fails, which is used for structural counts. A `relative` tolerance of `0.005` allows up to 0.5% above the ceiling; the raw byte metrics use `0.001` (0.1%). That band is total slack, not a per-PR allowance: the ceiling does not move when a PR lands inside it, so several small rises still fail once together they cross it. When the check fails, the job summary (and a sticky PR comment) shows a table of every metric that moved, with ceiling, allowed maximum, measured value and the change.

**Lowering is automatic.** `.github/workflows/perf-ratchet-lower.yml` rebuilds and measures `main` daily. The lowering target is the measurement multiplied by `1 + headroom`, rounded down to whole bytes for `unit: "bytes"`. Set the optional `headroom` field on a ceiling entry to a fraction from 0 up to (but excluding) 1. The default is `0.005` (0.5%) for byte metrics with relative tolerance. Exact-tolerance entries and other units, including instruction counts, default to zero. The job proposes a lower ceiling only if the target is below the current one and, for a relative metric, the drop clears the existing tolerance band. The first lowering from a ceiling set directly to a measurement requires `main` to shrink below that ceiling by about headroom plus tolerance. That is about 0.6% for the bundle metrics with 0.1% tolerance and the default headroom; `bundle/engine-wasm-bytes` sets `headroom` to `0.01`, so its first lowering needs about 1.1%. Once a ceiling includes headroom, each further lowering with the same settings requires only a tolerance-sized drop from the previous measurement, subject to rounding. The judge still applies tolerance to the committed ceiling. After lowering with 0.5% headroom and 0.1% tolerance, growth of up to about 0.6% over the measured `main` fits. Larger jumps fail.

The job opens or updates one PR listing the old and new ceilings. The PR references no issue because the `PERF_RATCHET_PAT` account is in `exemptLogins` in `scripts/issue-queue.config.json`. A ceiling's history is its `provenance` plus `git log -- tests/perf-ratchets`. If a later run qualifies no ceiling for lowering, it closes the open lowering PR. Ceiling changes batch normally. The queue checks the ceiling against the combined tree at the batch tip and bisects the batch if a check fails.

The job opens PRs with the repository secret `PERF_RATCHET_PAT`, never `GITHUB_TOKEN`, because PRs that token creates do not start CI. It also never uses `RELEASE_PAT`, because RELEASE.md requires the release account to be used by nothing else. To set it up, create a fine-grained PAT from an account separate from the `RELEASE_PAT` account and listed in `exemptLogins` (today the maintainer, `louistrue`). Scope it to this repository only, with **Contents: Read and write** and **Pull requests: Read and write**. **Workflows: Read and write** is also needed when the lowering branch, which is reset onto `main`, carries workflow changes. Store it as `PERF_RATCHET_PAT`. Without it, the job still measures and lowers. It writes the old-to-new table to its summary, uploads the lowered files as the `perf-ratchet-lowered-ceilings` artifact, warns that no PR was opened, and stays green.

**Raising is a human decision.** If a PR has to grow a metric, edit the entry in `tests/perf-ratchets/<family>.json` in that PR: set `ceiling` to the new measured value and `provenance` to the commit you measured, and justify the cost in the PR description (what grew, why it is worth it, what was tried to avoid it). Never widen `tolerance` to make a breach pass. Reproduce the CI measurement locally with:

```bash
git fetch origin refs/pull/<N>/merge && git switch --detach FETCH_HEAD   # the tree a PR run builds
pnpm build:wasm
env -u VERCEL_GIT_COMMIT_SHA GITHUB_SHA=$(git rev-parse HEAD) VITE_LLM_FREE_MODELS=openai/gpt-4o-mini pnpm build:e2e
node scripts/perf-ratchet/measure-bundle.mjs --out /tmp/bundle.json
node scripts/perf-ratchet/perf-ratchet.mjs check --measured /tmp/bundle.json
git switch -
```

Measure the PR's merge ref, not the branch: CI builds the PR merged into `main`, and a branch on an older base can read several KB low (#13716). A queue batch adds the PRs queued before it. `vite.config.ts` inlines the first 12 characters of `VERCEL_GIT_COMMIT_SHA` or `GITHUB_SHA` (else `dev`), and `test.yml` sets `VITE_LLM_FREE_MODELS` for every job, which the viewer inlines too. Unset any other `VITE_*` variables. With that, the viewer's raw byte counts match CI's. The engine WASM can still differ slightly if the local Rust toolchain is not CI's.

**Why the bundle is gated raw, not brotli (#7007).** Raw bytes of the viewer JS repeat exactly: three clean builds of one tree, and CI re-runs of one commit, give the same raw size for every eager file. Brotli-11 of the entry chunk (about 4.4 MB when #7007 measured it) does not. Swapping only the 24-character build timestamp that `vite.config.ts` bakes in (`__BUILD_DATE__`, same length, nothing else changed) moves its brotli size by up to about 0.5%, the width of the old band. Every build has a new timestamp, and any real edit perturbs the compressor the same way, so a brotli gate on this JS fails or passes on compressor luck. A raw gate has no noise, so its 0.1% band is only slack for small growth, not a noise allowance. The brotli sizes are still measured and listed under "Informational, not gated" in the report (`informational` in the measured JSON). The engine WASM embeds no timestamp but is gated raw for the same reason: CI measured edits that left its raw size unchanged moving its brotli size by more than the headroom `main` had left (the ledger entry in `scripts/perf/README.md` has the numbers). Its brotli size stays in the report, because `wasm-opt` can shrink the raw file while growing the transfer size, and a reviewer should see that trade.

**When `viewer-eager-js-bytes` fails.** That metric is the total raw size of every JS file `dist/index.html` makes the browser fetch before first paint: the module `<script src>` plus each `<link rel="modulepreload">`. A failure means the PR put more code on the boot path. The job summary table shows how many bytes; the `detail` of `viewer-eager-js-bytes` in the measured JSON lists the files. Pick one of two fixes:

1. **Lazy-load the new code.** This is the default answer. A feature that is not needed to show the first frame belongs behind a dynamic `import()` (a panel, a dialog, an exporter, a tool that opens on click), so it ships in a chunk `index.html` does not list. Check afterwards that nothing eager imports it statically, which pulls it straight back in: re-run the local measurement above and compare the file list.
2. **Raise the ceiling, with a reason.** If the code really has to be eager, edit the `viewer-eager-js-bytes` entry as described under "Raising is a human decision" and say in the PR what the code does at boot, why it cannot wait, and what you tried. Do not widen `tolerance`.

The eager file count and names remain in the byte metric’s diagnostic detail. Chunk count has no ceiling: the requested week of measurements is unavailable, so #7002 removes the count gate rather than choosing an unsupported allowance.

**The `browser-frames` family is nightly, not a PR gate (#6975).** The deterministic frame rig (`.github/workflows/browser-frames.yml`, chrome-headless-shell on SwiftShader) writes 144 rows per run. After the rig's admission check passes, `scripts/perf-ratchet/measure-browser-frames.mjs` re-admits the artifact and gates only the rows that repeat within one build. Today that is one row: the GPU upload volume (`gpu_write_kib`) of the Snowdon streaming load, with a relative tolerance. It catches a load that uploads the scene twice, and any upload growth larger than the band. Everything else is listed as informational. That includes a split of the upload volume (#13694): `writeBuffer` KiB by the target buffer's usage (vertex, index, uniform, storage, other), `writeTexture` KiB, the write count and the largest single write, so a high run shows which uploads grew. Both count bytes, so the `writeBuffer` split sums to `gpu_write_kib` within rounding. Before #13726 a TypedArray write sized in elements counted short, so do not mix artifacts from both sides of that change in one repeatability run: orbit `gpu_write_kib` steps up across it with no code change. Main-thread milliseconds and load frame, draw and submit counts vary by tens of percent between runs of the same build. FZK's load upload volume varies by just over the 1% cap, because it moves with the number of frames rendered during the load. The orbit/hover render counts follow the viewer's adaptive throttle on SwiftShader. A partial or GPU-contaminated artifact is refused, not evaluated. A breach turns the nightly lane red. Lowering uses the latest successful `browser-frames` run on `main`, so it lags that lane by up to a day. That row sets its own `headroom`: a single run is one sample, and lowering straight to a low one left same-build runs above the band (#13694). The repeatability verdict and the criteria are in `tests/fixtures/frame-ratchet-6975/repeatability.json`, and `scripts/perf/frame-ratchet-evidence.mjs` regenerates it from downloaded artifacts. Before you gate another row, re-run that file over new same-build artifacts. Do not edit the list by hand.

`scripts/build-wasm.sh` builds with cargo's trim-paths, so the WASM carries no checkout, registry or toolchain path and its raw size does not depend on where it was built: hosted and self-hosted runners measure the same bytes, and a local build of the same commit with the same toolchain matches CI's raw size. The CI job's summary is still the number that counts. Adding a family means adding a `scripts/perf-ratchet/measure-<family>.mjs` that writes the measured JSON, a seeded ceiling file, and a measure step in CI and in the daily workflow.

`tests/perf-ratchets/modelling-session.json` is not a gated family. It holds diagnostic authoring timings for #9296, which have no measurer in `scripts/perf-ratchet/`, so neither the PR job nor the daily lowering reads it. `node scripts/perf/modelling-session.mjs --check` checks its separate round-1 targets.

### Cache write compression

The viewer runs geometry cache compression in a browser module worker. SDK callers can enable the same behavior with `BinaryCacheWriter.write` option `compressGeometryChunksInWorker: true`; its default remains `false` for workerless environments. The cache format and compression rules are unchanged. A browser must bundle and permit the worker asset; worker failures reject the cache write. Cold-load qualification includes cache completion because off-main compression still consumes CPU.

## Further Reading

- [Architecture Overview](../architecture/overview.md) for system design and data flow
- [Rendering Guide](rendering.md) for WebGPU pipeline details
- [Server Guide](server.md) for server-side processing and caching
