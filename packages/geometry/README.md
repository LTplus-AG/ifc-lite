# @ifc-lite/geometry

Install this package to turn IFC bytes into renderable meshes in your own viewer or pipeline. To draw the meshes yourself, use [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer); for a finished viewer in your page, use [`@ifc-lite/embed-sdk`](https://www.npmjs.com/package/@ifc-lite/embed-sdk). To read or change values in a script, use `openModel` from [`@ifc-lite/sdk/headless`](https://www.npmjs.com/package/@ifc-lite/sdk).

Streaming geometry processor for IFClite. Converts IFC bytes to renderable mesh batches via Rust + WASM (or Tauri native), with progressive streaming so the first triangles render before the whole model is meshed. See the [performance guide](https://ifclite.dev/docs/guide/performance/) for measured numbers.

## Installation

```bash
npm install @ifc-lite/geometry
```

## Load placed geometry

```typescript
import { GeometryProcessor, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

const response = await fetch('model.ifc');
if (!response.ok) throw new Error(`Model request failed (HTTP ${response.status})`);
const buffer = new Uint8Array(await response.arrayBuffer());

const processor = new GeometryProcessor({ enableInstancing: false });
const meshes: MeshData[] = [];
let coordinateInfo: CoordinateInfo | undefined;

try {
  await processor.init();
  for await (const event of processor.processAdaptive(buffer)) {
    if (event.type === 'unitRefused') throw new Error('Unsupported length unit');
    if (event.type === 'batch') {
      for (const mesh of event.meshes) {
        if (isPlacedGeometryClass(geometryClassOf(mesh)) && !notBuilt.includes(mesh.ifcType ?? '')) {
          meshes.push(mesh);
        }
      }
    } else if (event.type === 'complete') {
      if (event.skippedHungElements) throw new Error('Geometry incomplete');
      coordinateInfo = event.coordinateInfo;
    }
  }
} finally {
  processor.dispose();
}

if (!meshes.length) throw new Error('No placed parts');
console.log(`${meshes.length} placed meshes`, coordinateInfo);
// Each mesh: { expressId, origin, positions: Float32Array, normals, indices: Uint32Array, color, ifcType }
// Positions are relative to `origin`: render-frame position = (origin ?? [0, 0, 0]) + position (Y up, metres)
```

`processAdaptive()` returns an async generator; meshing starts only when you consume it. It meshes files under 2 MB (`sizeThreshold`) in one batch. Larger files go to the worker pool when workers can run here, and otherwise stream on the main thread. With `{ enableInstancing: false }`, every part arrives as an ordinary flat mesh in `event.meshes`. Models with many repeats can then need more memory and draw calls.

Listen for `unitRefused` throughout the stream and reject the load when it occurs. From the next release, the small-file adaptive path also reports refused geometry, and `event.partial === true` means other projects still have usable units. In 20.1.0, a small adaptive load can omit refused geometry without this event. Check `complete.skippedHungElements` separately.

IFC type objects such as door or window types can carry a shape of their own that has no place in the building. `isPlacedGeometryClass(geometryClassOf(m))` keeps placed occurrences and material-layer slices (an absent `geometryClass` counts as an occurrence) and drops type-library shapes. Rooms, zones, openings and virtual elements can arrive as meshes too, so the filter leaves them out by `ifcType`.

### Other ways

- **Type-only library files:** if a file has no placed geometry, collect all meshes first and call `selectModelMeshes()` from `@ifc-lite/geometry/geometry-class` once on the full list. It keeps unused type shapes only when there are no placed parts, and always drops instanced type duplicates.
- **Packed repeated parts:** omit `enableInstancing: false` only when your renderer uploads `event.instancedShards` directly (see the [geometry guide](https://ifclite.dev/docs/guide/geometry/)). Repeated opaque parts then move out of `event.meshes` into `event.instancedShards`.
- **Main-thread streaming (`processStreaming`):** streams batches of geometry jobs on the main thread without spawning workers (25 jobs by default; pass a number or a `DynamicBatchConfig` as the third argument, and the batch grows so a file takes at most about 30 batches). Under a Tauri host the native bridge streams its own batches.
- **Whole-model call (`process`):** awaits every mesh in one `GeometryResult` when you want one awaited result instead of an async generator. Still filter placed parts and call `processor.dispose()` in `finally`.

## Tessellation quality

Curved geometry (swept pipes, cylinders, fillets, NURBS) is approximated with straight segments; the detail level is selectable per processor:

```typescript
// 'lowest' | 'low' | 'medium' (default) | 'high' | 'highest'
const processor = new GeometryProcessor({ tessellationQuality: 'high' });
// or at runtime, before processing:
processor.setTessellationQuality('low');
```

Unset / `'medium'` reproduces the engine's historical densities byte-for-byte. Lower levels coarsen curved surfaces (×0.5 / ×0.25 segment density) for throughput; higher levels refine them (×2 / ×4) to reduce visible faceting, with a proportional triangle-count and processing-time cost on curved-heavy models. Profile circles (opening cutters / extruded caps) never get finer than `'medium'`. Applies to the WASM paths (main-thread, streaming, worker pool); the native Tauri path does not consume it yet. See the [Geometry Guide](https://ifclite.dev/docs/guide/geometry/) for the full level table.

## Coordinate handling

Meshes are produced in a Y-up, RTC-shifted render frame to keep `Float32Array` precision on large-coordinate models. To convert a render-frame position back into IFC Z-up world metres, combine `viewerToIfcAxes` with `renderFrameWorldOffset` from `@ifc-lite/geometry/world-frame` (never read `originShift` alone, which misses `wasmRtcOffset`):

```typescript
import { renderFrameWorldOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';
import type { CoordinateInfo } from '@ifc-lite/geometry';

function renderPointToIfcWorld(
  point: { x: number; y: number; z: number },
  coordinateInfo: CoordinateInfo,
) {
  const localIfc = viewerToIfcAxes(point);
  const offset = renderFrameWorldOffset(coordinateInfo);
  return {
    x: localIfc.x + offset.x,
    y: localIfc.y + offset.y,
    z: localIfc.z + offset.z,
  };
}
```

The mesh pre-pass also publishes its exact IFC Z-up, metre-based `RtcFrame` as
`coordinateInfo.wasmRtcFrame`. Pass that frame to auxiliary parsers for the
same loaded model so grids, alignments, and symbolic geometry use the mesh
origin exactly:

```typescript
import { GeometryProcessor, type CoordinateInfo } from '@ifc-lite/geometry';

const response = await fetch('model.ifc');
if (!response.ok) throw new Error(`Model request failed (HTTP ${response.status})`);
const bytes = new Uint8Array(await response.arrayBuffer());

const processor = new GeometryProcessor({ enableInstancing: false });
try {
  await processor.init();
  let coordinateInfo: CoordinateInfo | undefined;
  for await (const event of processor.processAdaptive(bytes)) {
    if (event.type === 'unitRefused') throw new Error('Unsupported length unit');
    if (event.type === 'complete') coordinateInfo = event.coordinateInfo;
  }
  const frame = coordinateInfo?.wasmRtcFrame;
  const gridLines = processor.parseGridLines(bytes, frame);
  const alignmentLines = processor.parseAlignmentLines(bytes, frame);
  const symbols = processor.parseSymbolicRepresentations(bytes, frame);
  try {
    console.log(gridLines?.length, alignmentLines?.length, symbols?.totalCount);
  } finally {
    symbols?.free(); // WASM-owned collection; typed arrays need no cleanup
  }
} finally {
  processor.dispose();
}
```

`needsShift: false` is an authoritative decision to subtract nothing, even if
the frame's inactive `x`/`y`/`z` values are non-zero. It disables only RTC
subtraction; the parser's documented unit scaling and IFC Z-up to renderer
Y-up output conversion are unchanged. An absent
`wasmRtcFrame` means the producer did not publish frame provenance (for example,
the native bridge); it does not mean `needsShift: false`. Omitting the parser
argument retains standalone whole-source detection. That is useful for an
independent IFC source, but it can differ from a streaming pre-pass's sampled
frame or a federation-wide shared frame, so loaded-model overlays should use
the published frame when present.

## Vite setup

The geometry workers ship as ESM and use the standard
`new Worker(new URL('./geometry.worker.js', import.meta.url), { type: 'module' })`
spawn pattern. Vite's default `worker.format: 'iife'` setting can't host
ESM workers, so consumers need one config line:

```ts
// vite.config.ts
import { defineConfig } from 'vite';

export default defineConfig({
  worker: { format: 'es' },
});
```

This is the same contract that Mapbox-GL, Three.js, Cesium, and Monaco
require — ESM workers are not the Vite default, but they are the modern
standard and the pattern wasm-bindgen produces by default.

If your bundler can't transform
`new URL('ifc-lite_bg.wasm', import.meta.url)` inside the worker bundle
(or you serve the wasm from a CDN at a separate origin), pass explicit
wasm URLs through the `processAdaptive` / `processParallel` `wasmUrls`
option:

<!-- Reason: Vite-only `?url` import specifier, unresolvable by tsc. -->
<!-- docs-check: skip -->
```ts
// Vite's `?url` suffix yields a fully-resolved URL string at build time.
// `@ifc-lite/wasm` exposes the binary at the `./ifc-lite_bg.wasm` subpath
// so this resolves cleanly through the package's `exports` map.
import wasmUrl from '@ifc-lite/wasm/ifc-lite_bg.wasm?url';

for await (const event of processor.processAdaptive(buffer, {
  wasmUrls: { wasm: wasmUrl },
})) { /* ... */ }
```

The worker forwards the URL to wasm-bindgen's documented `init(url)`
parameter, bypassing the default `new URL(..., import.meta.url)`
resolution inside the worker entirely. For webpack 5 use
`new URL('@ifc-lite/wasm/ifc-lite_bg.wasm', import.meta.url).href`;
for other bundlers, any string the runtime can resolve to the binary
works.

### Mesh-only pages

For a page that only needs shapes, the normal `@ifc-lite/wasm` is the smallest
engine; exporters, clash detection and the like are loaded only when they are
used. An alias to `@ifc-lite/wasm/core` gives the same shapes, but the page
downloads about 2 MB more (uncompressed). To go back, do both together: remove
the alias, and remove a `wasmUrls.wasm` that points at the core binary (or point
it at `@ifc-lite/wasm/ifc-lite_bg.wasm`). With only the alias removed, loading
fails with a `LinkError`. For as long as you keep the alias, `wasmUrls.wasm`
must point at the core binary (`ENGINE_BINARY_URL.href` from `@ifc-lite/wasm/core`). See the [Geometry Processing guide](https://ifclite.dev/docs/guide/geometry/#smaller-engine-for-mesh-only-pages-geometry-core).

## Performance

- **First triangles:** the streaming path emits batches as they are meshed; see the [performance guide](https://ifclite.dev/docs/guide/performance/) for measured load times
- **Correctness:** exact-arithmetic boolean kernel - openings are cut exactly, verified element-by-element against IfcOpenShell on the public benchmark corpus
- **Worker support** starts with file size. `processAdaptive` emits a single batch below `sizeThreshold` (default 2 MB). Larger files use the pool when workers are available and `navigator.hardwareConcurrency` exceeds 1. Without shared memory each worker gets a private copy. If the pre-pass and one geometry worker exceed the memory budget, both `processAdaptive` and `processParallel` fall back to `processStreaming`. For classic workers, bundle `@ifc-lite/geometry/worker` and supply `workerFactory` and `workerWasm` to the constructor. The [geometry guide](https://ifclite.dev/docs/guide/geometry/#workers-without-cross-origin-isolation) covers offline loading and sharing a `GeometryPrePass` across a custom pool.
- **Native (Tauri):** `preferNative: true` enables the native Rust pipeline when running under a Tauri host — an extension point for third parties building their own desktop app (`@tauri-apps/api` is an optional dep; web builds never load it). See the [Building for Desktop](https://ifclite.dev/docs/guide/desktop/) guide.

## Compact GPU records (opt-in)

Await `loadCompactGeometry()` from `@ifc-lite/geometry/compact` (and, with `@ifc-lite/renderer`,
its `loadCompactPages()`, or its scenes decode the records instead of uploading them), then set
`compactCellSize`
(metres, `COMPACT_CELL_METRES`) on a `GeometryProcessor` or pass it in `ProcessParallelOptions`,
and the worker pool encodes eligible flat meshes as final quantized GPU vertices instead of f32
arrays. The record decoder is a chunk of its own that only `loadCompactGeometry()` fetches; without
it the option has no effect. Such a mesh arrives with
`MeshData.compact` set. A renderer that understands the records uploads them as they are
(`@ifc-lite/renderer` does). Everything else can keep reading `positions`, `normals` and `indices`:
they decode from the records on first read, flat-shaded and at most half a lattice step (0.49 mm
by default) from the source on each axis. Off by default; meshes the encoder cannot take, and
every path other than the worker pool, deliver f32 meshes as before.

`@ifc-lite/geometry/compact` also has the small helpers for such meshes (`meshTriangleCount`,
`copyMeshShell`, `materializeCompactMesh`, `compactBounds`). Importing it loads neither the wasm
engine nor the decoder.

## Out-of-core ingest

For a contiguous source, out-of-core meshing defaults off. Before loading, enable it
with `globalThis.__IFC_LITE_OOC = 1` or, when the global is unset, `?perf.ooc=1`.
The pool reads the explicit host `outOfCore` option first, then the global, then the URL.

Each sparse worker reads the ranges needed by its current batch using one shared index. Its
arena resets before a batch predicted to exceed the configured budget (`?perf.oocBudgetMb`) and
after a batch that leaves it over budget. Resolving a single batch can grow the arena past the
budget. Contiguous out-of-core meshing preserves mesh and instancing-shard bytes.

It needs `SharedArrayBuffer` (a cross-origin isolated page). The pre-pass
stays sharded across the pool: each worker scans its byte range from a window of the shared buffer
(its range plus a margin of at most 64 MiB, which on a file of a few tens of MiB can reach the end of the
file), and the pre-pass worker resolves the styles and ships the sparse
facts and its sorted index. Files in the small-file tier (under 10 MiB) never take out-of-core ingest: they load on the default path
(which may itself shard the pre-pass from 8 MiB, copying the whole file into each scanning worker), where
those copies are small. A load also stays on the default path when the arena could not give the
same output: with `mergeLayers`, with the global instance plan, and for a file that contains
annotation fill areas or reuses an entity id. A batch whose records cannot all be found after four retries is
refused, and the pool's usual recovery splits it. The main thread, the parser and the pre-pass
still hold the contiguous source. `?perf.shardScan=0` skips shard scanning.

### Internal File-backed ingest

The internal parallel pool accepts a browser `File` with an empty byte buffer.
Eligible files default to out-of-core ingest under the same setting precedence.
A global false or, when the global is unset, `?perf.ooc=0` selects whole-file ingest.
With two or more workers and shard scanning enabled, the workers assemble the
block-compressed source using raw LZ4 and verbatim blocks. If shard scanning is
disabled, the pool reads the file into a shared buffer for the serial pre-pass.

A host that decides per load (as the viewer does) sets `GeometryProcessor.outOfCore`
(`ProcessParallelOptions.outOfCore`) for each load. `onOutOfCoreDecision(ran)` then hears once per pool
load whether it meshed out of core: `false` at the start
of a load that does not, or the pre-pass scan's outcome (sparse sources, or the whole-file index for a file the
arena cannot serve).

## Other entry points

- `@ifc-lite/geometry/world-frame`: render frame to IFC world coordinates and back (`ifcToViewerAxes`, `viewerToIfcAxes`, `renderFrameWorldOffset`)
- `@ifc-lite/geometry/rtc-rebase`: move already-loaded models onto a federation's shared RTC anchor
- `@ifc-lite/geometry/geometry-class`: the per-mesh `geometryClass` tags (`GEOM_CLASS_OCCURRENCE`, `GEOM_CLASS_INSTANCED_TYPE`, ..., `geometryClassOf`)
- `@ifc-lite/geometry/linear-map`: what a stretching or mirroring map does to normals and to the order of triangles (`normalMap`, `transformNormals`, `linearDeterminant`, `reverseTriangles`)
- `@ifc-lite/geometry/remesh`: `RemeshClient` re-meshes edited elements in a long-lived wasm worker, in the frame and style of the model's load
- `@ifc-lite/geometry/rhino-export`: `exportRhinoScene(bytes, options)` builds the encoded Rhino scene (manifest JSON and binary blob) that `@ifc-lite/rhino3dm` writes as `.3dm`, plus its option types and value lists
- `@ifc-lite/geometry/scan-segmentation`: `segmentScan` detects planes and cylinders in a point cloud (Rust via wasm)
- `@ifc-lite/geometry/scan-proposals`: `proposeScanElements` turns a segmentation report into wall, slab, column and pipe proposals

`GeometryProcessor` also carries the Rust exporters: `exportGlb`, `exportGlbFromMeshes`, `exportObj`, `exportUsd`, `exportIfcx`, `exportStep`, `exportStepWithWarnings` (like `exportStep`, and also returns `{ content, warnings }`, e.g. a fraction rounded for a whole-number property), `exportMerged`, `exportCsv`, `exportJson`, `exportJsonld`, `exportHbjson`, `exportDfjson`, `exportKmzFromMeshes` and `exportLandXmlTerrain`. In a browser, call `await processor.ensureExtras()` once to load the lazy `@ifc-lite/wasm/extras` binary before calling them. Each returns `null` until the processor is initialized. See [`@ifc-lite/export`](https://www.npmjs.com/package/@ifc-lite/export).

## API

See the [Geometry Guide](https://ifclite.dev/docs/guide/geometry/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-litegeometry).

`GeometryProcessor.planMapConversionNormalization(content)` returns a JSON
entity-patch plan for opt-in STEP coordinate compatibility export. Initialize
the processor first and dispose it in `finally`. Canonical Rust validates units,
placements and representation ownership; unsupported coordinate consumers return
warnings with no patches. `StepExporter.exportAsync({ schema: store.schemaVersion, normalizeMapGeometry: true })` applies this plan after edits using its existing modification ledger.
See the [exporting guide](https://ifclite.dev/docs/guide/exporting/) for the
supported subset and warning handling. Third-party platform bridges may expose
the optional planner capability; the bundled native bridge explicitly refuses it.

## Scan plane segmentation

`@ifc-lite/geometry/scan-segmentation` types the wasm plane and cylinder
detector for point clouds. Pass xyz metres, either a whole buffer or a reservoir with a `count`.
Every option is optional; see the
[segmentation contract](https://ifclite.dev/docs/api/wasm/#scan-plane-segmentation)
for the defaults.

```ts
import { segmentScan } from '@ifc-lite/geometry/scan-segmentation';

const api = new IfcAPI(); // after the wasm module is initialised
const positions = new Float32Array([/* x, y, z, ... in metres */]);
try {
  const report = segmentScan(api, { positions }, { scannerPosition: [3, 2, 1.5] });
  for (const plane of report.planes) {
    console.log(plane.orientation, plane.normal, plane.d, plane.areaSquareMetres);
  }
  for (const cylinder of report.cylinders) {
    // `faceted` is set for a polygonal column (radius is then the circumradius).
    console.log(cylinder.orientation, cylinder.axisStart, cylinder.radius, cylinder.length, cylinder.faceted?.faces);
  }
} finally {
  api.free();
}
```

## Scan element proposals

`@ifc-lite/geometry/scan-proposals` turns a segmentation report into proposed
`IfcWall`, `IfcSlab`, `IfcColumn` and pipe elements in the IFC model frame (Z
up, metres): opposite wall faces pair into walls of measured thickness, floors
and ceilings into slabs, vertical cylinders into columns. See the
[proposal contract](https://ifclite.dev/docs/api/wasm/#scan-element-proposals).

```ts
import { segmentScan } from '@ifc-lite/geometry/scan-segmentation';
import { proposeScanElements } from '@ifc-lite/geometry/scan-proposals';

const api = new IfcAPI(); // after the wasm module is initialised
const positions = new Float32Array([/* x, y, z, ... Y-up metres */]);
try {
  const report = segmentScan(api, { positions }, { upAxis: [0, 1, 0] });
  // Y-up (x, y, z) -> IFC Z-up (x, -z, y), row-major.
  const scanToModel = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
  const { proposals } = proposeScanElements(api, report, { scanToModel, schema: 'IFC4' });
  for (const p of proposals) {
    console.log(p.id, p.ifcClass, p.basis, p.confidence.toFixed(2), p.geometry);
  }
} finally {
  api.free();
}
```

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
