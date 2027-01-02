# Rendering

Guide to the WebGPU rendering pipeline in IFClite, including section planes, snap detection, and GPU picking.

For callers that need CPU triangles, `renderer.getScene().iterateMeshData()`
visits deduplicated mesh pieces and materializes instanced occurrences lazily.
A caller can yield between pieces to keep the main thread responsive. If
geometry changes while a caller is paused, discard the partial result and
start a new iterator.


## Overview

IFClite uses WebGPU for modern, high-performance 3D rendering:

```mermaid
flowchart TB
    subgraph Input["Input Data"]
        Meshes["Mesh Buffers"]
        Camera["Camera State"]
    end

    subgraph Pipeline["Render Pipeline"]
        Cull["Frustum Culling"]
        Sort["Depth Sorting"]
        Upload["GPU Upload"]
        Render["Draw Calls"]
    end

    subgraph Features["Interactive Features"]
        Section["Section Planes"]
        Snap["Snap Detection"]
        Pick["GPU Picking"]
    end

    subgraph Output["Output"]
        Canvas["WebGPU Canvas"]
    end

    Input --> Pipeline
    Pipeline --> Features
    Features --> Output

    style Input fill:#6366f1,stroke:#312e81,color:#fff
    style Pipeline fill:#2563eb,stroke:#1e3a8a,color:#fff
    style Features fill:#10b981,stroke:#064e3b,color:#fff
    style Output fill:#a855f7,stroke:#581c87,color:#fff
```

Key rendering features include section planes for model slicing, snap detection for precision interaction, GPU picking for object selection, and measurement tools for calculating distances and angles between geometry points. For generating 2D plans and elevations from 3D models, see the [2D Drawing Guide](drawing-2d.md).

## Inspecting swept-disk source geometry

Select a product containing `IfcSweptDiskSolid` geometry, then open **Properties → Quantities → Derived source geometry** or **Measure → Source**. Each solid shows its source solid and directrix IDs, mapped path, effective radius, optional inner radius, complete or unsupported status, and whether a CSG operation modified the source. Complete records show analytic total and per-segment centreline lengths, plus each arc's bend magnitude and signed sweep. Click an unmodified segment row to isolate it in the centreline overlay; click it again to clear the highlight.

These lengths come from the authored directrix in metres, with the viewer's display-unit preference applied. They are separate from authored IFC attributes and `IfcElementQuantity` values. A source modified by CSG may differ from the visible mesh, and an unsupported description cannot provide a derived length. The readout does not infer fabrication quantities or a bar count.

## Inspecting authored extrusion profiles

Select a product containing `IfcExtrudedAreaSolid` geometry and open **Properties → Quantities → Authored extrusion sources**. Each occurrence identifies its solid, mapped path, depth, extrusion direction, profile type and profile ID. Expand a profile loop to inspect its exact line and arc segments, perimeter and signed area. Expand **Source placement** to inspect the profile, solid and world transform translations and axes. Lengths and areas are converted from IFC file units to SI for display; world translation is absolute IFC Z-up metres, before the viewer's render-origin shift. A CSG-modified occurrence is marked because its authored profile can differ from the visible result. Unsupported profiles are reported without reconstructing a profile from the mesh. The section stays hidden for products with no extrusion source.

With the centreline overlay enabled, the Measure tool can snap to its authored line and signed arc segments. The snap point is evaluated on the source curve in the displayed model frame, including federation alignment and model placement; the drawn line approximation does not determine it. Segment snapping stops when the overlay is off, the product is hidden or isolated away, or a CSG-modified source cannot describe the visible solid. `SnapTarget.metadata.sourceCurve` identifies the source model, product, solid, directrix, mapped path, occurrence and segment, and carries the exact source length and normalized parameter. Mesh and scan snaps remain available at the same cursor.

For renderer integrations, `Renderer.setSourceSnapCurves(curves)` replaces the opt-in list used by magnetic picking. Each `SourceSnapCurve` supplies a global picking ID, authored source identity, kind (`line` or `arc`), exact length, and `pointAt(t)` evaluator in displayed Y-up world metres; signed arcs also supply `sweepAngle`. Set `affineDisplayFrame: false` when the evaluator includes a nonlinear cross-CRS reprojection, so clip handling checks the evaluated point instead of assuming linear or circular clip roots. An extremely narrow clipped span after nonlinear reprojection may have no candidate; the picker never returns a clipped point. Pass `[]` when the source overlay is hidden or its selection changes.

## Basic Setup

```typescript
import { Renderer } from '@ifc-lite/renderer';

// Initialize renderer
const canvas = document.getElementById('viewer') as HTMLCanvasElement;
const renderer = new Renderer(canvas);

// Initialize WebGPU
await renderer.init();

// Add meshes. The Quick Start shows how to get them from a file and which ones to leave out.
if (!renderer.loadGeometry(meshes).ok) throw new Error('GPU upload failed');

// Fit camera to model
renderer.fitToView();

// Start render loop
function animate() {
  renderer.render();
  requestAnimationFrame(animate);
}
animate();
```

Call `loadGeometry` once per `Renderer`, and create a new `Renderer` to load
another file. Use `renderer.addMeshes(batch, true)` per batch only when showing
a first picture while a large file loads.

Renderer integrations can opt into the experimental floating-point scene target
with `new Renderer(canvas, { rasterHdr: true })`. It resolves scene colour to
the SDR canvas before screen-space effects. With HDR enabled, shading writes
scene-linear colour and the resolve applies exposure, tone mapping, and sRGB
encoding. Call `renderer.setRasterResolveOptions({ toneMapping: 'agx', exposureEv: 1 })`
to choose AgX at one stop above neutral exposure. The available modes are
`none` (the default highlight roll-off), `aces`, and `agx`. The built-in viewer defaults to SDR. Open **View → Render** on desktop
to enter **Live**. Closing the panel restores SDR and drafting overlays.
Live follows Render exposure, AgX or ACES (Linear uses the raster highlight
roll-off), light intensity, manual sun direction, HDRI and rotation. The
visible sky still uses the viewer gradient. Live always enables sun shadows
without changing your normal viewer preference. With shadow map resolution
set to **Auto**, Live uses 1024 in Draft and 2048 in all other modes.
An explicit resolution stays in effect across modes. Draft reduces contact
shading. High enables temporal AA. Final also enables screen-space reflections.

SDK callers with an initialized SDR renderer can await
`renderer.setLiveRendering(true)` to switch the current IFC scene to HDR.
It returns false when unavailable, superseded or incompatible with loaded
layers (external tiles, point clouds, splats or reference images).
Pass an optional callback as `renderer.setLiveRendering(true, onExit)` to
clear Live controls when the renderer leaves HDR. Attaching external tiles,
installing a reference image or uploading the first drawable point cloud
restores SDR automatically. An empty stream handle leaves Live active.
Call `await renderer.setLiveRendering(false)` to restore the SDR pipeline.
Both pipelines share the camera, scene and GPU device. The viewer keeps
its existing tracing controls on mobile and when Live is unavailable.
Once geometry settles, a worker estimates sky visibility and one diffuse
bounce on a 96³ grid. Thin walls can leak light. Environment reflections cannot
show local objects outside the screen-space reflection pass.
For scenes above 40,000 entities or 750,000 triangles, or when the sampling
budget runs out, the viewer skips the grid and procedural finishes.
Finishes approximate untextured surfaces from material names and IFC types,
including tiles for unclassified roofs and grass for green site geometry.

SDK callers can pass an immutable `environment.daylightVolume` with a Y-up
world-space minimum corner `origin`, cell `size` in metres and a tightly packed
96³ RGBA8 `light` array (X fastest, then Y, then Z). RGB stores linear bounce,
alpha stores sky visibility. Optional `finishes` contains up to 40,000
ascending global ID and class pairs in a Uint32Array. Classes 1 through 5
represent tile, grass, timber, brick and concrete respectively.

SDK callers can supply `environment.specularMipmaps` alongside diffuse
irradiance. Use seven immutable, tightly packed RGBA16F Uint16Arrays,
256×128 down to 4×2, in the same orientation as the diffuse image. Level
i represents GGX perceptual roughness i/6. Replace the array to change maps.

Gaussian splats require SDR raster rendering because the
current splat backend composites display-referred colour.
HDR integrations can also call `renderer.setRasterResolveOptions({ temporalAA: true })`
to accumulate jittered samples. Temporal AA reprojects the previous HDR frame
and discards history on hide, isolate, and incompatible scene changes.
For diffuse image-based lighting, call
`projectRasterDiffuseIrradiance(width, height, linearRgb)` once for a
scene-linear equirectangular RGB image and pass its result as
`environment.diffuseIrradiance` to `renderer.render()`. The probe replaces
the diffuse hemisphere term and keeps its `ambientIntensity` control.
The direct sun, specular lighting, and visible sky keep their existing controls.
To enable screen-space reflections, call
`renderer.setRasterResolveOptions({ reflections: true, temporalAA: true })`.
Reflections run after transparency blending and before temporal accumulation.
They approximate a glossy dielectric using normals reconstructed from the
depth buffer. The pass reads roughness from the alpha channel of the object
ID attachment. Reflections fade above roughness 0.12 and stop at 0.55.
Transparent panes do not supply reliable depth, so they retain environment
reflections. The pass cannot reflect off-screen objects or recover occluded
surfaces. Misses keep the original lighting.
Each ray visits up to 48 consecutive pixel cells, testing depth at the midpoint
of each crossing. A horizontal ray starts fading after 36 pixels and reaches
zero weight at 48 pixels. At 1920×1080 that is 2.5% of the image width.
Oblique rays can cover less distance because they cross both rows and columns.
This fixed budget favours nearby reflections over distant ones. Subpixel
details without a depth sample can still be missed.
The pass is off by default and adds one 8-byte-per-pixel HDR target while enabled.

The floating-point target adds approximately 24 bytes per drawing-buffer pixel
with 4× MSAA, or 8 bytes per pixel with single-sample rendering. See
`renderer.getRenderTargetBytes()` for the allocation estimate.

The viewer renders navigation frames at CSS resolution and restores HiDPI
sharpness when movement settles. This reduces fill work on dense displays;
CPU-bound scenes may see little improvement. The renderer's persistent
`setMaxPixelRatio(ratio)` preference remains the upper bound. Pass
`maxPixelRatio: 1` to `render()` for a single reduced-resolution frame; omit
it for subsequent full-quality or capture frames. Invalid frame caps are
ignored, and a frame cap cannot raise the configured maximum.

`renderer.renderWithResult(options)` shares `render()`'s implementation and
returns `true` only when that call submits a new frame without a contained
synchronous failure. It returns `false` when the device, viewport or context
is unavailable, or rendering fails. The existing `render()` API still returns
void. Submission is synchronous; it does not establish GPU completion,
asynchronous validation or image quality.

Viewer captures share the normal frame's appearance and clipping options,
and render at the configured settled resolution. The capture owns its camera
and drawing buffer through GPU completion, presentation, and image readback;
the navigation loop resumes afterward. Rendering another frame during those
asynchronous waits can replace the image being exported, even at DPR1.
Captures reject a refused render before waiting for completion or reading the
canvas, so an earlier frame cannot stand in for the requested capture.

### Mesh-only pages: `@ifc-lite/renderer/core`

`@ifc-lite/renderer/core` exports the same `Renderer` and the same surface
without point-cloud rendering and BIM ↔ scan deviation. Import from it when a
page never loads a point cloud, and the bundler leaves out the point splat
pipeline and its shader, the per-asset spatial index, the point picker,
eye-dome lighting and the deviation compute pipeline:

```typescript
import { Renderer } from '@ifc-lite/renderer/core';

const canvas = document.getElementById('viewer') as HTMLCanvasElement;
const renderer = new Renderer(canvas);
await renderer.init();
```

On a renderer from this entry, `setPointClouds`, `addPointClouds`,
`beginPointCloudStream`, `computeDeviations`, `readDeviationAssetStats` and
`readDeviationDistances` throw an error that names `@ifc-lite/renderer`;
`getPointCloudAssetCount()` and `getPointCloudPointCount()` return 0. The
`PointCloudRenderer`, `PointRenderPipeline` and deviation-statistics exports
are only on the package root. Importing `@ifc-lite/renderer` anywhere in the
same program installs point-cloud support for every `Renderer`, including
ones built from the core entry.

An inline cloud's optional f64 `origin` must be three finite coordinates in
float32 range. `setPointClouds` and `addPointClouds` skip a cloud whose origin
is not, with a warning, and it does not count toward picking (`setPointClouds`
also skips a cloud with no points, a streamed scan's descriptor);
`PointCloudRenderer.addAsset` throws for it. `isRenderablePointCloud(asset)`, from the
package root, says whether a cloud renders (it has points and a renderable origin),
for code that counts the clouds that will.

## Appearance triangle mapping

`expandAppearanceCorners(mesh, sourceIndices, cornerUvs, targetIndices, targetCornerNormals, targetVertexCount)` binds
canonical authored UVs to a mesh or streamed fragment. It validates the source
topology against `mesh.appearanceSource`, preserves exact triangle positions, installs canonical target corner normals in renderer Y-up,
and expands welded vertices when individual corners need different UVs. The
returned mesh records the target canonical topology for a subsequent edit.
The canonical target vertex count bounds index references; retained unused vertices
mean that triangle-corner count is not a valid vertex-pool bound.
Missing or stale provenance throws; matching array lengths alone are insufficient.

`equivalentAppearanceGeometry(before, after)` checks exact triangle-corner
equivalence, including compressed-to-expanded undo/redo. Its default also checks
normal equality; `{ allowNormalChanges: true }` permits canonical shading changes
while still requiring exact positions and corner order. Validate the current
history state with the strict default before applying such a transition. Both functions consume
canonical planner data; they do not calculate IFC mapping rules. Callers retain
ownership of the input arrays and must treat shared geometry/provenance arrays
as immutable. Expansion allocates one vertex per triangle corner and is an
explicit authoring operation, outside ordinary model loading.

## Reversible appearance previews

After model streaming and GPU uploads finish, call
`renderer.getAppearancePreview()` to obtain the scene's owned preview API.
`begin({ expressId, modelIndex })` claims one renderer entity and returns a
token. Resolve federation IDs before calling it. The model index is checked
against every part so another model cannot be edited through the token.

`update(token, parts)` takes every original mesh part in order. It preserves
exact triangle positions/normals and ownership; corner expansion through
`expandAppearanceCorners` may represent the same triangles with UV seams.
New bitmap content requires a new texture identity. Input geometry, image and
UV arrays are borrowed immutable data. Textured and ordinary untextured parts
are supported, including owners sharing a flat GPU batch. Instanced geometry,
per-vertex mixed-owner data, released CPU geometry and unfinished uploads are
explicitly rejected.

Replacement GPU resources are staged before replacing the current preview.
Original resources remain owned by the token until `cancel(token)` restores
them or `commit(token)` keeps the result and releases the originals. A cancelled
or scene-invalidated issued token can be cancelled again safely; updates and
commits with stale/foreign tokens fail. Model removal and scene teardown release
hidden originals as well as active previews.

For a multi-object command, `prepareCommit(tokens)` validates the entire group
and returns an idempotent commit function. Changing any prepared draft fences
that commit before it consumes an owner. The caller must coordinate this with
its IFC/entity transaction and image leases; the renderer does not publish IFC
changes or manage application history. Returned `AppearanceChange` records hold
frozen CPU mesh wrappers for before/after history, never GPU handles. Retain
the images and arrays as long as history needs them, and request a render after
the application publishes the completed command.

Preview cancellation rejoins only partitions of the same original flat batch,
after every related draft closes. Committed textured owners remain separate;
undoing them can rejoin their original cohort. Restoration respects original
vertex/index allocation bounds and current colors. If replacement allocation
fails, split batches remain drawable and the renderer reports a warning.
Cohort metadata is cleared when its entities or scene are removed.

## Camera Controls

For pointer, trackpad, and keyboard navigation in the first-party viewer app,
see [Web Viewer Controls](web-viewer-controls.md).

### Configuration

```typescript
// Access camera directly
const camera = renderer.getCamera();

camera.setPosition(10, 10, 10);
camera.setTarget(0, 0, 0);
```

### Camera Operations

```typescript
const camera = renderer.getCamera();

// Fit camera to view all geometry
renderer.fitToView();

// Fit to specific bounds
camera.fitToBounds(
  { x: 0, y: 0, z: 0 },      // min
  { x: 10, y: 5, z: 10 }     // max
);

// Animated fit to bounds
await camera.frameBounds(
  { x: 0, y: 0, z: 0 },
  { x: 10, y: 5, z: 10 },
  300  // duration in ms
);

// Set view preset (with model bounds)
camera.setPresetView('front', modelBounds);  // 'front', 'back', 'left', 'right', 'top', 'bottom'

// Animated camera movement
await camera.animateTo(
  { x: 20, y: 15, z: 20 },   // position
  { x: 0, y: 0, z: 5 },      // target
  500                         // duration
);

// Interactive controls
camera.orbit(deltaX, deltaY);   // Rotate around target
camera.pan(deltaX, deltaY);     // Move camera sideways
camera.zoom(delta);             // Zoom in/out
// Zoom in toward the surface under the cursor, stopping short of it (#5393):
// camera.zoom(delta, false, x, y, w, h, false, renderer.raycastScene(x, y)?.intersection.point);
```

To apply a view that takes time to compute, check first that nobody has moved
the camera in the meantime:

```typescript
const before = camera.getMoveCount();
const { min, max } = await computeBounds();  // your own slow work
if (camera.getMoveCount() === before) {
  await camera.frameBounds(min, max);
}
```

An animation or inertia that is already running moves the view without raising
the count; only new moves raise it.

## Section Planes

Interactive model slicing with semantic axis names. For the first-party viewer's
interactive Section tool, see [Cutting Planes](section-planes.md).

### Section Plane Types

| Axis | Direction | Use Case |
|------|-----------|----------|
| `down` | Y-axis | Floor plans |
| `front` | Z-axis | Elevation views |
| `side` | X-axis | Cross sections |

Every axis, and a face-picked plane, draws its preview in one accent colour
(`#03A9F4` until `renderer.setOverlayTheme(...)` sets another).

### Creating Section Planes

```typescript
// Add a section plane
const sectionPlane = {
  axis: 'down' as const,    // 'down', 'front', or 'side'
  position: 50,              // 0-100 percentage of model bounds
  enabled: true,             // Active cutting (vs preview)
  flipped: false             // Show opposite side
};

// Set in render options
renderer.render({
  sectionPlane: sectionPlane
});
```

### Section Plane Controls

```typescript
// Update plane position
sectionPlane.position = 75;  // Move to 75% of model height

// Toggle between preview and cut modes
sectionPlane.enabled = false;  // Preview mode (transparent)
sectionPlane.enabled = true;   // Cut mode (active clipping)

// Flip to show opposite side
sectionPlane.flipped = true;

// Storey-based range override
sectionPlane.min = storeyElevation;
sectionPlane.max = storeyElevation + storeyHeight;

// Cut-surface rendering (both default true)
sectionPlane.showCap = true;       // filled cap surfaces with screen-space hatch
sectionPlane.showOutlines = true;  // polygon outlines on the cut surfaces
// Cap look: fill/stroke RGBA, pattern ('solid', 'diagonal', 'crossHatch', 'horizontal',
// 'vertical', 'concrete', 'brick', 'insulation'), spacingPx, angleRad, widthPx, secondaryAngleRad
sectionPlane.capStyle = { pattern: 'concrete', spacingPx: 8 };

// Arbitrary slice plane: providing a world-space unit normal + distance
// bypasses axis/position/min/max entirely (face-pick section planes)
sectionPlane.normal = [0.3, 0.9, 0.1];
sectionPlane.distance = 12.5;
```

### Several Cutting Planes

`sectionPlane` stays the primary plane: it owns the preview quad, the cut cap and the cardinal slider range. Up to seven more planes go in `extraSectionPlanes` (`MAX_EXTRA_CLIP_PLANES`; any beyond that are ignored). Each is resolved by the same code as the primary one (slider range against the model bounds, building rotation, explicit normal and distance), and a fragment is kept only where **every** enabled plane keeps it. Meshes, instanced occurrences, point clouds, shadows, GPU picking and CPU raycasting all clip against the same list, so a pick can never land on geometry another plane removed. A plane with `enabled: false` clips nothing.

```typescript
renderer.render({
  sectionPlane: { axis: 'down', position: 40, enabled: true, flipped: false },
  extraSectionPlanes: [
    // `id` keys the plane's cap (see below).
    { id: 'wing', axis: 'side', position: 25, enabled: true, flipped: true },
    { id: 'face', axis: 'front', position: 0, enabled: true, normal: [0.6, 0, 0.8], distance: 4 },
  ],
});

// Each plane's world-space frame (anchor and rectangle) as the last frame resolved it,
// for labels and drag handles drawn outside the canvas.
const frames = renderer.getSectionPlaneFrames();
```

The set can change from frame to frame (seven planes, then two, then none) without re-creating anything: the planes travel in each mesh's uniform, and a mesh drawn with no extra plane takes the same path it took before the option existed.

A plane's cap comes from the cut polygons you upload for it: `renderer.uploadSection2DOverlay(polygons, lines, axis, position, range, flipped, customPlane, 'wing')`, and `renderer.clearSection2DOverlay('wing')` to release one cap. `renderer.clearSection2DExtraOverlays(keep)` releases the cap of every extra plane whose id is not in `keep`, so `clearSection2DExtraOverlays(['face'])` keeps only `face`. A cap is clipped by every other plane, never by its own. `sectionPlane.showGizmo = false` hides only the primary plane's preview quad.

To keep chosen entities whole, pass `sectionExcludedIds`. The set uses the same full scene IDs as `hiddenIds` (federated global IDs in the viewer), and exempts those entities from both the primary and every extra section plane. Flat, colour-batched, textured and instanced meshes, their shadows, GPU picking, CPU raycasting and selection outlines agree. Hidden/isolation filtering and `clipBox` still apply. Point clouds have no IFC entity IDs and keep their existing clipping behavior.

```typescript
renderer.render({
  sectionPlane: { axis: 'down', position: 50, enabled: true },
  sectionExcludedIds: new Set([101, 202]),
});
```

Omit the set or pass an empty set to restore clipping. In-place set edits take effect on the next render; picking uses a snapshot of that frame. Already-uploaded cap polygons and their outlines are filtered by `expressId`, including extra-plane caps. Standalone cap lines need `ownerId` to identify the excluded entity; unowned lines remain visible. Pass the same set in `SectionPlaneConfig.sectionExcludedIds` when generating drawings with `SectionCutter`, `cutMeshesStreaming` or `GPUSectionCutter`, so excluded entities generate no cut segments or polygons in the first place. Recompute standalone drawings after changing the set.

### Section box

`clipBox` crops the model to an axis-aligned world-space box from all six sides. It is independent of `sectionPlane` and combines with it. A box with `enabled: false` has no effect. GPU picking uses the clip box of the last render, so cropped-away geometry cannot be picked.

```typescript
renderer.render({
  clipBox: { min: [0, 0, 0], max: [20, 6, 12], enabled: true, showCap: true },
});
```

`showCap`, `showOutlines` and `capStyle` work as on a section plane, but a face's cap is drawn only where you uploaded its cut polygons under `sectionBoxCapKey(face)` (`face` is one of `SECTION_BOX_CAP_FACES`: `minX`, `maxX`, `minY`, `maxY`, `minZ`, `maxZ`). Each face's cap is clipped by the four faces around it.

### Section Plane Visualization

```mermaid
graph TD
    subgraph SectionPlane["Section Plane Rendering"]
        Preview["Preview Pipeline"]
        Grid["Grid Visualization"]
    end

    Preview -->|"Respects depth"| Behind["Behind geometry"]
    Preview -->|"Preview mode only"| Hidden["Plane hidden while cutting"]
    Grid --> Minor["100 divisions"]
    Grid --> Major["10 major cells"]
    Grid --> Edge["Soft edge fade"]
```

### Section Plane Example

```typescript
import type { SectionPlane } from '@ifc-lite/renderer';

// Interactive section plane control
let sectionPlane: SectionPlane = {
  axis: 'down',
  position: 50,
  enabled: true,
  flipped: false
};

// Slider control
slider.addEventListener('input', (e) => {
  sectionPlane.position = parseFloat(e.target.value);
});

// Axis toggle
axisButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    sectionPlane.axis = btn.dataset.axis as 'down' | 'front' | 'side';
  });
});

// Flip toggle
flipBtn.addEventListener('click', () => {
  sectionPlane.flipped = !sectionPlane.flipped;
});

// Render with section plane
function animate() {
  renderer.render({ sectionPlane });
  requestAnimationFrame(animate);
}
```

## Snap Detection

Advanced "magnetic" edge snapping for precision measurement and interaction.

### Snap Types

| Type | Description | Priority |
|------|-------------|----------|
| `vertex` | Snap to mesh vertices | Highest |
| `edge` | Snap to edge lines | High |
| `face` | Snap to face surfaces | Low |
| `face_center` | Snap to face centroids | Medium |
| `point_cloud` | Snap to a point-cloud scan point | See below |

### Screen-space corner and edge snapping

To pick a feature just outside its silhouette, pass `screenCornerSnap: {}` in the `snapOptions` argument to `Renderer.raycastSceneMagnetic`. This opt-in search covers flat geometry and GPU-instanced occurrences. It looks for a feature corner within 10 CSS pixels first, then a feature edge within 6 CSS pixels. An existing ray-based vertex or edge takes priority over a screen-space edge. Set `cornerRadiusPx` and `edgeRadiusPx` independently. A nonpositive or nonfinite radius disables that part of the screen search. The corresponding `snapToVertices` and `snapToEdges` switches also apply.

Hidden entities, entities outside the current isolation, and clipped geometry are excluded. To restrict the search to particular models, pass their numeric renderer indices in `eligibleModelIndices`. Omitting the set includes all models. A piece without a model index belongs to index 0. By default, when the ray hits a surface, the search excludes candidates farther along the ray than that hit plus `occlusionTolerance` (default 0.05 world units plus 1% of the hit distance). Negative or nonfinite tolerance values use that default. Set `ignoreOcclusion: true` to search behind the hit surface as well.

The search builds its screen grid during idle time after the view settles (`settleMs`, default 120 ms), in slices with a default budget of 6 ms (`maxSliceMs`). Picks keep the ordinary ray-based result until a matching screen candidate is available. As pieces enter the grid, their corners and edges become pickable without waiting for the entire scene.

For CAD-style corner markers, pass `screenCornerSnap: { markers: true }` in the magnetic pick's `snapOptions`. Read `renderer.cornerMarkers.get()` after the pick or subscribe with `renderer.cornerMarkers.subscribe(listener)`. The settled view supplies up to `markerLimit` corners (default 12) within `markerRadiusPx` CSS pixels (default 48). Draw each candidate at its `screen` coordinates and highlight `candidates[activeIndex]` when the index is nonnegative. Hide the markers when their `viewKey` differs from `renderer.readbackRaycastViewKey()`.

### Point-cloud snapping

Point-cloud snapping is produced by `raycastSceneMagnetic` (not
`SnapDetector` itself) whenever point-cloud assets are loaded: the nearest
scan point within a small screen-space tolerance of the cursor ray is
returned, and a mesh vertex/edge/face snap is only overridden when the scan
point is meaningfully *in front of* the mesh surface (beyond its own snap
tolerance), so a scan draped over its as-designed model does not steal
intended vertex snaps. It follows the same snap options: with
`snapToVertices`/`snapToEdges`/`snapToFaces` all `false` point snapping is
off too, and the optional `snapToPointClouds` flag overrides that default
in either direction.

### Basic Snap Detection

Use `screenSnapRadius` (in pixels) to control the snap threshold; the legacy `snapRadius` option is deprecated and ignored.

```typescript
// Raycast with snap detection
canvas.addEventListener('mousemove', (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  const result = renderer.raycastScene(x, y, {
    snapOptions: {
      snapToVertices: true,
      snapToEdges: true,
      snapToFaces: true,
      screenSnapRadius: 20       // 20 pixels
    }
  });

  if (result?.snap) {
    // Draw snap indicator at snap position
    drawSnapIndicator(result.snap.position, result.snap.type);
    console.log(`Snapped to ${result.snap.type} on entity #${result.snap.expressId}`);
  }
});
```

### Magnetic Edge Snapping

"Stick and slide" behavior for precision edge measurement:

```typescript
let edgeLock = {
  edge: null,
  meshExpressId: null,
  lockStrength: 0
};

canvas.addEventListener('mousemove', (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  // Use magnetic snapping
  const result = renderer.raycastSceneMagnetic(x, y, edgeLock, {
    snapOptions: {
      snapToVertices: true,
      snapToEdges: true,
      screenSnapRadius: 20
    }
  });

  if (result.edgeLock.shouldLock) {
    // Lock to this edge. lockStrength is maintained locally (renderer input
    // only); the result never emits it, so grow it per frame while locked.
    edgeLock = {
      edge: result.edgeLock.edge,
      meshExpressId: result.edgeLock.meshExpressId,
      lockStrength: edgeLock.lockStrength + 0.05
    };
  } else if (result.edgeLock.shouldRelease) {
    // Release the lock
    edgeLock = { edge: null, meshExpressId: null, lockStrength: 0 };
  }

  if (result.snapTarget) {
    const snap = result.snapTarget;

    // Corner detection (vertex at edge intersection)
    if (result.edgeLock.isCorner) {
      console.log(`Corner with ${result.edgeLock.cornerValence} edges`);
    }

    // Position along edge (0-1)
    console.log(`Edge position: ${result.edgeLock.edgeT}`);
  }
});
```


### Snapping on released geometry

`raycastScene` and `raycastSceneMagnetic` test CPU mesh pieces. A host that
releases them after GPU upload (to fit a very large model) can still measure and
snap. It reads the pieces under the pointer back from its own storage, places
them in the current model frame, and hands them over before the raycast:

```typescript
import type { MeshData } from '@ifc-lite/geometry';

declare const pieces: MeshData[];            // read back from the host's own storage
declare const x: number, y: number;          // canvas CSS pixels under the pointer
const edgeLock = { edge: null, meshExpressId: null, lockStrength: 0 };

const placed = pieces.map((mesh) => renderer.getScene().placeAppearanceSource!(mesh));
renderer.setReadbackRaycastMeshes(placed, { x, y }); // tested beside resident pieces, for this ray only
const result = renderer.raycastSceneMagnetic(x, y, edgeLock, {
  snapOptions: { snapToVertices: true, snapToEdges: true, snapToFaces: true },
});
renderer.setReadbackRaycastMeshes(null);     // clear when the tool moves on
console.log(result.snapTarget?.type);
```

The pieces follow the same hide/isolate and section-clip rules as resident ones.
The renderer does not copy them, so the host keeps them alive while they are set.

Pass the canvas point they were prepared for, `setReadbackRaycastMeshes(placed, { x, y })`.
Then they answer only that ray under the current view, because a neighbourhood
is not the whole scene. Check `readbackRaycastCovers(x, y)` before a raycast at a
new point, and prepare again when it is false. Instanced occurrences read back as
decoded shards are expanded with `materializeShardOccurrences(shard, modelIndex, keyPrefix)`,
the same preparation an upload uses, then placed like flat pieces.

!!! note "Switching to another building"
    In 20.1.0, create a new `Renderer` for a different building: the old
    extent survives a clear, so `fitToView()` would frame both places. From the
    next release, `renderer.getScene().clear()` also refreshes the tracked
    extent, unless an overlay that sets an extent of its own is still there.
    `clearFlatGeometry()` is for rebuilding the same model and keeps the extent.

### Rebuilding a released scene

When the scene must be rebuilt (a content reload: realign, rebase, collaboration),
a host that released CPU geometry cannot upload the arrays again. It first removes
the old flat geometry with `scene.clearFlatGeometry()` (not `clear()`, which also
destroys the instanced templates the rebuild keeps), then streams the arrays back
from its own storage, one bounded batch at a time. A replay that rejects (a read
failed) has already rolled back, so the host retries it like a non-complete one,
if that reload is still current:

```typescript
import { replayReleasedGeometry } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';

declare const storedSlices: string[];                            // the host's own stored batch keys
declare function readBack(slice: string): Promise<MeshData[]>;  // reads one stored batch back
declare const token: number, latest: () => number;               // the host's reload generation
declare function retryLater(): void;

async function* batches() {
  for (const slice of storedSlices) yield await readBack(slice); // model-local, as stored
}
renderer.getScene().clearFlatGeometry(); // the old flat draw goes first; instanced templates stay
try {
  const result = await replayReleasedGeometry(renderer, batches(), { isCurrent: () => token === latest() });
  if (result.status !== 'complete' && token === latest()) retryLater(); // cancelled or unavailable
} catch {
  if (token === latest()) retryLater(); // a read failed: the replay rolled back before rethrowing
}
```

Each batch is uploaded through the ephemeral streaming path (GPU fragments only,
no CPU pieces); the scene's bucket lookup still references each batch's meshes
until the pass finalizes. The scene keeps per-entity
bounds, so picking and framing still work, and it ends in the released state it
started from. Replays of one scene run one at a time, each in its own pass:
starting a newer replay does not supersede an earlier one by itself. The host
makes the earlier replay's `isCurrent` return `false` when it starts the newer
one; an earlier replay without `isCurrent` runs on and can still complete. A
replay is all or nothing. Its entity bounds reach the scene only when it
completes. One that errors, is cancelled, is superseded (its `isCurrent` turned false), fails to
finalize or is interrupted by a device loss removes the fragments it uploaded
and drops its bounds before returning, so replaying again never draws a batch
twice. Picking and framing see a replay's bounds once it completes.

### Device recovery of a released scene

`recoverDevice()` restores an ordinary scene from its CPU pieces. A released
scene has none, so it is refused with `cpu-geometry-released` unless the host
registers a rebuild that puts the geometry back from its own storage:

```typescript
import { replayReleasedGeometry } from '@ifc-lite/renderer';
import type { DecodedInstancedShard, MeshData } from '@ifc-lite/geometry';

declare function storedFlatBatches(): AsyncIterable<MeshData[]>;            // the host's stored flat meshes
declare function storedInstancedShards(): AsyncIterable<DecodedInstancedShard>; // and its stored instanced shards
declare function modelIndexOf(shard: DecodedInstancedShard): number;          // the model each shard belongs to

renderer.setReleasedSceneRebuild(async ({ device, pipeline, scene, instancedModelIndices, isCurrent, requestRender }) => {
  const flat = await replayReleasedGeometry(
    { getScene: () => scene, getGPUDevice: () => (isCurrent() ? device : null), getPipeline: () => pipeline, requestRender },
    storedFlatBatches(), { isCurrent });
  if (flat.status !== 'complete') return false;
  for await (const shard of storedInstancedShards()) {
    if (!instancedModelIndices.has(modelIndexOf(shard))) continue; // only templates the scene held
    if (!isCurrent()) return false;
    scene.addInstancedShard(device, shard, modelIndexOf(shard));
  }
  return true; // readiness is published only now
});
```

The rebuild runs against the replacement device before the renderer reports
ready. Model placements are kept; flat and instanced GPU state is reset first.
Return `false` (or let `isCurrent()` go false) and the renderer stays lost with
`scene-restore-failed`, so the host's recovery may retry. Pass `null` to refuse
released scenes again.

### Magnetic Snap Configuration

```typescript
const magneticConfig = {
  // Attraction radius multipliers
  EDGE_ATTRACTION_MULTIPLIER: 3.0,     // 3x base snap radius
  CORNER_ATTRACTION_MULTIPLIER: 2.0,   // 2x edge radius

  // Confidence boosts
  CORNER_CONFIDENCE_BOOST: 0.15,

  // Lock escape thresholds
  EDGE_ESCAPE_MULTIPLIER: 2.5,         // Movement to escape edge lock
  CORNER_ESCAPE_MULTIPLIER: 3.5,       // Movement to escape corner lock

  // Lock strength
  LOCK_STRENGTH_GROWTH: 0.05,          // Per frame growth
  MAX_LOCK_STRENGTH: 1.5,

  // Corner detection
  MIN_CORNER_VALENCE: 2,               // Minimum edges at vertex
  CORNER_THRESHOLD: 0.08               // % of edge length
};
```

### Snap Target Structure

```typescript
interface SnapTarget {
  type: 'vertex' | 'edge' | 'face' | 'face_center' | 'point_cloud';
  position: { x: number; y: number; z: number };
  normal?: { x: number; y: number; z: number };
  expressId: number;
  confidence: number;  // 0-1, higher is better
  metadata?: {
    vertices?: Vec3[];     // For edges/faces
    edgeIndex?: number;
    faceIndex?: number;
    // Source-curve snaps only: the source identity plus these fields
    sourceCurve?: import('@ifc-lite/renderer').SourceCurveIdentity & { kind: 'line' | 'arc'; length: number; t: number };
  };
}
```

## GPU Picking

Depth-aware object selection that resolves each click to the nearest visible entity.

### Basic Picking

```typescript
import { extractPropertiesOnDemand } from '@ifc-lite/parser';

// Track selection state
let selectedIds = new Set<number>();

canvas.addEventListener('click', async (e) => {
  const rect = canvas.getBoundingClientRect();
  const x = e.clientX - rect.left;
  const y = e.clientY - rect.top;

  const hit = await renderer.pick(x, y);

  if (hit !== null) {
    const expressId = hit.expressId;
    console.log(`Selected entity #${expressId}`);
    selectedIds = new Set([expressId]);

    // Get entity data using on-demand extraction
    const props = extractPropertiesOnDemand(store, expressId);
    displayProperties(props);
  } else {
    selectedIds.clear();
  }

  // Re-render with selection highlighting
  renderer.render({ selectedIds });
});
```

When restoring a GPU-only scene snapshot, await `renderer.prepareDirectSnapshotPicking(withInstanced)` before committing the adoption. If preparation or `scene.commitDirectSnapshot(adoption)` returns `false`, hydrate the adoption with its source meshes or abandon it and load the geometry normally.

### Which representation item was picked

`PickResult.expressId` names the product that was clicked. `PickResult.geometryItemId`
names the `IfcRepresentationItem` that particular surface was built from, so a host can
drill from one pane of a curtain wall down to its own entity in the IFC source instead of
stopping at the wall. It is the same value under the same name as `MeshData.geometryItemId`
from `@ifc-lite/geometry`, and it is reported on every pick route: the GPU pick pass over
hydrated per-piece meshes (small models), the GPU pick pass over whole colour batches
that models past the pick-mesh budget take, and the CPU raycast fallback. The key is
absent (never `0`) where there is no single item to report:

- the single merged-mesh fallback and a cached `IfcMappedItem` have no item identity;
- a piece that carries several entities (per-vertex `entityIds`) withholds its item id,
  because it belongs to none of them individually;
- a GPU-instanced occurrence hit by the per-piece GPU pass: that shader has no
  per-occurrence item channel (the CPU raycast and the colour-batch route do report it);
- rectangle (marquee) picks return bare express ids, not `PickResult`s.

On the batch route the GPU reads only the entity from the vertex lane, so the renderer
raycasts that one entity's retained CPU pieces along the same texel-centre ray to name
the model and item. If that narrow raycast misses (a silhouette texel the f32 CPU test
rounds the other way), the item is reported only when all of the entity's pieces agree on
it. The hit point is the GPU's own: depth unprojected under the camera-relative frame the
pass rasterised in.

```typescript
canvas.addEventListener('click', async (e) => {
  const rect = canvas.getBoundingClientRect();
  const hit = await renderer.pick(e.clientX - rect.left, e.clientY - rect.top);
  if (!hit) return;

  console.log(`Product #${hit.expressId} ${store.entities.getTypeName(hit.expressId)}`);

  if (hit.geometryItemId === undefined) {
    // No item identity available for this hit. Not the same as "this product
    // has no representation item" - see below.
    return;
  }

  // Drill to the item's own STEP line in the original file. `entityIndex.byId`
  // indexes every entity the file declares, representation items included; the
  // entity table behind `store.entities` only carries products and relations,
  // so it cannot resolve an item id.
  const ref = store.entityIndex.byId.get(hit.geometryItemId);
  if (ref) {
    console.log(`Item #${ref.expressId} is a ${ref.type}`);
    const stepLine = store.source.decodeUtf8(ref.byteOffset, ref.byteOffset + ref.byteLength);
    console.log(stepLine); // #4711=IFCEXTRUDEDAREASOLID(...);
  }
});
```

`EntityRef` carries the byte range along with the type. When you hold the index as its
concrete `CompactEntityIndex`, `getByteRange(id)` returns `{ byteOffset, byteLength }`
on its own, without building an `EntityRef`. Its `maxExpressId` getter reads the
highest indexed ID in constant time and returns `0` for an empty index.

#### When `geometryItemId` is absent

The key is left off the result, never written as `0`. A real id of `0` cannot happen
because STEP express ids start at `#1`, so `hit.geometryItemId === undefined` is the only
"no answer" state and it never collides with a valid id.

Absent means **no item identity is available for this hit**, not that the product has no
representation item. It is absent when:

- the element fell back to the single merged mesh path, where one mesh stands for the
  whole product;
- the geometry came through the cached `IfcMappedItem` path, where a representation map's
  items really are merged into one piece;
- the hit landed on a colour-merged batch, which holds many entities at once, so whatever
  item id the batch carries belongs to none of them individually.

Every case in that list is geometry whose item identity was merged away before the pick
ran. GPU-instanced occurrences are **not** in it: they carry their own item id, because
the instanced wire format was extended to hold one (only the per-piece GPU route above
cannot read it back). See
[Item ids on instanced occurrences](./geometry.md#item-ids-on-instanced-occurrences) for
that path, including how to tell a shard that declares no ids from a piece that has none.

The list is the set of merge cases known today, not a closed set. Treat the check as the
contract: read `geometryItemId` and handle `undefined`, rather than
deciding up front which geometry can answer.

Rectangle select stays product-level. `Renderer.pickRect` resolves to a `Set<number>` of
express ids, which has no room for a per-item answer. Drill down with a single click on
the piece you want.

### Multi-Selection

```typescript
// Track selection state
let selectedIds = new Set<number>();

// Add to selection (Ctrl+click)
function addToSelection(expressId: number) {
  selectedIds.add(expressId);
  renderer.render({ selectedIds });
}

// Clear selection
function clearSelection() {
  selectedIds.clear();
  renderer.render({ selectedIds });
}

// Select multiple entities
selectedIds = new Set([id1, id2, id3]);
renderer.render({ selectedIds });
```

The renderer keeps the highlight of an unchanged selection between frames, and
past 500 highlight copies it merges them in retained hydration order. Draw
cost follows compatible model/origin runs rather than a copy per piece. A large
selection draws a few merged meshes on top of the model (one per run of
selected pieces that share a model and frame origin, more for a selection that
spans models, origins, 2^24 id pages or more than one GPU buffer, and for
entities merged on their own), and those meshes hold a second copy of the selected
geometry in GPU memory, about 28 bytes per vertex and 4 per index. The pool retains
per-piece hydration insertion order when selections grow, shrink, hide or
isolate elements. It never regroups non-adjacent frame runs to save draws:
that changes the last highlighted surface through glazing. Model boundaries
retain their own mesh ownership. A selection alternating
between origins or models can require one draw per piece, the same cost as
highlighting every piece with its own mesh; there is no hard 500-run draw cap.
Textured pieces reuse their existing vertex and index buffers for selection.
They still need one highlight draw per selected piece, plus the outline-mask
draws, but selection creates no copied textured geometry. Their uniform blocks
share pooled buffers. The untextured highlight remains after transparent
geometry, so glass and transparent texture texels keep the same selection
appearance. Visibility changes filter borrowed draws while retaining selected
GPU resources. Removal, replacement and GPU-resource retirement invalidate
borrowed draws before the next frame uses them. Releasing CPU geometry preserves
existing highlights while their GPU sources remain live. Mixed flat and textured
selections retain hydration order; a flat pool never crosses a textured draw.

The Set is compared by content on every frame, with one lookup per id and no
allocation, so a new Set, a Set that grew or shrank and any edit made in place
are seen on the next frame. The exception is a frame rendered with
`isInteracting`: it re-reads up to 32,768 ids and continues on the next one,
so swapping ids in place at the same count in a larger Set is seen within a
few interactive frames. Passing a new Set avoids that.

### Raycasting

Scene raycasts and magnetic snapping include regular, batched, textured and
instanced geometry. A textured surface in front of another object participates
in nearest-surface selection, with the same hidden/isolation filters and retained
local origins. CPU raycasts intersect triangles; texture alpha does not cut holes
in the picking surface. `Renderer.raycastScene()` also uses the active section
plane and crop box; when a front triangle is clipped, the ray continues to the
nearest visible triangle behind it.

Custom `RaycastEngine` scene adapters can optionally implement
`getTexturedMeshes()` returning owners with `expressId` and optional `modelIndex`;
`getMeshDataPieces` supplies their retained geometry. Existing adapters without
that capability keep their regular/batched/instanced behavior. This does not add
texture GPU handles to the `Renderer.getScene()` interface. An adapter that drops
CPU pieces without bumping `getPickGeometryRevision()` can also implement
`onHostEviction(listener)`; the raycast index then releases them at once, as it
does for `Scene`'s host-budget eviction.

```typescript
// Full raycast with intersection details
const result = renderer.raycastScene(x, y);

if (result) {
  const { intersection } = result;

  console.log(`Hit point: ${intersection.point.x}, ${intersection.point.y}, ${intersection.point.z}`);
  console.log(`Normal: ${intersection.normal.x}, ${intersection.normal.y}, ${intersection.normal.z}`);
  console.log(`Distance: ${intersection.distance}`);
  console.log(`Entity: #${intersection.expressId}`);
  console.log(`Triangle: ${intersection.triangleIndex}`);
  console.log(`Federation model: ${intersection.modelIndex}`);
  console.log(`Representation item: ${intersection.geometryItemId}`);
  console.log(`Evaluated-surface triangle: ${intersection.sourceTriangleIndex}`);
}
```

`triangleIndex` is local to the rendered mesh piece. Use
`sourceTriangleIndex` for persisted face masks: it follows
`MeshData.appearanceSource.cornerIndices` through streaming fragments, UV seam
expansion and textured/retained mask partitions. The key is absent when that
mapping or the representation-item identity cannot be proved.

Points returned by `raycastScene` and `probeSurface` are in renderer Y-up
metres. To turn them back into IFC Z-up world coordinates, use
`viewerToIfcAxes` with `renderFrameWorldOffset(coordinateInfo)` from
`@ifc-lite/geometry/world-frame` (never `hasLargeCoordinates` / `originShift`
alone; see [Geometry -> Auto Origin Shift](geometry.md#auto-origin-shift)).

## Visibility Control

Visibility is controlled through `render()` options:

```typescript
// Track visibility state
let hiddenIds = new Set<number>();
let isolatedIds: Set<number> | null = null;

// Hide specific entities
hiddenIds = new Set([entity1.expressId, entity2.expressId]);
renderer.render({ hiddenIds });

// Isolate (show only these)
isolatedIds = new Set([wallId, doorId]);
renderer.render({ isolatedIds });

// Clear isolation (show all)
isolatedIds = null;
renderer.render({ isolatedIds });

// Hide by entity type (combine with parser data)
const spaceIds = store.entityIndex.byType.get('IFCSPACE') ?? [];
hiddenIds = new Set(spaceIds);
renderer.render({ hiddenIds });

// Combined visibility + selection
renderer.render({
  hiddenIds,
  isolatedIds,
  selectedIds
});
```

A colour batch holds many entities. When only some of them are hidden or
isolated away, the batch is still drawn whole from its own GPU buffers, and
each fragment looks its entity up in a GPU table of the hidden and isolated
ids, which the colour, shadow and pick passes share. No subset of the batch is
rebuilt from CPU geometry, so a visibility change uploads one small id table
instead of new vertex buffers. `hiddenIds` and `isolatedIds` keep the
semantics above: hiding wins, an empty isolation set hides everything, and
`null` isolates nothing. X-Ray (`transparencyOverrides`, `ghostExceptIds`) and
lens colour promotion can still split a batch into per-alpha subsets; those
subsets hold only visible entities.

### Basket Isolation (Viewer App)

The viewer app provides a **collection** (the "basket" in code) — an incremental isolation set that lets you build up a working set of entities interactively. See [Web Viewer Controls](web-viewer-controls.md) for the full set of viewer shortcuts. Unlike simple isolation which replaces the set each time, the collection supports add/remove operations. Set, Add, Remove, Save view and Show All are also in the command palette:

| Operation | Keyboard | Ribbon | Context Menu | Description |
|-----------|----------|--------|--------------|-------------|
| **Isolate** | `I` | Isolate | — | Replace the collection with the current selection and isolate it |
| **Set** | — | — | Set Collection | Replace the collection with the current selection |
| **Add** | `=` or `+` | — | Add to Collection | Add the current selection to the collection |
| **Remove** | `-` | — | Remove from Collection | Remove the current selection from the collection |
| **Save view** | `B` | — | Save Collection View | Save the collection as a presentation view |
| **Show All** | `A` | Show all (eye icon) | Show all | Clear every filter; see below |

`D` toggles the presentation dock, which lists the saved collection views.

**Workflow example:**

1. Click a wall, press `I` — the collection now contains just that wall (everything else hidden)
2. Cmd+Click two doors to multi-select them, press `=` or `+` — doors are added to the collection
3. Click a window, press `=` or `+` — window added too
4. Click the wall, press `-` — wall removed from the collection, only doors and window remain

The ribbon's presentation button tooltip shows the number of saved views and collected entities. Multi-select (Cmd/Ctrl+Click) works with all collection operations — select multiple entities first, then press `=` / `+` or `-` to add/remove them all at once.

**Additional visibility shortcuts:**

| Shortcut | Action |
|----------|--------|
| `Del` / `Backspace` | Hide selected entity |
| `Space` | Hide selected entity (unless a button or other pressable control has focus) |
| `A` | Show all (see below for what it clears and what it keeps) |
| `Esc` | One step per press: cancel the gesture in progress, else leave the tool, else clear the selection. Never changes visibility |

**What Show All clears.** Show All, the `A` key and the context menu's Show all use one visibility-reason table (`apps/viewer/src/lib/visibility/visibility-reasons.ts`). Home changes the camera pose and fit while leaving visibility intact. At 1 model and at N models alike, Show All clears:

- manual hides outside the active lens's hide set;
- isolation (and leaves the basket view);
- X-ray ghosting;
- the Class filter;
- the storey filter and Solo mode;
- Exploded mode (levels return to Stacked);
- hidden federated models;
- a structural view mode (it returns to showing both physical and analytical elements);
- the section cut's display;
- the measurements' display.

It also clears the selection, the basket's contents and any clash focus.

It deliberately **keeps** four settings that are preferences rather than filters on this view:

- the active lens, with its colours and its hides;
- the class-type toggles (Spaces, Openings, Site, …), which are remembered between sessions;
- the Model/Types view mode;
- classes an embedding page hid.

If you manually hid an element before the active lens also hid it, the element
stays manually hidden when you turn the lens off. Show All keeps that overlap
with the lens without transferring ownership of your hide to the lens.

## Render Options

```typescript
interface RenderOptions {
  // Clear color
  clearColor?: [number, number, number, number];

  // Performance
  maxPixelRatio?: number;           // This frame only, bounded by the configured cap
  enableFrustumCulling?: boolean;
  spatialIndex?: SpatialIndex;

  // Visibility filtering
  hiddenIds?: Set<number>;           // Hide these meshes
  isolatedIds?: Set<number> | null;  // Only show these (null = show all)

  // Selection
  selectedId?: number | null;        // Single selection
  selectedIds?: Set<number>;         // Multi-selection

  // Section planes
  sectionPlane?: SectionPlane;

  // Streaming mode
  isStreaming?: boolean;             // Skip expensive ops during load
}

renderer.render({
  clearColor: [0.9, 0.9, 0.9, 1.0],
  enableFrustumCulling: true,
  hiddenIds: new Set([123, 456]),
  selectedIds: new Set([789]),
  sectionPlane: {
    axis: 'down',
    position: 50,
    enabled: true
  }
});
```

The interface above is an excerpt. `RenderOptions` in `packages/renderer/src/types.ts` also carries, among others, `environment`, `extraSectionPlanes`, `clipBox`, `selectedItemId`, `hoverOutline`, `transparencyOverrides`, `ghostExceptIds`, `isInteracting`, `visualEnhancement`, `lod` and `sunShadows`; `enableDepthTest` is declared on `RenderOptions` for compatibility but ignored.

## Materials and Colors

IFClite uses colors from the IFC file. Mesh colors are determined during geometry processing based on IFC styles and material definitions.

```typescript
import { GeometryProcessor } from '@ifc-lite/geometry';

// Colors are set when loading geometry; each mesh carries [r, g, b, a] (0-1 range)
const geometry = new GeometryProcessor({ enableInstancing: false });
try {
  await geometry.init();
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'batch') {
      for (const mesh of event.meshes) {
        console.log(`Entity #${mesh.expressId} color:`, mesh.color);
      }
    }
  }
} finally {
  geometry.dispose();
}
```

!!! note "Custom Colors"
    Load-time colours are baked into the geometry. For per-entity colour changes
    afterwards, `renderer.getScene()` exposes `setColorOverrides(overrides, device,
    pipeline)`, `updateMeshColors(updates, device, pipeline)`, `getColorOverrides()`
    and `clearColorOverrides()`; take `device` and `pipeline` from
    `renderer.getGPUDevice()` and `renderer.getPipeline()`.

## Performance Optimization

### Frustum Culling

Frustum culling is enabled by passing a spatial index to render options:

```typescript
import { buildSpatialIndex } from '@ifc-lite/spatial';

// Build the spatial index from the same meshes you loaded into the renderer
const spatialIndex = buildSpatialIndex(meshes);

// Enable frustum culling in render
renderer.render({
  enableFrustumCulling: true,
  spatialIndex
});
```

## Spatial Indexing API

The `@ifc-lite/spatial` package provides spatial indexing utilities for efficient geometry queries and frustum culling.

### buildSpatialIndex

Builds a BVH (Bounding Volume Hierarchy) spatial index from geometry meshes for fast spatial queries.

```typescript
import type { SpatialIndex } from '@ifc-lite/spatial';
import type { MeshData } from '@ifc-lite/geometry';

import type { BVH } from '@ifc-lite/spatial';

/**
 * Builds a spatial index from an array of mesh data
 * @param meshes - Array of MeshData objects from GeometryProcessor
 * @returns BVH spatial index that implements SpatialIndex interface
 */
declare function buildSpatialIndex(meshes: MeshData[]): BVH;

/** Time-sliced variant: yields while computing bounds and building the BVH, using `budgetMs` as a time target (default 4 ms). */
declare function buildSpatialIndexAsync(meshes: MeshData[], budgetMs?: number): Promise<BVH>;

const index: SpatialIndex = buildSpatialIndex([]);
```

**Parameters:**
- `meshes: MeshData[]` - Array of mesh data objects, typically from `GeometryProcessor.process()` result

**Returns:**
- `BVH` - A BVH spatial index (it satisfies `SpatialIndex`) with methods for AABB queries, raycasting, and frustum queries

**Usage Example:**

```typescript
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { buildSpatialIndex } from '@ifc-lite/spatial';
import { Renderer } from '@ifc-lite/renderer';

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

// Build spatial index for frustum culling, from the same meshes the renderer gets
const spatialIndex = buildSpatialIndex(model);

// Load geometry into renderer
const renderer = new Renderer(canvas);
await renderer.init();
if (!renderer.loadGeometry(model).ok) throw new Error('GPU upload failed');

// Render with frustum culling enabled
renderer.render({
  enableFrustumCulling: true,
  spatialIndex
});
```

### SpatialIndex Interface

The spatial index provides efficient spatial queries:

```typescript
interface SpatialIndex {
  /**
   * Query AABB - returns expressIds of meshes that intersect the query bounds
   * @param bounds - Axis-aligned bounding box to query
   * @returns Array of expressIds for meshes intersecting the bounds
   */
  queryAABB(bounds: AABB): number[];

  /**
   * Raycast - returns expressIds of meshes hit by ray
   * @param origin - Ray origin point [x, y, z]
   * @param direction - Ray direction vector [x, y, z] (normalized)
   * @returns Array of expressIds for meshes hit by the ray
   */
  raycast(origin: [number, number, number], direction: [number, number, number]): number[];

  /**
   * Query frustum - returns expressIds of meshes visible in frustum
   * @param frustum - Camera frustum planes
   * @returns Array of expressIds for meshes visible in the frustum
   */
  queryFrustum(frustum: Frustum): number[];
}
```

### Exported Types

```typescript
// AABB (Axis-Aligned Bounding Box)
interface AABB {
  min: [number, number, number];
  max: [number, number, number];
}

// Frustum planes
interface Frustum {
  planes: Plane[];
}

interface Plane {
  normal: [number, number, number];
  distance: number;
}
```

### BVH Acceleration

The renderer uses a Bounding Volume Hierarchy for fast raycasting:

```typescript
// BVH is built automatically for CPU raycasting
// The BVH skips branches whose bounds miss the ray. A ray can still visit every leaf.

// Clear BVH cache when geometry changes significantly
renderer.invalidateBVHCache();

// True when the flat index is warm; instances may still materialize per ray
const raycastReady = renderer.isRaycastCacheWarm();

// Moving or rotating meshes in place keeps every piece's identity, so the BVH
// and snap caches cannot see it: clear them after the edit.
renderer.getScene().translateMeshesForEntities(new Map([[expressId, [1, 0, 0]]]));
renderer.clearCaches();
```

### Color Batching

Meshes are automatically grouped by color for efficient rendering:

```typescript
// Batching happens internally in loadGeometry() and addMeshes()
// Multiple meshes with the same color = single draw call

// For streaming, use isStreaming flag to throttle batch rebuilding
if (!renderer.addMeshes(meshes, true).ok) throw new Error('GPU upload failed');  // isStreaming = true
```

### GPU Instancing

Repeated opaque geometry is production-ready on a dedicated GPU-instancing
path: unique mesh templates are stored once and drawn with per-occurrence
transform/color buffers, which keeps draw calls and GPU memory low on models
with heavy repetition (steel connections, bolts, standard components).

The geometry processor emits packed instanced shards on its streaming batch
events (see the [Geometry Guide](geometry.md)); decode and upload them to the
scene:

```typescript
import { decodeInstancedShard } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

const device = renderer.getGPUDevice();

for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
  if (event.type === 'batch') {
    // Without type geometry: shapes of IFC type objects that have no place in the building
    const placed = event.meshes.filter(
      (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
    );
    if (!renderer.addMeshes(placed, true).ok) throw new Error('GPU upload failed');
    for (const bytes of event.instancedShards ?? []) {
      const shard = decodeInstancedShard(new Uint8Array(bytes));
      if (shard && device) renderer.getScene().addInstancedShard(device, shard);
    }
  }
}
```

With this filter, a file that holds only types (a type library) draws nothing. The
[streaming example](geometry.md#streaming-example) explains what to do for such a file.

Selection, hide/isolate, section planes, and picking all work on instanced
occurrences; the renderer mirrors `selectedIds`, `hiddenIds`, and
`isolatedIds` onto the instanced pass automatically. Instancing is
primary-model only: disable it (`enableInstancing: false` on the
`GeometryProcessor`) for federated multi-model loads.

Consumers that cache the IDs from `SceneContents.getInstancedEntityIds()` can
read `getInstancedEntityRevision?.()` when `onGeometryChange` fires. Model
translation and rotation leave the membership revision stable. Uploads,
removals, and occurrence suppression can change it. Pass `true` to
`getInstancedEntityIds` to enumerate only while the instanced pass is drawn.
Switching to Types view hides those occurrences from ray picks and screen snaps.

## Annotation Overlays

IFC annotation content — dimension lines, leaders, room labels, grid axes and their
bubbles — is uploaded separately from meshed geometry, as world-space lines, texts
and filled regions.

```typescript
import type { SymbolicTextInput, SymbolicFillInput } from '@ifc-lite/renderer';

const labels: SymbolicTextInput[] = [
  {
    worldPos: [12, 3, 4],
    dirX: 1,
    dirZ: 0,
    height: 0.25,
    content: 'A',
    alignment: 'center',
  },
];

renderer.uploadAnnotationTexts3D(labels);
```

Each upload REPLACES the whole array, so pass everything that should be visible;
an empty array clears the channel.

### Keeping content out of the camera framing

By default every uploaded text and fill grows the model's bounding box, so a
camera fit or a "zoom to extents" will frame it. That is right for annotations,
which are often the only content a drawing-like file has. It is wrong for
reference content that deliberately reaches past the building — a grid bubble
sits beyond the end of its axis, so framing on it pushes the model off screen.

Set `definesExtent: false` to draw an item without letting the scene bounds grow
to it:

```typescript
import type { SymbolicFillInput } from '@ifc-lite/renderer';

const gridBubble: SymbolicFillInput = {
  points: new Float32Array([0, 0, 1, 0, 1, 1]),
  holesOffsets: new Uint32Array(0),
  worldY: 3,
  color: [0.2, 0.2, 0.2, 1],
  // Drawn, but the camera will not frame on it.
  definesExtent: false,
};

renderer.uploadAnnotationFills3D([gridBubble]);
```

The field is optional and defaults to `true`, so existing callers keep the
behaviour they had. It is set per item rather than per call because an upload
replaces the whole array — one call cannot carry both a framing annotation and a
non-framing grid bubble otherwise.

The equivalent for 3D line overlays is keyed by channel rather than per item:
`setLineOverlay('annotation', …)` grows the bounds and `setLineOverlay('grid', …)`
does not. The `centreline` channel is also non-framing: it is intended for a
selected element's analytic directrix, and clearing it with
`setLineOverlay('centreline', null)` leaves the other line channels alone.
The centreline drawing remains visible as x-ray context through section and
crop cuts. Magnetic snapping to its exact source curve still follows the active
pick clipping, so a clipped-out part of that drawing is not a snap target.
Of the eight channels, `annotation`, `alignment` and `terrain` grow the bounds.
The other channels are `grid`, `dxf`, `roads`, `trees` and `centreline`.
Use `setLineOverlay('trees', …)` for mapped tree symbols in the overlay line colour.
Clearing this channel leaves the road outlines intact.

Overlays are drawn through the section plane, the extra cutting planes and the
clip box unless you opt in to clipping. Set `sectionClipped: true` on a
`SymbolicFillInput` to discard what the cut removes, on a `SymbolicTextInput` to
hide the label while its anchor is cut away, or pass `{ sectionClipped: true }`
as the third argument of `setLineOverlay`. The flag belongs to that upload: a
later upload without it draws unclipped again.

## Complete Example

```typescript
import { isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { Renderer, type EdgeLockInput } from '@ifc-lite/renderer';
import { IfcServerClient, type MeshData as ServerMeshData } from '@ifc-lite/server-client';

// Server meshes use snake_case fields; map them to the renderer's MeshData.
// Keep `origin`: positions are relative to it (position in the mesh frame = origin + position).
const toRendererMesh = (m: ServerMeshData) => ({
  expressId: m.express_id,
  ifcType: m.ifc_type,
  positions: m.positions,
  normals: m.normals,
  indices: m.indices,
  color: m.color,
  origin: m.origin,
  geometryClass: m.geometry_class,
  geometryItemId: m.geometry_item_id,
  materialId: m.material_id,
  material: { metallic: m.metallic, roughness: m.roughness },
});

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
// Leaves these out, and type geometry: shapes of IFC type objects that have no place in the building.
const isBuilt = (m: ServerMeshData) =>
  isPlacedGeometryClass(m.geometry_class ?? 0) && !notBuilt.includes(m.ifc_type);

// `file` comes from an <input type="file"> or a drop.
export async function createViewer(file: File) {
  const canvas = document.getElementById('viewer') as HTMLCanvasElement;
  const renderer = new Renderer(canvas);
  await renderer.init();

  // Load from server. The native binary listens on 8080 unless PORT is set.
  // Port 3001 is the Docker host mapping (`-p 3001:8080`) or an explicit PORT=3001.
  const client = new IfcServerClient({ baseUrl: 'http://localhost:8080' });
  const result = await client.parseParquet(file);

  if (!renderer.loadGeometry(result.meshes.filter(isBuilt).map(toRendererMesh)).ok) {
    throw new Error('GPU upload failed');
  }
  renderer.fitToView();

  // Visibility and selection state
  let selectedIds = new Set<number>();
  let hiddenIds = new Set<number>();
  let sectionPlane: { axis: 'down' | 'front' | 'side'; position: number; enabled: boolean } | undefined;

  // Edge lock state for magnetic snapping
  let edgeLock: EdgeLockInput = { edge: null, meshExpressId: null, lockStrength: 0 };

  // Click handler with picking
  canvas.addEventListener('click', async (e) => {
    const rect = canvas.getBoundingClientRect();
    const hit = await renderer.pick(e.clientX - rect.left, e.clientY - rect.top);

    if (hit !== null) {
      selectedIds = new Set([hit.expressId]);
    } else {
      selectedIds.clear();
    }

    // Re-render with updated selection
    renderer.render({ selectedIds, hiddenIds, sectionPlane });
  });

  // Mousemove handler with magnetic snapping
  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const result = renderer.raycastSceneMagnetic(x, y, edgeLock, {
      snapOptions: { snapToVertices: true, snapToEdges: true }
    });

    if (result.edgeLock.shouldLock) {
      // Rebuild the EdgeLockInput; the result has no lockStrength, so keep
      // it as a locally maintained number.
      edgeLock = {
        edge: result.edgeLock.edge,
        meshExpressId: result.edgeLock.meshExpressId,
        lockStrength: edgeLock.lockStrength + 0.05
      };
    } else if (result.edgeLock.shouldRelease) {
      edgeLock = { edge: null, meshExpressId: null, lockStrength: 0 };
    }

    if (result.snapTarget) {
      const { type, position } = result.snapTarget;
      console.log(`Snap to ${type}:`, position); // draw your marker here
    }
  });

  // Render loop
  function animate() {
    renderer.render({
      sectionPlane,
      selectedIds,
      hiddenIds
    });
    requestAnimationFrame(animate);
  }
  animate();

  return { 
    renderer, 
    setSectionPlane: (p: typeof sectionPlane) => { sectionPlane = p; },
    hide: (ids: number[]) => { ids.forEach(id => hiddenIds.add(id)); },
    show: (ids: number[]) => { ids.forEach(id => hiddenIds.delete(id)); }
  };
}
```

## Lifecycle and other renderer methods

The example above renders every animation frame. These `Renderer` methods cover
the rest of a host's lifecycle:

| Method | Purpose |
|--------|---------|
| `whenReady()`, `isReady()` | Wait for, or test, the end of `init()` |
| `resize(width, height)` | Resize the canvas and the camera's viewport |
| `requestRender()`, `peekRenderRequest()`, `consumeRenderRequest()` | A dirty flag for an on-demand loop: set it when something changes, and render only when `consumeRenderRequest()` returns `true` |
| `onDeviceLost(listener)`, `isDeviceLost()` | Observe a lost GPU device (the listener receives `{ message, reason }`; the call returns an unsubscribe function) |
| `onPersistentRenderDegradation(listener)` | Observe rendering that stays degraded |
| `captureScreenshot()`, `captureColorFrame()` | Capture the canvas as a data URL, or the rendered colour frame |
| `probeSurface(x, y)` | The world point of the surface under a canvas pixel, or `null` |
| `setOverlayTheme(theme)` | Overlay colours: the selection fill, the section-plane accent, overlay lines and the clash tints. The optional `selectionOutline` and `hoverOutline` (sRGB RGBA; the alpha is ignored) colour the selection and hover outlines; leave them out to keep the default selection blue. The optional `roads` (`line` and the optional `casing`, sRGB RGBA) colours the `roads` line channel, 2 CSS pixels wide, and, if `casing` is given, its 1-pixel edge; leave `roads` out for the overlay line colour |
| `setPointCloudOptions(options)`, `setEdlOptions(options)` | Point-cloud display and Eye-Dome Lighting |
| `getFrameStats()`, `getDiagnostics()` | Statistics of the last frame and renderer diagnostics |
| `setGpuInstancing(enabled, minOccurrences?)` | Turn GPU instancing on or off. With no threshold it engages immediately. Pass a minimum occurrence count to delay engagement. Returns `false` if instanced geometry is already loaded |
| `destroy()` | Release GPU resources |

## Retrying entity moves

Use `Scene.demoteCompact({ ids })` to move only the selected entities off compact
pages before editing them. Omitting the selection demotes all pages.

A synchronous `Scene.withEntityMoves(save => …)` call groups translations and
rotations with edits to meshes outside the scene. Call `save(mesh, rotates)`
before changing each external mesh and return the number of moved entities.
If a step throws, the scene restores the saved CPU arrays and defers GPU-only
translations until a successful retry. Retry the same group to refresh any
texture or instance uploads that had already reached the GPU.

## Model workspace translations

`Renderer.setModelTranslation(modelIndex, [x, y, z])` sets an absolute manual
translation in **renderer Y-up metres**. It applies to flat, textured, instanced
and embedded pointcloud geometry assigned that model index, including later
uploads. Pass `[0, 0, 0]` to reset. Keep each loaded model's index stable until
it is removed; do not compact indices while its geometry remains on the GPU.
The public renderer API has no getter for the offset: keep the value you passed.
A model without a placement has a zero offset.
The scene retains occurrence records and bounds after releasing CPU vertices,
so whole-model movement remains available in GPU-resident mode.

`Renderer.setModelRotation(modelIndex, angle, [px, py, pz])` turns a model's
GPU-instanced occurrences about the vertical (+Y) axis through the render-frame
pivot `(px, pz)` (`py` is unused — the axis is always vertical); `angle === 0`
clears it. It returns `false` when nothing changed. It is the instanced-geometry counterpart to `setModelTranslation`
and composes with it (rotate about the pivot, then translate). It does not
touch flat, authored, batched or point-cloud geometry — an instanced-only
model's flat pieces, if any, must be rotated separately (e.g. by the caller's
own bake).

`Renderer.setModelInstanceFrame(modelIndex, { map })` draws a model's
GPU-instanced occurrences in another frame, for a caller that rewrites the flat
vertices itself, as the viewer does when it aligns a federated model. `map`
takes a point of the model's own render frame to the new one, or returns `null`
where it has no image; the frame applies before heading and translation, also to
occurrences that arrive later, and `null` in place of the frame clears it. Frames
compare by identity. Each occurrence keeps one affine transform, so for a map
that is not affine ask `getScene().measureModelInstances(modelIndex, map,
toleranceMetres)` first: it returns the mapped box, the estimated largest error and the
entities with a part beyond the tolerance, and changes nothing. The estimate is
exact or higher for a map that is at most quadratic over a part, and reads any
further terms at the corners of the part's box only.

For a separately streamed scan, call
`Renderer.setPointCloudTranslation(handle, [x, y, z])`. Its manual translation
composes after the matrix passed to `setPointCloudTransform`, which accepts
`Float64Array` as well as `Float32Array`. Pass coarse alignment matrices in
float64 so cancellation with a manual correction happens before GPU rounding.
`getPointCloudTransform(handle)` returns the final draw matrix (`Float32Array`) for CPU spatial
consumers. `getPointCloudPlacement(handle)` returns an exact `Float64Array` copy because the
float32 matrix rounds map-grid origins. `setPointCloudVisibility(handle, visible)` shows or hides
one streamed scan without releasing its GPU buffers.

`getModelPlacementBounds(modelIndex, handle?)` returns placed bounds for framing a model and its
streamed scan. An optional third argument reads both at a requested Y-up workspace translation
while the renderer is synchronizing placement. `PointCloudRenderer.getAssetTranslation(handle)`
returns the scan’s applied workspace translation in Y-up metres.

These APIs move workspace geometry; they do not rewrite source IFC placements
or point records. The web viewer supplies transactions, undo, persistence and
engineering Z-up inputs on top of them. See [Repositioning models and
pointclouds](federation.md#repositioning-models-and-pointclouds).


## Registered raster references

`renderer.getReferenceImages()` manages image and PDF-page rasters in a separate string-ID namespace. `set({ id, bitmap, corners, visible, locked, opacity }, signal?)` uploads a raster and resolves after GPU validation. Corners are renderer Y-up coordinates, ordered top-left, top-right, bottom-right, bottom-left. The viewer derives them from immutable engineering Z-up metre registration using its existing federation offset; an RTC-only rebase preserves the registration, while an incompatible map frame reports a mismatch.

Keep the bitmap's inventory lease until `set` settles. The renderer owns uploaded texture and buffer resources, and never closes the caller's bitmap. Replacement retains the previous valid image until upload succeeds. `remove(id)` and `clear()` invalidate pending publication and release resources; device loss and renderer destruction do the same. Draft controllers should remove only their own IDs, rather than clearing registered references.

`await references.pick(x, y, options)` uses canvas-relative CSS pixels and the same visibility options as IFC picking. It returns `{ referenceId, point, distance }` separately from IFC selection. Hidden, locked and zero-opacity references do not select. The existing scene picker supplies occlusion depth; its CPU fallback uses the picked owner's precise raycast and conservatively refuses a reference when depth cannot be recovered. Picking uses the rectangular page footprint, including transparent pixels. References depth-test against IFC geometry without writing IFC object IDs or changing BIM bounds. Overlapping translucent planes use back-to-front ordering; intersecting translucent planes retain ordinary alpha-sorting limitations.

This is a visual registration API. It does not create `IfcAnnotation`, persist image bytes, or promise arbitrary CRS reprojection. Application metadata/history and IFC authoring own those operations independently.

### Creating an authored owner atomically

`renderer.prepareAuthoredOwner(parts)` uploads all canonical `MeshData` parts for one
new IFC owner, including separate colours and optional retained textures, while keeping it outside the visible scene and picking index. The owner
must not already exist, and every part must have the same object and model identity.
`prepareTexturedOwner(mesh)` remains the single textured-part convenience entry point.
Keep the borrowed mesh buffers immutable until disposal. Clear/rebuild or placement
changes invalidate an outstanding preparation. Call the returned `commit()` after the matching IFC
transaction is ready, then publish the model/history state in the same synchronous
turn. Always call `dispose()` in `finally`; it releases an uncommitted upload and
leaves a committed scene owner intact. Keep the source image retained through the
owner's model and undo history lifetimes. This API inserts native-produced geometry;
it does not construct IFC entities or synthesize geometry from a reference image.

### Glazing and sun shadows

The World view and WebGPU renderer use `DEFAULT_MIN_CAST_ALPHA` from
`@ifc-lite/renderer` as the authored material opacity floor for sun-shadow
casting. Geometry below this floor receives shadows without blocking direct
sunlight. Opaque window frames and walls still cast; X-Ray ghost styling does
not change a material’s shadow-casting classification.

### Gaussian preparation and readiness

`Renderer.getGaussianReadiness()` reports `initializing`, `blocked`, `lost`, or
`disposed`, with the renderer's lifetime generation. A ready IFC renderer still
reports Gaussian `blocked`, listing its release blockers in `reasons` and what the
internal adapter implements in `capabilities`. There is no `ready` state: exact
mixed transparency, scalable global ordering and the qualified native-viewer
contract are outstanding. No flag, decode or successful upload changes that. The
capability `nearest-glass-split` means splats compose exactly with one transparent
layer; `exact-mixed-transparency` stays in `reasons` because splats between two
transparent layers, and splats in X-ray, remain approximate. The reasons describe
what the adapter does not prove; since the 2026-11-03 release decision they are
disclosed limitations, not launch gates.
`upstream` is `missing` once the backend has loaded and found that the installed
upstream renderer cannot order reverse-Z depth or sort by camera distance, normally on the first valid
`add()`. Before that check it is `unknown`.

`normalizeGaussianAttributes({ count, shDegree, columns })` converts upstream
PLY-space float32 columns to source-local render arrays. It exponentiates
`scale_0..2`, applies the sigmoid to `opacity`, normalizes WXYZ `rot_0..3`, and
converts `f_dc_0..2` to unclamped float RGBA radiance. The alpha channel is one;
opacity remains separate. Non-DC `f_rest_*` columns are repacked from PLY
channel-major order to row-major, basis-major RGB triplets. Missing, non-finite,
degenerate, or non-representable covariance data throws. No coordinate flip,
reconstruction scale, placement, or RTC translation is inferred.

Normalization allocates independent CPU arrays and borrows the raw inputs without
mutation or detachment. Successful normalization is not render readiness.

### Internal Gaussian adapter (unqualified)

`Renderer.gaussianSplats` is an internal adapter for qualification work, not a
public feature. Every call to `add()` must pass
`{ qualification: 'internal-unqualified' }`; it never changes readiness.

<!-- docs-check: skip -->
```ts
const handle = await renderer.gaussianSplats.add(
  { attributes, placement: { matrix }, modelIndex },
  { qualification: 'internal-unqualified', signal },
);
// After a successful add() the renderer owns `attributes` and reads them again on
// setPlacement(): keep them unchanged during add() and do not touch them afterwards.
renderer.gaussianSplats.setVisible(handle, false);
await renderer.gaussianSplats.setPlacement(handle, { matrix: next });
renderer.gaussianSplats.remove(handle);
```

- **Rendering.** Upstream luma.gl `SplatRenderer` draws on the renderer's own
  `GPUDevice` inside its frame: one extra pass after the main pass loads the
  colour target, tests the shared reverse-Z depth read-only and performs the MSAA
  resolve. There is no second canvas or device. The adapter never destroys the
  device, command encoder or attachments it borrows.
- **Composition with transparent IFC (nearest-glass split).** When a frame draws
  splats and transparent IFC (glass, X-Ray ghosts, translucent overrides), the main
  pass holds back every draw from its first transparent one to its end (transparent
  IFC, the selection highlight, then points, reference images and overlays), recorded
  as issued. After the main pass:
  1. the held transparent draws replay depth-only (same vertex stage and depth
     nudge, same fragment discards, no colour) into P1, the nearest transparent
     depth per sample (far where there is none);
  2. splats whose depth is at or behind P1 draw, testing opaque depth as before;
  3. the held draws replay exactly as recorded, in their established order;
  4. splats in front of P1 draw and the MSAA resolve runs.

  Each splat sample is drawn exactly once: both splat passes compare the same
  depth with the same P1 value, with complementary tests. The result is exact
  where a sample has at most one transparent layer in front of opaque geometry, and
  for splats behind or in front of every layer. Splats lying between two
  transparent layers are drawn before all of them (approximate). Frames without
  transparent IFC keep the single splat pass, unchanged, and frames without visible
  splats record nothing extra. Perspective and orthographic views, 1x and 4x MSAA,
  batched, instanced, individual, quantized and X-Ray ghost draws, and section
  clipping all take part.

  `getStats().compositionReport` describes the last splat frame: `composition` is
  `nearest-glass-split`, `no-transparent`, or `over-transparent-approximate` with a
  `fallback` (`single-pass-mode`, `pipelines-compiling` while the depth-only
  variants compile, `unsupported-draw`, `upstream-interval-missing`, `split-failed`
  after a split failure). A failing frame reports `composition: 'split-failed'` and
  may be incomplete: already recorded draws cannot be retracted, so no further splat
  pass is attempted. A redraw requests a clean single pass; this stays sticky until
  device recovery or a renderer rebuild (`GaussianGlassComposer.release()`), or a new
  device. Changing composition mode does not reset the failure.
  `transparentLayers` is `multiple` when an occlusion query found a sample with two
  or more transparent surfaces in front of opaque geometry: a closed glass solid
  counts as two, and X-Ray ghosts report `multiple` almost always. It describes only
  the frame that issued the query: `unknown` until that frame's own result reads back
  (the report then updates without another frame), and a later frame starts `unknown`
  again. Only zero versus non-zero is portable, so no sample count is reported.
  `setCompositionMode('single-pass')` keeps the single pass over transparent IFC.

  Rules in split frames: the selection highlight still draws over transparent IFC,
  so it also covers splats behind the nearest transparent layer on the highlighted
  surface (`highlightOverSplats`). Points, reference images and overlays keep their
  place after transparent IFC, so the IFC look never depends on splats; they draw after
  the splats behind the nearest layer, covering those where they lie behind them, and
  before the splats in front of it (`laterOverBehindSplats`). Only transparent IFC
  meshes define P1: translucent overlays and reference images draw over behind-glass
  splats, while front-glass splats draw over them.
  The split costs a depth32float target at the drawing-buffer size and sample count
  (about 33 MB at 1920x1080 with 4x MSAA), two depth-only replays of the transparent
  draws, one more transparent-pass load/store and two splat draws over one sort.
- **Ordering.** All assets are packed into one upstream source, so upstream sorts
  and draws them globally without a draw-run limit. Equal depths draw the earlier
  added asset first, then source row order. The CPU sort runs per camera change.
- **Placement.** `matrix` is a column-major 4×4 (translation at indices 12–14,
  like the renderer's other matrices) mapping source-local coordinates to renderer
  world space (Y-up metres) before the model's translation. Only similarity transforms are
  accepted; reflections, shear and non-uniform scale are rejected. Covariances and
  spherical-harmonic bands 1–3 are rotated with the placement. `placement.matrix`
  is required; pass an explicit identity matrix for raw source coordinates. Nothing
  is inferred: no axis flip, units, metric scale or alignment.
- **Bounds.** `getBounds()` returns Gaussian centres in world space, for framing
  only. It ignores Gaussian extent; never use it for geometry or measurement, and
  frame an explicit Fit All with it. Gaussian centres never enter
  `Renderer.getModelBounds()`, so hidden or removed captures cannot widen fits that
  read it; the current visible centres only widen the camera's orthographic depth
  range and, while a section or clip plane is active, its slider range. Section
  rendering never writes that transient union back into model or camera scene
  bounds, and preserves annotation extents.
- **Lifecycle.** Handles are validated by identity and ids are never reused.
  `getState()` reports `resident` only after upload on the current device;
  during a device loss and recovery assets are `pending`, and a failed re-upload
  reports `failed` with `reload-required`.
- **Limitations (internal demo semantics).** Splats between two transparent layers
  are approximate (see above). Section planes, extra planes
  and the clip box keep or remove whole Gaussians by centre; footprints are not
  cut and no caps are drawn. Splats write no depth or object ids: they are not
  pickable, picks pass through them, and post-effects that read depth or ids
  (edges, ambient occlusion, outlines) see only IFC and point geometry and are
  drawn over splats.

Upstream `@luma.gl/engine@10.0.6` (`@luma.gl/engine/splats`) includes luma.gl #3619
(`depthConvention`) and the opt-in depth-interval hook (`depthIntervalSamples` /
`depthInterval`): a renderer built with `depthIntervalSamples` writes only the samples
whose depth compares to a bound depth texture as requested (`greater`, or its
complement `less-equal`). The split reaches it only through
`GaussianBackendScene.encode(…, interval)`, so another backend (for example a
GPU-sorting one) can implement the same hook.
The workspace patch `patches/@luma.gl__engine@10.0.6.patch` adds
`sortMetric: 'camera-distance'`, which sorts splats back to front by distance from
`cameraPosition`, KHR_gaussian_splatting's `cameraDistance` method, along with
GPU-only column adoption and packed `float16x2` spherical harmonics.
The adapter uses `camera-distance` for perspective views and reports
`upstream: 'missing'` without it. Orthographic views keep projected depth: they have
no eye point, and their near plane can sit behind `cameraPosition`.

## Experimental Render mode

Open **View → Render** for a Live preview. Choose **Trace** for progressive
path tracing, then **Live** to return to the same view. Closing the panel
or pressing the ribbon button again ends the preview. The camera, lighting
controls and IFC material names are shared. Trace additionally supports
authored optics, depth of field and photographic grading. The download
icon saves the displayed mode. Fixed-size exports use the path tracer.

In Trace mode, the raster renderer still owns navigation, picking, and the viewport. Render collects the visible IFC mesh data in interruptible main-thread slices, rebases it around a model-local origin, and transfers the resulting buffers to a dedicated worker. The worker owns its OffscreenCanvas, WebGPU device, acceleration structures, and denoising.

The viewer streams every camera change to the worker without pausing it. While the camera moves, MuTracer's RenderLoop presents its preview render: an adaptive, reduced resolution with few bounces, denoised every sample, with camera edits coalesced so each preview completes. When the camera stops, the full-resolution final render takes over with batched sampling and progressive denoising. The overlay stays up through navigation and through light, sun, HDRI, and quality edits, which keep the previous image until the new one arrives. A geometry or viewport-size change hides it until an image of the new scene is ready. The shadow-catching ground is composed outside the denoiser, so the moving preview can show sparse specks on it; the final image is clean.

Visibility filters apply to triangle ownership inside merged batches. Sections, terrain clipping, and World context suspend Render because the worker cannot reproduce those views. The traced scene covers IFC mesh geometry and its basic material inputs. Raster inspection overlays, selection paint, and non-mesh content are outside that scene.

Render uses authored IFC `TransmissionColour` to tint glazing and `ReflectionColour` to set the specular response. Materials with the same visible colour can reflect or transmit light differently when their IFC styles differ.

Exposure and grading can update the completed frame without retracing. Lens, lighting, and quality changes restart accumulation and reuse the geometry. Settings persist per set of identified model sources or processed model hashes. Render uses transient settings for unidentified sources and clears them when the model set changes. HDRI files stay in browser storage.

### Render stills

**File → Export → Export rendered image (PNG)**, the command palette and the Render panel open one dialog. It renders the current view at the viewport size, 1080p, 4K or a custom size, and starts Render mode first if it is off. The still is a separate fixed-size MuTracer render with its own camera at the export aspect, so the viewport keeps its own image and samples, unless the still commits changes the viewport's image lacks, which restarts accumulation as above. It uses the current quality preset's sample count, lighting and grading, and the OIDN denoiser. With a Transparent background, the export’s alpha checkbox preserves transparency where no surface was hit. Turn it off to composite the PNG over the viewer colour while the viewport continues to show its checkerboard. The sky background is always opaque.

The dialog refuses sizes the Render worker's GPU device cannot hold: a side above `maxTextureDimension2D`, or more pixels than one storage buffer allows for MuTracer's 48-byte-per-pixel shadow-catcher accumulation, with both dimensions padded to multiples of 16. WebGPU's default limits admit 1080p. 4K needs a storage binding of about 400 MB, so it depends on the limits the adapter reports. While a still renders, the worker queues viewer commands so the scene it converges on cannot change. Stopping the export cancels convergence in the worker, and the viewport's trace resumes.

### Render videos

**File → Export → Export rendered video (MP4)**, the command palette and the Presentation panel's video button open the same dialog with a frame rate (24, 30 or 60 fps) in place of the transparency option. It samples the saved presentation views offline, one camera per frame, with the player's rules: each view lasts its transition plus 180 ms, the camera eases and snaps projection as the real camera does, the first saved camera is on screen from the first frame, and the last frame shows the final view landed. Only the cameras come from the views; the model is traced as it is shown when the export starts.

Each frame is traced and denoised like a still, in one fixed-size MuTracer render reused for every frame, from the same start of the sample sequence, so the noise the denoiser leaves stays in place instead of crawling. Frames are encoded in the Render worker as they finish with WebCodecs through Mediabunny, which loads with the first video; only the MP4 being written grows with the video's length. The dialog picks H.264 when the browser can encode it at the chosen size, then HEVC, VP9 or AV1. A browser without WebCodecs, or without an encoder for the size, gets a message before anything is traced. Odd sizes lose one pixel, since video encoders take even sides. A video is always opaque. Stop cancels the frame being traced and discards the file.

## Next Steps

- [Cutting Planes](section-planes.md) - Viewer section plane controls
- [Web Viewer Controls](web-viewer-controls.md) - Pointer, keyboard, and visibility shortcuts
- [Geometry Guide](geometry.md) - Geometry processing
- [Query Guide](querying.md) - Query entity data
- [Server Guide](server.md) - Server-based rendering
- [2D Drawing Guide](drawing-2d.md) - Generate 2D plans and elevations
- [API Reference](../api/typescript.md) - Complete API docs
