# Error Handling and Integration Contract

This page is the behavioral contract for integrating ifc-lite into another
system: what you get when things fail, how to manage memory across the WASM
boundary, what is guaranteed to be reproducible, and what stability to expect
across versions. It complements the per-feature guides, which cover the happy
path.

For validated STEP input and structured record-scan coverage, use [`parseModel`](parsing.md#load-step-data-without-a-viewer). Handle `IfcInputError.code` for rejected envelopes and inspect `report.completeness` before treating query results as an inventory of the whole source.

## Installation diagnostics

Run `ifc-lite doctor --json` for the CLI runtime, actual resolved package versions and WASM artifact details. This is useful before a model can be loaded, including when an IFC dependency is damaged. The report checks this CLI installation and exits 1 if a reported check fails.

| Code | Meaning |
|---|---|
| `PACKAGE_ENTRY_UNAVAILABLE` | A declared first-party package entry cannot be resolved to a file. |
| `ESM_RESOLUTION_UNAVAILABLE` | The runtime cannot resolve that package's ESM entry. |
| `PACKAGE_METADATA_UNAVAILABLE` / `PACKAGE_VERSION_UNAVAILABLE` | Package metadata or its version is unreadable or absent. |
| `NODE_VERSION_UNSUPPORTED` / `NODE_REQUIREMENT_UNKNOWN` | Node does not meet the CLI's declared minimum, or that requirement cannot be checked. |
| `WASM_BINARY_UNAVAILABLE` | The WASM asset cannot be resolved or read. |
| `WASM_BINARY_INVALID` | The bytes fail structural WASM validation. |
| `WASM_VALIDATION_UNAVAILABLE` | This runtime cannot validate WASM, for example when Node runs with WASM disabled. |

A `VALID_WASM_BINARY` result describes binary structure, not IFC binding initialization or successful geometry processing. For an individual IFC input, use the model diagnostics below.

## Parse and geometry errors

The Rust crates return typed `Result`s (a `thiserror` `Error` enum with variants
such as `ParseError`, `InvalidEntityRef`, `InvalidIfcType`). Failures propagate
as `Err`, not panics.

The STEP parser degrades safely on malformed input. It rejects a bad record with
an `Err`, skips unparseable bytes and continues scanning to the next valid
entity, and never panics, hangs, or overflows the stack on hostile bytes. This
is covered by malformed-input regression tests and a coverage-guided fuzz target
(`rust/core/fuzz/`); see the [testing guide](../contributing/testing.md) for how to run the fuzzer.

At the WASM boundary, a hard failure surfaces as a thrown JavaScript error. Wrap
calls that ingest untrusted files in `try/catch`.

## The WASM cache survives a mid-load panic (long-lived workers and servers)

`IfcAPI` keeps per-load caches (entity index, parts-to-skip, material-layer
index, and others) behind mutexes. If a call panics while holding one of those
locks, the lock is marked poisoned, but every later access **recovers** from
the poison instead of panicking. This is safe because each cache slot is only
ever replaced wholesale after the new value is fully built, so a poisoned lock
can only mean the guarded value was left untouched, never half-written. One
malformed file therefore does not brick a long-lived or multi-tenant `IfcAPI`
instance.

Prepass and entity-index installation drop the previous file's derived caches
and style finishes before processing the next file, and drop the previous entity
index too: a one-shot prepass, a rejected or empty `setEntityIndex`, and a
streaming callback failure all leave no previous index active. Sharded column-length validation
still precedes installation; a length refusal leaves the current load intact.
Source bytes and the pending sharded finish input survive installation because
callers can supply them beforehand. Cleanup abandons that pending input.

Two practices still apply when reusing an instance across loads:

- Call `clearPrePassCache()` between files. It drops every per-load cache slot
  (including the retained source bytes), and it also recovers poisoned locks.
  Diagnostics remain readable after cleanup, and user settings persist.
- Treat a thrown error as failing that call, not the instance. If you want
  belt-and-braces isolation anyway (e.g. per-tenant workers), recreating the
  instance is cheap:

```ts
let api = new IfcAPI();
try {
  const result = api.processGeometryBatch(...args); // any batch call
  // ... use result ...
  api.clearPrePassCache();
} catch (err) {
  // Optional hard isolation: clear caches and replace the instance.
  try {
    api.clearPrePassCache();
  } finally {
    api.free();
  }
  api = new IfcAPI();
  throw err; // or handle and continue with the fresh instance
}
```

## Worker timeouts and cancelling geometry streams

In `@ifc-lite/geometry`, the parallel worker pool runs synchronous WASM calls and does not stop its workers automatically when you break out of `for await`. Always pass an `AbortController` `signal` when a load can be cancelled or superseded, and opt into hung-element recovery with `hungJobTimeoutMs` (`DEFAULT_HUNG_JOB_TIMEOUT_MS`) if untrusted models may stall a worker.

- When recovery skips stalled elements, the stream still emits `complete`, with `event.skippedHungElements` listing the skipped `expressIds` and `byType` counts.
- Treat any load with a non-empty `skippedHungElements` as a partial result: surface a warning and do not cache it as a complete model.
- See [Hung elements and abandoning a stream](geometry.md#hung-elements-and-abandoning-a-stream) for the recovery thresholds and example.

## WebGPU initialization and GPU device loss

`renderer.init()` throws an `Error` when WebGPU cannot be initialized (`'WebGPU not available'`, `'Failed to get GPU adapter'`, or `'Failed to get WebGPU context'`). Wrap initialization in `try/catch` to show a fallback UI in browsers without WebGPU support.

After initialization, the browser or GPU driver can lose the WebGPU device at any time (driver reset, tab backgrounding, VRAM pressure). Subscribe with `renderer.onDeviceLost(...)` and call `renderer.recoverDevice()` to rebuild the scene in place:

```ts
const unsubscribe = renderer.onDeviceLost(async ({ reason, message }) => {
  console.warn(`WebGPU device lost (${reason}): ${message}`);
  const recovery = await renderer.recoverDevice();
  if (recovery.ok === true) {
    // Re-upload any GPU-only transient layers listed in recovery.omissions
    // (e.g. 'point-clouds', 'reference-images', 'line-overlays', 'symbolic-overlays').
    if (recovery.omissions.length > 0) {
      console.warn('Reload omitted layers:', recovery.omissions);
    }
    return;
  }

  // Handle typed DeviceRecoveryFailureReason outcomes explicitly:
  switch (recovery.reason) {
    case 'cpu-geometry-released':
      // Register renderer.setReleasedSceneRebuild(...) or reload the model from source.
      break;
    case 'scene-not-settled':
      // Retry after active streaming/transactions settle.
      break;
    case 'device-init-failed':
    case 'scene-restore-failed':
    case 'cold-restore-failed':
      // Replacement device or GPU upload failed; retry with backoff or prompt reload.
      break;
    case 'unsupported-authored-meshes':
      // Public addMesh() content has no retained CPU source; reload the scene.
      break;
    case 'renderer-destroyed':
      // Expected if destroy() ran (or superseded: true if a newer init() took over).
      break;
    case 'not-lost':
      break;
  }
});
```

Call `unsubscribe()` and `renderer.destroy()` when unmounting the viewport. For released-geometry scenes, register `renderer.setReleasedSceneRebuild(...)` so recovery can stream flat batches and instanced shards back from host storage instead of returning `cpu-geometry-released` (see [Device recovery of a released scene](rendering.md#device-recovery-of-a-released-scene)).

## Headless backend capabilities and lifetime

The [headless model session](scripting-sdk.md#open-a-headless-model) reports `capability(operation)` before invocation. Unavailable session operations throw `UnsupportedOperationError` with `code: 'UNSUPPORTED_OPERATION'`, `operation`, and `reason`. Calls through a closed session backend throw `HeadlessSessionClosedError` with `code: 'SESSION_CLOSED'`. These errors are exported from `@ifc-lite/sdk/headless`. They do not replace native input/schema errors or promise that a configured geometry provider will run successfully.

## Sandbox network errors

For native integrations, `NetworkDeniedError.dispatched` from
`@ifc-lite/sandbox/network` is `false` for a URL, scheme or host refusal before
network dispatch, `true` for a refused redirect response, and otherwise
undefined. A refused redirect does not prove that a `POST` had no effect;
preserve unresolved write intent instead of retrying automatically.

## Memory management (WASM)

Memory is managed manually across the WASM boundary. Every handle, mesh,
collection, and the `IfcAPI` itself implements `free()` and `[Symbol.dispose]()`.
Call `free()` (or use a `using` declaration) to release Rust-side memory,
**including on error paths**, since a thrown call can still leave allocated
objects.

```ts
function withMeshes(collection: MeshCollection) {
  try {
    for (let i = 0; i < collection.length; i++) {
      const mesh = collection.get(i);
      try {
        upload(mesh);
      } finally {
        mesh.free();
      }
    }
  } finally {
    collection.free();
  }
}
```

Most consumers should not manage this by hand: use
[`@ifc-lite/geometry`](geometry.md)'s `GeometryProcessor`, which wraps the
pre-pass and job-batch flow and frees handles for you. The processor itself
implements `dispose()` and `[Symbol.dispose]()` (both idempotent), so a
one-shot use can be scoped:

```ts
using processor = new GeometryProcessor();
await processor.init();
const result = await processor.process(bytes);
// the underlying WASM IfcAPI handle is freed at scope exit
```

## Determinism scope

For a critical system that checksums or compares geometry, know exactly what is
reproducible:

- **The exact-arithmetic predicate / CSG kernel is byte-identical across
  `x86_64`, `aarch64`, and `wasm32`.** Predicate signs are integer parity over
  FMA-free IEEE-754 arithmetic (the kernel uses no fused multiply-add), pinned by
  a cross-platform sign manifest. A scheduled workflow re-runs the predicate
  battery and a mesh-stat parity check on arm64 against committed x86_64
  snapshots, so a platform-dependent regression fails the build.
- **Everything else is run-deterministic, not cross-platform-guaranteed.**
  Tessellation density, styling and colour-map iteration order, and rounding in
  non-exact paths can differ between architectures. If you store a geometry
  checksum as a baseline, compute it on the same architecture you will compare
  against.

## Versioning and stability

Packages (`@ifc-lite/*`) and the Rust crates are versioned with
[changesets](https://github.com/changesets/changesets); a breaking change bumps
the major version. Pin a version for reproducible builds.

One caveat for integrators: the mesh and exported-data formats are **not yet
semver-guaranteed to be byte-stable across minor versions**. If you persist
serialized geometry or exports, re-validate them when you upgrade, rather than
assuming the bytes are identical.
