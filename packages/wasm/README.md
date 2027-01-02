# @ifc-lite/wasm

> **You normally don't install this yourself:** use [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser), [`@ifc-lite/geometry`](https://www.npmjs.com/package/@ifc-lite/geometry), or [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer) instead. Reach for `@ifc-lite/wasm` directly only when you want raw access to the Rust core without the higher-level wrappers.

Pre-built WebAssembly bindings for the IFClite Rust core, covering STEP parsing and geometry tessellation (including the pure-Rust exact CSG kernel).

## Installation

```bash
npm install @ifc-lite/wasm
```

The package splits cold-load IFC parsing/meshing (`pkg/ifc-lite_bg.wasm`) from
on-demand secondary features (`pkg-extras/ifc-lite-extras_bg.wasm`: exporters,
LandXML, clash, scan, PDF vector, appearance, and 2D/topology/room tools). In a
browser, call `await initExtras()` (re-exported from `@ifc-lite/wasm`) before
invoking any extras-backed export or tool; cold IFC loads do not fetch or compile
`ifc-lite-extras_bg.wasm`, with one exception: embedded `IfcBlobTexture` pictures.

The PNG and JPEG decoder for `IfcBlobTexture` is in the extras bundle. Deploy
`pkg-extras/ifc-lite-extras_bg.wasm` next to the core bundle to show these
pictures in a browser. `@ifc-lite/geometry` loads it when a model needs it. If
you call `IfcAPI` directly, check `hasBlobTexture` on the pre-pass result and
`await initExtras()` before `processGeometryBatch`: a synchronous call cannot
wait for the decoder. Without it, the geometry is the same, the picture is
missing, and the console shows a warning.

The package includes generated private JavaScript helpers under `pkg/snippets/`
when the WASM bindings import them. Keep these files beside the generated glue;
copying only `ifc-lite.js` and the `.wasm` file can leave an incomplete runtime.
The canonical build and prebuilt fetch generate npm ignore metadata so
wasm-pack's broad Git ignore does not exclude these helpers from publication.
`pnpm build:wasm:fetch` validates the static helper dependency closure and runtime
exports before installation, preserving committed types and an existing runtime
if validation fails. Validation parses code without evaluating the generated JavaScript.
Dynamic imports remain lazy and are outside this static dependency check.

## Direct WASM use

For a normal open use `parseModel` and check `report.completeness`. The scanner below does not validate the file.

The text-based entity scanner (`scanEntitiesFast`) takes the raw IFC text
(a `string`) — decode the buffer first; `scanEntitiesFastBytes` takes the raw
`Uint8Array` bytes directly. The geometry methods (`buildPrePassOnce`,
`processGeometryBatch`, see below) also take the raw `Uint8Array` bytes.

```typescript
import init, { IfcAPI } from '@ifc-lite/wasm';

await init();                         // load and instantiate the WASM module

const api = new IfcAPI();
try {
  const response = await fetch('model.ifc');
  if (!response.ok) throw new Error(response.statusText);
  const buffer = await response.arrayBuffer();
  const content = new TextDecoder().decode(buffer);

  // Fast entity scan — returns an array of entity references
  const refs = api.scanEntitiesFast(content); // or scanEntitiesFastBytes(new Uint8Array(buffer))
  console.log(`Entities: ${refs.length}`);
  // The array also says what the scan skipped: records whose express id does
  // not fit u32, and (0 or 1) whether any record was dropped for having no
  // closing `;`. The scanner can continue past a dropped record.
  console.log(refs.oversizedIdCount, refs.malformedRecordCount);
} finally {
  api.free();                         // always release the WASM handle
}
```

`api.extrusionDefinitions(bytes, ids)` returns exact authored
`IfcExtrudedAreaSolid` sources and placed product occurrences without decoding
meshes. Omit `ids` for all products, pass `new Uint32Array()` for none, or
selected product STEP IDs for a filtered view. Repeated mapping targets share a source key while each
occurrence retains its f64 `world_from_source` matrix and deterministic ordinal.
Complete sources with valid positive net profile area have
`nominal_quantities` in raw squared/cubed IFC file units; unsupported or
invalid sources have `null`.
For a complete source-profile point, apply `profile_position`, then
`position_matrix`, then `world_from_source`; the last matrix includes file-unit
conversion and maps to absolute IFC Z-up metres. An absent optional `Position`
leaves its matrix field `null`, so use identity for that step when composing
rather than expecting an identity array. Check `status` before interpreting a
null matrix; unsupported sources and bounded output are reported by `status`
and `diagnostics`. CSG operands carry
`source_modified=true` because their final body can differ.

## City and elevation context

The lazy extras bundle provides `IfcAPI.parseCityJsonBytes(bytes, preferredLod?)`,
`parseCityGmlBytes(bytes, preferredLod?)`, `parseThreeDBagCityJsonBytes(bytes)`,
`buildHeightGridBytes(bytes)` and `buildHeightGridSeamBytes(bytes)`.
After initializing the core, await `initExtras()` before calling these methods.
Each returns bounded JSON describing the shared Rust city-model intermediate
representation, except that `buildHeightGridSeamBytes` returns `undefined` when
the two grids have no seam to bridge: test for that before parsing. All methods
can throw on invalid or over-budget input. Check
`complete` and `diagnostics` before claiming complete geometry. Free the `IfcAPI`
handle in `finally`, including on parse failure.

`complete` says nothing about source data that these methods do not read, and there
is no diagnostic for it. In CityJSON this is every member of an object other than
its type, parents, children, attributes and geometry, such as `address`. In CityGML
it is structured properties, such as addresses and external references, and the
attributes of boundary surfaces, doors, windows, rooms and installations.

`parseCityJsonBytes` and `parseThreeDBagCityJsonBytes` list every problem.
`parseCityGmlBytes` lists at most 1,000 problems, besides its notes; if there are more, the last diagnostic is
`diagnostics_not_listed` and its `count` is the number of the others.

CityJSON preserves source transforms, object IDs, attributes, hierarchy and
surface semantics. Call `parseThreeDBagCityJsonBytes` with one normalized
EPSG:7415 page at a time after establishing 3DBAG provenance. That
entry point uses the declared source grid for display tessellation. `parseCityGmlBytes`
keeps a slightly bent surface if the rounding of its coordinates, written with three
or more decimals, explains the bend, and notes it as `surface_quantization_accepted`.
CityGML supports the documented building subset of versions
1/2, rejects DTD/entity expansion and reports unsupported geometry. An attribute
record holds the last value of a property; if the source repeats the property, its
`earlierValues` lists the records before it. `genericAttributeSet` records hold their
members in `attributes` instead of a `value`. Neither
method performs CRS or height conversion. Height-grid input carries projected
metre positions and a validity mask; triangles never fill invalid samples.
The site-context package adapts these records to typed snapshot buffers; it does
not duplicate Rust parsing or triangulation. Reduced builds without the
`city-model` feature omit these bindings.

## Meshes (pre-pass + job batches)

Geometry runs as a single pre-pass (one scan that produces a flat job list
plus unit scale, RTC offset, void/style indices) followed by
`processGeometryBatch` calls over slices of that job list. Pass the IFC
**bytes** (`Uint8Array`) to these methods:

```typescript
import init, { IfcAPI, initExtras } from '@ifc-lite/wasm';

// Your renderer, and your own adapter from a wasm mesh to its mesh type.
declare const scene: { add(m: unknown): void };
declare function toThreeMesh(mesh: unknown): unknown;

await init();
const api = new IfcAPI();
try {
  const response = await fetch('model.ifc');
  if (!response.ok) throw new Error(`Model request failed (HTTP ${response.status})`);
  const modelBuffer = await response.arrayBuffer();
  const bytes = new Uint8Array(modelBuffer);

  // Rooms, zones, openings and virtual elements arrive as meshes too and can cover walls and doors.
  const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

  const pre = api.buildPrePassOnce(bytes);
  if (pre.unitRefused) throw new Error('Unsupported length unit');
  if (pre.projectUnits) throw new Error('Mixed project units require per-project batching. Use GeometryProcessor.processAdaptive().');
  if (pre.hasBlobTexture) await initExtras(); // PNG/JPEG decoder for IfcBlobTexture
  // Large-coordinate models: pre.needsShift / pre.rtcOffset give the RTC origin.
  for (let start = 0; start < pre.totalJobs; start += 100) {
    const end = Math.min(start + 100, pre.totalJobs);
    const jobs = pre.jobs.slice(start * 3, end * 3);
    const collection = api.processGeometryBatch(
      bytes, jobs, pre.unitScale,
      pre.rtcOffset?.[0] ?? 0, pre.rtcOffset?.[1] ?? 0, pre.rtcOffset?.[2] ?? 0,
      pre.needsShift,
      pre.voidKeys, pre.voidCounts, pre.voidValues,
      pre.styleIds, pre.styleColors, pre.planeAngleToRadians,
    );
    try {
      for (let i = 0; i < collection.length; i++) {
        const mesh = collection.get(i);
        if (!mesh) continue;
        try {
          // mesh.geometryClass: 0 = occurrence, 3 = layer slice (placed); 1 = orphan type, 2 = instanced type.
          const isPlaced = mesh.geometryClass === 0 || mesh.geometryClass === 3;
          if (isPlaced && !notBuilt.includes(mesh.ifcType)) {
            scene.add(toThreeMesh(mesh)); // mesh.expressId, .ifcType, .positions, .normals, .indices, .color
          }
        } finally {
          mesh.free();
        }
      }
    } finally {
      collection.free();
    }
  }
} finally {
  try {
    api.clearPrePassCache();
  } finally {
    api.free();                       // release the API instance even on throw
  }
}
```

This example accepts one unit system. For files with several project unit systems, use `GeometryProcessor.processAdaptive()`.

When reusing an API, every prepass or entity-index installation clears the
previous content's derived caches and style finishes. Install finishes and
prepass columns after the index. Source bytes survive index/prepass installation,
so either source/index order is supported. `setSourceBytes` preserves previously
installed index and columns; bytes and index must describe the same file. A staged sharded
finish stash survives installation until finalize consumes it. Cleanup releases
source and unfinished stash, preserving diagnostics and user settings. See the
[content lifetime contract](https://ifclite.dev/docs/api/wasm/#content-installation-and-cleanup).


`getPipelineDiagnostics()` returns a plain `schemaVersion: 3` report with
measured `silentNoOps` and `refusedInputElements` (attempted jobs, including retries) and
`refusedPrepassRecords` (distinct semantic refusal IDs per API/worker).
Syntax-invalid type drops are excluded there and counted instead, per distinct
record, in `omittedTypeRecords`. Prepass-only refusals and omissions are reportable;
load installation resets counters and cleanup preserves them. See the
[diagnostics contract](https://ifclite.dev/docs/api/wasm/#diagnostics-and-tuning).

### Auxiliary geometry in the mesh frame

Grid, alignment, and symbolic parsers accept the mesh pre-pass decision through
their explicit-frame variants. `RtcFrame` coordinates are IFC Z-up metres:

```typescript
import type { IfcAPI, RtcFrame } from '@ifc-lite/wasm';

declare const api: IfcAPI;
declare const pre: ReturnType<IfcAPI['buildPrePassOnce']>;
declare const content: string;

const frame: RtcFrame = {
  x: pre.rtcOffset?.[0] ?? 0,
  y: pre.rtcOffset?.[1] ?? 0,
  z: pre.rtcOffset?.[2] ?? 0,
  needsShift: pre.needsShift,
};

const grids = api.parseGridLinesInFrame(content, frame);
const axes = api.parseGridAxesInFrame(content, frame);
try {
  const alignments = api.parseAlignmentLinesInFrame(content, frame);
  const symbols = api.parseSymbolicRepresentationsInFrame(content, frame);
  try {
    console.log(grids.length, axes.length, alignments.length, symbols.totalCount);
  } finally {
    symbols.free();
  }
} finally {
  axes.free();
}
```

`needsShift: false` means no RTC subtraction, even when the inactive coordinates
are non-zero. “Raw IFC” here describes only that RTC step: each parser still
applies its documented unit scaling and output-axis conversion. It is distinct
from having no frame.
The methods without `InFrame` remain available for standalone parsing and
detect a frame from the whole source. That standalone choice is not guaranteed
to match an earlier streaming sample or a federation override; reuse the exact
pre-pass frame whenever these results accompany already-produced meshes.

> Most consumers should use [`@ifc-lite/geometry`](https://www.npmjs.com/package/@ifc-lite/geometry)'s
> `GeometryProcessor` instead — it wraps this pre-pass/job-batch flow with a
> Web-Worker pool, RTC coordinate handling, and progressive streaming.

## Exports

| Class | Purpose |
|---|---|
| `IfcAPI` | Top-level entry point — `scanEntitiesFast` / `scanEntitiesFastBytes` / `scanGeometryEntitiesFast`, `buildPrePassOnce` / `buildPrePassStreaming`, `processGeometryBatch`, `extractProfiles`, `parseSymbolicRepresentations` |
| `MeshCollection`, `MeshDataJs` | Tessellated geometry output |
| `CompactBatch` | A batch's meshes as final 12-byte GPU vertex records, from `MeshCollection.encodeCompact` (see below) |
| `ProfileCollection`, `ProfileEntryJs` | Cross-section profile data (extruded-area solids) |
| `SymbolicRepresentationCollection`, `SymbolicCircle`, `SymbolicPolyline` | 2D symbolic representations (for plan / annotation views) |

All classes implement `free()` and `[Symbol.dispose]()` — call `free()` (or use `using`) to release Rust-side memory.

### Compact GPU records

`MeshCollection.encodeCompact(cellSize, format)` writes every eligible mesh of a batch as quantized
vertex records a renderer can upload without reading a vertex, and returns them as a `CompactBatch`.
Call it before reading the meshes: an encoded mesh's `positions`, `normals` and `indices` come back
empty. `format` must be the record format your reader understands, currently `2`. Any other value,
including leaving it out, encodes nothing and leaves the meshes as they are, so an older reader never
gets records it would misread.

```ts
import type { MeshCollection } from '@ifc-lite/wasm';

function encodeBatch(collection: MeshCollection) {
  const batch = collection.encodeCompact(32, 2); // cell size in metres, 2^-9 to 32
  try {
    // Each getter copies its column out of wasm memory.
    // table: 7 u32 per mesh: mesh index, vertex start, vertex count, index start, index count, level,
    // source vertex count (before welding)
    const { records, indices, table, windows, bounds, cells } = batch;
    return { records, indices, table, windows, bounds, cells };
  } finally {
    batch.free();
  }
}
```

- `records`: 12 bytes per vertex: u16 x, y, z offsets, a u16 oct-encoded normal and the u32 entity
  lane (express id in the low 24 bits). A position is `(window + offset) * 2^-level` metres in the
  collection's frame (Y-up, relative to its RTC offset, like `origin + position`), at most half a step from its source on each axis.
  This encoder writes level 10 only (0.49 mm), the lattice a renderer's quantized batches use; rows of
  older encoders can carry level 9 or 11 to 14.
- Vertices that share a lattice node are welded, so `indices` (mesh-local u16) address fewer
  vertices than the source mesh; the stored normal is only a side witness for renderers that derive
  face normals per fragment.
- `windows`, `bounds` (f64 box in the same frame) and `cells` hold three, six and three values per
  mesh. A window is named by its level and cell together, so group meshes by (level, cell).
- A mesh the encoder cannot take (textured, non-finite, an express id past 24 bits, wider than its
  level-10 window, collapsed or crumpled by the 1 mm lattice, more than 65,535 welded vertices, no
  per-vertex normals) is left untouched and
  counted in `refusals`; read it through its getters as before. A cell size outside the range
  encodes nothing.

## Geometry-core engine (`@ifc-lite/wasm/core`)

`@ifc-lite/wasm/core` is one engine file with meshing, the appearance tools and
the 2D, room and door tools, and without the exporters, LandXML, clash
detection, point-cloud scan operations and PDF underlays. It is not a smaller
download: the default engine carries only what meshing needs and loads the rest
on demand (`initExtras()`), so it is about 2 MB smaller (uncompressed). Use the default
`@ifc-lite/wasm`; the core engine stays for pages that already use it.

Its binary is `pkg-core/ifc-lite_bg.wasm`, which the core glue exports as
`ENGINE_BINARY_URL`. Meshing goes through the same code, so meshes are
byte-identical (`scripts/check-wasm-core-identity.mjs`). It replaces
`@ifc-lite/wasm` as a whole through an exact bundler alias; see
[Geometry Processing](https://ifclite.dev/docs/guide/geometry/#smaller-engine-for-mesh-only-pages-geometry-core).
With this alias, `initExtras()` and `ensureWasmExtras()` reject because the omitted features are unavailable. To use the default engine and load extras on demand, remove the alias, together with any `wasmUrls.wasm` that points at the core binary.

Both glues export `ENGINE_BINARY_URL`: `null` for the full engine, the core
binary's URL for the core one, so a shared compile fetches the binary the glue
links against. Build it locally with `BUILD_CORE=1 scripts/build-wasm.sh`; the
release build always includes it.

## When to use a higher-level package instead

| You want… | Use |
|---|---|
| A typed, idiomatic TS API for parsing | [`@ifc-lite/parser`](https://www.npmjs.com/package/@ifc-lite/parser) |
| Streaming geometry with worker support | [`@ifc-lite/geometry`](https://www.npmjs.com/package/@ifc-lite/geometry) |
| WebGPU rendering | [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer) |
| To avoid managing WASM lifecycles by hand | Any of the above |

## Appearance, scan, and PDF authoring bindings

For appearance authoring, `IfcAPI.catalogAppearance` resolves current IFC product
classes and type memberships from an effective STEP snapshot before planning.
It shares bounded native decoding with `planAppearance`; run both in a worker and
validate the source revision before using a catalog or applying a plan. See the
[WASM API guide](https://ifclite.dev/docs/api/wasm/#effective-appearance-scope-catalog) for the
request, response and limits.

`IfcAPI.planPageAppearance(content, requestJson, rgba)` adds a bounded finite-page
compositor. It returns an `IFPA` metadata/PNG envelope with per-item digest-named
assets and ordinary atomic IFC edits. Outside-page albedo is resampled from the
original canonical style/texture, not a repeated or clamped page border. Run in
a cancellable worker and retain all generated assets with the command. See the
[WASM API guide](https://ifclite.dev/docs/api/wasm/#finite-page-appearance-output).

`IfcAPI.planAnnotationPlane` creates a bounded calibrated image `IfcAnnotation`
plan for an explicit spatial container, reusing canonical native geometry. Run it
in a worker and publish its typed entities, source-image lease and returned mesh
as one existing model/history transaction. See the [WASM API guide](https://ifclite.dev/docs/api/wasm/#calibrated-annotation-creation)
for the Z-up geometry/top-down UV and allocator/source validation contract.

`IfcAPI.planCapturedMesh` creates a bounded `IfcBuildingElementProxy` plan from
an already segmented textured triangle mesh, retaining independent UV seams and
the original image URI. It uses the same native authoring and geometry path as
annotation creation. See [captured surface creation](https://ifclite.dev/docs/api/wasm/#captured-textured-surface-creation)
for coordinate, budget and atomic host-commit requirements.

Captured-mesh planning preserves optional `repeatS`/`repeatT` image sampler flags
(default `false`); UVs remain bounded to `[0, 1]`.

`IfcAPI.registerScanCorrespondences` fits bounded manual source-scan/IFC point
pairs and returns a proper rigid transform plus separate fitting and held-out
residuals. Frames and asset identities are bound into the report; the call does
not align a loaded model or approve scan accuracy. See the
[registration contract](https://ifclite.dev/docs/api/wasm/#scan-correspondence-registration).

`IfcAPI.segmentScanPoints` detects planes in an xyz `Float32Array` point cloud
(voxel means, PCA normals, region growing, a robust refit and coplanar
merging). It also detects cylinders, such as columns and pipes, among the
remaining voxels (seeded RANSAC, then a least-squares refit), and wide round
and polygonal columns among rings of vertical planes; a column's surface is
not also reported as planes. The JSON report is independent of point order. See the
[segmentation contract](https://ifclite.dev/docs/api/wasm/#scan-plane-segmentation); the
typed wrapper is `@ifc-lite/geometry/scan-segmentation`.

`IfcAPI.proposeScanElements` turns that report into proposed walls, slabs,
columns and pipes in the IFC model frame, each with a confidence and its source
detections; it creates nothing. See the
[proposal contract](https://ifclite.dev/docs/api/wasm/#scan-element-proposals); the typed
wrapper is `@ifc-lite/geometry/scan-proposals`.

`IfcAPI.planMeshTransfer` composes registered opaque textured-mesh observations
onto supported direct IFC tessellations using the shared atlas planner. Unknown
samples retain existing target albedo; the IFPA response includes explicit
coverage and frozen-input bindings. Entirely unknown transfer has no applicable
plan. See the [transfer contract](https://ifclite.dev/docs/api/wasm/#registered-textured-mesh-appearance-transfer)
for source identity, coordinate frames, budgets and host acceptance requirements.

`IfcAPI.preparePdfVectorPage` validates bounded ordered PDF vector graphics states
and preserves source operator identity, calibrated transforms and paint state.
Content the planner cannot convert (text, images, clips, transparency,
patterns, unqualified dashed strokes, curved/hairline strokes, unknown operators) is returned
as a fidelity report with counts, page extents and visibility, and an
`exact`/`rasterOnly` verdict; `IfcAPI.planPdfFillAnnotation` plans a partial
page only when the request quotes that report's digest as the user's
acceptance. It emits no IFC entities and makes no flattened-geometry fidelity
claim; see the
[preparation contract](https://ifclite.dev/docs/api/wasm/#pdf-vector-graphics-state-preparation-and-fidelity-report).
Qualified positive dash patterns on open and closed straight subpaths preserve
phase, odd-array repetition, subpath reset, joins across vertices and run caps.
The closing edge participates in the pattern. PDF 1.0–1.7 retain caps where the
first and last on-dash pieces meet at the closure seam; PDF 2.0 joins them.
PDF.js's effective format version is bound into the page DTO; an unknown version
reports `dashVersion`, and a PDF 1.x dash covering the complete closed perimeter
reports `dashTopology`. A capped run that wraps the perimeter and returns to
its start within coordinate rounding or a degenerate closed subpath under round
caps also reports `dashTopology`. Preparation only spends seam work on selected
paths and fails if the checks exceed the page budget. Explicit close-path and
close-and-stroke operators share the versioned behavior.
Combined fill and dashed-stroke paints can still refuse atomically when
multiple run boundaries produce crossings outside the current fill-region
qualifier.

## Retained alignment station frames

`AlignmentAxisJs` evaluates one `IfcAlignment` through the canonical Rust
evaluator. Its `GlobalId` and `Name` properties use exact IFC EXPRESS names;
`expressId`, `geometricHorizontalLengthMeters` and `approximate` are derived
metadata. The caller owns the handle and must call `free()` in `finally`.

```ts
import init, { AlignmentAxisJs } from '@ifc-lite/wasm';

await init();
const alignmentResponse = await fetch('alignment.ifc');
if (!alignmentResponse.ok) throw new Error(alignmentResponse.statusText);
const content = await alignmentResponse.text();
const axis = new AlignmentAxisJs(content, 39);
try {
  const sample = axis.evaluate(10);
  console.log(axis.GlobalId, axis.Name, sample);
} finally {
  axis.free();
}
```

`evaluate(distanceMeters)` returns a `Float64Array` containing horizontal
distance, absolute IFC Z-up point X/Y/Z in metres, and normalized world tangent
X/Y/Z. Distance is alignment-local geometric horizontal length from the physical
start, independent of authored chainage and different from 3D arc length. No
renderer origin or axis conversion is applied. Nonfinite or out-of-range
distances and unresolved units, curves or placements fail explicitly. The
`approximate` flag identifies supported approximation paths; it must be exposed
to precision-sensitive consumers. Whole-source parsing belongs in a disposable
worker when used by the viewer, so releasing the tool also releases WASM pages.

## Rhino scene bindings

The Rhino .3dm scene builder is a separate `@ifc-lite/wasm/rhino` payload, built
from `rust/rhino-wasm` by `scripts/build-wasm.sh`, so the default engine never
carries it. Initialize it explicitly (default asynchronous initializer or
`initSync`), then call `exportRhinoScene(content, optionsJson)` and `free()` the
returned `RhinoSceneJs`. `@ifc-lite/geometry`'s `exportRhinoScene` does this for
you and loads the payload only on the first .3dm export.

The same payload carries the CityJSON 2.0 writer: `exportCityJson(content,
optionsJson)` returns `{ text, referenceSystem, warnings, buildings, cityObjects,
vertices }` and throws `CITYJSON_REFUSED: …` for a model without an
`IfcBuilding`. `@ifc-lite/geometry`'s `exportCityJson` wraps it.

## Rust diff bindings

The Rust diff engine is a separate `@ifc-lite/wasm/diff` payload, built from
`rust/diff-wasm` by `scripts/build-wasm.sh`. Initialize this raw module explicitly
with its default asynchronous initializer or its `initSync` export before using
the bindings. Diff and geometry have independent initialization and memory;
initializing either module does not initialize the other. The committed
`pkg-diff/ifc-lite-diff.d.ts` describes the low-level interface and supports
typechecking without a Rust toolchain.

After initialization, `DiffModel` owns fingerprint columns for repeated
synchronous comparisons. Its constructor accepts a string dictionary, five
string indices per entity (key, IFC class, data hash, geometry hash, container),
presence flags, six bounding-box coordinates per entity, volumes, component
offsets, and component key/value indices. Dictionary strings, comparison options
and result keys preserve original UTF-16 code units, including lone surrogates.
An absent optional string uses `0xffffffff`; flag bits 0, 1, and 2 represent a
bounding box, volume, and components. Call `.free()` in `finally` for each model.

Class matching uses the running JavaScript host's Unicode version for `trim().toUpperCase()`, including Node 22's older casing tables. Each model retains its unique non-ASCII IFC class names in Rust. After decoding comparison options, the boundary normalizes those names and non-ASCII exclusion/family members once per unique string, catching host exceptions before entering the pure Rust comparison. A scoped map also preserves normalized outputs as fixed points and is restored before result conversion. Native Rust callers retain their toolchain's Unicode mappings. ASCII IFC names require no JavaScript normalization calls.

This normalization contract assumes standard, idempotent string intrinsics. The boundary looks up the host methods at comparison time, but does not reproduce the TypeScript engine's per-entity method observation count or order for custom `String.prototype` overrides. Host exceptions from normalization retain their original thrown value, and the same models can be reused after a caught failure. Runtime parity regressions are in `test/diff-runtime-unicode-parity.test.mjs`; set `IFC_LITE_REQUIRE_UNICODE_WASM=1` to fail on missing built artifacts instead of skipping, and run against both Node 22 and Node 24.

`DiffModel.compare` returns row indices instead of JavaScript references. Keep
the original fingerprint arrays and restore those references on the JavaScript
side; opaque references never cross into WASM. Reuse a model for further
comparisons before freeing it.

`diffStableHash` accepts UTF-16 code units. `diffBuildDataFingerprint` and
`diffBuildComponentFingerprints` accept typed IFC adapter projections. They read
only known fields, preserving lone surrogates in names and nested property keys
and values; ignored extras, including assigned-type `globalId`, are not observed.
`diffCheckFingerprintCollections(collection, components)` is the facade's
ordering helper, not a fingerprint: given one freshly projected sparse
`propertySets`, `quantitySets` or `typeAssignments` collection, it raises the
host engine's string-length `RangeError` where the TypeScript oracle would
while sorting or hashing that collection, before the facade reads the next
field. It leaves the outer-hole `TypeError` to the caller's own read.
`diffNormalizeValue` handles live host values before typed fingerprint projection:
it preserves scalar values, represents non-finite numbers as strings, and
serializes composite values with stable object-key ordering and observable host
array/JSON behavior. Raw normalization propagates host exceptions; the calling
facade owns warning and `String()` fallback behavior.

`diffIdentityMapFromContentMatches` derives committed one-to-one identity claims
from projected content matches. `diffIdentityMapFromSuccessors` derives claims
only from explicitly accepted successor suggestions. `diffLineageOfDiff`
assembles lineage from projected comparison entries, applied aliases, content
matches, split/merge evidence, accepted successors, and alias reasons/relations.
These projections transfer keys, entry states and piece volumes; opaque adapter
references remain in JavaScript.

`diffCreateSidecar`, `diffValidateSidecar`, and `diffSerializeSidecar` accept JSON
text. The live-value helpers `diffCreateSidecarValue` and
`diffValidateSidecarValue` create/validate identity-map or lineage objects;
their boolean argument selects lineage when true. Creation projects known fields,
deduplicates structural tuples with host `JSON.stringify`, sorts entries, then
validates the result. Tuple boundaries preserve NUL, SOH and lone UTF-16 units
(#8130/#8088); exact duplicates retain the first reason and shares. The stringify
callee is captured before tuple-field getters, matching the TypeScript expression.
`diffSerializeSidecarValue` uses host `JSON.stringify` observations, including
`toJSON`, unsupported values and exceptions, with two-space indentation and a
trailing newline. Date validation uses host `Date.parse`; strings and diagnostics
retain their original UTF-16 code units.

`diffSidecarValueMismatches` compares pinned sidecar metadata with supplied model
metadata: base/head hashes and the key-property scheme. Its boolean argument
selects lineage diagnostics when true. `diffKeyAliasesFromSidecarValue` returns
ordered head/base pairs for unambiguous, non-identity sidecar claims.

`diffLineageConflicts` returns ordered conflict diagnostics, and
`diffKeyAliasesFromLineage` returns head/base pairs in insertion order for a
JavaScript `Map`. `diffRekeyByLineage` migrates external keys using `copy-to-all`,
`largest-share`, or `orphan-on-split`. These live-value helpers preserve original
UTF-16 strings and non-finite share values. Deleted keys have no `relation` field
in their result. `largest-share` orphans splits with missing, empty, mismatched,
non-finite or negative shares, or a tied maximum (#8131/#8084). Zero is valid
and shares need not sum to one. The live path follows the TypeScript length
checks and `shares.every(share => Number.isFinite(share) && share >= 0)` before
ranking, including custom methods, sparse arrays and repeated getters.

The public `@ifc-lite/diff` entry points use this Rust module. Call
`await initDiff()` or `initDiffSync(...)` once at application startup, then use
the existing comparison, fingerprint, lineage and sidecar operations
synchronously. The shared runtime centralizes Node asset loading and browser
initialization, with no top-level await or silent TypeScript engine fallback.
Operations called before initialization throw; initialization failures propagate.
The public fingerprint facade normalizes live property and quantity values
before passing their typed projections to the raw fingerprint bindings.

The real IFC parity runner (`node scripts/diff-real-fixture-parity.mjs`) reports executed/total pairs. Missing fixtures are skipped with a `pnpm fixtures` hint; zero executed pairs exits with status 2 (incomplete), rather than claiming parity.

### Experimental retained whole-model engine

Build the separate `pkg-retained` bundle with `BUILD_RETAINED=1 bash scripts/build-wasm.sh`
and stage the SMLib transport at `/smlib/`. Its `IfcAPI.retainedModel(bytes, ids?)`
returns a `Promise<RetainedModelRun>`. The default `pkg` does not expose this method.
The published package ships only this bundle's types. `loadRetainedEngine()`
from `@ifc-lite/wasm/retained` imports and initializes a deployed copy on first
call (options `moduleUrl`, default the sibling `pkg-retained/ifc-lite.js`, and
`wasm`); importing that subpath fetches nothing.

The run buffers results until completion. Call `run.next()` until it returns
`undefined`, then `run.free()`. Results follow the canonical processor's file
order; `ids` filters products and orphan type products, and an empty ID array
selects none. Orphan types follow products, with one atomic outcome per type and
all its unreferenced maps in source order. Their MappingOrigin supplies placement;
nested mappings retain f64 world precision. Instanced types, types with only curve maps
that exact does not mesh, and representationless jobs are absent. One unsupported
map refuses the entire type; there is no partial publication or exact retry.
Published orphan types discharge all applicable obligations and publish final.
Instanced type-library geometry is unavailable in retained mode.

A published result has `status: 'published'`, `expressId`, `ifcType`, and `parts`.
Each part has object-local metre `Float64Array` positions, `Uint32Array` indices,
a column-major `Float64Array` `worldFromObject` into absolute IFC Z-up metres,
and `curved`. The optional `revisionLocalFaces` array preserves one kernel diagnostic
index per triangle; these indices are not persistent IFC face identities. Every part
carries `color` (RGBA); `geometryItemId` when the part comes from an authored geometry item (type-map and
unbound parts carry none, as in exact); and, when the source names one, `materialName`:
the IFC source decides, through the colour resolver the exact engine uses, so a part's
colour is bitwise the exact engine's for the same product and item. `IfcAppearance` is
discharged. Optional `normals` are populated on every published part (per corner,
absolute IFC Z-up axes).
Planar faces use the attributed source-plane normal after every vertex passes
planarity verification. Other faces use angle-weighted smoothing within each
revision-local face and a 10° crease guard, after applying the composed world frame. Positions
and indices stay unchanged, and `SurfaceNormals` is discharged. Band parts carry their own
`materialId`, resolved colour and material name through exact’s colour resolver.
`instanceKey` identifies eligible byte-equal mapped geometry, including its persistent
face keys, for optional view instancing. Products with the canonical layer class,
including source-proven unsliced skips, are excluded from instancing.
Every published part carries `faces`: a string table of persistent source keys
`#item[>#opening]:role` (`cap(start|end)`, `side(loop,segment)` in authored profile order,
`disk(wall|start|end)`) and one table index per triangle, derived from its authored recipes
and cross-checked against the kernel's faces; `PersistentFaces` is discharged.
Unproven faces refuse `face_provenance_unproven` (cause `unattributed` or `ambiguous`).
A face set's `IfcIndexedColourMap` publishes as `parts[].palette` (`colors`, four floats each;
`triangles`, one entry per triangle, `0xFFFFFFFF` on a reveal) and its
`IfcIndexedTriangleTextureMap` as `parts[].texture` (`uvs`, six source values per triangle, not
V-flipped; `textured`, one flag per triangle), also through a cut, where a new vertex interpolates
its source row. `appearance_unsupported` (origin `{site: 'appearance', entity, cause}`) refuses a
map exact had to repair, an unreadable row, or a texture on an `IfcPolygonalFaceSet`. An uncut
`IfcTriangulatedFaceSet` or `IfcPolygonalFaceSet` publishes its authored triangles in full f64
with no Worker call, including an open shell, with one face key `row(k)` per authored row. No kernel is involved: its `revisionLocalFaces` are
those rows and nothing cross-checks its keys. A
Boolean, opening or affine copy stitches the closed solid first; an open shell or a set over
8,192 triangles refuses `operation_unsupported` there. A cut the kernel itself refuses is
`kernel_failure` for that product and keeps the worker.
A fully presented product carries `marker: 'final'` and an empty `obligationsUnmet` list.
A product with remaining obligations carries `marker: 'PresentationObligationsUnmet'`
and its nonempty list; consumers show shape-only for those products. Final describes published
products, independently of refused products that make a model incomplete.
Supported openings discharge `OpeningClosure`; `cuts` counts completed cuts and
`consumedParts` is zero. A consumed part refuses the entire product with `empty_result`.
Eligible material-layer hosts publish planar or curved bands after opening cuts, with internal
caps removed and a closed combined skin. This discharges `MaterialLayers` (as does a
source-proven layer skip). Unsupported families refuse `material_layer_strategy`; unresolved
cap or seam conformity refuses `layer_caps_unresolved`. Unsupported opening bodies report
`opening_unsupported`. The M4 and M11 appearance, normals and face proofs together allow final publication.

A refusal has `status: 'refused'`, `expressId`, `ifcType`, a typed snake-case
`code`, optional `{site, entity?, cause}` `origin`, and `kernelStatus` for kernel
failures. It has no parts. A failed part refuses the entire product. There is no
exact fallback. One independently qualified worker is reused; worker failures
retire it and contract faults preserve it. Ordinary fault replacement is capped
at three per model. Band-phase transport retirements have a separate allowance
of four; exhaustion refuses remaining layered products before kernel work,
without consuming the allowance used by non-layer products. Known synchronized
band kernel refusals preserve the live worker. Each failed product stays atomic.
The worker is released before the completed run is returned.

For progressive display, the same opt-in bundle exports `RetainedModelSession`.
Create one session per retained host Worker and call
`await session.run(bytes, { detail: 'view', ids }, onEvent)`. `ids` is an optional
`Uint32Array`; `detail: 'shape'` returns the M1 shape parts instead of view meshes.
The synchronous callback receives `start` (canonical `candidateIds` and a
`frame` containing `rtcOffset` and `needsShift`), followed by one `published` or
`refused` event per candidate. Frame selection uses the same resolver as
`buildPrePassOnce`, regardless of the ID filter.

View events own a `MeshCollection`: extract its meshes and free every mesh
handle and collection in `finally` blocks. Positions, smoothed corner normals and f64
origins use the existing Y-up mesh contract; collection RTC offsets remain IFC
Z-up metres. Each mesh takes its part's resolved appearance colour (`IfcAppearance`) and the authored
metallic/roughness finish, falling back to the type default only for a part that carries no
appearance. The event carries `final` when its obligations are empty, otherwise the shape-only marker.
The returned summary counts candidates, publications, refusals, restarts and
worker acquisitions, plus controller product/acquisition milliseconds. A warm
run acquires no new worker and reuses its completed qualification. `session.free()`
releases the worker; terminate the host Worker for immediate cancellation.
Callback exceptions reject after controller cleanup, rather than cancel work.
The source buffer moves into the Rust source bundle without a second Rust copy.
`IfcAPI.retainedModel` and the default WASM engine remain unchanged.

Eligible single-part view events also carry `instanceKey` and optional
`instanceWorldFromObject`, the controller's composed IFC frame. The retained-only
`encodeInstancedShard(meshes, keys, rtc)` accepts up to 256 extracted Y-up meshes,
their full keys, and the session RTC offset. Supply each event's frame as the
mesh's `worldFromObject`. It returns IFNS `shard` bytes, `flatIndices` into the
input, and instance, group and pairing-rejection counts. The retained-only
`instanceMinOccurrences()` returns the engine’s minimum eligible occurrence count,
shared by the encoder and CLI reports. Groups must meet that threshold and pass
the existing geometric pairing check;
rejected groups remain flat. Render each input exactly once, through its shard
or its flat mesh. The viewer flushes every 256 completed products and at session
completion. CLI OBJ export continues to bake every occurrence.

## Solar analysis

The viewer loads `@ifc-lite/wasm/solar` on demand. Its native implementation lives in
`rust/solar`. Initialise the module with its default export before creating a
`SolarScene`. Supply placed, Y-up metre geometry as triangle lists to `add`
and call `review` to generate receiving surfaces. Add context blockers with
reserved model IDs `@osm` and `@terrain` before calling `calculate` once with
selected face keys, the civil-day intervals and study inputs. Free the scene
in a `finally` block. The separate `solarInput` function accepts JSON for
`weather`, `buildings`, `terrain` and `layout` operations. `surroundings` takes
the `buildings` input and only reports whether it can be built. It does not
apply the limit on drawn triangles, and it compares buildings with IFC roofs only
if the input has `footprints`, so `buildings` can still refuse accepted input. The viewer's
`lib/solar-analysis/scene.ts` demonstrates the worker boundary.

## Rust source

This package ships the bindings only. The Rust source lives in [`rust/wasm-bindings/`](https://github.com/LTplus-AG/ifc-lite/tree/main/rust/wasm-bindings) and the core in [`rust/core/`](https://github.com/LTplus-AG/ifc-lite/tree/main/rust/core). Available on crates.io as `ifc-lite-core`.

## API

See the [WASM API Reference](https://ifclite.dev/docs/api/wasm/).

## License

[MPL-2.0](https://mozilla.org/MPL/2.0/)
