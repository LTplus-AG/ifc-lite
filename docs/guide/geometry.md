# Geometry Processing

Guide to geometry extraction and processing in IFClite.

## Overview

All geometry is produced by a single Rust pipeline (`produce_element_meshes`
in the processing crate), whether it runs through the browser WASM build, the
worker pool, or a native host. Fixes to the mesher apply across paths.
The same element can have different render coordinates depending on how
the model was loaded.

Flat batches can reuse the local mesh of an `IfcMappedItem` source item across
occurrences. Each occurrence still resolves its own mapping, placement, styles
and opening cuts. Rust callers sharing an item cache across routers must use a
fresh cache for each immutable model. `EntityDecoder::cached_unit_scales()`
returns the length and plane-angle multipliers once both have been resolved or
seeded. Until then it returns `None` without scanning the project, and the
mapped leaf cache skips the lookup.

Rust callers can inspect `EntityDecoder::uniform_context_precision()` for a
restricted source-precision certificate: one project, one owned 3D context,
complete direct subcontexts and an explicit SI length unit. It verifies all
representation context references and unit mapped scales. Missing or conflicting
provenance returns `None`, without inferring a default `Precision`.
Fresh `SourceBundle::decoder()` instances share lazy certificate results across
native jobs and compact browser batches, retaining success and decline separately
for strict geometry admission and permissive reads. The immutable source owns
both its canonical index and the private once cells; independently supplied
indexes cannot install or share certificate authority. Borrowed compatibility
decoders retain only their own result. This certificate does not yet change mesh
production; the normalization consumer belongs to the next stack layer.

IFClite processes IFC geometry through a streaming pipeline:

```mermaid
flowchart TB
    subgraph Input["IFC Geometry Types"]
        Extrusion["ExtrudedAreaSolid"]
        Brep["FacetedBrep"]
        Clipping["BooleanClipping"]
        Mapped["MappedItem"]
    end

    subgraph Router["Geometry Router"]
        Detect["Type Detection"]
        Select["Processor Selection"]
    end

    subgraph Processors["Specialized Processors"]
        ExtProc["Extrusion Processor"]
        BrepProc["Brep Processor"]
        CSGProc["CSG Processor"]
        MapProc["Instance Processor"]
    end

    subgraph Output["GPU-Ready Output"]
        Mesh["Triangle Mesh"]
        Buffers["Vertex Buffers"]
    end

    Input --> Router
    Router --> Processors
    Extrusion --> ExtProc
    Brep --> BrepProc
    Clipping --> CSGProc
    Mapped --> MapProc
    Processors --> Output

    style Input fill:#6366f1,stroke:#312e81,color:#fff
    style Router fill:#2563eb,stroke:#1e3a8a,color:#fff
    style Processors fill:#10b981,stroke:#064e3b,color:#fff
    style Output fill:#a855f7,stroke:#581c87,color:#fff
```

## Tessellation Quality

Curved geometry (swept pipes, cylinders, fillets, NURBS patches) is
approximated with straight segments. The detail level is selectable per
`GeometryProcessor` — no WASM rebuild needed:

| Level | Curved-surface segment density | Profile circles (opening cutters / caps) | Use case |
|-------|-------------------------------|------------------------------------------|----------|
| `'lowest'` | ×0.25 | max 8 segments | Maximum throughput, previews |
| `'low'` | ×0.5 | max 16 segments | Mobile, large federated models |
| `'medium'` (default) | ×1 — historical densities | 36 segments | General use |
| `'high'` | ×2 | 36 (never finer) | Smooth pipes / cylinders |
| `'highest'` | ×4 | 36 (never finer) | Close-up curved detail |

```typescript
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';

// At construction…
const geometry = new GeometryProcessor({
  enableInstancing: false,
  tessellationQuality: 'high',
});
const meshes: MeshData[] = [];
try {
  await geometry.init();

  // …or at runtime, BEFORE processing (already-emitted meshes are not
  // regenerated — reload the model to apply a new level):
  geometry.setTessellationQuality('low');

  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') meshes.push(...event.meshes);
    if (event.type === 'complete' && event.skippedHungElements) {
      throw new Error('Geometry skipped some elements');
    }
  }
} finally {
  geometry.dispose();
}
```

The same knob exists on the raw WASM API for consumers driving
`processGeometryBatch` directly:

```typescript
import { IfcAPI } from '@ifc-lite/wasm';

const api = new IfcAPI();
api.setTessellationQuality('highest'); // applies to subsequent batches
```

**Performance trade-off.** Triangle count and processing time on
curved-heavy models scale roughly with the density multiplier: `'highest'`
can quadruple the triangles of a pipe-rack model, `'lowest'` quarters them.
Boxy architectural models (extrusions, breps) are barely affected — only
curved tessellation scales.

**Guarantees:**

- Leaving the level unset (or passing `'medium'` / `null`) produces output
  **byte-for-byte identical** to previous releases — upgrading is safe.
- Segment counts rise monotonically with the level (never fewer triangles
  at a higher level).
- Profile-plane outlines (extruded caps and opening cutters) never get
  *finer* than `'medium'` — denser opening circles only multiply earcut
  cap-bridge slivers on plates with bolt holes. They do coarsen below
  `'medium'` for preview levels.
- WASM paths only (main-thread, streaming and worker pool); the native
  Tauri pipeline does not consume the level yet.

## Mesh Data Structure

```mermaid
classDiagram
    class MeshData {
        +number expressId
        +string? ifcType
        +Float32Array positions
        +Float32Array normals
        +Uint32Array indices
        +Float32Array? uvs
        +number[] color
        +number[]? origin
    }

    class GeometryResult {
        +MeshData[] meshes
        +number totalTriangles
        +number totalVertices
        +CoordinateInfo coordinateInfo
    }

    class CoordinateInfo {
        +Vec3 originShift
        +AABB originalBounds
        +AABB shiftedBounds
        +boolean hasLargeCoordinates
        +Vec3? wasmRtcOffset
        +RtcFrame? wasmRtcFrame
        +number? buildingRotation
        +number? lengthUnitScale
    }

    GeometryResult "1" --> "*" MeshData
    GeometryResult "1" --> "1" CoordinateInfo
```

!!! warning "Winding order is not outward-guaranteed"
    Triangle winding in IFC-derived meshes is unreliable by design: source
    breps and CSG results do not guarantee outward-facing triangles. Renderers
    must draw double-sided (`cullMode: 'none'` / `DoubleSide`) and must not use
    winding for front/back-face decisions; shade with
    `abs(dot(normal, viewDir))` or depth testing instead. The bundled
    `@ifc-lite/renderer` already does this.

### Accessing Mesh Data

```typescript
import { GeometryProcessor, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';

const geometry = new GeometryProcessor({ enableInstancing: false });
const meshes: MeshData[] = [];
let coordinateInfo: CoordinateInfo | undefined;
try {
  await geometry.init();
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') meshes.push(...event.meshes);
    if (event.type === 'complete') {
      if (event.skippedHungElements) throw new Error('Geometry skipped some elements');
      coordinateInfo = event.coordinateInfo;
    }
  }
} finally {
  geometry.dispose();
}

// Get all meshes, also type geometry, rooms and openings (see "Batching" to draw only the building)
for (const mesh of meshes) {
  console.log(`Entity #${mesh.expressId}:`);
  console.log(`  Vertices: ${mesh.positions.length / 3}`);
  console.log(`  Triangles: ${mesh.indices.length / 3}`);
  console.log(`  Color: rgba(${mesh.color.join(', ')})`);
}

// Find mesh by entity ID
const wallMesh = meshes.find(m => m.expressId === wallId);

// Precomputed model bounds (from coordinate info on the complete event)
const bounds = coordinateInfo?.shiftedBounds;
console.log(`Model bounds:`, bounds);
```

Binary geometry caches preserve the complete `CoordinateInfo` metadata.
Format v24 adds optional `boundsRecoveryFallbackCount` and `lengthUnitScale`:
a recorded zero recovery count survives a cache hit, while missing values
remain unknown. Reading older entries leaves these fields absent; the
viewer’s versioned cache key rebuilds older entries once.

Format v25 also keeps the optional per-mesh `shadingColor`, `localBounds`
(pre-placement object-space AABB) and `localToWorld` (placement matrix), so
a cache hit carries the same values as the fresh load. Older entries read
these fields as absent; nothing is inferred from `origin` or chunk bounds.

### From a mesh vertex to IFC coordinates

Set `enableInstancing: false` on `GeometryProcessor` so repeated parts arrive
as meshes. Keep only placed geometry with `isPlacedGeometryClass(geometryClassOf(mesh))`
using both helpers from `@ifc-lite/geometry/geometry-class`. Type geometry has
no placement in the building.

For a placed WASM mesh, add `mesh.origin` once to the vertex in `mesh.positions`.
An absent origin means zero. The result is a Y-up render point in metres.
You can measure distances between points in that frame directly. To recover
IFC world coordinates, rotate the point to Z-up and restore the model translation.
Keep the sums in JavaScript numbers so large coordinates retain their precision.

Use `result.coordinateInfo` from `process()`. For `processAdaptive()`,
`processStreaming()` or `processParallel()`, keep `event.coordinateInfo` from
`complete`. A batch may lack it, and small adaptive loads normally skip the
`rtcOffset` event (from the next release they emit it before `unitRefused`).
That event describes only the WASM part of the translation.

```typescript
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { renderFrameWorldOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';

function ifcVertex(mesh: MeshData, i: number, info: CoordinateInfo, scale = info.lengthUnitScale) {
  const [x, y, z] = mesh.origin ?? [0, 0, 0];
  const p = mesh.positions, k = 3 * i;
  const v = viewerToIfcAxes({ x: x + p[k]!, y: y + p[k + 1]!, z: z + p[k + 2]! });
  const d = renderFrameWorldOffset(info);
  const metres = [v.x + d.x, v.y + d.y, v.z + d.z];
  const projectUnits = scale !== undefined && Number.isFinite(scale) && scale > 0
    ? metres.map(n => n / scale) : undefined;
  return { metres, projectUnits };
}
```

For a single project, `ifcVertex(mesh, 0, info)` uses `info.lengthUnitScale`
directly. The ownership lookup returns `undefined` for single-project files.

For example, a Y-up render point `(2, 0, 1)` becomes `(2, −1, 0)` in Z-up.
With a combined IFC offset of `(2600123.456, 1200345.678, 432.1)` metres, the
result is `(2600125.456, 1200344.678, 432.1)` metres. For a millimetre project,
divide the **whole point** by 0.001 to get `(2600125456, 1200344678, 432100)` mm.
If the scale is missing or invalid, `projectUnits` is `undefined`.

Check ownership **only for files with several projects**. The load reports
one scale even when their units differ. Call
`resolveOwningIfcProjectId(store.entityIndex, store.relationships, mesh.expressId)`
from `@ifc-lite/parser`. If it returns `undefined`, use only `metres`.
The scale alone cannot confirm ownership because `resolveEntityLengthUnitScale`
silently falls back to the first project's scale when the owner is unknown.
Trust project units only when the owner's length unit can be resolved.
An unreadable declaration can also yield a fallback scale, so use only
`metres` in that case. For a known owner with a resolved unit, pass
`resolveEntityLengthUnitScale(store.source, store.entityIndex, store.relationships, mesh.expressId)`
as the fourth argument to `ifcVertex`. Resolve the scale once per element.

Mapping IFC world coordinates to a projected coordinate system is a separate
step using `IfcMapConversion`.

### Exact extrusion source definitions

`GeometryProcessor.extractExtrusionDefinitions` returns the authored
`IfcExtrudedAreaSolid` profile, direction, depth, and placement separately from
each product occurrence. It accepts raw IFC bytes and optional product STEP IDs.
Omit the IDs to inspect every product; pass an empty `Uint32Array` to select none.
The result type comes from the generated WASM binding.

```typescript
import { GeometryProcessor, type ExtrusionDefinitions } from '@ifc-lite/geometry';

async function inspectExtrusions(bytes: Uint8Array, productId: number): Promise<ExtrusionDefinitions> {
  const geometry = new GeometryProcessor();
  await geometry.init();
  try {
    const definitions = geometry.extractExtrusionDefinitions(bytes, new Uint32Array([productId]));
    if (!definitions) throw new Error('Geometry processor is not initialized');
    return definitions;
  } finally {
    geometry.dispose();
  }
}
```

Source references use exact EXPRESS keys: `SweptArea`, `Position`, and
`ExtrudedDirection` on the solid, and `Position` on the profile. `source.Depth`,
profile loop coordinates and the optional `position_matrix` and
`profile_position` retain IFC file length units. `length_unit_scale` converts
file lengths to metres; nominal area and volume remain in squared and cubed
file units. Each occurrence's column-major `world_from_source` maps solid-local
coordinates to absolute IFC Z-up metres. For a profile point, apply
`world_from_source × position_matrix × profile_position` in that order, using
identity for an absent position. The `status` field reports unsupported or
invalid sources explicitly; a missing `nominal_quantities` value is not zero.

In the viewer, the Measure panel's **Qty** tab shows authored IFC Qto,
measurements computed from the mesh, and nominal IFC source geometry as separate
sections. The source section lists each selected swept disk or extrusion
occurrence with its STEP solid ID. Extrusion profile area, projected height and
nominal volume describe the unplaced source before occurrence transforms;
swept-disk centreline length reflects the placed occurrence. Neither is added
into a product total, since openings, voids, CSG cuts and overlaps can change
the product. A CSG operand is marked as such.

### Drilling from a Mesh Back to its Source Item

An element's `expressId` names the wall; it does not name the piece of the wall
you just clicked. `MeshData.geometryItemId` does. It is the **STEP express id of
the `IfcRepresentationItem` the mesh was tessellated from**, so on a wall built
from several solids each mesh names its own `IfcExtrudedAreaSolid`,
`IfcFacetedBrep` or `IfcBooleanResult`. Because it is a STEP instance name, it resolves
against the same entity index as any other id, so you can read the source line
back out of the file:

```typescript
import type { MeshData } from '@ifc-lite/geometry';

/** The raw STEP text of the representation item a mesh was tessellated from. */
function sourceItemText(mesh: MeshData): string | undefined {
  // Absent is a real state; see "When it is absent" below. It is never `0`.
  if (mesh.geometryItemId === undefined) return undefined;

  // Representation items are indexed in `entityIndex.byId` like every other
  // entity. They are NOT in the entity TABLE (the columnar parser classifies
  // them as skip-category and never materialises them), so
  // `store.entities.getTypeName(...)` has nothing to return for one. Take the
  // type off the ref instead.
  const ref = store.entityIndex.byId.get(mesh.geometryItemId);
  if (!ref) return undefined;

  console.log(`#${mesh.expressId} came from #${ref.expressId} (${ref.type})`);
  return store.source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
}

for (const mesh of result.meshes) {
  const text = sourceItemText(mesh);
  if (text) console.log(text);
}
```

`geometryItemId` is **disjoint from `materialId`**, the other source id on
`MeshData`. `materialId` is an `IfcMaterial` express id, set on the meshes that
slice a wall or slab by material layer. The two are never both set, and they
name different classes of entity, so neither is a fallback for the other:
following `materialId` as though it were a representation item lands on the
wrong entity, which is exactly the confusion the split fixed (#3199).

#### When it is absent

`geometryItemId` is `undefined` when there is no id to carry, never `0`. STEP
instance names start at `#1`, so a zero can only be a producer's own "no
reference" sentinel, and the pipeline filters it to absent at the single place
both source ids are set.

Absence means **"no item identity is available here"**, not "this geometry has
no source item". The item existed; the mesh you are holding was merged from more
than one of them, so no single id describes it. The cases:

- **The single merged mesh fallback.** The element was emitted as one mesh for
  its whole body rather than one mesh per representation item.
- **The cached `IfcMappedItem` path.** A representation map's items were merged
  into one template, so the template names none of them individually.
- **A colour-merged batch.** Many entities' vertices share one `MeshData`,
  identified per-vertex by `entityIds`; one item id cannot name many entities'
  geometry.

A material-layer slice is a fourth kind of absence with a different reading: it
carries `materialId` instead, so the identity is present but is a material's,
not an item's.

### Canonical triangle provenance

Item-identified meshes extracted from WASM carry optional `appearanceSource`
metadata. Its `indices` reference identifies the current topology, while
`sourceIndices` identifies the canonical unsplit triangle order. At extraction,
both reference the existing mesh index array; no geometry buffer is copied.
Those shared references survive worker structured clone and buffer transfer.

Consumers that split triangles must carry a `cornerIndices` mapping from each
current triangle corner to its canonical triangle corner. A consumer that
rebuilds topology without such a mapping must discard the metadata. This is
provenance for matching authored UVs to actual geometry, not a claim that every
item is eligible for editing. Transports and caches must explicitly preserve
the array identities before a downstream authoring tool can rely on them.
Keeping a fragment may retain its original unsplit index array; callers that
release CPU geometry must release this metadata too.

## Streaming Geometry

Process geometry incrementally for large files:

```mermaid
sequenceDiagram
    participant Parser
    participant Processor as Geometry Processor
    participant Collector as Mesh Collector
    participant GPU as WebGPU

    loop Batch Processing
        Parser->>Processor: Entity batch
        Processor->>Processor: Triangulate
        Processor->>Collector: Mesh batch
        Collector->>GPU: Upload buffers
        Note over GPU: Render visible meshes
    end
```

### Streaming Example

```typescript
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { Renderer } from '@ifc-lite/renderer';

const geometry = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes
const renderer = new Renderer(canvas);

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
// Leaves these out, and type geometry: shapes of IFC type objects that have no place in the building
const isBuilt = (mesh: MeshData) =>
  isPlacedGeometryClass(geometryClassOf(mesh)) && !notBuilt.includes(mesh.ifcType ?? '');

try {
  await geometry.init();
  await renderer.init();

  // Stream geometry progressively
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    switch (event.type) {
      case 'start':
        console.log('Starting geometry extraction');
        break;

      case 'unitRefused':
        throw new Error('Unusable length unit');

      case 'batch':
        // Upload meshes to GPU as they arrive
        if (!renderer.addMeshes(event.meshes.filter(isBuilt), true).ok) {
          throw new Error('GPU upload failed');
        }

        // Render current state
        renderer.render();
        console.log(`Meshes so far: ${event.totalSoFar}`);
        break;

      case 'complete':
        if (event.skippedHungElements) throw new Error('Geometry skipped some elements');
        // Finalize rendering
        renderer.fitToView();
        renderer.render();
        console.log(`Complete: ${event.totalMeshes} meshes`);
        break;
    }
  }
} finally {
  geometry.dispose();
}
```

Three details in this example decide what you see:

- **Repeated parts:** for larger files a worker pool packs opaque parts that repeat often into `event.instancedShards`, and they are then missing from `event.meshes`. `enableInstancing: false` delivers every part in `event.meshes`. Models with many repeats can then need more memory and draw calls.
- **Type geometry:** IFC type objects such as door or window types can carry a shape of their own that has no place in the building. `isBuilt` leaves these shapes out of every batch. A file without any placed geometry (a type library) then draws nothing. For such a file, collect all meshes first and call `selectModelMeshes()` from the same module once on the whole list: it then keeps the types that no element uses.
- **Rooms and openings:** rooms, zones, openings and virtual elements can arrive as meshes too. They are not built parts and can cover walls, doors and windows, so the example leaves them out by `ifcType`.

Use the following loops as alternatives inside the preceding `try` block, with a fresh renderer for each load.

## Parallel and Adaptive Processing

On multi-core machines the processor can distribute geometry across Web
Workers. Each runs its own WASM instance on a disjoint slice of the element
list. Batches arrive as each worker completes them.

```typescript
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

// Explicit worker-pool streaming
for await (const event of geometry.processParallel(new Uint8Array(buffer))) {
  if (event.type === 'unitRefused') throw new Error('Unusable length unit');
  if (event.type === 'complete' && event.skippedHungElements) {
    throw new Error('Geometry skipped some elements');
  }
  if (event.type !== 'batch') continue;
  const placed = event.meshes.filter(
    (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
  );
  if (!renderer.addMeshes(placed, true).ok) throw new Error('GPU upload failed');
}
```

`processAdaptive()` is the recommended entry point: it picks the best path
automatically. Small files (below a 2 MB threshold by default) are processed
in one shot for instant display; larger files use the parallel worker pool
when available, falling back to main-thread streaming otherwise:

```typescript
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
  switch (event.type) {
    case 'unitRefused':
      throw new Error('Unusable length unit');
    case 'batch':
      // Note: multiple meshes may share an expressId (one per material/part);
      // group by expressId for per-element rendering or picking.
      if (!renderer.addMeshes(
        event.meshes.filter(
          (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
        ),
        true,
      ).ok) throw new Error('GPU upload failed');
      break;
    case 'complete':
      if (event.skippedHungElements) throw new Error('Geometry skipped some elements');
      renderer.fitToView();
      renderer.render();
      break;
  }
}
```

In 20.1.0, `unitRefused` has no `partial` field. A streamed refusal can affect only some projects, and the small-file path can finish without emitting a refusal. Check that placed meshes were received. From the next release, `partial: true` means other projects have usable units. An absent `partial` on a refusal means the whole file was refused. Listen throughout the stream and treat any refusal as incomplete geometry. A worker pool can report the refusal after `rtcOffset`. From the next release, even a small refused load can reach `complete` with zero meshes and no `batch` event.

Other ways: `process` when you want one awaited `GeometryResult`; `processStreaming` when you must stay on the main thread.

Use `canRunWorkerPool()` from `@ifc-lite/geometry` to check worker support.
Pass the uncompressed source size in bytes to `canRunWorkerPool(byteLength)`
to include the memory check. Hosts sharing the main engine should serialize
streaming loads when this returns false.

The worker count is chosen by a cores/memory heuristic; geometry output is
identical regardless of the count (workers process deterministic, disjoint
slices).

### Workers without cross-origin isolation

When a page cannot share memory, the pool takes a snapshot of the input byte
range and sends private copies to the pre-pass and geometry workers. Each
geometry worker calls `setSourceBytes` on its first batch and reuses that
source. The caller keeps its buffer. The pool budgets the copies against file
size and `navigator.deviceMemory` (4 GiB when unavailable), including when
you request a worker count. If the pre-pass and one geometry worker cannot
both fit, `planLoadWorkerCount(sizeMiB).count` is zero. In that case
`processParallel` and the large-file arm of `processAdaptive` use
`processStreaming` on the main thread without making a pool snapshot.
The streaming path reuses the input view or reads a `File` in full once.
Sharded scanning and out-of-core reads require shared memory. Only pool
loads invoke the entity index callback.

For a host such as a `file://` page, bundle a worker entry containing
`import '@ifc-lite/geometry/worker'` as a single classic script (IIFE).
Use the same package versions for the worker and the page. Supply a factory
that returns a fresh dedicated worker for every call, including replacements.
The pool owns these workers and terminates them on completion, failure or
cancellation. The default factory still creates module workers.

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';

async function loadOffline(ifc: Uint8Array, workerScript: string, binary: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([workerScript], { type: 'text/javascript' }));
  const processor = new GeometryProcessor({
    workerFactory: () => new Worker(url),
    workerWasm: binary,
  });
  try {
    for await (const event of processor.processParallel(ifc)) {
      if (event.type === 'complete') console.log(event.totalMeshes);
    }
  } finally {
    processor.dispose();
    URL.revokeObjectURL(url);
  }
}
```

`workerWasm` accepts the matching `ifc-lite_bg.wasm` bytes as an `ArrayBuffer`
or `Uint8Array`, or a compiled `WebAssembly.Module` if the host can clone it.
It takes priority over `wasmUrls.wasm` and defaults `deferMainThreadInit` to
true. The streaming fallback can initialize the main engine from the
supplied binary offline. If a concurrent default initialization fails, the
fallback retries with the supplied binary. The small-file arm of `processAdaptive` and other
main-thread methods use the normal main engine configuration.
Pass the factory to `canRunWorkerPool(byteLength, factory)` to check adaptive eligibility
when the host supplies workers without a global `Worker` constructor.

### Sharing one pre-pass with a custom pool

The built-in pool already distributes one streaming pre-pass. For your own
worker protocol, `buildGeometryPrePass` wraps `IfcAPI.buildPrePassOnce` and
clears the producer cache before returning or throwing. Its `GeometryPrePass`
result contains only structured-cloneable values. Send it with the exact
source bytes, matching engine version and matching settings. Each job is
three `Uint32` values (express ID, start byte, end byte). Split at triple
boundaries and send each job once. A transfer list would detach columns
that the next worker still needs.

```typescript
import { buildGeometryPrePass } from '@ifc-lite/geometry';
import { IfcAPI } from '@ifc-lite/wasm';

// Initialize WASM in each realm before creating an IfcAPI.
function distribute(source: Uint8Array, workers: Worker[]) {
  const api = new IfcAPI();
  try {
    const pre = buildGeometryPrePass(api, source);
    workers.forEach((worker, index) => {
      const start = Math.floor(index * pre.totalJobs / workers.length);
      const end = Math.floor((index + 1) * pre.totalJobs / workers.length);
      if (end > start) worker.postMessage({
        source, pre: { ...pre, jobs: pre.jobs.slice(3 * start, 3 * end), totalJobs: end - start },
      });
    });
  } finally {
    api.free();
  }
}
```

In the receiving worker, install the source once. Keep the unit, rotation,
RTC, style, material and opening data from the same scan. This example counts
flat meshes. If you extract individual meshes, free each handle in its own
`finally` block.

```typescript
import type { GeometryPrePass } from '@ifc-lite/geometry';
import { IfcAPI } from '@ifc-lite/wasm';

function meshCount({ source, pre }: { source: Uint8Array; pre: GeometryPrePass }) {
  const api = new IfcAPI();
  try {
    api.setSourceBytes(source);
    if (pre.styleFinishes) api.setStyleFinishes(pre.styleIds, pre.styleFinishes);
    const [x, y, z] = pre.rtcOffset ?? [0, 0, 0];
    const meshes = api.processGeometryBatchFromSource(
      pre.jobs, pre.unitScale, x, y, z, pre.needsShift,
      pre.voidKeys, pre.voidCounts, pre.voidValues, pre.styleIds, pre.styleColors,
      pre.planeAngleToRadians, pre.materialElementIds, pre.materialColorCounts, pre.materialColors,
    );
    try { return meshes.length; } finally { meshes.free(); }
  } finally {
    try { api.clearPrePassCache(); } finally { api.free(); }
  }
}
```

### Hung elements and abandoning a stream

A worker in the parallel pool runs one synchronous WASM call at a time. By
default, an element whose geometry never finishes stalls the stream. Pass
`hungJobTimeoutMs` (for example `DEFAULT_HUNG_JOB_TIMEOUT_MS`, 45 s) to opt in
to recovery, but only if you handle `complete.skippedHungElements`:

1. A worker silent inside a multi-element call for that budget is replaced, and that call is re-run one element per call.
   Nothing is skipped at this stage.
2. A worker silent inside a single-element call for twice that budget is
   replaced and the element is skipped.
3. Everything else the worker had queued is replayed on the replacement.

"Silent" means no in-call heartbeat: the kernel reports progress from inside a
long call, so an element that is slow but still working is neither replayed nor
skipped. A single call that runs past 10 minutes is recovered
the same way even while it reports progress.

A load that skipped elements still completes. `complete.skippedHungElements`
lists their express ids and counts by IFC type, so treat such a `complete` as
a partial result: tell the user, and don't cache it as the full model. After 16
replacements the pool stops recovering, and the stream stalls as it did before
recovery existed.

The pool does not stop its workers when you stop iterating. A
generator waiting on a silent worker cannot run its cleanup from `return()`,
so pass a `signal` and abort it when you abandon the stream (cancel, timeout,
or a newer load):

```typescript
import { DEFAULT_HUNG_JOB_TIMEOUT_MS } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

const controller = new AbortController();
for await (const event of geometry.processAdaptive(new Uint8Array(buffer), {
  signal: controller.signal,
  hungJobTimeoutMs: DEFAULT_HUNG_JOB_TIMEOUT_MS,
})) {
  if (event.type === 'unitRefused') throw new Error('Unusable length unit');
  if (event.type === 'batch') {
    const placed = event.meshes.filter(
      (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
    );
    if (!renderer.addMeshes(placed, true).ok) throw new Error('GPU upload failed');
  }
  if (event.type === 'complete' && event.skippedHungElements) {
    const { expressIds, byType } = event.skippedHungElements;
    console.warn(`${expressIds.length} element(s) skipped`, byType);
  }
}
// Elsewhere, on cancel: controller.abort();
```

For `GeometryProcessor.processParallel`, pass `signal` and `hungJobTimeoutMs`
immediately after `sourceFingerprint`. Both entry points also honor `signal`
when a load falls back to main-thread streaming. Direct `processStreaming`
calls take the same optional signal as the fifth argument, after `sharedRtcOffset`.
Aborting after `start` skips the pre-pass if it hasn't begun. Aborting while
paused at a batch closes the stream without waiting for another request.
A batch request already in progress can finish internally, but the stream
emits no further batches or completion event.

## Coordinate Handling

IFC files often use large georeferenced coordinates that cause precision issues:

```mermaid
flowchart LR
    subgraph Problem["Problem"]
        Large["Large Coordinates<br/>(6-7 digit values)"]
        Precision["Float32 Precision Loss"]
        Jitter["Visual Jitter"]
        Large --> Precision --> Jitter
    end

    subgraph Solution["Solution"]
        Detect["Detect Large Coords"]
        Shift["Auto-Shift to Origin"]
        Store["Store Offset"]
        Detect --> Shift --> Store
    end

    Problem --> Solution

    style Problem fill:#dc2626,stroke:#7f1d1d,color:#fff
    style Solution fill:#16a34a,stroke:#14532d,color:#fff
```

### Auto Origin Shift

The [vertex conversion](#from-a-mesh-vertex-to-ifc-coordinates) uses
`renderFrameWorldOffset` to combine two translations in metres.

- `wasmRtcOffset` is the IFC Z-up offset subtracted by WASM. It is absent
  when WASM applies no offset. The full `wasmRtcFrame` also records a
  `needsShift: false` decision for auxiliary parsers.
- `originShift` is the subsequent Y-up translation subtracted by JavaScript.
  `hasLargeCoordinates` describes only this step. It can be false for a model
  that WASM moved hundreds of kilometres.

Streaming, the worker pool and small adaptive loads skip the JavaScript shift
when WASM applied RTC. Otherwise the first eligible batch can trigger it.
`process()` checks all mesh bounds even after RTC, so **both offsets can apply**.
See [how the bounds determine the shift](../architecture/coordinate-handling.md#limits-for-the-model-bounds).

For a mesh in a [federation](federation.md#coordinates-in-a-federation), read
its current origin and model metadata after any rebase. For a shared camera,
use `federationFrameInfo` from `@ifc-lite/geometry/world-frame`. The viewer,
`ifc-lite clash --bcf` and `bim.bcf` already handle [BCF coordinate frames](bcf.md#coordinate-frames).

## Geometry Processors

### Extrusion Processor

Handles `IfcExtrudedAreaSolid` entities:

```mermaid
flowchart LR
    subgraph Input
        Profile["2D Profile"]
        Direction["Extrusion Direction"]
        Depth["Extrusion Depth"]
    end

    subgraph Process
        Triangulate["Triangulate Profile<br/>(earcutr)"]
        Extrude["Generate Side Faces"]
        Cap["Create End Caps"]
    end

    subgraph Output
        Mesh["3D Mesh"]
    end

    Profile --> Triangulate
    Triangulate --> Extrude
    Direction --> Extrude
    Depth --> Extrude
    Extrude --> Cap
    Cap --> Mesh

    style Input fill:#6366f1,stroke:#312e81,color:#fff
    style Process fill:#2563eb,stroke:#1e3a8a,color:#fff
    style Output fill:#a855f7,stroke:#581c87,color:#fff
```

### Brep Processor

Handles `IfcFacetedBrep` (and tessellated face-set) entities in Rust. Each
face is projected to its plane and triangulated: simple quads take a fast fan
path, faces with holes go through polygon triangulation with hole support
(falling back to a fan if that fails).

### Boolean Operations

Handles `IfcBooleanResult`, `IfcBooleanClippingResult`, and opening voids
(`IfcRelVoidsElement`).
Void cutting uses one Rust CSG kernel with exact arithmetic predicates over
snapped inputs. Near-coplanar reconciliation and f32 mesh storage have finite
resolution; exact predicates do not guarantee that every emitted mesh is closed.
`intersection_solid` returns `BelowKernelResolution` when no solid is trusted.
Its reported thickness describes the limiting output component, including flat
contact patches, and does not measure physical penetration below that resolution.

The raw Rust `kernel::arrangement::boolean` entry reports budget exhaustion
through `kernel::budget::tripped()`. Callers must check it before interpreting
an empty triangle list; `boolean_with_conformity` also exposes a completion
status. Zone geometry splitting refuses an exhausted intersection, zone union
or remainder with `None` (`undefined` from `splitMeshByZones`), so a failed cut
cannot appear as a successful whole-element remainder.

```mermaid
flowchart LR
    First["First Operand"]
    Second["Second Operand"]
    Op["Boolean Operation<br/>(Difference/Union/Intersection)"]
    Result["Result Mesh"]

    First --> Op
    Second --> Op
    Op --> Result

    style First fill:#6366f1,stroke:#312e81,color:#fff
    style Second fill:#6366f1,stroke:#312e81,color:#fff
    style Op fill:#2563eb,stroke:#1e3a8a,color:#fff
    style Result fill:#a855f7,stroke:#581c87,color:#fff
```

## Batching

The renderer automatically groups geometry by colour into a small number of
batched draw calls (one `BatchedMesh` per colour group), so a model with many
repeated elements still renders in a handful of draws — no manual step:

```typescript
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

const geometry = new GeometryProcessor({ enableInstancing: false });
const meshes: MeshData[] = [];
try {
  await geometry.init();
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') meshes.push(...event.meshes);
    if (event.type === 'complete' && event.skippedHungElements) {
      throw new Error('Geometry skipped some elements');
    }
  }
} finally {
  geometry.dispose();
}

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
const model = meshes.filter(
  (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
);
if (!model.length) throw new Error('No placed building geometry');

// The renderer batches by colour when you load the meshes.
if (!renderer.loadGeometry(model).ok) throw new Error('GPU upload failed');
```

In addition, repeated opaque geometry (e.g. Tekla-style bolt/part repetition)
can be routed to a GPU-instancing path: the streaming batch events carry
packed instanced shards when the processor's `enableInstancing` option is on
(the default). Both primary and federated multi-model loads support GPU
instancing: pass the owning `modelIndex` (and offset express IDs) to
`scene.addInstancedShard(device, shard, modelIndex)`. See the
[Rendering Guide](rendering.md#gpu-instancing) for how shards are uploaded.

### Item Ids on Instanced Occurrences

Instanced occurrences carry `geometryItemId` too, so instancing is no longer a
reason to lose the drill-to-source link. **Do not turn instancing off to get
item ids**: that trade no longer exists, and it costs you the draw-call win for
nothing.

On the wire the id rides the shard: `decodeInstancedShard` returns each
occurrence with an optional `itemId`, and the renderer's `prepareInstancedRender`
turns that into a per-template `itemIds` column parallel to `entityIds`. An
occurrence that renders flat because it fell below the instancing threshold
keeps its id as an ordinary `MeshData.geometryItemId`, so both halves of a model
answer the same question.

`DecodedInstancedShard.carriesItemIds` is how you tell **"this shard declares no
ids at all"** from **"this one piece has no item"**:

```typescript
import { decodeInstancedShard } from '@ifc-lite/geometry';

const shard = decodeInstancedShard(bytes);

if (!shard.carriesItemIds) {
  // Nothing in this shard names an item. Every occurrence's `itemId` is
  // undefined for the SAME reason, so don't report per-piece "unknown source".
} else {
  for (const occurrence of shard.instances) {
    // Here an undefined `itemId` is about this occurrence, not the shard.
    if (occurrence.itemId !== undefined) {
      console.log(`#${occurrence.entityId} <- item #${occurrence.itemId}`);
    }
  }
}
```

The flag is derived from the shard's declared instance-record stride, and the
encoder derives that stride from the data (it only widens the record when some
occurrence actually names an item), so `false` genuinely means "no occurrence
here has one", not "this build cannot see them".

!!! warning "A warm cache can show absence that is about the cache"
    Instanced shards are persisted into the binary cache as raw wire bytes and
    replayed verbatim, without a re-encode. A shard written by a build from
    before item ids shipped is a **v1 shard**: it declares the narrow stride, so
    `carriesItemIds` is `false` and every occurrence in it reports no item,
    even though the current pipeline would produce ids for that same model. The
    decoders read such a shard rather than refusing it, so a host with a warm
    cache can see absence caused by the cache rather than by the geometry.

    Older entries from before item ids shipped were invalidated when the cache
    `FORMAT_VERSION` moved from 15 to 16 (current `FORMAT_VERSION` is 31 in
    `packages/cache/src/types.ts`), so every legacy entry misses once and
    re-meshes. That bump is not about reading old shards — it is about not
    handing NEW ones to an OLD bundle. The cache key carries `FORMAT_VERSION`,
    and a build from before v2 shards refuses any shard version but 1 while the
    streaming loader swallows the error, which would silently drop every
    instanced occurrence under deploy skew or a rollback. After the one
    re-mesh, a warm cache holds v2 shards wherever an occurrence actually names
    an item. A batch where none does is still written at the base stride as
    version 1, so re-meshing does not turn every shard into a v2 one.

## Performance Optimization

### Engine for mesh-only pages {#smaller-engine-for-mesh-only-pages-geometry-core}

For a page that only needs shapes, the normal `@ifc-lite/wasm` is the smallest
engine. You don't have to set anything: exporters, LandXML, clash detection and
PDF underlays are in a second file, which is loaded only when they are used.

**If you already use the alias to `@ifc-lite/wasm/core`:** it still works and
gives the same shapes, but the page downloads about 2 MB more (uncompressed).
To go back to the normal engine, do both steps together:

1. Remove the alias from your bundler configuration.
2. If you pass `wasmUrls: { wasm }` with the core binary, remove that too, or
   point it at the normal file, `@ifc-lite/wasm/ifc-lite_bg.wasm`.

With only the first step, the normal engine code gets the core binary, and
loading fails with a `LinkError`.

For as long as you keep the alias:

- A page that passes explicit `wasmUrls: { wasm }` (see the geometry README's
  Vite setup) must point that URL at the core binary too, for example
  `ENGINE_BINARY_URL.href` imported from `@ifc-lite/wasm/core`. An explicit URL
  wins over the engine's own, and the alias does not change it.
- The core engine can't load the second file. A method that is left out still
  type-checks, but fails at run time.

### Memory-Efficient Processing

Use streaming for large files:

```typescript
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

const geometry = new GeometryProcessor({ enableInstancing: false });

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
// Leaves these out, and type geometry: shapes of IFC type objects that have no place in the building
const isBuilt = (mesh: MeshData) =>
  isPlacedGeometryClass(geometryClassOf(mesh)) && !notBuilt.includes(mesh.ifcType ?? '');

try {
  await geometry.init();
  // Stream geometry in batches
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') {
      if (!renderer.addMeshes(event.meshes.filter(isBuilt), true).ok) {
        throw new Error('GPU upload failed');
      }
      console.log(`Meshes so far: ${event.totalSoFar}`);
    }
    if (event.type === 'complete' && event.skippedHungElements) {
      throw new Error('Geometry skipped some elements');
    }
  }
} finally {
  geometry.dispose();
}
```

To stream on the browser's main thread, pass a requested batch size as the third argument to `processStreaming`. The example requests 50 geometry jobs per batch. The processor can increase that size for large models and split batches by project units. The number of meshes in each event can vary.

```typescript
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

const geometry = new GeometryProcessor({ enableInstancing: false });
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
const isBuilt = (mesh: MeshData) =>
  isPlacedGeometryClass(geometryClassOf(mesh)) && !notBuilt.includes(mesh.ifcType ?? '');

try {
  await geometry.init();
  for await (const event of geometry.processStreaming(new Uint8Array(buffer), undefined, 50)) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') {
      if (!renderer.addMeshes(event.meshes.filter(isBuilt), true).ok) {
        throw new Error('GPU upload failed');
      }
    }
  }
} finally {
  geometry.dispose();
}
```

### Filtering Geometry

To only render specific entity types, filter the meshes after processing:

```typescript
import { expandTypes, parseModel } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';

const { store, report } = await parseModel(buffer);
if (report.completeness !== 'complete') {
  throw new Error(`Incomplete IFC scan (${report.completeness})`);
}

// Get expressIds for types you want
// (expandTypes adds subtypes: many files store walls as IFCWALLSTANDARDCASE)
const wantedIds = new Set(
  expandTypes(['IfcWall', 'IfcDoor', 'IfcWindow'], store.schemaVersion)
    .flatMap((type) => store.entityIndex.byType.get(type) ?? []),
);

// Process all geometry
const geometry = new GeometryProcessor({ enableInstancing: false });
const meshes: MeshData[] = [];
try {
  await geometry.init();
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') meshes.push(...event.meshes);
    if (event.type === 'complete' && event.skippedHungElements) {
      throw new Error('Geometry skipped some elements');
    }
  }
} finally {
  geometry.dispose();
}

// Filter meshes
const filteredMeshes = meshes.filter(m => wantedIds.has(m.expressId));
if (!renderer.loadGeometry(filteredMeshes).ok) throw new Error('GPU upload failed');
```

## Geometry Statistics

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';

const geometry = new GeometryProcessor();
await geometry.init();

const result = await geometry.process(new Uint8Array(buffer));

// Totals are precomputed on the result. They count every mesh, also type geometry, rooms and openings.
console.log('Geometry Statistics:');
console.log(`  Total meshes: ${result.meshes.length}`);
console.log(`  Total triangles: ${result.totalTriangles}`);
console.log(`  Total vertices: ${result.totalVertices}`);
```

## Swept-disk corner limits

At a corner of a piecewise directrix, the mesher projects the circular section
onto the angle bisector. Interior samples of an `IfcIndexedPolyCurve` arc keep
the section normal to the arc's tangent, so only real corners are mitred. The
corner stretch is capped at four times the radius, so turns above about 151°
taper next to the joint.

When the cuts at the two ends of a leg would cross, the mesher reduces them
until no generator on that leg runs backwards, and rechecks every leg that
shares a reduced cut. The section changes size only between planes normal to
the leg, so a hollow disk's bore stays inside its outer wall, and the full
section returns a short distance past a limited cut. A near-reversal too short
even for the capped miter skips its vertex, also where an arc ends. A run with
arcs whose walls still fold is swept again as the polyline through the same
samples. Closed paths keep a shared seam, and exact retraces are rendered as
capped runs.

These guarantees hold within each leg. Where the directrix folds back within
the tube diameter, the walls of different legs can overlap; the mesh stays
closed and faces outward. Legs well under a millimetre long, far from the
directrix origin, can still lose them to f32 rounding of the output positions.

## Opt-in retained browser geometry

`@ifc-lite/wasm` can evaluate supported authored extrusions and swept disks
with the NVIDIA SMLib kernel in a module Worker. This is opt-in and off the
ordinary load path. The executor lives in a separate engine bundle, built with
`BUILD_RETAINED=1 bash scripts/build-wasm.sh` into `packages/wasm/pkg-retained`
and deployed by your application; the default engine never contains it. The
SMLib bundle itself is deployed separately at `/smlib/` (build and stage it as
described in `native/smlib-adapter/README.md`) and is requested only when you
construct an executor.

```ts
import { loadRetainedEngine } from '@ifc-lite/wasm/retained';

declare const ifcBytes: Uint8Array; // the loaded IFC file
const engine = await loadRetainedEngine({ moduleUrl: '/ifc-lite-retained/ifc-lite.js' });
const api = new engine.IfcAPI();
const sources = api.retainedSources(ifcBytes);        // read-only, no Worker
const executor = new engine.RetainedBrowserExecutor(); // loads /smlib/, starts the Worker
const caps = await executor.capabilities();           // rectangle / ordered_region / rational_disk
if (!caps.ordered_region) await executor.qualifyNumericalRoutes();
const [first] = sources.sources();
const display = await sources.execute(first.index, executor, 0.001, 5, 16 << 20);
```

`capabilities()` reads the actual Worker's SDK capability bits; curved regions
and rational disks additionally need that Worker's own
`qualifyNumericalRoutes()` witnesses. A display is
`unstyled_flat_source_only`: f32 evaluation-frame buffers plus f64 row-major
occurrence matrices into absolute IFC Z-up world metres. It is the raw authored
solid only (no openings, enclosing Booleans, styles or persistent face
identity), so it is not final product geometry. `executor.cancellation()`
returns a handle whose `retire()` stays callable while an execution is pending;
a retired or replaced Worker invalidates everything it produced.

### Sharing the source fingerprint with a parser worker

`GeometryProcessor.processAdaptive` accepts an optional `sourceFingerprint` shared
cell. `GeometryProcessor.processParallel` takes it positionally, as the
`sourceFingerprint` argument after `workerCountOverride`. Pass the
same fresh per-load cell to `WorkerParser.parseColumnar`; its layout and lifetime
are documented in [Browser Worker Mode](./parsing.md#browser-worker-mode). Only the
parallel prepass produces this key. Other geometry paths and older WASM builds
leave the cell unavailable, and the parser computes its ordinary source key without
waiting. Geometry streaming and parser index-handoff deadlines remain unchanged.

### Polygonal annotation fills

Ordinary native and WASM geometry processing supports direct
`IfcAnnotationFillArea` items on `IfcAnnotation` products in `Annotation2D` and
`Surface2D` representations. Closed `IfcPolyline` boundaries can contain holes;
object placement and model units use the normal geometry pipeline. Auxiliary
building-type footprints remain excluded.

This initial subset accepts unstyled fills or one solid `IfcFillAreaStyle` RGB
paint, including an IFC2x3 `IfcPresentationStyleAssignment` wrapper. Mixed paint,
hatching/tiling, invalid RGB, unsupported boundaries and exhausted validation
budgets refuse the fill and report an unsupported item. Limits are 64 rings and
2,048 input vertices per fill, with a source-scoped style lookup bounded to
256 MiB of source, one million attached-style edges, 16 KiB per styled record,
and 64 styled items per geometry item. This does not enable PDF vector conversion.

### Re-meshing edited elements

`@ifc-lite/geometry/remesh` re-meshes a few elements after an edit, without reloading the model. `RemeshClient.create(config)` spawns one long-lived wasm worker. Each `remesh` request takes a standalone subgraph buffer from `serializeEntitySubgraph` (`@ifc-lite/export`) and meshes only the requested targets. It runs the load path's own calls: `buildPrePassOnce`, `processGeometryBatch`, then `convertMeshCollectionToBatch`. The request carries the RTC frame the model was meshed in and the load-time style wire, because the subgraph cannot derive either. Pass the same toggles the model was loaded with in the config, or the re-meshed element will not match its neighbours.

```typescript
import { RemeshClient, filterStyleWire } from '@ifc-lite/geometry/remesh';
import { serializeEntitySubgraph } from '@ifc-lite/export';

// Captured when the model loaded: its RTC frame and the pre-pass style wire.
declare const loadFrame: { x: number; y: number; z: number; needsShift: boolean };
declare const loadStyles: { styleIds: Uint32Array; styleColors: Uint8Array };

const client = await RemeshClient.create({
  mergeLayers: false, tessellationQuality: null, skipSmallCuts: false, rectParamFastPath: true,
});
const sub = serializeEntitySubgraph(store, mutationView, { targets: new Set([wallId]) });
const { meshes, csgFailures } = await client.remesh({
  buffer: sub.bytes, // transferred to the worker
  targets: Uint32Array.of(wallId),
  frame: loadFrame,
  ...filterStyleWire(loadStyles.styleIds, loadStyles.styleColors, sub.ids),
});
client.dispose(); // terminates the worker; in-flight requests reject
```

`client.styleWire(sourceBytes)` runs one whole-file pre-pass in the worker and returns that style wire, for a model whose load did not keep one; the viewer captures it once per model. A client whose worker fails or does not answer within `requestTimeoutMs` (default 30 s) is dead: `alive` turns false, requests still in flight and any later ones reject at once, and the caller creates a new client. `RemeshClient.create` has its own deadline, `startTimeoutMs` (default 120 s, covering the wasm fetch and compile): a worker that does not report its engine ready in time, or fails while starting, rejects `create` and is terminated. Both timeouts are clamped to 2^31-1 ms (the most `setTimeout` honours), and `0`, a negative number, `NaN` or `Infinity` means no deadline. A request whose message cannot be posted (for example a `DataCloneError`) rejects on its own and leaves the client alive.

The meshes come back in the same frame and units as the load, so they can replace the element's load-time meshes directly. `scripts/lib/wasm-remesh-contracts.mjs` pins this. For each wall of several fixtures, including one with an RTC shift, it re-meshes the wall from its subgraph and checks the positions, indices, colours and origins against meshing the whole file.

## Initialization overlap experiment removed

The opt-in `perf.warmPool` experiment was removed after its recorded-build
comparison failed the acceptance rule in [the performance ledger](https://github.com/LTplus-AG/ifc-lite/blob/main/scripts/perf/README.md#worker-warm-up-candidate-removed-7036).
Normal loads create their own geometry and prepass workers and terminate them
when the load ends. Idle compilation of the shared WASM module remains available
through `prewarmSharedWasmModule()`.

The experimental `prewarmMainThreadEngine`, `prewarmGeometryWorkers`,
`releaseWarmGeometryWorkers`, `warmGeometryWorkerPoolStats` and
`GeometryWorkerPoolStats` exports, and the `ProcessParallelOptions.workerPool`
option, have been removed. Custom hosts should let the normal loader initialize
its engine and workers.

## Experimental retained model output

The separate opt-in WASM `pkg-retained` bundle exposes
`await api.retainedModel(bytes, ids?)`. Consume the completed run with `next()`
(one outcome in canonical file order, `undefined` at end) and release it with
`free()`. Results are buffered for the whole model, so memory includes all
returned meshes. An empty ID filter selects no jobs. Orphan type products follow
product occurrences, once per type, with all unreferenced maps processed atomically
at their MappingOrigin. Instanced types, types with only curve maps that exact does not mesh,
and jobs without representations are skipped. Published orphan types discharge all applicable obligations.

Published outcomes contain `expressId`, `ifcType`, and atomic `parts` with f64
object-local metre positions, u32 indices, and column-major `worldFromObject`
matrices into IFC Z-up world metres. Consumers show `final` for a product with empty
`obligationsUnmet`, and `PresentationObligationsUnmet` (shape-only) with its nonempty list
otherwise. M4 completes material layers (including source-proven skips); M11 completes
appearance, persistent faces and surface normals. Each band resolves its own material’s
appearance through exact’s resolver. A model may contain final published products alongside
refused products; its coverage remains explicit. Refused outcomes carry
an ID, typed code and optional origin, with no partial product or exact fallback.
See the [WASM package contract](https://github.com/LTplus-AG/ifc-lite/blob/main/packages/wasm/README.md#experimental-retained-whole-model-engine)
for lifecycle, transport and result details. The default engine is unchanged.

For streaming display in a dedicated host Worker, create a `RetainedModelSession`
from that opt-in bundle and call `session.run(bytes, { detail: 'view' }, onEvent)`.
The callback receives `start` with canonical candidate IDs and the pre-pass RTC
frame, then atomic `published` mesh collections or typed `refused` events.
Extract and free each collection and its mesh handles in `finally` blocks.
Use `detail: 'shape'` for the M1 f64 shape parts. A session reuses its qualified
worker across runs; free the session when finished, or terminate the host Worker
to cancel immediately. Consumers show each product’s final or shape-only presentation state.


## Boolean failure counts

A product reports its failed booleans even when it produces no mesh. It reports
each failed `IfcBooleanResult` or `IfcBooleanClippingResult` item once, however
often its representation reaches the item. Products that share an item, or have
identical ones, each report it, also when the later ones reuse the first one's
mesh from the item cache. `productsWithFailures` counts each of these products.
Failures caused by the per-product CSG budget can still vary between runs,
because a product that reuses a mesh spends none of its budget on it.
`worstHosts` lists at most 16 products, and only those with failed openings, so a
product can count in `productsWithFailures` and be missing there.

Some cases differ. A product placed from an `IfcMappedItem` whose source mesh, or
instanced template, came from another product does not repeat the failures inside
that source, so that count can vary with thread timing. A failed boolean inside
an `IfcCsgSolid` is not tracked per item, so one product can report it more than
once when its meshing is retried. It has no known product either: it raises
`totalCsgFailures` and `failuresByReason`, but not `productsWithFailures`.

The counts are exact. The Rust record lists, such as
`ProducedElementMeshes::csg_failures`, keep the first 64 records of an item.

These counts start with geometry diagnostics schema 7 and pipeline diagnostics
schema 3. Earlier versions could miss failures, so their totals are not
comparable. Merging batches of both versions adds the totals.

In a custom Rust product driver, call
`GeometryRouter::discard_retried_csg_failures` before repeating a strategy.
It drops the reports the next attempt records again, and keeps the item reports
for `finish_product_csg_failures`. `finish_product_failures` returns the items
apart from the other records: add them to an `ItemFailureCounts` under the
product's id to get exact totals without copying an item's records per product.

## Pipeline refusal diagnostics

`IfcAPI.getPipelineDiagnostics()` returns a versioned object after a browser
geometry batch has run or a prepass has recorded a refusal. The additive
schema version 1 field `refusedInputElements` counts
attempted jobs whose own input decode or geometry reads refused a record.
A second attempt counts again; a valid neighbour after a refusal does not.
`refusedPrepassRecords` counts distinct refused record IDs observed in prepass
or batch resolution on that worker. Plain syntax/decode failures are excluded,
matching native admission-refusal semantics. Repeated reads and batches do not add the same
record twice. These counters are separate from owned-producer refusal warnings
and CSG failure diagnostics. They do not change which geometry is emitted.

An opening cut can leave a closed surface with the wrong volume. The engine
keeps the result and reports `OpeningVolumeOutOfRange` against the host in
`failuresByReason` if the body grows or the missing volume exceeds what the
openings could remove. The tolerance grows with the surface area and the
magnitude of the stored coordinates. Rust callers can drain the separate
count of parts without a reliable volume, including open surfaces, with
`GeometryRouter::take_unchecked_opening_volumes()`.

The native warning counts these retained cuts separately from dropped cuts
and accepted results with open surfaces.

The check clips merged opening boxes to the host bounds, allows for
intentionally lengthened windows and deducts the largest overlap with any
of the previous eight boxes. If a cut looks excessive, it also checks the
wall frame used for turned windows and accepts the larger allowance. For
unextended closed cutters with other shapes, the sum of their
volumes can tighten that bound. Overlaps farther apart in the list, several
overlaps on one opening and gaps inside the host bounds can hide smaller
errors.

Pipeline diagnostics schema 2 counts `silentNoOps` using measured area and
volume for clean rectangular cuts, matching geometry diagnostics schema 6.
Both measurements must stay within 0.1% of the original. Pipeline schema 1
and geometry schema 5 used equal triangle counts. Merging batches with both
versions includes only measured batches in the new count.

`omittedTypeRecords` (#8341) makes a different loss countable: a type product
whose RepresentationMaps the scan can read, but whose own record the full
decoder rejects (a syntax error in another attribute), cannot be meshed, so its
type geometry is left out of the plan. It counts distinct records whose plan
had at least one map to draw in that pipeline's type mode, once per load
however many maps or re-reads. Type records are exempt from input admission,
so these are plain decode failures and never appear in the refusal counters.
Native drops the same records before scheduling and reports their ids, once,
through `ProcessingSink::on_omitted_type_records`; `from_processing_stats`
cannot see them and leaves the report field at 0.

The counts are per `IfcAPI`, not a deduplicated model-wide sum over workers.
They survive `clearPrePassCache()` for inspection after a load, and reset on
load start (`buildPrePassOnce`, streaming prepass, `setEntityIndex`, or
`setSourceBytes`). Before any batch, refusal or omitted type record, the getter returns `undefined`.

Rust callers can use
`ifc_lite_processing::pipeline_diagnostics::PipelineDiagnosticsReport` via
`Default` or `from_processing_stats`. It contains the original counters/timings,
the two refusal counters and `omitted_type_records`, serialized as one flat object. The published
`PipelineDiagnostics` struct and its constructor retain their original fields;
the new report is non-exhaustive so future counters can be added without
breaking struct literals. Inspection of the published `ifc-lite-processing`
27.0.0 crate confirmed that directly adding fields or `#[non_exhaustive]` to
that existing v1 struct would break Rust callers.

Browser BREP signatures are cached only within one source epoch. Installing an
index or source, starting a prepass, or clearing derived caches discards them.
Tessellation, scheduling, template selection and instancing policy still use
the existing batch decisions. Native material-layer index construction remains
gated by the explicit `ProcessingRequest.layer_slicing` opt-in; the default
native pass does not build the index or slice layers.

## Gross host geometry

To mesh hosts without subtracting their `IfcRelVoidsElement` openings, set
`skipVoids` when constructing the processor (discussion #8586):

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';

const geometry = new GeometryProcessor({
  skipVoids: true,
  preferNative: false,
  enableInstancing: false, // Deliver all geometry through event.meshes.
});
await geometry.init();
for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
  if (event.type === 'batch') console.log(event.meshes);
}
```

The default is `false` (net geometry). This setting applies to `process`,
`processStreaming`, and `processAdaptive`, including worker pools and recovered
workers. It preserves door/window meshes, styles, and booleans authored inside
the host representation. It cannot fill holes already authored into a profile,
BRep or tessellation. It changes geometry generation, not previously emitted
meshes; switching an existing scene requires generating and replacing meshes.

Direct WASM consumers can call `IfcAPI.setSkipVoids(true)` before batching.
An older WASM bundle without this method rejects an enabled option explicitly.
Third-party Tauri bridges do not expose this contract; select WASM with
`preferNative: false`. Native Rust consumers use
`ProcessingRequest::full_pass().skip_voids(true)` with the shared `process` API.
This is independent of `OpeningFilterMode`, which also controls filling visibility.

Geometry diagnostics report safety work limits separately from unsupported or
failed items. `budgetRefusals` identifies the budget, `limit`, and `reached`
(the demand including the refused attempt or list), the affected `productId`,
`productType` and `GlobalId` when available, and the refused `sourceId`.
The viewer console and CLI geometry reports show these refusals even in builds
without observability. Unsupported/failed item counts exclude budget refusals.
When checking how opening vertices meet host faces exhausts a work budget,
the report names `incidence work per cut` or `incidence work per element`.
The first limit applies to one subtraction. The second covers all cuts on the
element. The refusal identifies the host as both product and source, and the
cut also counts as a CSG failure.

Representation work-budget diagnostics carry `totalBudgetRefusals` and at most sixteen `budgetRefusals` details. Each detail names its budget, limit, reached demand, source id and owning product (including type products and GlobalId where available). Identical refusals are counted once per router drain; suppressed representation policies remain suppressed. Retained transactions return their refusal directly rather than adding a second model-lifetime log. The Load Report marks budget-only loads as incomplete and lists known affected products.

## Next Steps

- [Rendering Guide](rendering.md) - Display geometry with WebGPU
- [Parsing Guide](parsing.md) - Parse options and streaming
- [Error Handling & Integration Contract](error-handling.md) - Lifecycle, memory, and recovery
- [API Reference](../api/typescript.md) - Complete API docs
