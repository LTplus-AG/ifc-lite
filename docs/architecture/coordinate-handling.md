# Coordinate Handling & RTC (Relative To Center)

This document explains how IFClite handles large world coordinates to prevent floating-point precision issues during rendering.

## The Problem

Some IFC models incorrectly embed large world coordinates directly in geometry:

```
Building corner at: (487234.567, 5234891.234, 0.0)
```

**Important**: Large coordinates do NOT mean a model is georeferenced! Proper georeferencing in IFC is done via `IfcMapConversion` and `IfcProjectedCRS`, which store transformation parameters separately while keeping geometry in a local coordinate system with small values.

IFC4X3 adds `IfcRigidOperation`, a pure translation (no rotation or scale) whose source coordinates already are target-CRS coordinates, often with large values like the example above. ifc-lite reads it like a map conversion with an identity axis (`source: 'rigidOperation'`). The target CRS may be an `IfcProjectedCRS` or an `IfcGeographicCRS`, and either can carry an `IfcWellKnownText` definition (WKT1 or WKT2) in place of an EPSG code. The viewer reads that WKT through proj4's parser, prefers an EPSG identifier the WKT names, and refuses a position outside the WKT's declared `BBOX`. Because its coordinates are map coordinates, Auto (the default) always places an `IfcRigidOperation` into a projected CRS with the Exact globe placement below, which takes every point through the projection. Anchor mode, if chosen explicitly, places it by one anchor point and its local east/north/up frame; that does not apply Earth curvature or the change of projection scale across the model's extent, and the Georeferencing panel warns about it.

### Globe anchor: grid north and grid scale

The anchor frame corrects two properties of the projected CRS at the anchor, both measured through proj4 on the WGS84 ellipsoid (`computeGridPointFactors` in `packages/geo/src/proj4-utils.ts`, checked against PROJ in `packages/geo/src/__fixtures__/proj-oracle.json`, which `scripts/geo/generate-proj-oracle.py` writes):

- **Meridian convergence** rotates grid north onto true north.
- **The combined scale factor** k_c = k · R/(R+h) relates grid lengths to ground lengths (`apps/viewer/src/lib/geo/ground-scale.ts`). Here k is the projection's point scale and R/(R+h) the height reduction. Map (grid) coordinates are k_c times ground lengths. On a UTM central meridian at the ellipsoid (h = 0) k_c equals the point scale 0.9996, a difference of 40 mm per 100 m. Positive ellipsoidal height lowers k_c.

Whether to divide by k_c depends on what the model's coordinates are:

| Source | Model coordinates | Drawn at |
|---|---|---|
| `IfcRigidOperation` into a projected CRS | map coordinates ("an offset in the CRS … not any conversion or distortion") | 1/k_c |
| Map-absolute geometry (#2526) | map coordinates | 1/k_c |
| A conversion whose effective horizontal scale (Scale·Factor, unit-bridged) is within 1e-3 of k_c and not 1: `IfcMapConversionScaled` factors, or an IFC4 Scale such as the buildingSMART bridge-deck sample's 0.9996 | ground lengths; Scale·Factor·x is the map delta (IFC4.3 equations; IfcOpenShell `xyz2enh`: "the combined scale factor … to convert from local coordinates to map coordinates") | Scale·Factor/k_c ≈ 1 |
| A conversion with effective scale 1 (Scale = 1 or a unit bridge), or any other scale | true lengths: Scale converts units | Scale·Factor (unchanged) |
| any operation into an `IfcGeographicCRS` | ENU metres around the anchor | 1 |

Before this, such a conversion was drawn at Scale·Factor, the size of the model on the map grid, and rigid-operation and map-absolute models were drawn at grid size. Treating a unit-scale `IfcMapConversion` as true length is a reading of practice, not of the equations alone: the spec's formula would make its output map coordinates too. In practice Scale = 1 means the model is in ground lengths, and dividing by k_c would shrink a correctly drawn model.

### Globe placement: Auto / Anchor / Exact

One anchor cannot represent Earth curvature (r²/2R at distance r from the anchor: 2 cm at 500 m, 2 m at 5 km), the parallel plumb lines of a tall model (dH·r/R), geoid slope, or the change of projection scale across a grid-coordinate model. **Exact** placement (`apps/viewer/src/lib/geo/geo-warp.ts`, `geo-lattice.ts`) instead takes every world-view vertex through the chain viewer → IFC → map (E, N, H) → proj4 (including registered WKT definitions and loaded `+nadgrids`) → (lon, lat), h = H + N_geoid → ECEF → anchor ENU.

- **Map coordinates** follow the table above. Grid-coordinate sources project their authored map coordinates. True-length geometry (plain `IfcMapConversion`) projects E0 + k_c·R·s·x about the conversion's origin, so it keeps its true length.
- **Speed.** A lattice of 100 m cells with two height levels is sampled once over the visible meshes and interpolated per vertex. The warp is exactly linear in height, and the bilinear residual is about c²/(8R). Against PROJ along a 20 km line this measures 0.38 mm.
- **Baking.** The warp is baked into the Cesium GLB (`globe-glb.ts`), and the model matrix becomes `eastNorthUpToFixedFrame(anchor)`. Meshes are grouped into 2 km tiles whose centre travels as the glTF node translation, so float32 positions stay at about 0.1 mm. Normals are rotated by the cofactor of the local Jacobian.
- **Camera.** In Exact mode the camera frame is the warp linearised at the camera target. It is re-linearised after the target moves 250 m, and agrees with the model to d²/2R (5 mm at 250 m).
- **Terrain clip.** The flat viewer-space clip plane is off in Exact mode, unless the estimated anchor error is within 1 cm.
- **Picks.** `viewerToGeodetic` goes through the same mapping in Exact mode and keeps the anchor formula in Anchor mode, so a pick is always where the point is drawn.
- **Unchanged.** The WebGPU viewport, picking and measurement stay in Cartesian viewer space. The KMZ export still places by one anchor.

**Auto** (the default) follows the georeference first: an `IfcRigidOperation` into a projected CRS is always Exact (`prescribedGlobePlacement`). The schema itself says its coordinates are map coordinates, and only the projection places those faithfully. Every other source keeps the estimate: an `IfcMapConversion` or `IfcMapConversionScaled` maps a local engineering CRS, which Anchor draws as authored, and map-absolute geometry or a Scale·Factor equal to k_c are map coordinates by inference, not by an authored operation. For them Auto picks Exact only when the estimated anchor error exceeds 1 cm (`globe-placement.ts`). The rigid operation falls back to the anchor when the model has no bounds or a lattice node cannot be placed, since a failed Exact bake would show nothing. A small Exact model whose estimate stays within 1 cm keeps the flat terrain clip. An explicit Anchor on a rigid operation is taken as asked, with a warning in the panel. The estimate is the sum of curvature, plumb, geoid slope and, for grid-coordinate sources, scale variation, all at the model's farthest corner. The Georeferencing panel shows the estimate and which placement was used. An Anchor-mode GLB is byte-identical to the one built before Exact existed.

### Large coordinates and rendering problems

Large coordinates in geometry are a **bad practice** that has unfortunately become common. They cause rendering issues:

| Issue | Description |
|-------|-------------|
| **Float32 Precision** | GPU uses 32-bit floats with ~7 significant digits. Coordinates like `5234891.234` lose precision in the fractional part |
| **Visual Jitter** | Small movements in camera cause vertices to "snap" between representable values, creating flickering |
| **Z-fighting** | Near/far plane calculations break down at large distances from origin |
| **Picking Errors** | Ray-triangle intersection fails due to precision loss |

```mermaid
flowchart LR
    subgraph Problem["The Problem"]
        World["World Coords<br/>(487234.5, 5234891.2, 0)"]
        F32["Float32<br/>(7 digits precision)"]
        Jitter["Visual Jitter"]
        World --> F32 --> Jitter
    end

    subgraph Solution["RTC Solution"]
        Detect["Detect Large Coords"]
        Shift["Shift to Origin"]
        Store["Store Offset"]
        Detect --> Shift --> Store
    end

    Problem --> Solution
```

## RTC (Relative To Center) Solution

RTC shifts all geometry to be centered near the origin, storing the offset for later reconstruction:

```
Original:  (487234.567, 5234891.234, 0.0)
RTC Offset: (487000.000, 5235000.000, 0.0)
Shifted:   (234.567, -108.766, 0.0)  ← GPU-friendly!
```

### Thresholds

| Constant | Value | Purpose |
|----------|-------|---------|
| `LARGE_COORD_THRESHOLD_METERS` | 1,000m (1km, was 10km before #4934) | Triggers RTC shift detection. Rust-side; ask `coord_is_large` rather than comparing against it, so the comparison (strictly greater, any axis, absolute value) stays in one place. One live exception, `ModelBounds::has_large_coordinates`, compares the six scaled bbox extents directly; it uses the same `>` so it agrees today, and routing it through the predicate is the obvious follow-up |
| `NORMAL_COORD_THRESHOLD_M` | 10,000m | Threshold for the [JavaScript shift](#limits-for-the-model-bounds). Batch and whole-model checks differ. |
| `RTC_LOCAL_LIMIT_M` | 100,000m | Vertices of a moved model at or beyond it are left out of the model bounds (TS, `packages/geometry/src/coordinate-bounds.ts`) |
| `MAX_REASONABLE_COORD` | 10,000,000m | Reject obviously corrupt values (TS, `CoordinateHandler`) |

## Architecture Overview

Native `process(content, request, sink)` publishes exactly one
`ProcessingSink::on_frame(&FrameEvent)` before any meshes, including zero-job
files (`rust/processing/src/processor/resolve/frame.rs`). `FrameEvent.baked_basis`
is a total `[f64; 16]` column-major native-to-baked basis, not an optional value;
it and `frame` derive from the same producer decision. The `OnceLock` out-slot
in `processor/sink.rs::ClosureSink` serves deprecated wrappers only, until C10.

`MeshFrame::select` (`rust/processing/src/mesh_frame.rs`) chooses `SiteLocal`
when a valid site placement has non-identity translation, otherwise `ModelRtc`
for a detected nonzero large-coordinate anchor, otherwise `RawIfc`. Native
production removes site rotation in `processor/site_local.rs`; the browser
prepass deliberately passes no site placement and keeps world axes. Consumers
of native `process` output use the emitted frame, never select a site tier
again: widen positions before adding their f64 origin, then restore through
`MeshFrame::to_world` or `world_matrix` in f64. See [the Rust sink API](../api/rust.md).
Exception: `MeshFrame::for_overlay` still recomputes a whole-file frame for the
overlay APIs, which can differ from a streaming prepass frame sampled from the
indexed head (#4611).

RTC is applied at different layers depending on the parsing path:

```mermaid
flowchart TB
    subgraph Input["IFC File"]
        File["Large Coordinates"]
    end

    subgraph Paths["Processing Paths"]
        WASM["WASM Geometry<br/>(Browser)"]
        Server["Server Pipeline<br/>(Native)"]
    end

    subgraph RTC["RTC Application"]
        WasmRTC["Rust: GeometryRouter"]
        ServerRTC["Rust: Server Pipeline"]
        TSHandler["TS: CoordinateHandler<br/>(fallback)"]
    end

    subgraph Output["GPU-Ready"]
        Mesh["Shifted Vertices<br/>+ RTC Offset<br/>+ Per-Element Origin"]
    end

    File --> WASM --> WasmRTC --> Mesh
    File --> Server --> ServerRTC --> Mesh

    WasmRTC -.-> TSHandler
    ServerRTC -.-> TSHandler
```

## Rust Layer (WASM & Server)

### GeometryRouter

The `GeometryRouter` (`rust/geometry/src/router/`, RTC logic in `rtc_offset.rs`) handles RTC:

```rust
impl GeometryRouter {
    /// Sample the file's own geometry entities, in file order, and fall back
    /// to the placement-bounds scan when none of them yields a usable
    /// translation. `None` = neither rung found a coordinate to judge, which
    /// is distinct from "judged, and no shift needed" (`RtcVerdict::Small`).
    /// `MeshFrame::select` in `ifc_lite_processing` decides what `None` means.
    /// Scans lazily and stops at the sample cap.
    ///
    /// The ONE detector every pipeline calls: the native processor, both
    /// browser pre-passes and the overlays. There is deliberately no variant
    /// that takes a caller-supplied job list (#4611) - a job list is a
    /// SCHEDULE, so a caller-supplied window made the anchor a function of the
    /// scheduler and one file resolved to several anchors.
    pub fn detect_rtc_offset_for_file(
        &self,
        content: &[u8],
        decoder: &mut EntityDecoder,
    ) -> Option<RtcVerdict>;

    /// The sampler alone, over the same window, with no bounds fallback and no
    /// verdict. Live: `resolve_partial_rtc` calls it TWICE, once against the
    /// partial index (over the scanned head) and once against a freshly built
    /// full index, and neither call can go through the entry point above
    /// because the retry has to happen before any bounds fallback. Reach for it
    /// only when you need that same "detect again, decide later" shape.
    pub fn detect_rtc_anchor_for_file(
        &self,
        content: &[u8],
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)>;

    /// Set RTC offset - all subsequent transforms will apply this
    pub fn set_rtc_offset(&mut self, offset: (f64, f64, f64));

    /// Check if RTC offset is active
    pub fn has_rtc_offset(&self) -> bool;
}
```

`RtcVerdict` (`ifc_lite_core::limits`) carries the decision and the anchor
together, because the decision is not a property of the anchor: the
placement-bounds scan decides on the bbox CORNERS and answers with the bbox
CENTRE, which can be inside the gate while the coordinates still need re-basing.
`RtcVerdict::offset()` reads the translation to subtract - the anchor when
`Large`, zero when `Small`.

A scan-only detector without the verdict or the fallback
(`detect_rtc_offset_from_first_element`) was removed in #4611: it collapsed "no
sample" into `(0, 0, 0)`, and it had no production caller once the overlays
moved onto `detect_rtc_offset_for_file`. The two job-list entry points
(`detect_rtc_offset_with_fallback`, `detect_rtc_offset_from_jobs`) went in the
same issue, for the reason on `detect_rtc_offset_for_file` above.

### Direct, element and mapped-source frames

`ItemControl` (`rust/geometry/src/program/item.rs`) receives the offset in the
item's frame. `raw_item_rebase` in `router/processing/raw_rebase.rs` decides
early f64 rebasing before f32 narrowing, and only with an active model RTC. It
probes one raw point: the item's first vertex, or, with the per-mesh local frame
on (default in wasm, `IFC_LITE_LOCAL_FRAME=1` natively), the referenced-point
centre of a raw face set. The model RTC is used when the original probe is large and subtraction
reduces its largest absolute component. That rebase marks the mesh `rtc_applied`. With the local
frame on, an item whose probe is large both before and after the model RTC is
instead rebased by its own metre-rounded anchor, carried in the mesh's f64
`origin` (#10835).
`finish_item_mesh` validates indices, scales to metres and publishes
object-frame `local_bounds`, reconstructed in f64 and rounded outward to f32.
The processor's `rtc_applied` flag prevents final placement subtracting twice.

A direct `process_representation_item` call supplies the model RTC offset.
Product processing first considers `raw_item_element_offset` and
`element_frame_rtc` (`router/rtc_offset/raw_coordinate.rs`): for raw geometry it
pulls model RTC through the **inverse linear part** of the scaled element
placement, so placement of the rebased item yields `M(p) - rtc`. A singular
linear transform supplies no element-frame offset. The same magnitude test
still decides whether early rebasing helps; otherwise the item stays in its
object frame until final placement.

Mapped sources still have mapping and occurrence transforms ahead of them:
`M(p - rtc)` differs from `M(p) - rtc` when `M` rotates. In
`program/mapping_accept.rs`, source merges call
`GeometryRouter::keep_rebase_in_origin` (`router/mapped_item.rs`). For a rebased
mesh it clears `rtc_applied` and adds the model RTC to `Mesh::origin` in f64,
leaving the small f32 positions intact. Later transforms carry that origin in
f64 and final placement subtracts RTC once. This applies to merged, styled and
textured source items, including shared and type-map sources; an unrebased
mesh needs no conversion.

### RTC Detection Logic

Detection is sample-based, not first-element-wins:

1. Scan the FILE for entities whose class carries geometry (`geometry_flags_by_name`, schema-driven, plus a spatial container that exceptionally carries a Representation). This window is the detector's own, never a job list the caller passes in.
2. Sample each element's placement translation, up to 50 usable samples (elements that abstain, such as origin-placed axis-only representations, do not consume the budget).
3. Take the per-axis **median** of the samples.
4. If any median axis exceeds `LARGE_COORD_THRESHOLD_METERS` (1 km, `coord_is_large`: strictly greater, any axis, absolute value), the verdict is `RtcVerdict::Large` anchored on that centroid; otherwise it is `RtcVerdict::Small` and the offset reads as `(0, 0, 0)`.
5. Only when no element gives a usable sample, fall back to the placement-bounds scan (`ModelBounds::rtc_offset`). It decides on the bbox corners: if any corner is past the gate the verdict is `RtcVerdict::Large` with the bbox centre as the anchor, even when that centre is itself inside the gate. `MeshFrame::select` honours a `Large` verdict as given; it does not re-judge the anchor's magnitude.

Using the median of many samples instead of the first element makes detection robust against a single outlier element parked at a survey point.

**The streaming pre-pass has one extra rung.** `MetaMode::StreamingPartial` runs
against a PARTIAL entity index, where the placement chain of a job may not be
resolvable yet, so `resolve_partial_rtc` (`rust/processing/src/stream_meta.rs`)
sits between steps 4 and 5: when the partial pass found no large offset AND
either the `IfcSite` has not been scanned yet or the partial index resolved no
usable sample at all, it builds a FULL index and detects again. Only if that
also comes back empty does it drop to the bounds scan. A successful partial
"no shift" that DID resolve samples is kept, not retried. Skipping the rung
sends a model whose world offset lives in late spatial placements to the bounds
scan, which answers a different question (bbox corners, not placements).
`MetaMode::SmallFileSingle` has the whole file already and calls
`detect_rtc_offset_for_file` directly. `MetaMode::StreamingPartial` carries the
byte offset its index reaches, and rung 1 samples only that head: nothing past
it can resolve a placement chain against a partial index, so sampling further
would decode the rest of the file to learn nothing (measured: 7 of 7 fixtures
walked to EOF, 235 ms on a 343 MB model) inside the mid-scan emission that
exists to keep time-to-first-geometry short. That head is the one place a
consumer of the same bytes can still land in a different frame: the overlays
(`MeshFrame::for_overlay`) sample the whole file, so on a model whose head does
not represent the rest of it, streamed meshes and overlays disagree. Closing
that means handing the emitted frame to the overlay parse APIs rather than
recomputing it there (#4611).

### Consistent Per-Mesh Application

**Critical**: RTC must be applied consistently to ALL vertices in a mesh. The decision is made once per mesh, tracked by an explicit flag rather than re-derived from coordinate magnitudes:

```rust
// rust/geometry/src/router/transforms/mesh_world.rs (abridged)
let rtc = self.rtc_offset;
// Apply RTC once per mesh; `rtc_applied` guards against double-shifting
// meshes that already went through an RTC-aware path (e.g. CSG operands).
let needs_rtc = self.has_rtc_offset() && !mesh.rtc_applied;
// Resolve the offset ONCE from `needs_rtc`: (0, 0, 0) when the shift must not
// be applied, so the subtraction below is a no-op for already-anchored meshes.
let (rx, ry, rz) = if needs_rtc { rtc } else { (0.0, 0.0, 0.0) };

for chunk in mesh.positions.chunks_exact_mut(3) {
    let point = Point3::new(chunk[0] as f64, chunk[1] as f64, chunk[2] as f64);
    let t = transform.transform_point(&point); // full f64 transform
    chunk[0] = (t.x - rx) as f32;
    chunk[1] = (t.y - ry) as f32;
    chunk[2] = (t.z - rz) as f32;
}
if needs_rtc {
    mesh.rtc_applied = true;
}
```

**Why per-mesh, not per-vertex?** If some vertices in a mesh get RTC applied and others don't, the mesh becomes corrupted with vertices at wildly different scales.

## Per-Element Local-Frame Origin

RTC removes the model-wide offset, but a building placement of a few hundred metres is still enough to degrade f32: one ULP at 220 m is about 15 um, which can collapse adjacent vertices of finely tessellated geometry into degenerate needles. To prevent this, meshes carry a **per-element origin**:

```typescript
// MeshData (packages/geometry/src/types.ts)
// Per-element origin in metres. Y-up render position of vertex i =
// origin + positions[3i..3i+3].
origin?: [number, number, number];
```

The framed transform path (`mesh_world.rs`) transforms every vertex in f64, tracks the AABB, and then stores positions relative to an AABB-derived origin so the f32 payload stays small. `origin` is `[f64; 3]` on the Rust side (`MeshData.origin`). Every world-space consumer (raycasting, measurement, export, snapping) must fold `origin` back in; normals are translation-invariant and unaffected. The renderer relativizes all batches against a shared scene-level origin and expresses it as a translation in the model matrix, so the GPU only ever sees small local coordinates.

## The Z-up to Y-up frame in Rust

`ifc_lite_geometry::math::frame` is the one definition of the IFC Z-up to WebGL Y-up conversion `(x, y, z) -> (x, z, -y)`: point and vertex swaps (`zup_to_yup`, `yup_to_zup`, `zup_to_yup_in_place`), the AABB min/max reversal on the negated axis (`aabb_zup_to_yup`), and matrix conjugation `S·M·Sᵀ` (`conjugate_zup_to_yup`, an exact signed permutation that folds the sign of zero to `+0.0`). Point swaps never fold `-0.0`.

## TypeScript Layer

### CoordinateHandler

`CoordinateHandler` in `packages/geometry/src/coordinate-handler.ts` computes
the bounds and applies the [additional JavaScript shift](#limits-for-the-model-bounds)
when needed.

```typescript
export const NORMAL_COORD_THRESHOLD_M = 10000;

export class CoordinateHandler {
    private originShift: Vec3 = { x: 0, y: 0, z: 0 };
    private readonly MAX_REASONABLE_COORD = 1e7;

    // Authoritative pre-pass state. Undefined is reserved for native producers
    // that cannot report their coordinate frame and therefore need inference.
    private wasmRtcApplied: boolean | undefined = undefined;
    // The box over all geometry, and the one over geometry within 100 km.
    private allBounds: AABB = createEmptyBounds();
    private localBounds: AABB = createEmptyBounds();

    /**
     * Record the world→render metadata the WASM pre-pass resolved for this
     * model: the length-unit scale and the RTC offset the mesh path actually
     * subtracted. Pass `rtcOffset: null` when no shift was applied.
     */
    setWasmMetadata(lengthUnitScale: number | undefined, rtcOffset: Vec3 | null, exactFrame?: RtcFrame): void;

    /**
     * Process meshes incrementally for streaming, using the authoritative
     * WASM metadata when `setWasmMetadata` has been called.
     */
    processMeshesIncremental(batch: MeshData[]): void;

    /**
     * Grow the bounds by GPU-instanced occurrences, which never become meshes
     */
    processInstancedShards(shards: readonly ArrayBuffer[]): void;

    /**
     * Coordinate info during (nullable) and after streaming
     */
    getCurrentCoordinateInfo(): CoordinateInfo | null;
    getFinalCoordinateInfo(): CoordinateInfo;
}
```

### WASM RTC Detection

`setWasmMetadata` records whether the WASM pre-pass applied an RTC shift, rather than
the TypeScript layer inferring it from coordinate ranges:

```typescript
setWasmMetadata(lengthUnitScale: number | undefined, rtcOffset: Vec3 | null, exactFrame?: RtcFrame): void {
    const frame = resolveWasmMetadataFrame(rtcOffset, exactFrame);
    this.wasmRtcFrame = frame;
    this.lengthUnitScale = lengthUnitScale;
    this.appliedWasmRtcOffset = rtcOffset ? { ...rtcOffset } : null;
    this.wasmRtcApplied = rtcOffset !== null;
}
```

### Limits for the Model Bounds

The model bounds cover the flat meshes and the GPU-instanced shards. A mesh or an occurrence
is measured by its vertices, or by the corners of its box where those give the same result.
The bounds grow by plain unions, so `originalBounds` does not depend on the order in which
batches arrive. `shiftedBounds` does where the handler shifts the model itself (see below),
because that shift comes from the first batch. The handler keeps two boxes:

| Box | Leaves out |
|-----|------------|
| all geometry | non-finite vertices, and vertices at or beyond `MAX_REASONABLE_COORD` (10,000 km) |
| local geometry | the same, and vertices at or beyond `RTC_LOCAL_LIMIT_M` (100 km) |

These models report the local box:

- a model that WASM moved to the origin (`wasmRtcApplied`),
- trusted native output, which is already local,
- a model from a native producer that reports no frame, when more of its meshes start within
  `NORMAL_COORD_THRESHOLD_M` (10 km) of the origin than at or beyond it. All batches count, not
  only the first one, and a mesh without a finite vertex does not count.

That keeps out stray vertices that missed the move and still sit at their map coordinates.
If all geometry lies at or beyond 100 km, they report the box over all geometry; when WASM is
known to have moved the model, only once the load has ended, so no camera is framed on a
stray that arrives before the building. Every other model always reports the box over all
geometry.

In a single shard with more than 50 million placed vertices, occurrences wholly within the
limit count by their box corners. Its box can then be slightly larger than the geometry, and
how the workers divide such a model into shards can change it by that much. An occurrence
that reaches across a limit is always measured by its vertices, however many there are.

The 100 km limit has two known gaps. A real part 100 km or more from the origin is left
out, and a stray nearer than that is counted. It is a guard against stray points, not a
dimension: rounding decides whether a vertex exactly on it counts.

The limit applies to the bounds only. When the handler shifts vertices itself, it cleans up
against `MAX_REASONABLE_COORD`.

Streaming, the worker pool and small adaptive loads use incremental bounds.
The handler decides the shift from the first batch with usable flat geometry. It shifts by
the centre of that batch when WASM did not move the model and the centre distance or the
size exceeds `NORMAL_COORD_THRESHOLD_M` (10 km). The shift therefore depends on which batch
arrives first. The occurrences in instanced shards and GPU-parametric blobs never cause a
shift, but they take it: their transforms move by the same amount as the flat meshes. If a
batch of them comes before the decision, they have gone out unshifted, and the model is not
shifted at all.

`GeometryProcessor.process()` checks the complete mesh bounds. If any absolute
bound exceeds 10 km, it subtracts the box centre **even if WASM already applied
RTC**. For example, a model spanning X = −2 to 10,003 m after RTC gets another
5,000.5 m subtracted from X here. The incremental paths keep those X coordinates.
Both results describe the same geometry in different render frames.

Native buffer streaming and adaptive native processing have no pre-pass decision and
retain the legacy first-vertex vote; WASM callers set their authoritative frame first
through `setWasmMetadata`.

## API Reference

### WASM APIs

The RTC offset is computed once by the pre-pass and then applied by every
geometry batch. There is no separate "GPU geometry" entry point — meshes come
out of `processGeometryBatch` already shifted into RTC-local coordinates.

#### buildPrePassOnce

```typescript
const pre = api.buildPrePassOnce(bytes);

// pre.needsShift  — true when the model has large coordinates needing RTC
// pre.rtcOffset   — Float64Array [x, y, z] origin to subtract (or undefined)
if (pre.needsShift && pre.rtcOffset) {
    console.log('RTC origin:', pre.rtcOffset[0], pre.rtcOffset[1], pre.rtcOffset[2]);
}
```

#### processGeometryBatch

The pre-pass RTC offset and `needsShift` flag are passed straight into each
batch call, so positions returned by `collection.get(i)` are already
RTC-shifted (subtract was applied in WASM):

```typescript
const collection = api.processGeometryBatch(
    bytes, jobs, pre.unitScale,
    pre.rtcOffset?.[0] ?? 0, pre.rtcOffset?.[1] ?? 0, pre.rtcOffset?.[2] ?? 0,
    pre.needsShift,
    pre.voidKeys, pre.voidCounts, pre.voidValues,
    pre.styleIds, pre.styleColors,
    // ... plus optional plane-angle scale and material palette arguments
);
```

### TypeScript APIs

#### CoordinateHandler

```typescript
import { CoordinateHandler } from '@ifc-lite/geometry';

const handler = new CoordinateHandler();

// Process streaming batches
for (const batch of batches) {
    handler.processMeshesIncremental(batch);
}

// Get final coordinate info
const info = handler.getFinalCoordinateInfo();
if (info) {
    console.log('Origin shift:', info.originShift);
    console.log('Original bounds:', info.originalBounds);
    console.log('Shifted bounds:', info.shiftedBounds);
}

// Reset for new file
handler.reset();
```

#### CoordinateInfo Structure

| Field | Meaning for WASM meshes |
| --- | --- |
| `wasmRtcFrame` | Selected IFC Z-up frame in metres, including an explicit `needsShift: false` decision. Absence means the producer supplied no frame metadata. |
| `wasmRtcOffset` | IFC Z-up translation subtracted by WASM, present only when applied. |
| `originShift` | Additional Y-up translation in metres. JavaScript subtracts it from the mesh origin, or from the positions if there is no origin. |
| `hasLargeCoordinates` | Whether the JavaScript shift ran. It says nothing about WASM RTC or georeferencing. |
| `originalBounds`, `shiftedBounds` | Y-up bounds before and after the JavaScript shift. Both already reflect WASM RTC. |
| `lengthUnitScale` | Metres per project length unit when available. One value cannot describe mixed units. |

## Usage Patterns

### Pattern 1: Streaming via GeometryProcessor

`processStreaming()` and the worker pool announce the RTC decision before
meshes arrive. On an `rtcOffset` event, `hasRtc` tells you whether WASM used
the offset. The pool can correct that decision before the first jobs.
Small `processAdaptive()` loads normally skip this event. From the next release
they emit it before `unitRefused` when geometry is refused. Keep the final
`coordinateInfo` for world coordinates on all three paths.

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

const geometry = new GeometryProcessor();
await geometry.init();

for await (const event of geometry.processStreaming(buffer)) {
    if (event.type === 'batch') {
        renderer.addMeshes(event.meshes.filter(
          (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
        ));
    } else if (event.type === 'complete') {
        const info = event.coordinateInfo;
        console.log('WASM offset (Z-up)', info.wasmRtcOffset, 'JS shift (Y-up)', info.originShift);
    }
}
```

### Pattern 2: Server parsing

When using server-side parsing through `@ifc-lite/server-client`:

```typescript
const client = new IfcServerClient({ baseUrl });

// POST /api/v1/parse (multipart upload). The server applies RTC and returns
// shifted meshes plus the offset in the metadata.
const result = await client.parse(file);

// metadata.coordinate_info.origin_shift is the RTC offset (snake_case wire names)
const [x, y, z] = result.metadata.coordinate_info.origin_shift;
const rtcOffset = { x, y, z };

// The wire maps IFC Z-up positions, normals and mesh origins to (x, z, -y).
// origin_shift stays in IFC Z-up.
// To reconstruct an IFC world point, add the mesh origin to the wire position,
// map the resulting (x, y, z) to (x, -z, y), then undo the frame named by
// result.mesh_coordinate_space.
// model_rtc / raw_ifc: add origin_shift. site_local: the site rotation was
// removed too, so rotate by result.site_transform's rotation first, then add
// origin_shift (which is the site translation in that tier).
```

### Pattern 3: Converting Back to World Coordinates

Use the [mesh vertex recipe](../guide/geometry.md#from-a-mesh-vertex-to-ifc-coordinates)
for WASM output. For a pick already in the render frame, skip the mesh origin.
Rotate the Y-up point with `viewerToIfcAxes` and add `renderFrameWorldOffset(info)`.
Adding the IFC Z-up RTC directly to a Y-up point gives the wrong position.
A distance check can miss this mistake because a common translation cancels
when you subtract the endpoints.

## Debugging

### Common Issues

| Symptom | Likely Cause | Solution |
|---------|--------------|----------|
| Meshes at wrong position | RTC offset not applied consistently | Ensure all paths use same RTC offset |
| Vertices scattered wildly | Per-vertex RTC decision | Fix to per-mesh decision |
| Some meshes at origin | Only part of the model was moved | Apply one shift to every mesh; see [Limits for the Model Bounds](#limits-for-the-model-bounds) |
| Jittery rendering | RTC not applied | Check `coordinateInfo.wasmRtcOffset` and `originShift` |

### Logging RTC Status

```typescript
// In WASM path
const pre = api.buildPrePassOnce(bytes);
if (pre.needsShift && pre.rtcOffset) {
    console.log('[RTC] WASM detected offset:', Array.from(pre.rtcOffset));
}

// In TypeScript path
const info = handler.getCurrentCoordinateInfo();
console.log('[RTC] Handler info:', {
    wasmApplied: info?.wasmRtcFrame?.needsShift,
    wasmRtcOffset: info?.wasmRtcOffset,
    originShift: info?.originShift,
    hasLargeCoordinates: info?.hasLargeCoordinates
});
```

## Implementation Checklist

When adding a new geometry processing path:

- [ ] Detect large coordinates using `detect_rtc_offset_for_file` - never re-derive the window from your own job list - and read the answer through `RtcVerdict` rather than re-judging the offset's magnitude. A path that starts on a PARTIAL entity index needs `resolve_partial_rtc`'s extra rung instead, or it drops to the bounds scan where a full-index re-detect would have found the offset
- [ ] Hand the verdict to `MeshFrame::select` rather than choosing a frame yourself; that is the one place the site tier, the anchor and the wire tag are decided together
- [ ] Apply RTC uniformly to entire mesh (not per-vertex decisions)
- [ ] Use the shared limits: `NORMAL_COORD_THRESHOLD_M` (10 km) to decide a shift, `RTC_LOCAL_LIMIT_M` (100 km) for the bounds of a moved model, `MAX_REASONABLE_COORD` (10,000 km) for corrupt values
- [ ] Surface RTC offset to callers via callbacks/return values
- [ ] Include RTC offset in completion stats
- [ ] Document which layer applies RTC (Rust vs TypeScript)
- [ ] Handle originalBounds reconstruction if only shifted bounds available

## Related Documentation

- [Rendering Pipeline](rendering-pipeline.md) - WebGPU rendering architecture
- [Geometry Pipeline](geometry-pipeline.md) - Overall geometry processing
- [Data Flow](data-flow.md) - How data moves through the system
- [API Reference: WASM](../api/wasm.md) - WASM API details
