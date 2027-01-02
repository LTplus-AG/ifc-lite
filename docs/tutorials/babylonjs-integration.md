# Babylon.js Integration

Use `@ifc-lite/geometry` with Babylon.js instead of the built-in WebGPU renderer.

## Why Babylon.js?

The built-in `@ifc-lite/renderer` uses WebGPU for maximum performance, but you may want Babylon.js when:

- **WebGPU is unavailable** — Babylon.js Engine works with WebGL (wider browser support)
- **Existing Babylon.js ecosystem** — integrate with your existing 3D scene, GUI, physics, XR
- **Built-in camera controls** — `ArcRotateCamera` handles orbit/pan/zoom with no extras
- **PBR & post-processing** — Babylon.js ships with a full PBR pipeline, SSAO, bloom, and more

!!! tip "Three.js or Babylon.js?"
    Both engines receive the same `MeshData` typed arrays from `@ifc-lite/geometry` — the bridge code is the only difference. Choose whichever engine your team already uses. See also the [Three.js Integration](threejs-integration.md) tutorial.

## Architecture

```mermaid
flowchart LR
    subgraph IFC["IFC-Lite"]
        Parser["@ifc-lite/parser"]
        Geometry["@ifc-lite/geometry"]
    end

    subgraph Bridge["Bridge Layer"]
        Convert["MeshData → VertexData"]
    end

    subgraph BJS["Babylon.js"]
        Scene["Scene"]
        Engine["Engine (WebGL)"]
    end

    Parser --> Geometry
    Geometry -->|"MeshData[]"| Convert
    Convert --> Scene
    Scene --> Engine

    style IFC fill:#6366f1,stroke:#312e81,color:#fff
    style Bridge fill:#10b981,stroke:#064e3b,color:#fff
    style BJS fill:#bb4444,stroke:#6b2222,color:#fff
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

Four contracts to respect when consuming `MeshData`:

- **Not every mesh is part of the building**: rooms, zones, openings and virtual
  elements also arrive as meshes, and so do the shapes of IFC types, which have no
  place in the building. Leave them out before you draw: `builtMeshes()` below
  does it.
- **`origin`**: render position (Y-up, metres) = origin + position. This keeps
  f32 precision on building-scale coordinates. Fold it in by translating the
  mesh (`mesh.position.set(...)`), or by adding it to the vertices when you
  merge geometry. Absent means zero. Real IFC coordinates also need the model's
  shift: see [Coordinate Handling](../guide/geometry.md#coordinate-handling).
- **Winding order is unreliable**: IFC triangle winding is not consistently
  outward, so set `material.backFaceCulling = false` even for opaque materials.
- **Handedness**: the positions are right-handed (Y-up) and Babylon.js is
  left-handed by default, which renders the model mirrored. Set
  `scene.useRightHandedSystem = true` when you create the scene.

You only need `@ifc-lite/parser` and `@ifc-lite/geometry` (and its dependency `@ifc-lite/wasm`) — skip `@ifc-lite/renderer` entirely.

## Quick Start

### Scaffold a project

```bash
npx create-ifc-lite my-viewer --template babylonjs
cd my-viewer
npm ci
npm run dev
```

### Or install manually

```bash
npm install @ifc-lite/parser @ifc-lite/geometry @babylonjs/core
```

The blocks below build one small program. The first line of each block names its file.
`continued` means: put the block at the end of that file.

### Convert MeshData to Babylon.js

```typescript
// src/ifc-to-babylon.ts
import {
  Mesh, VertexData, StandardMaterial, Color3,
} from '@babylonjs/core';
import type { Scene } from '@babylonjs/core';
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

export function meshDataToBabylon(meshData: MeshData, scene: Scene): Mesh {
  const mesh = new Mesh('entity-' + meshData.expressId, scene);

  const vertexData = new VertexData();
  vertexData.positions = meshData.positions;
  vertexData.normals = meshData.normals;
  vertexData.indices = meshData.indices;
  vertexData.applyToMesh(mesh);

  // Fold the per-element local-frame origin (render position = origin + position).
  if (meshData.origin) {
    mesh.position.set(meshData.origin[0], meshData.origin[1], meshData.origin[2]);
  }

  const [r, g, b, a] = meshData.color;
  const material = new StandardMaterial('mat-' + meshData.expressId, scene);
  material.diffuseColor = new Color3(r, g, b);
  material.specularColor = new Color3(0.15, 0.15, 0.15);
  // Double-sided even when opaque: IFC triangle winding is not reliably outward.
  material.backFaceCulling = false;
  if (a < 1) material.alpha = a;

  mesh.material = material;
  mesh.metadata = { expressId: meshData.expressId };
  return mesh;
}
```

### Scene Setup

```typescript
// src/main.ts
import {
  Engine, Scene, ArcRotateCamera,
  HemisphericLight, DirectionalLight,
  Vector3, Color4,
} from '@babylonjs/core';

const fileInput = document.getElementById('file-input') as HTMLInputElement; // <input type="file" id="file-input" accept=".ifc">
const canvas = document.getElementById('viewer') as HTMLCanvasElement; // <canvas id="viewer"></canvas>

const engine = new Engine(canvas, true);
const scene = new Scene(engine);
// IFC-Lite meshes are right-handed; without this the model is mirrored
scene.useRightHandedSystem = true;
scene.clearColor = new Color4(0.1, 0.1, 0.18, 1);

// ArcRotateCamera handles orbit/pan/zoom with no extra library
const camera = new ArcRotateCamera(
  'camera',
  -Math.PI / 4,   // horizontal angle
  Math.PI / 3,    // vertical angle (~60 deg)
  50,             // distance from target
  Vector3.Zero(), // target
  scene,
);
camera.attachControl(canvas, true);
camera.minZ = 0.1;
camera.maxZ = 10000;

// Lighting
const hemiLight = new HemisphericLight('hemi', new Vector3(0, 1, 0), scene);
hemiLight.intensity = 0.6;

const dirLight = new DirectionalLight(
  'dir', new Vector3(-1, -2, -1).normalize(), scene,
);
dirLight.intensity = 0.8;
dirLight.position = new Vector3(50, 80, 50);

// Resize
window.addEventListener('resize', () => engine.resize());

// Render loop
engine.runRenderLoop(() => scene.render());
```

### Fit Camera to Model

```typescript
// src/main.ts, continued
function fitCameraToScene(): void {
  if (scene.meshes.length === 0) return;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const mesh of scene.meshes) {
    mesh.computeWorldMatrix(true);
    const bounds = mesh.getBoundingInfo().boundingBox;
    const bMin = bounds.minimumWorld;
    const bMax = bounds.maximumWorld;
    if (bMin.x < minX) minX = bMin.x;
    if (bMin.y < minY) minY = bMin.y;
    if (bMin.z < minZ) minZ = bMin.z;
    if (bMax.x > maxX) maxX = bMax.x;
    if (bMax.y > maxY) maxY = bMax.y;
    if (bMax.z > maxZ) maxZ = bMax.z;
  }

  const center = new Vector3(
    (minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2,
  );
  const maxDim = Math.max(maxX - minX, maxY - minY, maxZ - minZ);

  camera.target = center;
  camera.radius = maxDim * 1.5;
  camera.minZ = maxDim * 0.001;
  camera.maxZ = maxDim * 100;
}
```

### Load and Display

```typescript
// src/main.ts, continued
import { parseModel } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { builtMeshes, meshDataToBabylon } from './ifc-to-babylon.js';

const processor = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes

fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  if (!file) return;
  fileInput.disabled = true; // one model at a time, or the parts of two files end up in one scene
  try {
    for (const old of scene.meshes.slice()) old.dispose(false, true); // with its material
    await showModel(new Uint8Array(await file.arrayBuffer()));
    fitCameraToScene();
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
  for (const mesh of model) meshDataToBabylon(mesh, scene);
}
```

Five details decide what you see:

- **Repeated parts:** for larger files a worker pool packs opaque parts that repeat often into `event.instancedShards`, and they are then missing from `event.meshes`. `enableInstancing: false` delivers every part in `event.meshes`. Models with many repeats can then need more memory and draw calls.
- **Type geometry:** IFC type objects such as door or window types can carry a shape of their own that has no place in the building. `builtMeshes()` leaves these shapes out with `isPlacedGeometryClass`. For a type library, `selectModelMeshes` keeps unused types only when the file has no placed parts.
- **Rooms and openings:** rooms, zones, openings and virtual elements can arrive as meshes too. They are not built parts and can cover walls, doors and windows, so `builtMeshes()` leaves them out by `ifcType`.
- **Origin:** `meshDataToBabylon()` moves every mesh by its `origin`. Without it, every element ends up around the zero point.
- **Handedness:** the scene needs `useRightHandedSystem = true` (see [Scene Setup](#scene-setup)). Without it, the building is mirrored.

## Streaming (Progressive Display)

To show geometry while it loads, draw each batch as it arrives. This `showModel()`
**replaces** the one above. Keep only one import of `parseModel`, and drop the import of
`builtMeshes`:

```typescript
// src/main.ts, instead of showModel() above
import { parseModel } from '@ifc-lite/parser';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { notBuilt } from './ifc-to-babylon.js';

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
          if (isBuilt(mesh)) meshDataToBabylon(mesh, scene);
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

Individual meshes per entity give you picking granularity but many draw calls. For large models, merge geometry with vertex colors. `showModel()` can then call this once for the whole model instead of `meshDataToBabylon()` for each part:

```typescript
// src/ifc-to-babylon.ts, continued
// Glass gets a mesh of its own: Babylon.js draws a whole mesh either opaque or see-through.
export function batchWithVertexColors(meshes: MeshData[], scene: Scene): Mesh[] {
  const opaque = meshes.filter((m) => m.color[3] >= 1);
  const seeThrough = meshes.filter((m) => m.color[3] < 1);
  return [opaque, seeThrough]
    .filter((group) => group.length > 0)
    .map((group) => mergeMeshes(group, scene));
}

function mergeMeshes(meshes: MeshData[], scene: Scene): Mesh {
  // Calculate totals
  let totalVertices = 0, totalIndices = 0;
  for (const m of meshes) {
    totalVertices += m.positions.length / 3;
    totalIndices += m.indices.length;
  }

  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const colors = new Float32Array(totalVertices * 4); // RGBA per vertex
  const indices = new Uint32Array(totalIndices);

  let vOffset = 0, iOffset = 0;
  for (const m of meshes) {
    const vertCount = m.positions.length / 3;
    // Merging bakes vertices into one buffer, so fold each mesh's
    // local-frame origin into the copied positions.
    const [ox, oy, oz] = m.origin ?? [0, 0, 0];
    for (let i = 0; i < m.positions.length; i += 3) {
      positions[vOffset * 3 + i] = m.positions[i] + ox;
      positions[vOffset * 3 + i + 1] = m.positions[i + 1] + oy;
      positions[vOffset * 3 + i + 2] = m.positions[i + 2] + oz;
    }
    normals.set(m.normals, vOffset * 3);

    // Write vertex colors
    const [r, g, b, a] = m.color;
    for (let v = 0; v < vertCount; v++) {
      const base = (vOffset + v) * 4;
      colors[base] = r;
      colors[base + 1] = g;
      colors[base + 2] = b;
      colors[base + 3] = a;
    }

    // Offset indices
    for (let i = 0; i < m.indices.length; i++) {
      indices[iOffset + i] = m.indices[i] + vOffset;
    }

    vOffset += vertCount;
    iOffset += m.indices.length;
  }

  const mesh = new Mesh('batched', scene);
  const vertexData = new VertexData();
  vertexData.positions = positions;
  vertexData.normals = normals;
  vertexData.colors = colors;
  vertexData.indices = indices;
  vertexData.applyToMesh(mesh);
  mesh.hasVertexAlpha = meshes.some((m) => m.color[3] < 1);

  // White diffuse so vertex colors show through
  const material = new StandardMaterial('batched-mat', scene);
  material.diffuseColor = new Color3(1, 1, 1);
  material.specularColor = new Color3(0.15, 0.15, 0.15);
  material.backFaceCulling = false;
  mesh.material = material;

  return mesh;
}
```

## Entity Picking

### Click to Select

Babylon.js provides built-in `scene.pick()` — no separate raycaster needed:

```typescript
// src/main.ts, continued
canvas.addEventListener('click', (event) => {
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;

  const pickResult = scene.pick(x, y);

  if (pickResult.hit && pickResult.pickedMesh) {
    const expressId = pickResult.pickedMesh.metadata?.expressId;
    console.log('Selected entity:', expressId);
  }
});
```

### Highlight on Hover

```typescript
// src/main.ts, continued
import { Color3, type Mesh, type StandardMaterial } from '@babylonjs/core';

let hoveredMesh: Mesh | null = null;
const highlightColor = new Color3(0.31, 0.27, 0.90); // #4f46e5

canvas.addEventListener('pointermove', (event) => {
  // Reset previous
  if (hoveredMesh?.material) {
    const mat = hoveredMesh.material as StandardMaterial;
    mat.emissiveColor = Color3.Black();
  }

  const rect = canvas.getBoundingClientRect();
  const pickResult = scene.pick(
    event.clientX - rect.left,
    event.clientY - rect.top,
  );

  if (pickResult.hit && pickResult.pickedMesh) {
    hoveredMesh = pickResult.pickedMesh as Mesh;
    const mat = hoveredMesh.material as StandardMaterial;
    mat.emissiveColor = highlightColor;
  } else {
    hoveredMesh = null;
  }
});
```

### Picking with Batched Meshes

When geometry is merged into a single mesh, use `faceId` and a triangle range map to identify the original entity:

```typescript
// src/ifc-to-babylon.ts, continued
export type TriangleRange = { expressId: number; start: number; count: number };

export function findEntityByFace(
  ranges: TriangleRange[],
  faceId: number,
): number | null {
  // Binary search — ranges are sorted by start
  let lo = 0, hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const r = ranges[mid];
    if (faceId < r.start) { hi = mid - 1; }
    else if (faceId >= r.start + r.count) { lo = mid + 1; }
    else { return r.expressId; }
  }
  return null;
}
```

Then use it in the click handler. This is a sketch: `triangleMaps` is a
`Map<Mesh, TriangleRange[]>` that you fill in `mergeMeshes()`, with
`{ expressId, start: iOffset / 3, count: m.indices.length / 3 }` for each part.

```typescript
const pickResult = scene.pick(x, y);
if (pickResult.hit && pickResult.faceId >= 0) {
  const ranges = triangleMaps.get(pickResult.pickedMesh as Mesh);
  if (ranges) {
    const expressId = findEntityByFace(ranges, pickResult.faceId);
    console.log('Selected entity:', expressId);
  }
}
```

## Coordinate Handling

IFC files may use large georeferenced coordinates. The geometry processor handles this automatically:

```typescript
// src/world-coordinates.ts
import type { Vector3 } from '@babylonjs/core';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { renderFrameWorldOffset, viewerToIfcAxes } from '@ifc-lite/geometry/world-frame';

/** IFC world coordinates (Z-up, metres) of a point read off a mesh. `event.coordinateInfo` comes with `complete`. */
export function toWorldCoords(renderFramePoint: Vector3, coordinateInfo: CoordinateInfo) {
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
| **Vertex-color batching** | Medium–large models | 1–2 draw calls for entire model |
| **`mesh.freezeWorldMatrix()`** | Static models | Skip per-frame matrix recalc |
| **`material.freeze()`** | Static materials | Skip per-frame shader dirty checks |
| **`scene.skipPointerMovePicking`** | Custom hover logic | Skip Babylon's built-in move picking |
| **Frustum culling** | Large scenes | Only render visible geometry |

### Babylon.js-specific optimisations

Call this once a model is complete, for example after `fitCameraToScene()`:

```typescript
// src/main.ts, continued
function freezeModel(): void {
  // After loading is complete, freeze everything that won't move
  for (const mesh of scene.meshes) {
    mesh.freezeWorldMatrix();
  }
  // A frozen material ignores later changes such as the hover highlight's
  // `emissiveColor`, so skip this loop for materials you still restyle
  for (const mat of scene.materials) {
    mat.freeze();
  }

  // Disable Babylon's per-frame pointer-move picking when you handle hover yourself
  scene.skipPointerMovePicking = true;
}
```

Scene Setup creates the engine. With these options there, the GPU does not have
to copy every frame back:

```typescript
const engine = new Engine(canvas, true, {
  preserveDrawingBuffer: false,
  stencil: false,
});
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

See [`examples/babylonjs-viewer/`](https://github.com/LTplus-AG/ifc-lite/tree/main/examples/babylonjs-viewer) for a complete, runnable example with streaming geometry, vertex-color batching, entity picking, property panel, and spatial tree navigation.

## Comparison: Three.js vs Babylon.js Bridge

Both engines receive the same `MeshData` typed arrays. Here's how the bridge code differs:

| Concept | Three.js | Babylon.js |
|---------|----------|------------|
| Geometry container | `BufferGeometry` + `BufferAttribute` | `VertexData` + `applyToMesh()` |
| Material | `MeshStandardMaterial` | `StandardMaterial` |
| Colors (IFC colors are sRGB) | Convert: `new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace)` | `StandardMaterial` takes them as they are |
| Vertex colors | `setAttribute('color', ...)` with linear values + `vertexColors: true` | `vertexData.colors` (used automatically) |
| Grouping | `THREE.Group` | `TransformNode` |
| Camera + orbit | `PerspectiveCamera` + `OrbitControls` addon | `ArcRotateCamera` (built-in) |
| Picking | `Raycaster` + `intersectObjects()` | `scene.pick(x, y)` |
| Render loop | `requestAnimationFrame` + `renderer.render()` | `engine.runRenderLoop()` |

## Next Steps

- [Three.js Integration](threejs-integration.md) — Same workflow with Three.js / R3F
- [Building a Viewer](building-viewer.md) — Full viewer with WebGPU
- [Geometry Processing](../guide/geometry.md) — Geometry API details
- [API Reference](../api/typescript.md) — Complete API docs
