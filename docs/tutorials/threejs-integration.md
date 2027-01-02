# Three.js / React-Three-Fiber Integration

Use `@ifc-lite/geometry` with Three.js or react-three-fiber instead of the built-in WebGPU renderer.

## Why Three.js?

The built-in `@ifc-lite/renderer` uses WebGPU for maximum performance, but you may want Three.js when:

- **WebGPU is unavailable** — Three.js works with WebGL (wider browser support)
- **Existing Three.js ecosystem** — integrate with your existing 3D scene, post-processing, controls
- **react-three-fiber** — declarative 3D with React
- **Custom rendering** — shadow maps, custom shaders, physics, XR

!!! tip "Prefer Babylon.js?"
    The same `MeshData` typed arrays work with any engine. See the [Babylon.js Integration](babylonjs-integration.md) tutorial for the Babylon.js equivalent.

## Architecture

```mermaid
flowchart LR
    subgraph IFC["IFC-Lite"]
        Parser["@ifc-lite/parser"]
        Geometry["@ifc-lite/geometry"]
    end

    subgraph Bridge["Bridge Layer"]
        Convert["MeshData → BufferGeometry"]
    end

    subgraph ThreeJS["Three.js / R3F"]
        Scene["Scene"]
        Renderer["WebGLRenderer"]
    end

    Parser --> Geometry
    Geometry -->|"MeshData[]"| Convert
    Convert --> Scene
    Scene --> Renderer

    style IFC fill:#6366f1,stroke:#312e81,color:#fff
    style Bridge fill:#10b981,stroke:#064e3b,color:#fff
    style ThreeJS fill:#f59e0b,stroke:#78350f,color:#fff
```

The key insight: `@ifc-lite/geometry` outputs plain typed arrays that are **engine-agnostic**:

```typescript
interface MeshData {
  expressId: number;
  ifcType?: string;             // "IfcWall", "IfcDoor", etc.
  positions: Float32Array;      // [x,y,z, x,y,z, ...]
  normals: Float32Array;        // [nx,ny,nz, ...]
  indices: Uint32Array;         // Triangle indices
  color: [number, number, number, number]; // RGBA (0-1)
  origin?: [number, number, number]; // Per-element local-frame origin (see below)
}
```

Three contracts to respect when consuming `MeshData`:

- **Not every mesh is part of the building**: rooms, zones, openings and virtual
  elements also arrive as meshes, and so do the shapes of IFC types, which have no
  place in the building. Leave them out before you draw: `builtMeshes()` below
  does it.
- **`origin`**: render position (Y-up, metres) = origin + position. This keeps
  f32 precision on building-scale coordinates. Fold it in by translating the
  mesh (`threeMesh.position.fromArray(mesh.origin)`), or by adding it to the
  vertices when you merge geometry. Absent means zero. Real IFC coordinates also
  need the model's shift: see [Coordinate Handling](../guide/geometry.md#coordinate-handling).
- **Winding order is unreliable**: IFC triangle winding is not consistently
  outward, so render with `THREE.DoubleSide` even for opaque materials.

You only need `@ifc-lite/parser` and `@ifc-lite/geometry` (and its dependency `@ifc-lite/wasm`) — skip `@ifc-lite/renderer` entirely.

## Quick Start

### Scaffold a project

```bash
npx create-ifc-lite my-viewer --template threejs
cd my-viewer
npm ci
npm run dev
```

### Or install manually

```bash
npm install @ifc-lite/parser @ifc-lite/geometry three
npm install -D @types/three
```

The blocks below build one small program. The first line of each block names its file.
`continued` means: put the block at the end of that file.

### Convert MeshData to Three.js

```typescript
// src/ifc-to-threejs.ts
import * as THREE from 'three';
import type { MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
export const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

// Draw only these. Leaves out what is not built, and type geometry: shapes of IFC type objects that have no place in the building.
export function builtMeshes(meshes: MeshData[]): MeshData[] {
  return meshes.filter(
    (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
  );
}

export function meshDataToThree(mesh: MeshData): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();

  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(mesh.positions, 3),
  );
  geometry.setAttribute(
    'normal',
    new THREE.BufferAttribute(mesh.normals, 3),
  );
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));

  const [r, g, b, a] = mesh.color;
  const material = new THREE.MeshStandardMaterial({
    // IFC colours are sRGB. `new THREE.Color(r, g, b)` would read them as linear and draw them too pale.
    color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
    transparent: a < 1,
    opacity: a,
    // DoubleSide even for opaque: IFC triangle winding is not reliably outward.
    side: THREE.DoubleSide,
    depthWrite: a >= 1,
  });

  const threeMesh = new THREE.Mesh(geometry, material);
  // Fold the per-element local-frame origin (render position = origin + position).
  if (mesh.origin) threeMesh.position.fromArray(mesh.origin);
  threeMesh.userData.expressId = mesh.expressId;
  return threeMesh;
}
```

### Scene Setup

```typescript
// src/main.ts
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const fileInput = document.getElementById('file-input') as HTMLInputElement; // <input type="file" id="file-input" accept=".ifc">
const canvas = document.getElementById('viewer') as HTMLCanvasElement; // <canvas id="viewer"></canvas>

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf5f5f5);
scene.add(new THREE.AmbientLight(0xffffff, 1.5));
const sun = new THREE.DirectionalLight(0xffffff, 2);
sun.position.set(50, 80, 50);
scene.add(sun);

const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 10000);
const controls = new OrbitControls(camera, canvas);

renderer.setAnimationLoop(() => renderer.render(scene, camera));

function fitCamera(object: THREE.Object3D): void {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3()).length();
  box.getCenter(controls.target);
  camera.position.copy(controls.target).add(new THREE.Vector3(0.6, 0.5, 0.6).multiplyScalar(size));
  controls.update();
}
```

### Load and Display

```typescript
// src/main.ts, continued
import { parseModel } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { builtMeshes, meshDataToThree } from './ifc-to-threejs.js';

const processor = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes

const building = new THREE.Group();
scene.add(building);

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  fileInput.disabled = true; // one model at a time, or the parts of two files end up in one scene
  try {
    for (const old of building.children as THREE.Mesh[]) {
      old.geometry.dispose();
      (old.material as THREE.Material).dispose();
    }
    building.clear();
    await showModel(new Uint8Array(await file.arrayBuffer()));
    fitCamera(building);
  } finally {
    fileInput.disabled = false;
  }
});

async function showModel(buffer: Uint8Array): Promise<void> {
  const { report } = await parseModel(buffer);
  if (report.completeness !== 'complete') {
    throw new Error(`Incomplete IFC scan (${report.completeness})`);
  }
  await processor.init();
  const meshes: MeshData[] = [];
  for await (const event of processor.processAdaptive(buffer)) {
    if (event.type === 'unitRefused') throw new Error('Unusable length unit');
    if (event.type === 'batch') meshes.push(...event.meshes);
    if (event.type === 'complete' && event.skippedHungElements) {
      throw new Error('Geometry skipped some elements');
    }
  }

  const model = builtMeshes(meshes);
  if (!model.length) throw new Error('No placed building geometry');
  for (const mesh of model) building.add(meshDataToThree(mesh));
}
```

Four details decide what you see:

- **Repeated parts:** for larger files a worker pool packs opaque parts that repeat often into `event.instancedShards`, and they are then missing from `event.meshes`. `enableInstancing: false` delivers every part in `event.meshes`. Models with many repeats can then need more memory and draw calls.
- **Type geometry:** IFC type objects such as door or window types can carry a shape of their own that has no place in the building. `builtMeshes()` leaves these shapes out with `isPlacedGeometryClass`. For a type library, `selectModelMeshes` keeps unused types only when the file has no placed parts.
- **Rooms and openings:** rooms, zones, openings and virtual elements can arrive as meshes too. They are not built parts and can cover walls, doors and windows, so `builtMeshes()` leaves them out by `ifcType`.
- **Origin:** `meshDataToThree()` moves every mesh by its `origin`. Without it, every element ends up around the zero point.

## Streaming (Progressive Display)

To show geometry while it loads, draw each batch as it arrives. This `showModel()`
**replaces** the one above. Keep only one import of `parseModel`, and drop the import of
`builtMeshes`:

```typescript
// src/main.ts, instead of showModel() above
import { parseModel } from '@ifc-lite/parser';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { notBuilt } from './ifc-to-threejs.js';

// Leaves out what is not built, and type geometry.
const isBuilt = (mesh: MeshData) =>
  isPlacedGeometryClass(geometryClassOf(mesh)) && !notBuilt.includes(mesh.ifcType ?? '');

async function showModel(buffer: Uint8Array): Promise<void> {
  const { report } = await parseModel(buffer);
  if (report.completeness !== 'complete') {
    throw new Error(`Incomplete IFC scan (${report.completeness})`);
  }
  await processor.init();
  for await (const event of processor.processAdaptive(buffer)) {
    switch (event.type) {
      case 'unitRefused':
        throw new Error('Unusable length unit');

      case 'batch':
        for (const mesh of event.meshes) {
          if (isBuilt(mesh)) building.add(meshDataToThree(mesh));
        }
        break;

      case 'complete':
        if (event.skippedHungElements) {
          throw new Error('Geometry skipped some elements');
        }
        console.log('Geometry complete');
        break;
    }
  }
}
```

`processAdaptive()` picks the way to load for you. Files under 2 MB arrive as a
single `batch` event on the main thread. Larger files use a worker pool when
workers can run here, and otherwise fall back to main-thread streaming.
`processStreaming()` yields the same events, always on the main thread.

## Batching for Performance

Individual meshes per entity give you picking granularity but many draw calls. For large models, batch by color. `showModel()` can then add the result for the whole model instead of one mesh per part:

```typescript
// src/ifc-to-threejs.ts, continued
export function batchMeshesByColor(
  meshes: MeshData[],
): THREE.Mesh[] {
  // Group by color
  const buckets = new Map<string, MeshData[]>();
  for (const m of meshes) {
    const key = m.color.join(',');
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(m);
  }

  const result: THREE.Mesh[] = [];

  for (const [, group] of buckets) {
    // Merge geometry
    let totalPos = 0, totalIdx = 0;
    for (const m of group) {
      totalPos += m.positions.length;
      totalIdx += m.indices.length;
    }

    const positions = new Float32Array(totalPos);
    const normals = new Float32Array(totalPos);
    const indices = new Uint32Array(totalIdx);

    let pOff = 0, iOff = 0, vOff = 0;
    for (const m of group) {
      // Merging bakes vertices into one buffer, so fold each mesh's
      // local-frame origin into the copied positions.
      const [ox, oy, oz] = m.origin ?? [0, 0, 0];
      for (let i = 0; i < m.positions.length; i += 3) {
        positions[pOff + i] = m.positions[i] + ox;
        positions[pOff + i + 1] = m.positions[i + 1] + oy;
        positions[pOff + i + 2] = m.positions[i + 2] + oz;
      }
      normals.set(m.normals, pOff);
      for (let i = 0; i < m.indices.length; i++) {
        indices[iOff + i] = m.indices[i] + vOff;
      }
      pOff += m.positions.length;
      iOff += m.indices.length;
      vOff += m.positions.length / 3;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const [r, g, b, a] = group[0].color;
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
      transparent: a < 1,
      opacity: a,
      side: THREE.DoubleSide,
      depthWrite: a >= 1,
    });

    result.push(new THREE.Mesh(geo, mat));
  }

  return result;
}
```

## React-Three-Fiber (R3F)

### Install

```bash
npm install @ifc-lite/parser @ifc-lite/geometry three @react-three/fiber @react-three/drei
```

### IFC Component

This file stands on its own:

```tsx
// src/App.tsx
import { useEffect, useState, useMemo } from 'react';
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { parseModel } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

function IfcMesh({ mesh }: { mesh: MeshData }) {
  const geometry = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    return geo;
  }, [mesh]);

  const [r, g, b, a] = mesh.color;

  return (
    <mesh geometry={geometry} position={mesh.origin ?? [0, 0, 0]}>
      <meshStandardMaterial
        color={new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace)}
        transparent={a < 1}
        opacity={a}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

function IfcModel({ url, onError }: { url: string; onError: (message: string) => void }) {
  const [meshes, setMeshes] = useState<MeshData[]>([]);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      const res = await fetch(url);
      if (!res.ok) throw new Error(res.statusText);
      const raw = await res.arrayBuffer();
      const { report } = await parseModel(raw);
      if (report.completeness !== 'complete') throw new Error(`Incomplete IFC scan (${report.completeness})`);
      const buffer = new Uint8Array(raw);

      const processor = new GeometryProcessor({ enableInstancing: false });
      try {
        await processor.init();
        const received: MeshData[] = [];
        for await (const event of processor.processAdaptive(buffer)) {
          if (cancelled) return;
          if (event.type === 'unitRefused') throw new Error('Unusable length unit');
          if (event.type === 'batch') received.push(...event.meshes);
          if (event.type === 'complete' && event.skippedHungElements) {
            throw new Error('Geometry skipped some elements');
          }
        }

        const model = received.filter(
          (m) => isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''),
        );
        if (model.length === 0) throw new Error('No placed building geometry');
        if (!cancelled) setMeshes(model);
      } finally {
        processor.dispose();
      }
    }

    load().catch((err) => {
      if (!cancelled) onError(err instanceof Error ? err.message : String(err));
    });
    return () => { cancelled = true; };
  }, [url, onError]);

  return (
    <group>
      {meshes.map((mesh, i) => (
        // Index key: one entity can emit several MeshData (one per material/part),
        // so expressId alone is not unique.
        <IfcMesh key={i} mesh={mesh} />
      ))}
    </group>
  );
}

export default function App() {
  const [error, setError] = useState<string | null>(null);
  if (error) return <p role="alert">Error: {error}</p>;
  return (
    <Canvas camera={{ position: [20, 15, 20], fov: 50 }}>
      <ambientLight intensity={0.6} />
      <directionalLight position={[50, 80, 50]} intensity={0.8} />
      <IfcModel url="/model.ifc" onError={setError} />
      <OrbitControls />
    </Canvas>
  );
}
```

## Entity Picking

### Raycasting

```typescript
// src/main.ts, continued
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

/** The part under the mouse. */
function partAt(event: MouseEvent): THREE.Mesh | null {
  const rect = canvas.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  return (raycaster.intersectObject(building)[0]?.object as THREE.Mesh | undefined) ?? null;
}

canvas.addEventListener('click', (event) => {
  const part = partAt(event);
  if (part) console.log('Selected entity:', part.userData.expressId);
});
```

### Highlight on Hover

```typescript
// src/main.ts, continued
let hoveredMesh: THREE.Mesh | null = null;

canvas.addEventListener('pointermove', (event) => {
  // Every part has a material of its own, so this colours no other part.
  (hoveredMesh?.material as THREE.MeshStandardMaterial | undefined)?.emissive.set(0x000000);
  hoveredMesh = partAt(event);
  (hoveredMesh?.material as THREE.MeshStandardMaterial | undefined)?.emissive.set(0x4f46e5);
});
```

## Coordinate Handling

IFC files may use large georeferenced coordinates. The geometry processor handles this automatically:

```typescript
// src/world-coordinates.ts
import type * as THREE from 'three';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { renderFrameWorldOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';

/** IFC world coordinates (Z-up, metres) of a point read off a mesh. `event.coordinateInfo` comes with `complete`. */
export function toWorldCoords(renderFramePoint: THREE.Vector3, coordinateInfo: CoordinateInfo) {
  // Render-frame -> IFC world translation, in IFC Z-up metres. `world-frame` is
  // the one place that folds in BOTH offsets: `wasmRtcOffset` (Z-up, what the
  // WASM mesh pass removes for a georeferenced model) and `originShift` (Y-up,
  // a further shift by JavaScript), and performs the axis swap.
  //
  // Do NOT gate this on `hasLargeCoordinates` and add back `originShift` alone:
  // that flag tracks only the JS path and is `false` whenever WASM already
  // re-based the model, which is the usual case. See
  // [Geometry -> Auto Origin Shift](../guide/geometry.md#auto-origin-shift).
  const offset = renderFrameWorldOffset(coordinateInfo);

  // A point read off a mesh is in the Y-up render frame: convert to IFC Z-up,
  // then add the offset.
  const zUp = viewerToIfcAxes({
    x: renderFramePoint.x,
    y: renderFramePoint.y,
    z: renderFramePoint.z,
  });
  return { x: zUp.x + offset.x, y: zUp.y + offset.y, z: zUp.z + offset.z };
}
```

## Performance Tips

| Strategy | When to use | Benefit |
|----------|------------|---------|
| **Individual meshes** | Small models, need picking | Simple, per-entity control |
| **Color batching** | Medium models (1k-10k entities) | Fewer draw calls |
| **LOD** | Large models | Reduce triangle count at distance |
| **Frustum culling** | Large scenes | Only render visible geometry |

> **Note on instancing:** `enableInstancing: false` gives you every part as an
> ordinary mesh. To draw repeated parts with fewer draw calls, leave the option
> out, decode `event.instancedShards` with the exported `decodeInstancedShard()`,
> and build `THREE.InstancedMesh` from the templates and per-instance transforms
> yourself. Those parts are then not in `event.meshes`.

## Extracting IFC Object Data

Geometry alone is just triangles — to build a useful BIM viewer you also need **entity attributes**, **property sets**, **quantity sets**, and the **spatial hierarchy**. The `@ifc-lite/parser` package provides all of this from the same IFC buffer, no server required.

```bash
npm install @ifc-lite/parser @ifc-lite/data
```

Both pipelines run in parallel from the same buffer — geometry streams into the scene while the parser builds its data index in the background:

```mermaid
flowchart LR
    Buffer["IFC Buffer"] --> GP["@ifc-lite/geometry"]
    GP -->|"MeshData[]"| Scene["Three.js Scene"]

    Buffer --> Parser["@ifc-lite/parser"]
    Parser --> Store["IfcDataStore"]

    Store -->|"on click"| Panel["Properties Panel"]
    Store -->|"on load"| Tree["Spatial Tree"]

    style GP fill:#10b981,stroke:#064e3b,color:#fff
    style Parser fill:#f59e0b,stroke:#78350f,color:#fff
    style Store fill:#a855f7,stroke:#581c87,color:#fff
```

### Building the Data Store

The data store scans the raw IFC STEP text once and creates a columnar index for fast lookups. It is pure JavaScript — no WASM required.

```typescript
// src/ifc-data.ts
import {
  parseModel,
  type IfcDataStore,
  extractEntityAttributesOnDemand,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
} from '@ifc-lite/parser';

export async function buildDataStore(buffer: ArrayBuffer): Promise<IfcDataStore> {
  const { store, report } = await parseModel(buffer);
  if (report.completeness !== 'complete') {
    throw new Error(`Incomplete IFC scan (${report.completeness})`);
  }
  return store;
}
```

### Querying Entity Data

Once the store is built, extract attributes, property sets, and quantity sets for any entity:

```typescript
// src/ifc-data.ts, continued
export function showEntityData(store: IfcDataStore, expressId: number): void {
  // Attributes (GlobalId, Name, Description, ObjectType, Tag)
  const attrs = extractEntityAttributesOnDemand(store, expressId);
  console.log(attrs.name);       // "Basic Wall:Generic - 200mm"
  console.log(attrs.globalId);   // "2O2Fr$t4X7Zf8NOew3FLOH"

  // Property sets (e.g. Pset_WallCommon → IsExternal, FireRating, …)
  const psets = extractPropertiesOnDemand(store, expressId);
  for (const pset of psets) {
    for (const prop of pset.properties) {
      console.log(`${pset.name}: ${prop.name} = ${prop.value}`);
    }
  }

  // Quantity sets (e.g. Qto_WallBaseQuantities → NetSideArea, GrossVolume, …)
  const qsets = extractQuantitiesOnDemand(store, expressId);
  for (const qset of qsets) {
    for (const q of qset.quantities) {
      console.log(`${qset.name}: ${q.name} = ${q.value}`);
    }
  }
}
```

!!! warning "Performance"
    `extractEntityAttributesOnDemand` re-parses the source buffer on each call. For bulk lookups, use `store.entities.getName(id)` and `store.entities.getTypeName(id)` which read from the columnar index in O(1).

### Click → Properties Panel

Combine picking with data extraction. `showEntityData()` writes to the console; put your own panel there:

```typescript
// src/main.ts, continued
import type { IfcDataStore } from '@ifc-lite/parser';
import { buildDataStore, showEntityData } from './ifc-data.js';

let dataStore: IfcDataStore | null = null;

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  dataStore = null;
  const store = await buildDataStore(await file.arrayBuffer());
  if (file === fileInput.files?.[0]) dataStore = store; // no other file was chosen in the meantime
});

canvas.addEventListener('click', (event) => {
  const part = partAt(event);
  if (part && dataStore) showEntityData(dataStore, part.userData.expressId);
});
```

## Extracting Spatial Structure

The data store includes a pre-parsed **spatial hierarchy** — the Project → Site → Building → Storey → Elements tree shown in the model tree panel of BIM viewers.

```typescript
// src/ifc-data.ts, continued
export function showStoreys(store: IfcDataStore): void {
  const hierarchy = store.spatialHierarchy;
  if (!hierarchy) return;

  // Walk: project.children -> sites -> buildings -> storeys
  for (const site of hierarchy.project.children) {
    for (const building of site.children) {
      for (const storey of building.children) {
        console.log(`${storey.name} (${storey.elevation}m) - ${storey.elements.length} elements`);
      }
    }
  }
}
```

Each `SpatialNode` has:

- `expressId`, `name`, `type` (an `IfcTypeEnum` value: IfcProject / IfcSite / IfcBuilding / IfcBuildingStorey / IfcSpace, ...)
- `elevation` — metres above project base (storeys only)
- `children` — child spatial containers
- `elements` — expressIds of directly contained elements

### Storey Lookup and Selection Sync

The hierarchy provides a reverse map from any element to its containing storey, enabling two-way sync between the 3D view and a spatial tree UI. This is a sketch, not a part of the program above: `applyHighlight()`, `expandTreeNode()`, `highlightTreeRow()`, `showPropertiesPanel()` and `meshDataByExpressId` belong to your own user interface.

```typescript
// 3D click → reveal in tree
function onEntityClicked(expressId: number) {
  applyHighlight(meshDataByExpressId.get(expressId));
  const storeyId = hierarchy?.elementToStorey.get(expressId);
  if (storeyId != null) expandTreeNode(storeyId);
  highlightTreeRow(expressId);
}

// Tree click → highlight in 3D
function onTreeElementClicked(expressId: number) {
  applyHighlight(meshDataByExpressId.get(expressId));
  showPropertiesPanel(expressId);
}
```

For a full implementation of the spatial tree UI (grouping elements by IFC type, search/filter, expand/collapse), see [`examples/threejs-viewer/src/ifc-data.ts`](https://github.com/LTplus-AG/ifc-lite/tree/main/examples/threejs-viewer/src/ifc-data.ts) and the `renderSpatialPanel()` function in [`src/main.ts`](https://github.com/LTplus-AG/ifc-lite/tree/main/examples/threejs-viewer/src/main.ts).

## Complete Data Flow

```mermaid
sequenceDiagram
    participant User
    participant App
    participant Geometry as @ifc-lite/geometry
    participant Parser as @ifc-lite/parser
    participant Scene as Three.js Scene

    User->>App: Drop IFC file

    par Geometry Pipeline
        App->>Geometry: processAdaptive(buffer)
        Geometry->>Scene: Stream batch meshes
    and Data Pipeline
        App->>Parser: parseModel(buffer)
        Parser->>App: { store, report }
        App->>App: Build spatial tree UI
    end

    User->>Scene: Click entity
    Scene->>App: expressId (via raycaster)
    App->>App: extractAttributes / Properties / Quantities
    App->>User: Show properties panel + reveal in tree
```

## Vite Configuration

The COOP/COEP headers enable `SharedArrayBuffer`, which the geometry worker
pool uses to share the IFC bytes across workers. The workers are ES modules,
so force the ESM worker format for production builds:

```typescript
// vite.config.ts
import { defineConfig } from 'vite';

export default defineConfig({
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // Both packages load files next to their own code. Pre-bundled, Vite 7 no longer finds them.
    exclude: ['@ifc-lite/wasm', '@ifc-lite/geometry'],
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
});
```

!!! warning "`server.headers` is dev-only"
    The `server.headers` block above only applies to Vite's dev server. In
    production or preview builds these responses come from your hosting layer or
    CDN, so serve the same `Cross-Origin-Opener-Policy: same-origin` and
    `Cross-Origin-Embedder-Policy: require-corp` headers there too. Without them
    `SharedArrayBuffer` is unavailable. The geometry worker pool still runs, but
    every worker needs its own copy of the file. For large files it then starts
    fewer workers, or loads on the main thread. (Vite's `preview` server also
    honours a matching `preview.headers` block.)

## Full Example

See [`examples/threejs-viewer/`](https://github.com/LTplus-AG/ifc-lite/tree/main/examples/threejs-viewer) for a complete, runnable example with geometry streaming, object picking, a properties panel, and a spatial tree — all wired together.

## Next Steps

- [Babylon.js Integration](babylonjs-integration.md) — Same workflow with Babylon.js
- [Querying Data](../guide/querying.md) — Fluent query API, SQL queries, and direct data access
- [Building a Viewer](building-viewer.md) — Full viewer with WebGPU
- [Geometry Processing](../guide/geometry.md) — Geometry API details
- [API Reference](../api/typescript.md) — Complete API docs
