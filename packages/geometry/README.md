# @ifc-lite/geometry

Streaming geometry processor for IFClite. Converts IFC bytes to renderable mesh batches via Rust + WASM (or Tauri native), with progressive streaming so the first triangles render before the whole model is meshed. See the [performance guide](https://ifclite.dev/docs/guide/performance/) for measured numbers.

## Installation

```bash
npm install @ifc-lite/geometry
```

## Process geometry from IFC bytes

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';

const processor = new GeometryProcessor();
await processor.init();

const buffer = new Uint8Array(await file.arrayBuffer());
const result = await processor.process(buffer);

console.log(`${result.meshes.length} meshes, ${result.totalTriangles} triangles`);
// Each mesh: { expressId, origin, positions: Float32Array, normals, indices: Uint32Array, color, ifcType }
// Render position (Y-up, metres) = origin + position. An absent origin means zero.
```

## Stream geometry (recommended for large models)

```typescript
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

const buffer = new Uint8Array(await file.arrayBuffer());

for await (const event of processor.processStreaming(buffer)) {
  if (event.type === 'batch') {
    // Without type geometry, rooms and openings (see below)
    const placed = event.meshes.filter(
      (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
    );
    renderer.addMeshes(placed, true);
    console.log(`Loaded ${event.totalSoFar} meshes so far`);
  } else if (event.type === 'complete') {
    console.log(`Done: ${event.totalMeshes} meshes`);
  }
}
```

`processStreaming()` returns an async generator; meshing starts when you consume it. In the browser (WASM) it meshes the file in batches of geometry jobs (25 jobs by default; pass a number or a `DynamicBatchConfig` as the third argument, and the batch grows so a file takes at most about 30 batches), so the renderer can paint progressively. Under a Tauri host the native bridge streams its own batches.

IFC type objects such as door or window types can carry a shape of their own that has no place in the building. The filter above leaves these shapes out. A file without any placed geometry (a type library) then draws nothing. For such a file, collect all meshes first and call `selectModelMeshes()` from the same module once on the whole list: it then keeps the types that no element uses.

Rooms, zones, openings and virtual elements can arrive as meshes too. They are not built parts and can cover walls, doors and windows, so the filter leaves them out by `ifcType`.

`processAdaptive()` and `processParallel()` can use a worker pool that packs opaque parts that repeat often into `event.instancedShards`; they are then missing from `event.meshes`. If you read only `event.meshes`, construct the processor with `new GeometryProcessor({ enableInstancing: false })`. Every part then arrives as an ordinary mesh. Models with many repeats can then need more memory and draw calls.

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

To [recover IFC world coordinates from a mesh vertex](https://ifclite.dev/docs/guide/geometry/#from-a-mesh-vertex-to-ifc-coordinates), add the mesh origin, rotate to IFC Z-up with `viewerToIfcAxes`, then add `renderFrameWorldOffset(result.coordinateInfo)`.

The mesh pre-pass also publishes its exact IFC Z-up, metre-based `RtcFrame` as
`coordinateInfo.wasmRtcFrame`. Pass that frame to auxiliary parsers for the
same loaded model so grids, alignments, and symbolic geometry use the same
RTC offset. If `originShift` is nonzero, subtract it from each Y-up grid
and alignment point. Symbols store plan positions as `(renderX, renderZ)`
pairs with a separate elevation. Subtract `originShift.x` from the first
coordinate, `originShift.z` from the second and `originShift.y` from `worldY`.

```typescript
const bytes = new Uint8Array(await file.arrayBuffer());
const loaded = await processor.process(bytes);
const frame = loaded.coordinateInfo.wasmRtcFrame;
const gridLines = processor.parseGridLines(bytes, frame);
const alignmentLines = processor.parseAlignmentLines(bytes, frame);
const symbols = processor.parseSymbolicRepresentations(bytes, frame);
try {
  console.log(gridLines?.length, alignmentLines?.length, symbols?.totalCount);
} finally {
  symbols?.free(); // WASM-owned collection; typed arrays need no cleanup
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

`GeometryProcessor` also carries the Rust exporters: `exportGlb`, `exportGlbFromMeshes`, `exportObj`, `exportUsd`, `exportIfcx`, `exportStep`, `exportMerged`, `exportCsv`, `exportJson`, `exportJsonld`, `exportHbjson`, `exportDfjson`, `exportKmzFromMeshes` and `exportLandXmlTerrain`. In a browser, call `await processor.ensureExtras()` once to load the lazy `@ifc-lite/wasm/extras` binary before calling them. Each returns `null` until the processor is initialized. See the [`@ifc-lite/export` README](../export/README.md).

## API

See the [Geometry Guide](https://ifclite.dev/docs/guide/geometry/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-litegeometry).

`GeometryProcessor.planMapConversionNormalization(content)` returns a JSON
entity-patch plan for opt-in STEP coordinate compatibility export. Initialize
the processor first and dispose it in `finally`. Canonical Rust validates units,
placements and representation ownership; unsupported coordinate consumers return
warnings with no patches. `StepExporter.exportAsync({ normalizeMapGeometry:
true })` applies this plan after edits using its existing modification ledger.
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

[MPL-2.0](../../LICENSE)
