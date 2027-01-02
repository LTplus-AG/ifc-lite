# Building a Viewer

Step-by-step tutorial for building a complete IFC viewer.

## Overview

In this tutorial, you'll build a fully functional IFC viewer with:

- File loading
- 3D rendering
- Navigation controls
- Entity selection
- Property display

```mermaid
flowchart LR
    subgraph UI["User Interface"]
        Upload["File Upload"]
        Canvas["3D Canvas"]
        Props["Properties Panel"]
    end

    subgraph Core["Core Components"]
        Parser["parseModel"]
        Renderer["Renderer"]
        Query["Query"]
    end

    Upload --> Parser
    Parser --> Renderer
    Renderer --> Canvas
    Canvas --> Query
    Query --> Props
```

## Project Setup

### 1. Create Project

To skip the manual setup, `npx create-ifc-lite my-ifc-viewer --template react`
scaffolds a React + Vite WebGPU viewer. This tutorial builds the same pieces by
hand on a plain Vite project:

```bash
# Create new project
mkdir my-ifc-viewer
cd my-ifc-viewer

# Initialize with Vite + TypeScript
npm create vite@latest . -- --template vanilla-ts

# Install dependencies
npm install @ifc-lite/parser @ifc-lite/geometry @ifc-lite/renderer @ifc-lite/query
```

### 2. Project Structure

```
my-ifc-viewer/
├── src/
│   ├── main.ts           # Entry point
│   ├── viewer.ts         # Viewer class
│   ├── ui.ts             # UI components
│   └── style.css         # Styles
├── index.html
├── vite.config.ts
└── package.json
```

The WASM binary ships inside the `@ifc-lite/wasm` package and is resolved by
the bundler; you do not need to copy it into `public/`.

### 3. Vite Configuration

The COOP/COEP headers enable `SharedArrayBuffer` for the geometry worker
pool, and the ES worker format matches the ES-module workers the packages
ship:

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

### 4. HTML Setup

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>IFC Viewer</title>
  <link rel="stylesheet" href="/src/style.css">
</head>
<body>
  <div id="app">
    <header>
      <input type="file" id="file-input" accept=".ifc">
      <span id="status">Ready</span>
    </header>
    <main>
      <canvas id="viewer"></canvas>
      <aside id="properties"></aside>
    </main>
  </div>
  <script type="module" src="/src/main.ts"></script>
</body>
</html>
```

### 5. Base Styles

```css
/* src/style.css */
* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: system-ui, sans-serif;
  background: #1a1a1a;
  color: #fff;
}

#app {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

header {
  padding: 1rem;
  background: #2a2a2a;
  display: flex;
  gap: 1rem;
  align-items: center;
}

main {
  flex: 1;
  display: flex;
  overflow: hidden;
}

#viewer {
  flex: 1;
}

#properties {
  width: 300px;
  background: #2a2a2a;
  padding: 1rem;
  overflow-y: auto;
}
```

## Building the Viewer

### Step 1: Viewer Class

Create the main viewer class:

```typescript
// src/viewer.ts
import { parseModel, type IfcDataStore, extractPropertiesOnDemand } from '@ifc-lite/parser';
import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
import { Renderer, type RenderOptions } from '@ifc-lite/renderer';

export class IfcViewer {
  private canvas: HTMLCanvasElement;
  private geometry: GeometryProcessor;
  private renderer: Renderer;
  private dataStore: IfcDataStore | null = null;
  private buffer: Uint8Array | null = null;
  private animationId: number | null = null;
  private listeners = new AbortController();
  // Visibility and selection state. RenderOptions apply to one render() call,
  // so the loop passes them on every frame.
  renderOptions: RenderOptions = {};

  // Plain field, not a `constructor(private canvas)` parameter property: the
  // Vite template enables `erasableSyntaxOnly`, which rejects those.
  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.geometry = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes
    this.renderer = new Renderer(canvas);
  }

  async init(): Promise<void> {
    await this.renderer.init();
    await this.geometry.init();
    this.setupControls();
  }

  async loadFile(file: File): Promise<{ entityCount: number }> {
    const arrayBuffer = await file.arrayBuffer();
    this.buffer = new Uint8Array(arrayBuffer);

    // Parse data model (entities, properties, relationships) and check scan completeness
    const { store, report } = await parseModel(this.buffer, {
      onProgress: ({ phase, percent }) => {
        this.onProgress?.(`${phase}: ${percent}%`);
      }
    });
    if (report.completeness !== 'complete') {
      throw new Error(`Incomplete IFC scan (${report.completeness})`);
    }
    this.dataStore = store;

    // Process geometry. To show it while it loads, filter each batch and call
    // this.renderer.addMeshes(batch, true) inside the loop instead.
    const meshes: MeshData[] = [];
    for await (const event of this.geometry.processAdaptive(this.buffer)) {
      if (event.type === 'unitRefused') throw new Error('Unusable length unit');
      if (event.type === 'batch') meshes.push(...event.meshes);
      if (event.type === 'complete' && event.skippedHungElements) {
        throw new Error('Geometry skipped some elements');
      }
    }

    // Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
    const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
    const model = meshes.filter((m) => // placed building parts only, without type geometry
      isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? ''));
    if (model.length === 0) throw new Error('No placed building geometry');

    // Load into renderer
    if (!this.renderer.loadGeometry(model).ok) throw new Error('GPU upload failed');
    this.renderer.fitToView();
    
    // Start render loop
    this.startRenderLoop();

    return { entityCount: this.dataStore.entityCount };
  }

  private startRenderLoop(): void {
    const animate = () => {
      this.renderer.render(this.renderOptions);
      this.animationId = requestAnimationFrame(animate);
    };
    animate();
  }

  private setupControls(): void {
    // The renderer adds no input listeners of its own: wire navigation to the camera.
    const camera = this.renderer.getCamera();
    let drag: { x: number; y: number; button: number } | null = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, button: e.button };
    });
    window.addEventListener('pointerup', () => { drag = null; }, { signal: this.listeners.signal });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.x = e.clientX;
      drag.y = e.clientY;
      if (drag.button === 0) camera.orbit(dx, dy); // left drag orbits
      else camera.pan(dx, dy);                       // other buttons pan
    });
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      camera.zoom(e.deltaY, false, e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
    }, { passive: false });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

    // Click to select
    this.canvas.addEventListener('click', async (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      // pick() resolves to a PickResult or null. Besides `expressId` (the
      // product), a hit may carry `geometryItemId`, the representation item
      // the clicked surface was built from. See the rendering guide.
      const hit = await this.renderer.pick(x, y);
      if (hit) {
        this.onSelect?.(hit.expressId);
      } else {
        this.onSelect?.(null);
      }
    });
  }

  // Callbacks
  onProgress?: (message: string) => void;
  onSelect?: (expressId: number | null) => void;

  // Public methods
  getDataStore(): IfcDataStore | null {
    return this.dataStore;
  }

  getRenderer(): Renderer {
    return this.renderer;
  }

  getEntity(expressId: number): any | null {
    if (!this.dataStore) return null;
    const ref = this.dataStore.entityIndex.byId.get(expressId);
    if (!ref) return null;
    // EntityRef only carries {expressId,type,byteOffset,byteLength,lineNumber}.
    // Name and GlobalId come from the store accessors, as QueryResultEntity does.
    return {
      ...ref,
      type: this.dataStore.entities.getTypeName(expressId), // 'IfcWall', not 'IFCWALL'
      name: this.dataStore.entities.getName(expressId),
      globalId: this.dataStore.entities.getGlobalId(expressId),
    };
  }

  getProperties(expressId: number) {
    if (!this.dataStore) return null;
    return extractPropertiesOnDemand(this.dataStore, expressId);
  }

  getModelBounds(): { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null {
    // Get bounds from renderer's scene
    const scene = this.renderer.getScene();
    return scene.getBounds();
  }

  dispose(): void {
    this.listeners.abort();
    if (this.animationId !== null) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
    this.geometry.dispose();
    this.renderer.destroy();
  }
}
```

Call `loadGeometry` once per `Renderer`. To open another file, call `viewer.dispose()`, replace the `<canvas>`, and create a new `IfcViewer` (see [Quick Start](../guide/quickstart.md#2-or-add-to-existing-project) for a full replace-and-cancel example).

### Step 2: UI Components

```typescript
// src/ui.ts
export function updateStatus(message: string): void {
  const status = document.getElementById('status');
  if (status) status.textContent = message;
}

export function updateProgress(percent: number): void {
  updateStatus(`Loading: ${percent.toFixed(0)}%`);
}

export function renderProperties(
  container: HTMLElement,
  expressId: number,
  entity: any,
  propertySets: Array<{ name: string; properties: Array<{ name: string; value: any }> }>
): void {
  container.innerHTML = '';

  // Entity info. Names and values come from the IFC file, which is untrusted
  // input: insert them with textContent, never innerHTML.
  const header = document.createElement('div');
  header.className = 'prop-section';
  const heading = document.createElement('h3');
  heading.textContent = `Entity #${expressId}`;
  header.appendChild(heading);
  for (const [label, value] of [
    ['Type', entity.type],
    ['Name', entity.name || 'N/A'],
    ['GlobalId', entity.globalId],
  ]) {
    const line = document.createElement('p');
    const strong = document.createElement('strong');
    strong.textContent = `${label}: `;
    line.append(strong, String(value));
    header.appendChild(line);
  }
  container.appendChild(header);

  // Property sets
  for (const pset of propertySets) {
    const section = document.createElement('div');
    section.className = 'prop-section';

    const title = document.createElement('h4');
    title.textContent = pset.name;
    section.appendChild(title);

    const table = document.createElement('table');
    for (const prop of pset.properties) {
      const row = document.createElement('tr');
      for (const text of [prop.name, formatValue(prop.value)]) {
        const cell = document.createElement('td');
        cell.textContent = text;
        row.appendChild(cell);
      }
      table.appendChild(row);
    }
    section.appendChild(table);
    container.appendChild(section);
  }
}

function formatValue(value: any): string {
  if (value === null || value === undefined) return 'N/A';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return value.toFixed(2);
  return String(value);
}
```

### Step 3: Main Entry Point

<!-- docs-check: skip -->
```typescript
// src/main.ts
import { IfcViewer } from './viewer';
import { updateStatus, renderProperties } from './ui';
import './style.css';

async function main() {
  // Get elements
  let canvas = document.getElementById('viewer') as HTMLCanvasElement;
  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  const propertiesPanel = document.getElementById('properties') as HTMLElement;

  let viewer: IfcViewer | null = null;
  let used = false;

  async function createViewer(): Promise<IfcViewer> {
    if (viewer) {
      viewer.dispose();
      viewer = null;
      const fresh = document.createElement('canvas');
      fresh.id = 'viewer';
      canvas.replaceWith(fresh);
      canvas = fresh;
    }
    const next = new IfcViewer(canvas);
    next.onProgress = updateStatus; // onProgress delivers a "phase: percent%" string
    next.onSelect = (expressId) => {
      if (expressId) {
        const entity = next.getEntity(expressId);
        const props = next.getProperties(expressId);
        if (entity) {
          renderProperties(propertiesPanel, expressId, entity, props || []);
        }
      } else {
        propertiesPanel.innerHTML = '<p>Click an element to view properties</p>';
      }
    };
    await next.init();
    viewer = next;
    return next;
  }

  // Initialize
  try {
    await createViewer();
    updateStatus('Ready - Drop an IFC file');
  } catch (error) {
    updateStatus('WebGPU not supported');
    console.error(error);
    return;
  }

  // File input handler: replace the viewer and canvas for each new file
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;

    fileInput.disabled = true;
    updateStatus(`Loading ${file.name}...`);
    propertiesPanel.innerHTML = '<p>Click an element to view properties</p>';

    try {
      const active = used || !viewer ? await createViewer() : viewer;
      used = true;
      const result = await active.loadFile(file);
      updateStatus(`Loaded ${result.entityCount} entities`);
    } catch (error) {
      updateStatus('Error loading file');
      console.error(error);
    } finally {
      fileInput.disabled = false;
    }
  });
}

main();
```

### Step 4: Additional Styles

```css
/* Add to style.css */
.prop-section {
  margin-bottom: 1rem;
  padding-bottom: 1rem;
  border-bottom: 1px solid #444;
}

.prop-section h3 {
  color: #4f46e5;
  margin-bottom: 0.5rem;
}

.prop-section h4 {
  color: #888;
  font-size: 0.9rem;
  margin-bottom: 0.5rem;
}

.prop-section p {
  margin: 0.25rem 0;
  font-size: 0.9rem;
}

.prop-section table {
  width: 100%;
  font-size: 0.85rem;
}

.prop-section td {
  padding: 0.25rem 0;
}

.prop-section td:first-child {
  color: #888;
  width: 40%;
}

#file-input {
  padding: 0.5rem;
  background: #4f46e5;
  border: none;
  border-radius: 4px;
  color: white;
  cursor: pointer;
}

#status {
  color: #888;
}
```

## Adding Features

### Keyboard Shortcuts

<!-- docs-check: skip -->
```typescript
// Add to the IfcViewer class in viewer.ts. Then:
//  - call this.setupKeyboardShortcuts() at the end of init()
//  - in the click handler, after pick(): this.selectedId = hit?.expressId ?? null;
private selectedId: number | null = null;
private hiddenIds = new Set<number>();
private isolatedIds: Set<number> | null = null;
private selectedIds = new Set<number>();

private setupKeyboardShortcuts(): void {
  document.addEventListener('keydown', (e) => {
    switch (e.key) {
      case 'f':
        this.renderer.fitToView();
        break;
      case 'h':
        if (this.selectedId) {
          this.hiddenIds.add(this.selectedId);
          this.render();
        }
        break;
      case 'i':
        if (this.selectedId) {
          this.isolatedIds = new Set([this.selectedId]);
          this.render();
        }
        break;
      case 'Escape':
        this.isolatedIds = null;
        this.selectedIds.clear();
        this.render();
        break;
    }
  }, { signal: this.listeners.signal });
}

// The render loop from Step 1 reads renderOptions on every frame.
private render(): void {
  this.renderOptions = {
    hiddenIds: this.hiddenIds,
    isolatedIds: this.isolatedIds,
    selectedIds: this.selectedIds
  };
}
```

### View Presets

<!-- docs-check: skip -->
```typescript
// Add toolbar buttons: in main.ts, inside main(), after `await createViewer()`
const toolbar = document.querySelector('header')!;
const presets = ['front', 'back', 'left', 'right', 'top'] as const;

presets.forEach(preset => {
  const button = document.createElement('button');
  button.textContent = preset;
  button.onclick = () => {
    if (!viewer) return;
    const camera = viewer.getRenderer().getCamera();
    camera.setPresetView(preset, viewer.getModelBounds() ?? undefined);
  };
  toolbar.appendChild(button);
});
```

### Query Integration

```typescript
import { IfcQuery } from '@ifc-lite/query';

// After loading, build a query over the parsed data store
const dataStore = viewer.getDataStore();
if (dataStore) {
  const query = new IfcQuery(dataStore);

  // Find all walls
  const walls = query.walls().execute();
  console.log(`Found ${walls.length} walls`);

  // Isolate external walls (show only these)
  const externalWalls = query
    .walls()
    .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
    .execute();

  const isolatedIds = new Set(externalWalls.map(w => w.expressId));
  viewer.renderOptions = { isolatedIds }; // the render loop applies it every frame
}
```

## Running the Viewer

```bash
# Start development server
npm run dev

# Build for production
npm run build
```

## Next Steps

- [Custom Queries](custom-queries.md) - Advanced querying
- [Extending the Parser](extending-parser.md) - Custom processing
- [API Reference](../api/typescript.md) - Full API docs
