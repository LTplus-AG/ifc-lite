---
"@ifc-lite/renderer": major
"@ifc-lite/viewer": patch
---

The flat-batch draw stream is no longer optional: every renderer draws its plain opaque whole batches through the stream once the batch set has settled, and selection and hover highlights always find their batches through the entity -> batch index. The per-batch loop still draws everything while a load streams in or the batch set is changing, while the stream's pipelines compile, and every flat batch the stream does not take (partly hidden, X-Ray, transparent, colour overrides that turn a batch transparent, u16 compact pages, evicted batches, and batches outside the eye envelope). Instanced and textured geometry has its own passes, as before.

Breaking: `DrawStreamConfig` loses `stream` and `hlIndex`, and `DRAW_STREAM_CONFIG_KEYS` and `resolveDrawStreamConfig` no longer accept them. `Renderer.setDrawStreamConfig` now only tunes the stream (render bundles, settle delay, node cell, shared arenas, far-field HLOD, frame budget); arenas and HLOD stay off by default. A host that passed `{ stream: true }` can drop the call.

Viewer: the `drawStream` perf flag is gone, with its `perf-draw-stream` PostHog binding, the `m6.stream` URL param, the `__IFC_LITE_M6__` global and the `drawStream` telemetry arm. The ramp was at 100%, so sessions that got its value already drew this way. Sessions that got no value from PostHog (analytics opted out, flags not yet loaded when the renderer started, or a build without a PostHog key) drew through the per-batch loop and now get the stream too. There is no runtime switch back to the per-batch loop: `?m6.stream=0` is ignored, and a rollback is a revert. The `m6.<key>` URL params for the remaining keys (`m6.arena=1`, `m6.hlod=1`, ...) and the `perf.huge` umbrella still tune it.
