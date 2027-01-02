# IFC-Lite + Three.js Example

IFC viewer using `@ifc-lite/geometry` + `@ifc-lite/parser` with Three.js — no WebGPU required.

**Features:** progressive streaming, vertex-color batching (1 draw call for opaque geometry), object picking, and a full IFC properties panel (attributes + property sets + quantities).

## How it works

The `@ifc-lite/geometry` package outputs engine-agnostic mesh data:

```typescript
interface MeshData {
  expressId: number;
  positions: Float32Array;  // [x,y,z, ...]
  normals: Float32Array;    // [nx,ny,nz, ...]
  indices: Uint32Array;     // triangle indices
  color: [number, number, number, number];     // RGBA 0-1
  origin?: [number, number, number]; // render position = origin + position
}
```

Two small files do the work, and you can copy both:

- `model-meshes.ts` loads the model. It delivers every part as an ordinary mesh (`enableInstancing: false`) and leaves out type geometry: shapes of IFC type objects that have no place in the building. It also leaves out rooms, zones, openings and virtual elements: they are not built parts and can cover walls and doors.
- `ifc-to-threejs.ts` converts the meshes into Three.js `BufferGeometry` + `MeshStandardMaterial` and moves each one by its `origin`. Without the origin, every element ends up around the zero point.

The `ifc-data.ts` module uses `@ifc-lite/parser` to scan the same buffer and build a columnar index for entity attributes and property set lookups.

## Quick start

Run these commands **inside `examples/threejs-viewer`** or a standalone copy of
that directory.

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (usually `http://localhost:5173`).
Choose a `.ifc` file or drop one on the page. If you have a ZIP archive,
extract the IFC first. Once the model loads, click a visible element without
dragging to inspect its properties. Pick another element in the spatial tree
to check that the selection changes in the scene.

`npm run build` typechecks and writes a production bundle to `dist/`.
Serve it with `npm run preview`. In a standalone copy, use
`npm exec -- tsc --project tsconfig.build.json --noEmit` to check types alone.
The `typecheck` and `test` scripts only work inside the repository: they also
use files from other folders in it.

This folder is self-contained: it depends on the **published** `@ifc-lite/*`
packages (not `workspace:*`), so you can copy it out of the monorepo and
install it on its own. Inside the monorepo it installs those same published
versions rather than the local sources.

### Compare two revisions

With the dev server running, open `/compare.html` on the same origin.
Choose the older IFC under **Base Version**, the newer IFC under **Revised
Version**, then click **Compare Versions**. Inspect the counts and clear
**Show unchanged context** to isolate changes.

This example compares elements with meshes by `GlobalId`. If one revision
regenerated those IDs, the same object can appear as a deletion and an
addition. For matching by content, see [Stable Element Identity](https://ifclite.dev/docs/guide/stable-identity/).

## Hosting

Vite's dev and preview servers send the headers `Cross-Origin-Opener-Policy: same-origin`
and `Cross-Origin-Embedder-Policy: require-corp` (see `vite.config.ts`). Send them
from your own server too, so that the geometry workers can share one copy of the
file. Without them the viewer still works, but every worker needs its own copy.
For large files it then starts fewer workers, or loads on the main thread.

## Key files

| File | Purpose |
|------|---------|
| `src/main.ts` | Three.js scene setup, streaming loader, picking, panel wiring |
| `src/load-model.ts` | Shows a model batch by batch; a second file stops the load of the first one |
| `src/model-meshes.ts` | Loads the model: every built part, without type geometry |
| `src/ifc-to-threejs.ts` | MeshData → Three.js conversion + triangle-map for picking |
| `src/ifc-data.ts` | `@ifc-lite/parser` wrapper — data store + entity attribute/pset queries |
| `compare.html`, `src/compare.ts` | Second page (`/compare.html`): loads two versions of a model and colours added, changed and deleted elements |
| `src/compare-geometry.ts` | Brings two models into one frame and compares the shape and place of an element |
| `src/data-fingerprint.ts` | Local copy of the `@ifc-lite/diff` data fingerprint used by the compare page |
| `src/federation-registry.ts` | Local copy of `@ifc-lite/renderer`'s multi-model ID offsets used by the compare page |

## Integration patterns

### 1. One mesh per part (simple, good for picking)

```typescript
import { meshDataToThree } from './ifc-to-threejs';
import { createGeometryProcessor, streamModelMeshes } from './model-meshes';

const geometry = createGeometryProcessor();
await geometry.init();
for await (const meshes of streamModelMeshes(geometry, new Uint8Array(rawBuffer))) {
  for (const mesh of meshes) scene.add(meshDataToThree(mesh));
}
```

### 2. Batched by color (fewer draw calls)

```typescript
import type { MeshData } from '@ifc-lite/geometry';
import { geometryResultToBatched } from './ifc-to-threejs';
import { createGeometryProcessor, streamModelMeshes } from './model-meshes';

const geometry = createGeometryProcessor();
await geometry.init();
const allMeshes: MeshData[] = [];
for await (const meshes of streamModelMeshes(geometry, new Uint8Array(rawBuffer))) {
  allMeshes.push(...meshes);
}
scene.add(geometryResultToBatched({ meshes: allMeshes }).group);
```

### 3. Vertex-color batching with picking (best performance)

`allMeshes` comes from the same loop as in pattern 2.

```typescript
import { batchWithVertexColors, findEntityByFace } from './ifc-to-threejs';

const { group, triangleMaps } = batchWithVertexColors(allMeshes);
scene.add(group);

// On click:
const hits = raycaster.intersectObjects([...triangleMaps.keys()], false);
if (hits[0]) {
  const ranges = triangleMaps.get(hits[0].object as THREE.Mesh);
  const expressId = findEntityByFace(ranges!, hits[0].faceIndex!);
}
```

### 4. Entity property data

```typescript
import { buildDataStore, getEntityData } from './ifc-data';

const store = await buildDataStore(rawBuffer);
const data = getEntityData(store, expressId, 'IfcWall');
// data.name, data.globalId, data.propertySets, data.quantitySets …
```

`getEntityData` returns: `globalId`, `name`, `description`, `objectType`, `tag`, `propertySets` (from `IfcPropertySet`), and `quantitySets` (from `IfcElementQuantity`).

### 5. Spatial hierarchy tree

```typescript
import { buildDataStore, buildSpatialTreeFromStore } from './ifc-data';

const store = await buildDataStore(rawBuffer);
const tree = buildSpatialTreeFromStore(store);
// tree: Project → Site → Building → Storey → Elements (grouped by IFC type)
// Each node: { children, elementGroups, elevation, totalElements }
```

Use `store.spatialHierarchy?.elementToStorey.get(expressId)` for reverse lookup (element → storey), enabling two-way sync between the 3D view and spatial tree.

## License

MPL-2.0
