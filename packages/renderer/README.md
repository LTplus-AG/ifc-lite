# @ifc-lite/renderer

Install this package to build your own WebGPU 3D viewer canvas. For a small read-only embed, use [`@ifc-lite/embed-sdk`](https://www.npmjs.com/package/@ifc-lite/embed-sdk). WebGPU-based 3D renderer for IFClite. Mesh data from the WASM geometry pipeline is uploaded to GPU buffers with `queue.writeBuffer` (a copy, not a zero-copy mapping), hardware frustum culling, GPU-accelerated picking, section planes, multi-model federation.

## Installation

```bash
npm install @ifc-lite/renderer @ifc-lite/geometry
```

## Which viewer package?

| Package | Job |
|---|---|
| [`@ifc-lite/embed-sdk`](https://www.npmjs.com/package/@ifc-lite/embed-sdk) | Drop a small read-only 3D view into a web page via iframe |
| [`@ifc-lite/host-protocol`](https://www.npmjs.com/package/@ifc-lite/host-protocol) | Integrate the full viewer with a host window or panel |
| [`@ifc-lite/renderer`](https://www.npmjs.com/package/@ifc-lite/renderer) | Build your own WebGPU 3D viewer canvas |
| [`@ifc-lite/viewer-core`](https://www.npmjs.com/package/@ifc-lite/viewer-core) | Open a local interactive viewer from the command line (`ifc-lite view`) or a Node script |

## Render an IFC model

Add a `<canvas>` to the page and serve `model.ifc` alongside it.

```typescript
import { Renderer } from '@ifc-lite/renderer';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

const canvas = document.querySelector('canvas');
if (!canvas) throw new Error('Missing canvas');
const response = await fetch('model.ifc');
if (!response.ok) throw new Error(response.statusText);
const buffer = await response.arrayBuffer();

const renderer = new Renderer(canvas);
const geometry = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes

try {
  await renderer.init();
  await geometry.init();

  const meshes: MeshData[] = [];
  for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'unitRefused') throw new Error('Unsupported length unit');
    if (event.type === 'batch') {
      for (const mesh of event.meshes) meshes.push(mesh);
    }
    if (event.type === 'complete' && event.skippedHungElements) {
      throw new Error('Geometry incomplete');
    }
  }
  // Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
  const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
  const model = meshes.filter(
    (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
  );
  if (!model.length) throw new Error('No placed parts');
  const upload = renderer.loadGeometry(model);
  if (upload.ok === false) throw new Error(upload.reason);
  renderer.fitToView();
  if (!renderer.renderWithResult()) throw new Error('The picture was not drawn');
} catch (error) {
  renderer.destroy();
  throw error;
} finally {
  geometry.dispose();
}
// Call renderer.destroy() when unmounting the canvas, and create a new Renderer for a new file.
```

Three details in this example decide what you see:

- **Repeated parts:** for larger files a worker pool packs opaque parts that repeat often into `event.instancedShards`, and they are then missing from `event.meshes`. `enableInstancing: false` delivers every part in `event.meshes`. Models with many repeats can then need more memory and draw calls.
- **Type geometry:** IFC type objects such as door or window types can carry a shape of their own that has no place in the building. The filter keeps occurrences and layer slices. An absent class counts as an occurrence.
- **Rooms and openings:** rooms, zones, openings and virtual elements can arrive as meshes too. They are not built parts and can cover walls, doors and windows, so the example leaves them out by `ifcType`.

`loadGeometry()` accepts a `GeometryResult` from `@ifc-lite/geometry` or a raw `MeshData[]`. Call `loadGeometry()` once per file, and create a new `Renderer` when loading a new file. The renderer keeps geometry in GPU buffers. `render()` draws one frame. In an animation loop, call `requestRender()` on changes and draw when `consumeRenderRequest()` returns true: several requests then become one frame.

### Other ways

- **Type library:** For a type library, `selectModelMeshes` keeps unused types only when there are no placed parts. It always drops instanced type duplicates.
- **Streaming first paint:** For a first frame during loading, pass each filtered mesh array to `renderer.addMeshes(meshes, true)` and check the upload result.

Camera zoom refuses a step that would move the eye or target outside the renderer's supported source-coordinate envelope (±1,000,000,000 metres per axis). The previous pose, cursor anchor and orbit pivot remain intact, so reversing the gesture works. If another control has already moved outside the envelope, zoom may recover incrementally: each accepted step must strictly reduce the largest absolute eye/target coordinate until the pose is supported again. This applies to ordinary, cursor-anchored, fast, surface and inertial zoom. Orthographic zoom keeps its existing scale behavior while its cursor translation observes the same coordinate boundary.

### Mesh-only pages

`import { Renderer } from '@ifc-lite/renderer/core'` is the same renderer
without point-cloud rendering and scan deviation, so those pipelines and
shaders stay out of the bundle. Its point-cloud and deviation methods throw.
See [Rendering](https://ifclite.dev/docs/guide/rendering/#mesh-only-pages-ifc-literenderercore).

`isRenderablePointCloud(asset)` says whether an inline cloud renders: it has points
and its optional origin is three finite coordinates within float32 range.
`setPointClouds` skips any other cloud; use this predicate when counting the clouds
that render.

## Inspect GPU pass timing

Timestamp queries are opt-in. Enable them before rendering, then read resolved
samples after frames have submitted:

```typescript
renderer.setGpuFrameTiming(true);
renderer.render();
const timing = renderer.getGpuFrameTiming();
console.log(timing.mode, timing.frames);
```

`gpu-queries` samples report each render pass in milliseconds. `unsupported`
means the actual device lacks timestamp queries; no CPU or queue-completion
value is substituted. Readback is asynchronous, so the first snapshot can be
empty. Frames arriving during a pending map are skipped, and the bounded sample
history reports overwritten frames. Errors and resource epochs identify invalid
or interrupted captures. Device loss clears old samples before observers run;
recovery preserves the opt-in setting and starts a new epoch. Disable with
`renderer.setGpuFrameTiming(false)` to release the timing resources.

## Recover from GPU device loss

```typescript
renderer.onDeviceLost(async () => {
  const result = await renderer.recoverDevice();
  if (result.ok === false) {
    console.error('Renderer recovery failed:', result.reason);
  } else if (result.omissions.length > 0) {
    console.warn('Recovered with transient layers cleared:', result.omissions);
  }
});
```

`recoverDevice()` requests a replacement adapter/device and rebuilds the GPU
scene in place, preserving the `Renderer`, camera, IFC geometry, model
placements, visibility, selection and colour overrides. Concurrent calls share
one attempt. A newer public `init()` supersedes a pending attempt with the
existing `renderer-destroyed` reason plus optional `superseded: true` metadata.
Public `destroy()` reports `renderer-destroyed` without that flag. The reason
union remains unchanged, preserving existing exhaustive switches.
Reinitializing a destroyed instance also reconnects its canvas-size observer.
It returns a typed failure instead of presenting an incomplete
scene when CPU geometry has been released, a finalizer or authoring transaction
is active, cold geometry cannot be restored, or public `addMesh()` content has
no CPU source. Retained streaming fragments are rebuilt from their CPU owners;
the pending queue resumes from its existing cursor only after recovery commits.
Frame and stream-end consumers cannot access the staged replacement device.
Clearing or replacing the source during an awaited recovery refuses that attempt
without consuming the new load's queue. Append-only pending arrivals are retained.
Point clouds, reference images and transient overlay layers are reported in
`omissions` when they must be reloaded by the host.

## Pick an entity

```typescript
canvas.addEventListener('click', async (e) => {
  const rect = canvas.getBoundingClientRect();
  const hit = await renderer.pick(e.clientX - rect.left, e.clientY - rect.top);

  if (hit) {
    console.log(`Clicked expressId ${hit.expressId} at`, hit.worldXYZ);
    // Selection is a per-frame render option, not a stateful setter.
    renderer.render({ selectedIds: new Set([hit.expressId]) });
  }
});
```

For exact world-space hits with surface normals, use `raycastScene(x, y)` — slower but returns the precise intersection point, normal and, where provenance is unambiguous, the federation model, representation item and canonical evaluated-surface triangle.

## Section planes

```typescript
// Cut the model with an axis-aligned section plane (a per-frame render option)
renderer.render({
  sectionPlane: {
    axis: 'down',          // 'side' | 'down' | 'front' (X / Y / Z)
    position: 50,          // 0-100 percentage of model bounds
    enabled: true,
    flipped: false,
  },
});

// Disable
renderer.render({ sectionPlane: { axis: 'down', position: 50, enabled: false } });
```

## Visibility + colour overrides

```typescript
// Hide a list of entities (per-frame render option)
renderer.render({ hiddenIds: new Set([12345, 12346, 12347]) });

// Solo a subset (everything else gets the ghost treatment)
renderer.render({ isolatedIds: new Set([42]) });

// Tint specific entities (RGBA 0-1) via the scene's color overrides
renderer.getScene().setColorOverrides(
  new Map([
    [42, [1, 0, 0, 1]],   // bright red
    [99, [0, 1, 0, 0.4]], // semi-transparent green
  ]),
  renderer.getGPUDevice()!,
  renderer.getPipeline()!,
);
renderer.requestRender();
```

## Multi-model federation

```typescript
import { federationRegistry } from '@ifc-lite/renderer';

// The highest expressId in each model decides the offset spacing
const maxArchExpressId = 500_000;
const maxStructExpressId = 250_000;

// Register each model with a unique ID offset
federationRegistry.registerModel('arch', maxArchExpressId);
federationRegistry.registerModel('struct', maxStructExpressId);

// Now picks return globalIds; resolve back to (modelId, expressId)
const hit = await renderer.pick(x, y); // null on a miss or a lost device
const owner = hit ? federationRegistry.fromGlobalId(hit.expressId) : null; // null when no model owns the id
if (owner) {
  const { modelId, expressId } = owner;
}
```

Call `federationRegistry.clear()` when unloading or replacing a session's models so stale ID ranges do not persist across loads.

`federationRegistry` is for your own read-only renderer app: it knows nothing about overlay-allocated IDs created through `StoreEditor`. Inside `apps/viewer`, resolve global IDs through `resolveEntityRef`.

## Registered raster references

Registered raster references are available through `renderer.getReferenceImages()`; see the [rendering guide](https://ifclite.dev/docs/guide/rendering/#registered-raster-references) for identity, coordinates, resource ownership and picking.

### Exact surface tools and clipping

`renderer.hasActiveClipping()` reports whether the last rendered frame applied
section, terrain or box clipping. It reads the retained render snapshot, so
mutating a previous options object does not change the answer.
`raycastScene()` applies that same clip state while walking triangles, so a
clipped front face cannot hide a visible face behind it.

For a change to the entire Gaussian scene's render origin, the internal
`renderer.gaussianSplats.translateFrame([dx, dy, dz])` translates all capture
placements, bounds and the float64 anchor together. Packed local rows remain
unchanged, preserving the precision envelope even for survey-scale offsets.
Use `setPlacement` for an individual capture's placement or orientation edit.

### Positioned Gaussian data

`positionedGaussianChunks(source, matrix)` is an async iterator of bounded PLY
attribute batches for CPU export. `source` uses `GaussianAttributeSource` columns;
`matrix` is a column-major similarity transform into the chosen output frame.
Positions are returned as `Float64Array`; other columns retain Gaussian PLY
log-scale, logit-opacity and channel-major SH encoding. The viewer consumes this
API for positioned capture downloads. It shares covariance/SH math with rendering
and does not read GPU buffers. It does not apply an implicit axis conversion.

### Picking symbolic annotations

`Renderer.pick(x, y, options)` includes owned annotation overlays on both mesh
picking routes. Coordinates and the four-pixel line tolerance are in CSS pixels.
For `setLineOverlay('annotation', vertices, options)`, anchored partitions may
supply `ownerIds: Uint32Array`, one scene entity ID per segment (two vertices).
`SymbolicFillInput` and `SymbolicTextInput` accept an optional `ownerId` in the
same scene ID space. Omit ownership for reference layers. Clear or replace using
the existing upload methods; `sectionClipped` and pick visibility filters apply.
Labels use their laid-out glyph quads and clip with their anchor; fills retain
holes. This ownership applies to single-point picks, not rectangle selection.

## Hard context admission budgets

`ContextBudgetLedger` is the source-neutral accounting boundary for context
imports and later tile refinement. It does not schedule sources or evict BIM.
The Scene's existing GPU residency policy remains a soft target; this ledger
refuses context allocations that would cross its own hard capacities.

Reserve full `{ inFlightBytes, decodedBytes, gpuBytes, textureBytes, entityIds }`
amounts before fetch/decode, including conservative estimates for unknown sizes.
`tryReserve(ledger.generation, amounts)` returns a reservation or a reason-coded
refusal. `reservation.adjust(nextAmounts)` replaces the entire reservation
atomically: reserve increases before allocation, and reduce amounts after the
corresponding physical buffers have been released. Include decompressed,
queued/staged CPU data and actual GPU allocation sizes. The constructor option
`gpuTextureBytes` bounds GPU and texture bytes together; it defaults to the
`gpuBytes` capacity. `maxReservations` defaults to 4,096 to bound ledger metadata,
including zero-byte reservations. Values must be nonnegative safe integers.

`reservation.adopt(dispose)` transfers synchronous cleanup ownership after
admission. Keep a coarse parent or prior AOI reservation alive until its
replacement is adopted, then call its `release()`. `nextGeneration()` rejects
stale reservation updates and adoption while keeping stale live work charged.
Terminate pending workers, abort requests and free their allocations before
releasing their reservations or disposing the ledger. Generation changes alone
never claim that pending work's memory is free. A stale returned payload passed
to `adopt` is disposed immediately; failed cleanup remains charged and retryable.
Do not attach a second payload to an already-adopted reservation.

FederationRegistry allocates numeric ranges. Reserve the full source range plus
fixed containers once per context session, rather than charging each chunk for
that same range. Released or decreased identity capacity remains retired until
the next generation, so eviction cannot recycle semantic identities within a
session. Live ranges from older generations remain charged until release. This
ledger does not retain selection/property metadata: the source-key owner keeps
it independently, within its own admitted limits.

`release()` is idempotent after successful cleanup. `ledger.dispose()` attempts
every registered resource disposer, aggregates failures and retains failed
owners' charges for retry. Disposers must tolerate retry after a partial failure.
A successful teardown returns live bytes, identities and reservations to zero.
This primitive does not enforce cumulative transport/request quotas, network
concurrency or source LoD policy; those remain with the bounded source planner.

The viewer's `context-budget-session` binds snapshot reservations to the existing
shared Scene owner. Removal requests keep charges until the geometry rebuild
has actually destroyed old flat/partial buffers. Viewport destruction keeps
charges for models still retained in the store, so a remount cannot start a new
unaccounted copy. An unrelated BIM rebuild cannot refund a pending context load.

Current host coverage is finite snapshot admission: source bytes, unique known
typed-array buffers, a conservative build-copy allowance and a conservative GPU
upload allowance. It does not measure whole JS/Rust worker heaps. Scene batches
can combine BIM/context and later selection/partial caches or texture attachment
can allocate outside import admission; those derived allocations still need
renderer ownership attribution before a whole-session context GPU hard-cap claim
is justified. No device-wide allocator interception or BIM eviction is used.

## API

See the [Rendering Guide](https://ifclite.dev/docs/guide/rendering/) and [API Reference](https://ifclite.dev/docs/api/typescript/#ifc-literenderer).

## License

[MPL-2.0](https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE)
