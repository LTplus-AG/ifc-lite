# Quick Start

Choose the developer task you need first. The SDK and CLI can query, edit and validate IFC data directly.

## Choose Your Approach

| I need to… | Start here |
|------------|------------|
| Read properties in a Node script | [Headless SDK setup](developer-workflows.md#first-useful-result) |
| Run checks in a terminal or CI | [CLI toolkit](cli.md) |
| Edit, export and verify an IFC file | [Edit a copy](developer-workflows.md#edit-a-copy-and-verify-it) |
| Add up slab volumes | [Slab volumes](developer-workflows.md#add-up-slab-volumes) |
| Show a file, cancel, pick and replace it | [Browser page](#2-or-add-to-existing-project) |
| Show several files together | [Shared scene](federation.md#draw-several-files-in-one-scene) |
| Integrate meshes into my engine | [Geometry](geometry.md), [Three.js](../tutorials/threejs-integration.md) or [Babylon.js](../tutorials/babylonjs-integration.md) |
| Expose model processing over HTTP | [Cancellable Node example](developer-workflows.md#a-cancellable-local-service) or [native Rust server](server.md) |
| Start from a minimal parser project | `npx create-ifc-lite my-app --template basic` |

The [developer workflows guide](developer-workflows.md) includes a verified real model, complete scripts, expected results, lifecycle and capability contracts. The browser and server integration paths below build on those packages.

## Option 1: Client-Side Parsing

Process IFC files entirely in the browser using WebAssembly.

### 1. Create a New Project

=== "React + WebGPU"

    ```bash
    npx create-ifc-lite my-viewer --template react
    cd my-viewer
    npm ci
    npm run dev
    ```

=== "Three.js (WebGL)"

    ```bash
    npx create-ifc-lite my-viewer --template threejs
    cd my-viewer
    npm ci
    npm run dev
    ```

=== "Babylon.js (WebGL)"

    ```bash
    npx create-ifc-lite my-viewer --template babylonjs
    cd my-viewer
    npm ci
    npm run dev
    ```

The scaffolder writes `package-lock.json` after resolving the complete dependency set and checking peer requirements. Commit that lockfile and use `npm ci` to install the same versions.

Open the URL Vite prints (`http://localhost:5173` by default) and drag an IFC file onto the viewer.

!!! tip "No WebGPU? Use Three.js or Babylon.js"
    The `threejs` and `babylonjs` templates use WebGL, which works in all modern browsers. See the [Three.js](../tutorials/threejs-integration.md) and [Babylon.js](../tutorials/babylonjs-integration.md) integration guides for details.

### 2. Or Add to Existing Project

Written for release 20.1.0 (`@ifc-lite/parser` 11.10.0, `@ifc-lite/geometry`
12.1.4, `@ifc-lite/renderer` 9.8.0, `@ifc-lite/wasm` 20.1.0).

```bash
npm install @ifc-lite/parser @ifc-lite/geometry @ifc-lite/renderer @ifc-lite/wasm
npm install -D vite typescript
mkdir -p public
cp node_modules/@ifc-lite/wasm/pkg/ifc-lite_bg.wasm public/ifc-lite_bg.wasm
```

Use a WebGPU browser on localhost or HTTPS. This Vite configuration builds
the bundled geometry worker as an ES module on both Vite 7 and Vite 8. Copy
the matching binary again after each upgrade. The page below expects the site
at the origin root.

```typescript
// vite.config.ts
import { defineConfig } from 'vite';

export default defineConfig({
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@ifc-lite/wasm', '@ifc-lite/geometry'] },
});
```

```html
<!-- index.html -->
<!doctype html>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<label>Open STEP IFC <input type="file" accept=".ifc"></label>
<button disabled>Cancel</button>
<p role="status"></p>
<output></output>
<main></main>
<script type="module" src="/main.ts"></script>
```

```typescript
// main.ts
import { parseModel } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { Renderer } from '@ifc-lite/renderer';
import initWasm from '@ifc-lite/wasm';

const input = document.querySelector('input')!;
const cancel = document.querySelector('button')!;
const statusLine = document.querySelector('p')!;
const selection = document.querySelector('output')!;
const host = document.querySelector('main')!;
const wasm = new URL('/ifc-lite_bg.wasm', location.href).href;
const omit = new Set(['IFCSPACE', 'IFCSPATIALZONE', 'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVIRTUALELEMENT']);
let active: AbortController | undefined;
let view: Renderer | undefined;
let click = 0;

function clear(message: string) {
  active?.abort();
  active = undefined;
  click++;
  host.replaceChildren();
  view?.destroy();
  view = undefined;
  cancel.disabled = true;
  selection.textContent = '';
  statusLine.textContent = message;
}

cancel.onclick = () => clear('Cancelled');
window.addEventListener('pagehide', () => clear(''));
input.onchange = () => { const f = input.files?.[0]; input.value = ''; if (f) void show(f); };

async function show(file: File) {
  clear('Reading ' + file.name);
  active = new AbortController();
  const { signal } = active;
  cancel.disabled = false;
  let engine: GeometryProcessor | undefined;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    if (bytes[0] === 80 && bytes[1] === 75) throw new Error('Unzip the IFC first');
    const { store, report } = await parseModel(bytes, {
      onProgress: ({ phase, percent }) => { if (!signal.aborted) statusLine.textContent = phase + ' ' + Math.round(percent) + '%'; },
    });
    signal.throwIfAborted();
    if (report.completeness !== 'complete') throw new Error('Incomplete or unknown record scan');
    statusLine.textContent = 'Loading geometry engine';
    await initWasm({ module_or_path: wasm });
    signal.throwIfAborted();
    engine = new GeometryProcessor({ enableInstancing: false });
    await engine.init();
    signal.throwIfAborted();
    const parts: MeshData[] = [];
    let finished = false;
    for await (const event of engine.processAdaptive(bytes, { signal, wasmUrls: { wasm } })) {
      signal.throwIfAborted();
      if (event.type === 'unitRefused') throw new Error('Unusable length unit');
      if (event.type === 'batch') {
        for (const m of event.meshes) {
          if (isPlacedGeometryClass(geometryClassOf(m)) && !omit.has((m.ifcType || store.entities.getTypeName(m.expressId)).toUpperCase())) parts.push(m);
        }
        statusLine.textContent = 'Preparing ' + parts.length + ' parts';
      }
      if (event.type === 'complete') {
        if (event.skippedHungElements) throw new Error('Geometry skipped some elements');
        if (event.diagnostics) console.warn(event.diagnostics);
        finished = true;
      }
    }
    signal.throwIfAborted();
    if (!finished || !parts.length) throw new Error('No placed parts to show. Check the contents and the length unit of the file');
    const canvas = document.createElement('canvas');
    canvas.width = 800; canvas.height = 600;
    host.append(canvas);
    const renderer = new Renderer(canvas);
    view = renderer;
    await renderer.init();
    signal.throwIfAborted();
    if (!renderer.loadGeometry(parts).ok) throw new Error('GPU upload failed');
    renderer.fitToView();
    if (!renderer.renderWithResult()) throw new Error('The picture was not drawn. Choose the file again');
    cancel.disabled = true;
    statusLine.textContent = parts.length + ' parts shown. Some parts may be missing.';
    canvas.onclick = async e => {
      const ticket = ++click;
      const rect = canvas.getBoundingClientRect();
      try {
        const hit = await renderer.pick(e.clientX - rect.left, e.clientY - rect.top);
        if (signal.aborted || ticket !== click) return;
        if (!hit) { selection.textContent = 'No hit'; return; }
        const id = hit.expressId;
        const floor = store.spatialHierarchy?.elementToStorey.get(id);
        const label = (n: number) => '#' + n + ' ' + (store.entities.getName(n) || '(unnamed)');
        selection.textContent = store.entities.getTypeName(id) + ' ' + label(id) + ' · ' + (floor === undefined ? 'Unknown storey' : label(floor));
      } catch (error) { if (!signal.aborted && ticket === click) selection.textContent = String(error); }
    };
  } catch (error) {
    if (!signal.aborted) clear('Could not show ' + file.name + ' — ' + String(error));
  } finally { engine?.dispose(); }
}
```

Run `npx vite`. Select a plain `.ifc`. Click after the picture appears, or choose another file at any time.

- **What it checks:** STEP envelope and complete record scan (`parseModel`), `skippedHungElements`, an unusable length unit (`unitRefused` for larger files; small ones end without placed parts), non-empty placed building geometry (`isPlacedGeometryClass`), GPU upload outcome, that the first picture was sent to the GPU (`renderWithResult`), and latest-click ordering after upload completes. Replacing canvas and renderer avoids `loadGeometry` appending onto a prior scene or an empty upload keeping old meshes. `enableInstancing: false` delivers repeated parts in `event.meshes` (at higher memory cost); use `selectModelMeshes` only for a type-library browser. The renderer applies `mesh.origin`.
- **Cancelling:** when you cancel or pick another file, the old view is cleared and **the result is thrown away**; a file read or synchronous step can still finish in the background, and a cancelled stream can end normally.
- **What it does not check:** whether every product in the file produced geometry.

### Check a production build

Run `npx vite build` then `npx vite preview` with both a small and a large
file. Confirm the worker loads as JavaScript and `/ifc-lite_bg.wasm` returns
the binary with `application/wasm` (an HTML fallback with status 200 is a
failure). For a subdirectory, set Vite's `base` and put the same prefix in the
engine URL (`initWasm` sets the main-thread URL; `wasmUrls` sets the worker
pool URL). On failure, show the error, clear the view, and fix the deployment
before retrying. In a component, call `clear('')` on unmount and remove page
listeners.

### 3. Add Camera Controls

Optional. Add `setupCameraControls(canvas, renderer)` after the first render in `show` and include this function in `main.ts`.

```typescript
function setupCameraControls(canvas: HTMLCanvasElement, renderer: Renderer) {
  const camera = renderer.getCamera();
  
  let isDragging = false;
  let isPanning = false;
  let lastX = 0;
  let lastY = 0;

  // Mouse down - start drag
  canvas.addEventListener('mousedown', (e) => {
    isDragging = true;
    isPanning = e.button === 1 || e.button === 2 || e.shiftKey; // Middle/right click or shift = pan
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.style.cursor = isPanning ? 'move' : 'grabbing';
  });

  // Mouse move - orbit or pan
  canvas.addEventListener('mousemove', (e) => {
    if (!isDragging) return;

    const deltaX = e.clientX - lastX;
    const deltaY = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;

    if (isPanning) {
      camera.pan(deltaX, deltaY);
    } else {
      camera.orbit(deltaX, deltaY);
    }

    renderer.render();
  });

  // Mouse up - stop drag
  canvas.addEventListener('mouseup', () => {
    isDragging = false;
    isPanning = false;
    canvas.style.cursor = 'grab';
  });

  // Mouse leave - stop drag
  canvas.addEventListener('mouseleave', () => {
    isDragging = false;
    isPanning = false;
  });

  // Scroll wheel - zoom
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    
    // Zoom towards mouse position
    camera.zoom(e.deltaY, false, mouseX, mouseY, canvas.width, canvas.height);
    renderer.render();
  });

  // Prevent context menu on right-click
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  // Set initial cursor
  canvas.style.cursor = 'grab';
}
```

**Camera Methods:**

| Method | Description |
|--------|-------------|
| `camera.orbit(dx, dy)` | Rotate around target (left-drag) |
| `camera.pan(dx, dy)` | Pan the view (shift+drag or middle-click) |
| `camera.zoom(delta, false, x, y, w, h)` | Zoom towards mouse position (scroll wheel) |
| `camera.zoom(delta, false, x, y, w, h, false, point)` | Zoom in toward a picked surface point (e.g. `renderer.raycastScene(x, y)?.intersection.point`): approaches it and stops short instead of passing through |
| `camera.fitToBounds(min, max)` | Fit camera to bounding box |
| `camera.setPresetView('top')` | Set preset view: 'top', 'front', 'left', etc. |
| `camera.frameBounds(min, max, 500)` | Animated zoom to fit (with duration in ms) |

## Option 2: Server + Client

Process IFC files on a high-performance Rust server with intelligent caching.

### 1. Start the Server

```bash
# Using Docker
docker run -p 3001:8080 ghcr.io/ltplus-ag/ifc-lite-server

# Or using the native binary (it listens on 8080 unless PORT is set)
PORT=3001 npx @ifc-lite/server-bin

# Or scaffold a server project: Docker (server) or native binary (server-native)
npx create-ifc-lite my-backend --template server
npx create-ifc-lite my-backend --template server-native
```

### 2. Connect from Client

```bash
npm install @ifc-lite/server-client @ifc-lite/renderer parquet-wasm apache-arrow
```

`parquet-wasm` and `apache-arrow` are optional peer dependencies of the server client; `parseParquet()` throws without them.
For complete client setup, Parquet downloads, streaming batches, and mapping server meshes (`snake_case`) into `@ifc-lite/renderer`, see the [Server Guide](server.md).

## Understanding the Data

### Entity Index

`store.entityIndex.byType` uses exact STEP names. An `IFCWALL` lookup
misses `IFCWALLSTANDARDCASE` and `IFCWALLELEMENTEDCASE`. Use the
[SDK query](developer-workflows.md#first-useful-result) to include descendants,
and `store.entityIndex.byId.get(id)` to look up one record by EXPRESS ID.

Storeys are not direct children of `IfcProject` (the tree is
`Project -> Site -> Building -> Storey`, with `SpatialNode.type` as a numeric
`IfcTypeEnum` keyed by `expressId`). Use `store.spatialHierarchy?.elementToStorey`
for parts and elements in rooms, and keep storey IDs even when two storeys
have the same elevation.

### On-Demand Properties

The [wall script](developer-workflows.md#edit-a-copy-and-verify-it) reads each
property on the element and only then on its type. Use the [parser's
on-demand readers](parsing.md) for a source-only store.

## Working with IFC5 (IFCX)

IFClite natively supports the new IFC5 JSON-based format:

```typescript
import { parseAuto } from '@ifc-lite/parser';
import { parseIfcx, detectFormat } from '@ifc-lite/ifcx';

// Auto-detect format
const result = await parseAuto(buffer);

if (result.format === 'ifcx') {
  // IFC5 file (result.data is IfcxParseResult)
  console.log('IFC5 with', result.meshes.length, 'pre-tessellated meshes');
} else {
  // IFC STEP file (result.data is IfcDataStore)
  console.log('IFC with', result.data.entityCount, 'entities');
}

// Or parse IFCX directly
const format = detectFormat(buffer);
if (format === 'ifcx') {
  const ifcxResult = await parseIfcx(buffer, {
    onProgress: ({ phase, percent }) => console.log(`${phase}: ${percent}%`)
  });

  // IFC5 uses ECS composition - entities have components
  console.log(`Entities: ${ifcxResult.entityCount}`);
  console.log(`Meshes: ${ifcxResult.meshes.length}`);

  // Pre-tessellated USD geometry
  for (const mesh of ifcxResult.meshes) {
    console.log(`Mesh for entity #${mesh.expressId}: ${mesh.ifcType}`);
  }
}
```

## Rendering

### Basic Rendering

Use the [complete page above](#2-or-add-to-existing-project) for loading,
rendering and picking. The [shared scene](federation.md#draw-several-files-in-one-scene)
shows how to place meshes in another engine.

### Selection and Picking

Pass canvas-relative CSS pixels to `renderer.pick`. Keep the load and click
checks above even for misses. A null result can also mean the scene changed.
When present, `hit.geometryItemId` narrows the pick to the specific
`IfcRepresentationItem` surface; see the [Rendering Guide](rendering.md).

### Visibility Control

Pass `hiddenIds`, `isolatedIds`, or `selectedIds` as sets of entity IDs to
`renderer.render`. Retain those sets for every redraw and reset them on file
replacement:

```typescript
// Each call uses only the sets you pass to it, so pass hiddenIds every time
const hiddenIds = new Set([456]);
renderer.render({ hiddenIds });
renderer.render({ hiddenIds, isolatedIds: new Set([123]) }); // only 123
renderer.render({ hiddenIds, isolatedIds: null }); // all but 456
renderer.render({
  hiddenIds: new Set([100, 101]),
  isolatedIds: new Set([200, 201, 202]),
  selectedIds: new Set([200]),
});
```

!!! tip "Basket Isolation in the Viewer App"
    The viewer app provides an interactive **basket** for building isolation sets incrementally. Use `I` to isolate, `=` or `+` to add, and `-` to remove entities. Cmd/Ctrl+Click to multi-select, then use basket shortcuts on the whole selection. See the [Rendering Guide](rendering.md#basket-isolation-viewer-app) for details.

## Data Flow Diagram

```mermaid
sequenceDiagram
    participant User
    participant Client
    participant Server
    participant Cache

    alt Client-Side Parsing
        User->>Client: Load IFC file
        Client->>Client: Parse with WASM
        Client->>Client: Extract geometry
        Client->>Client: Render with WebGPU
    end

    alt Server-Side Parsing
        User->>Client: Load IFC file
        Client->>Client: Compute SHA-256 hash
        Client->>Server: Check cache (hash)
        alt Cache Hit
            Server->>Cache: Fetch cached result
            Cache-->>Server: Parquet data
            Server-->>Client: Cached geometry
        else Cache Miss
            Client->>Server: Upload IFC
            Server->>Server: Parse (parallel)
            Server->>Cache: Store result
            Server-->>Client: Parquet geometry
        end
        Client->>Client: Render with WebGPU
    end
```

## Error Handling

```typescript
import { parseModel } from '@ifc-lite/parser';
import { IfcServerClient, IfcServerError } from '@ifc-lite/server-client';

try {
  const { report } = await parseModel(buffer);
  if (report.completeness !== 'complete') throw new Error('Check record coverage');
} catch (error) {
  if (error instanceof Error) {
    console.error('Parse error:', error.message);
  } else {
    throw error;
  }
}

// Server client errors
const client = new IfcServerClient({ baseUrl: 'http://localhost:3001' });

try {
  const result = await client.parseParquet(file);
} catch (error) {
  // A non-2xx answer is an IfcServerError: branch on its stable `code` (or `status`).
  if (error instanceof IfcServerError && error.code === 'REQUEST_TIMEOUT') {
    console.error('Server timeout - try streaming for large files');
  } else if (error instanceof IfcServerError && error.code === 'FILE_TOO_LARGE') {
    console.error('File too large - increase MAX_FILE_SIZE_MB on server');
  } else {
    throw error;
  }
}
```

## Performance Tips

### Client-Side

1. Use `parseModel` for validated input. Reserve `parseColumnar` for deliberate recovery.
2. **Use Web Workers** - Import from `@ifc-lite/parser/browser` for non-blocking parsing
3. **Track progress** - Use `onProgress` callback with `parseModel` and show the phase

### Server-Side

1. **Enable caching** - Same file = instant response on repeat loads
2. **Use Parquet format** - smaller payloads than JSON (see [Performance](performance.md))
3. **Stream large files** - Two options for progressive loading:
    - `parseStream()` - Async iterator pattern, JSON batches
    - `parseParquetStream()` - Callback pattern, Parquet format (recommended for best compression)
4. **Check cache first** - Client SDK automatically checks before upload

## Next Steps

- [Three.js Integration](../tutorials/threejs-integration.md) - Use IFC-Lite with Three.js (WebGL)
- [Babylon.js Integration](../tutorials/babylonjs-integration.md) - Use IFC-Lite with Babylon.js (WebGL)
- [Server Guide](server.md) - Deep dive into server architecture
- [Parsing Guide](parsing.md) - Advanced parsing options
- [Geometry Guide](geometry.md) - Geometry processing details
- [Rendering Guide](rendering.md) - WebGPU rendering features
- [Query Guide](querying.md) - Query entities and properties
- [Federation Guide](federation.md) - Multi-model loading and coordination
- [BCF Guide](bcf.md) - BIM Collaboration Format for topic tracking
- [IDS Guide](ids.md) - Information Delivery Specification for validation
- [2D Drawing Guide](drawing-2d.md) - Generate 2D drawings from models
- [Mutations Guide](mutations.md) - Programmatic model modifications
