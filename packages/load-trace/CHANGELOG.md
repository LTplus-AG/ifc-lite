# @ifc-lite/load-trace

## 0.4.1

### Patch Changes

- [#13557](https://github.com/LTplus-AG/ifc-lite/pull/13557) [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#13649](https://github.com/LTplus-AG/ifc-lite/pull/13649) [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382) Thanks [@louistrue](https://github.com/louistrue)! - Replace avoidable `as unknown as` casts and an unannotated promise swallow with typed guards and explicit decoders. Public signatures are unchanged. Stored BCF publication records now decode to fresh records, and fields that must be strings (`state`, failure `code`, receipt `evidence`, check `result`) are no longer accepted as single-element arrays. `parseTagRules` and `parseCheckJobs` in `@ifc-lite/flow-nodes` now return fresh objects with only their declared fields: undeclared keys on rules, jobs and sources are dropped, including `filename` on an embedded source and `name` on a slot source, which `ResourceSource` does not declare for those kinds. Validation is unchanged, so the same inputs are accepted and refused as before.

## 0.4.0

### Minor Changes

- [#9605](https://github.com/LTplus-AG/ifc-lite/pull/9605) [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca) Thanks [@louistrue](https://github.com/louistrue)! - Expose synchronous worker trace sub-stages and measure source installation, batch processing, collection, posting, pool readiness and sharded prepass work when load tracing is enabled.

## 0.3.0

### Minor Changes

- [#7478](https://github.com/LTplus-AG/ifc-lite/pull/7478) [`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e) Thanks [@louistrue](https://github.com/louistrue)! - Count worker output transfers at the sender and publish terminal counters before worker shutdown; include parser WASM ingress in traced loads.

## 0.2.0

### Minor Changes

- [#7114](https://github.com/LTplus-AG/ifc-lite/pull/7114) [`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3) Thanks [@louistrue](https://github.com/louistrue)! - Allow worker trace hosts to complete a named span when flushing before a terminal event. Publish geometry prepass scan spans before the host terminates the worker, preserving the measured scan duration and pending counters without duplicate spans.

- [#6977](https://github.com/LTplus-AG/ifc-lite/pull/6977) [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde) Thanks [@louistrue](https://github.com/louistrue)! - Load-trace spans ([#6956](https://github.com/LTplus-AG/ifc-lite/issues/6956)). New `@ifc-lite/load-trace` package: a per-load span tree spanning the main thread and its workers (worker spans are aligned by `performance.timeOrigin`), mirrored into User Timing as `ifc:<name>` measures and exportable as Chrome-trace JSON; disabled tracing is a no-op. `@ifc-lite/geometry` accepts a `trace` option on `processAdaptive` / `processParallel` and records the worker pool, first batch, shard scan/stitch and pre-pass phases on it, with worker-side spans for init, shard scans, the pre-pass, style slices and the first geometry chunk. The viewer records the cold-open and cache-hit milestones under `?perfTrace=1` and exposes them on `window.__IFC_LITE_LOAD_TRACE__`; console logs are unchanged.

- [#7006](https://github.com/LTplus-AG/ifc-lite/pull/7006) [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7) Thanks [@louistrue](https://github.com/louistrue)! - Load tracing (`?perfTrace=1`) now covers the parser worker and the post-stream phases. `@ifc-lite/load-trace` adds `createWorkerPhaseTrace` for spans inside one long worker handler. `WorkerParser.parseColumnar` takes an optional `trace` and records `parser.worker` with the worker's `parser.parse`, `parser.entityIndexWait`, `parser.wasmInit`, per-phase `columnar.*`, `parser.spatialReady.serialize` and `parser.transport.serialize` spans under it, plus the main-thread `parser.hydrate`. `Scene.flushPending` and `Scene.finalizeStreamingAsync` take an optional trailing `trace` and record `scene.flushPending` and `scene.finalize` (with `scene.finalize.regroup`). The viewer records streaming batches, camera fit and refit, queue drain, instanced shard decode/upload, the first placed BVH build and the first tier-1 search index on the load that produced them. With tracing off every call site stays a no-op.

- [#6991](https://github.com/LTplus-AG/ifc-lite/pull/6991) [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3) Thanks [@louistrue](https://github.com/louistrue)! - Main-thread health and structural counters ([#6957](https://github.com/LTplus-AG/ifc-lite/issues/6957)), all off unless load tracing is on (`?perfTrace=1`, benchmark runs). `@ifc-lite/load-trace` adds a realm-wide counter registry (`perfCounters`, `perfCount`, `perfTally`, `countCopy`) whose per-load deltas, plus every counter a worker posts back, land on `LoadTraceSnapshot.counters` / `.workerCounters`; a `long-animation-frame` / `longtask` monitor (`startFrameMonitor`) summarised per load and per innermost span as `.mainThread`; `accountWorkerMessages`, one wrapper counting a worker's messages, estimated structured-clone bytes, transferred and shared bytes per direction; and `meterTypedArrayArgs`, which counts the typed-array bytes handed to a wasm API object. The geometry pool, parser, scan and cache-compression workers go through that wrapper, geometry workers meter their wasm ingress and flush counters before the pre-pass worker is terminated, the renderer counts GPU buffer creations, uploaded bytes, `mergeGeometry` calls and finalize rebuilds, and the viewer counts store writes and notifications, full source copies and the per-append model-index re-spread. With tracing off each call site is one boolean test and every wrapper returns its target unchanged.

### Patch Changes

- [#7048](https://github.com/LTplus-AG/ifc-lite/pull/7048) [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344) Thanks [@louistrue](https://github.com/louistrue)! - The opt-in `?perf.warmPool=1` experiment starts the main-thread engine and the load's geometry and pre-pass workers while an IFC file is being read. It defaults off pending performance acceptance. The load takes these prewarmed workers rather than spawning its own, and still terminates every worker it used when it ends. Unused prewarmed workers expire after a minute without repeated cache hits extending their lifetime. A resource-limit retry releases them at once and does not refill the pool. New exports: `prewarmGeometryWorkers`, `prewarmMainThreadEngine`, `releaseWarmGeometryWorkers` and `warmGeometryWorkerPoolStats`.
