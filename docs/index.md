# IFClite Documentation

<div class="grid cards" markdown>

-   :material-rocket-launch:{ .lg .middle } __Get Started__

    ---

    Create a project with `create-ifc-lite` or parse your first IFC file in under 5 minutes.

    [:octicons-arrow-right-24: Quick Start](guide/quickstart.md)

-   :material-cube-outline:{ .lg .middle } __Three.js & Babylon.js__

    ---

    Use IFClite with Three.js or Babylon.js. WebGL, no WebGPU required.

    [:octicons-arrow-right-24: Three.js](tutorials/threejs-integration.md) · [:octicons-arrow-right-24: Babylon.js](tutorials/babylonjs-integration.md)

-   :material-server:{ .lg .middle } __Server Setup__

    ---

    Rust server with caching and parallel processing for teams and large files.

    [:octicons-arrow-right-24: Server Guide](guide/server.md)

-   :material-monitor:{ .lg .middle } __Build for Desktop__

    ---

    Build your own native Tauri app on the packages for offline use, large files, and multi-threaded performance.

    [:octicons-arrow-right-24: Building for Desktop](guide/desktop.md)

-   :material-puzzle-outline:{ .lg .middle } __Extensions & Flavors__

    ---

    Install sandboxed extensions, bundle them into switchable flavors, or have the AI author one for you.

    [:octicons-arrow-right-24: Extensions](guide/extensions.md) · [:octicons-arrow-right-24: Flavors](guide/flavors.md) · [:octicons-arrow-right-24: Privacy](guide/privacy.md)

</div>

## What is IFClite?

**IFClite** is an open-source toolkit for working with IFC (Industry Foundation Classes) files. It runs in the browser or on a server, and the packages let you build your own native desktop app.

**What you can do with it:**

- **View 3D models** in the browser with a WebGPU renderer
- **Use your own 3D engine** - parse IFC geometry and render it with Three.js, Babylon.js, or any WebGL engine
- **Extract data** like properties, quantities, relationships, and spatial structure
- **Validate models** against IDS (Information Delivery Specification) rules
- **Generate 2D drawings** like floor plans, sections, and elevations from 3D models
- **Collaborate** with BCF support for topics, viewpoints, and comments
- **Export** to IFC (STEP and IFCX), glTF/GLB, OBJ, CSV, JSON, JSON-LD, GeoParquet, Rhino 3DM, USD, CityJSON, and HBJSON/DFJSON
- **Work with multiple models** at once with federated selection and visibility
- **Automate from the terminal** with the [ifc-lite CLI](guide/cli.md), including an MCP server for AI assistants

Supports **IFC2X3, IFC4, and IFC4X3** (STEP) plus **IFC5 (IFCX)** JSON. Open source under MPL-2.0.

## Choose Your Setup

Not sure how to use IFClite? This diagram helps you pick:

```mermaid
flowchart TD
    Start[I want to work with IFC files] --> Q1{Do I need 3D viewing?}
    Q1 -->|No, just data| Parser["Use @ifc-lite/sdk (scripts) or @ifc-lite/parser (pipelines)"]
    Q1 -->|Yes| Q2{Do I already have a 3D engine?}
    Q2 -->|Yes, Three.js or Babylon.js| Integration[Use @ifc-lite/geometry + your engine]
    Q2 -->|No, start fresh| Q3{Where will it run?}
    Q3 -->|Browser| WebGPU["Use the built-in WebGPU viewer"]
    Q3 -->|Desktop| Tauri["Build your own Tauri desktop app"]
    Q3 -->|Server for my team| Server["Set up the Rust server"]
```

| Setup | Best for | Getting started |
|-------|----------|-----------------|
| **Browser (WebGPU)** | Viewing and inspecting models, client-side only | [Quick Start](guide/quickstart.md) |
| **Three.js** | Adding IFC to an existing Three.js app (WebGL) | [Three.js Tutorial](tutorials/threejs-integration.md) |
| **Babylon.js** | Adding IFC to an existing Babylon.js app (WebGL) | [Babylon.js Tutorial](tutorials/babylonjs-integration.md) |
| **Server** | Teams, large files (100 MB+), caching for repeat access | [Server Guide](guide/server.md) |
| **Build for Desktop** | Your own offline native app, very large files (500 MB+), multi-threading | [Building for Desktop](guide/desktop.md) |

## Quick Examples

=== "Parse an IFC file"

    ```bash
    npx create-ifc-lite my-app
    cd my-app && npm ci && npm run parse ./model.ifc
    ```

    Or in your own code:

    ```typescript
    import { parseModel } from '@ifc-lite/parser';

    const { store, report } = await parseModel(buffer);
    if (report.completeness !== 'complete') {
      throw new Error(`Incomplete IFC scan (${report.completeness})`);
    }
    console.log(`Found ${store.entityCount} entities`);
    ```

=== "3D viewer (WebGPU)"

    ```bash
    npx create-ifc-lite my-viewer --template react
    cd my-viewer && npm ci && npm run dev
    ```

    Or set it up manually (on Vite 7, add the [worker and WASM config](guide/quickstart.md#2-or-add-to-existing-project)):

    ```typescript
    import { parseModel } from '@ifc-lite/parser';
    import { GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
    import { geometryClassOf, isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
    import { Renderer } from '@ifc-lite/renderer';

    const { store, report } = await parseModel(buffer);
    if (report.completeness !== 'complete') {
      throw new Error(`Incomplete IFC scan (${report.completeness})`);
    }

    // Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
    const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
    const meshes: MeshData[] = [];
    const geometry = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes
    try {
      await geometry.init();
      for await (const event of geometry.processAdaptive(new Uint8Array(buffer))) {
        if (event.type === 'unitRefused') throw new Error('Unusable length unit');
        if (event.type === 'batch') {
          // Placed building parts only, without type geometry
          meshes.push(...event.meshes.filter((m) =>
            isPlacedGeometryClass(geometryClassOf(m)) && !notBuilt.includes(m.ifcType ?? '')));
        }
        if (event.type === 'complete' && event.skippedHungElements) {
          throw new Error('Geometry skipped some elements');
        }
      }
    } finally {
      geometry.dispose();
    }
    if (meshes.length === 0) throw new Error('No placed building geometry');

    const renderer = new Renderer(canvas);
    await renderer.init();
    if (!renderer.loadGeometry(meshes).ok) throw new Error('GPU upload failed');
    renderer.fitToView();
    if (!renderer.renderWithResult()) throw new Error('The picture was not drawn');
    ```

    Call `loadGeometry` once per renderer; create a new `Renderer` to open another file.

=== "Three.js / Babylon.js"

    ```bash
    npx create-ifc-lite my-viewer --template threejs     # Three.js
    npx create-ifc-lite my-viewer --template babylonjs    # Babylon.js
    ```

    These templates include a working viewer. See the full tutorials:

    - [Three.js Integration](tutorials/threejs-integration.md)
    - [Babylon.js Integration](tutorials/babylonjs-integration.md)

=== "Server backend"

    ```bash
    # Quick local run (listens on port 8080 unless PORT is set)
    PORT=3001 npx @ifc-lite/server-bin

    # Production (Docker)
    docker run -p 3001:8080 -v ifc-cache:/app/cache ghcr.io/ltplus-ag/ifc-lite-server

    # Or scaffold a server project
    npx create-ifc-lite my-backend --template server
    cd my-backend && npm ci && npm run server:start
    ```

    ```typescript
    import { isPlacedGeometryClass } from '@ifc-lite/geometry/geometry-class';
    import { IfcServerClient, type MeshData as ServerMeshData } from '@ifc-lite/server-client';

    const client = new IfcServerClient({ baseUrl: 'https://your-server.com' });

    // Caches automatically, skips upload if the file was processed before
    const result = await client.parseParquet(file);

    // Server meshes use snake_case fields; map them to the renderer's MeshData.
    // Keep `origin`: positions are relative to it (position in the mesh frame = origin + position).
    const toRendererMesh = (m: ServerMeshData) => ({
      expressId: m.express_id,
      ifcType: m.ifc_type,
      // parseStream() and parse() deliver plain number lists in 20.1.0, the renderer needs typed ones
      positions: m.positions instanceof Float32Array ? m.positions : new Float32Array(m.positions),
      normals: m.normals instanceof Float32Array ? m.normals : new Float32Array(m.normals),
      indices: m.indices instanceof Uint32Array ? m.indices : new Uint32Array(m.indices),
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

    if (!renderer.loadGeometry(result.meshes.filter(isBuilt).map(toRendererMesh)).ok) {
      throw new Error('GPU upload failed');
    }
    ```

    For large files, draw the parts while the server works. This replaces the
    `parseParquet()` call and the last line above. Both together would draw the
    building twice. For Parquet-compressed batches instead of JSON SSE, use
    `client.parseParquetStream(file, (batch) => ...)` (see the
    [Server Guide](guide/server.md#parseparquetstream)).

    ```typescript
    for await (const event of client.parseStream(file)) {
      if (event.type === 'error') {
        throw new Error(event.code ? `${event.code}: ${event.message}` : event.message);
      }
      if (event.type === 'batch') {
        if (!renderer.addMeshes(event.meshes.filter(isBuilt).map(toRendererMesh), true).ok) {
          throw new Error('GPU upload failed');
        }
      }
    }
    ```

## What Do I Install?

You don't need all packages. Here's what to grab for common tasks:

| I want to... | Packages |
|--------------|----------|
| Parse / query / edit in a script | `@ifc-lite/sdk` (`openModel`) |
| Open STEP in your own pipeline | `@ifc-lite/parser` (`parseModel`) |
| View a 3D model (WebGPU) | + `@ifc-lite/geometry` + `@ifc-lite/renderer` |
| Use Three.js or Babylon.js | + `@ifc-lite/geometry` (you handle the rendering) |
| Query a store you already parsed | `@ifc-lite/query` |
| Validate against IDS rules | + `@ifc-lite/ids` |
| Generate 2D drawings | + `@ifc-lite/drawing-2d` |
| Export to glTF / IFC / GeoParquet | CLI `ifc-lite export --format …`; Apache Parquet tables use `ParquetExporter` from `@ifc-lite/export` |
| Connect to a server backend | + `@ifc-lite/server-client` (+ `parquet-wasm` + `apache-arrow` for Parquet) |

> More: [TypeScript API Reference](api/typescript.md) · [Rust API Reference](api/rust.md) · [CLI Toolkit](guide/cli.md)

## Browser Support

The built-in WebGPU renderer needs a browser with WebGPU: Chrome 113+, Edge 113+, Firefox 141+ (Windows; other platforms in later releases), Safari 26+.

Three.js and Babylon.js integrations work with WebGL and don't require WebGPU. See [Browser Requirements](guide/browser-requirements.md) for details.

## Next Steps

<div class="grid cards" markdown>

-   [:material-download: __Installation__](guide/installation.md)

    npm, Cargo, Docker, or create-ifc-lite

-   [:material-play: __Quick Start__](guide/quickstart.md)

    Parse your first IFC file

-   [:material-cube-outline: __Three.js Tutorial__](tutorials/threejs-integration.md)

    Build an IFC viewer with Three.js

-   [:material-server: __Server Guide__](guide/server.md)

    Set up server-based processing

-   [:material-monitor: __Building for Desktop__](guide/desktop.md)

    Build your own native app for large files

-   [:material-school: __Build a Viewer__](tutorials/building-viewer.md)

    Step-by-step viewer tutorial

-   [:material-layers-triple: __Federation__](guide/federation.md)

    Load multiple models at once

-   [:material-speedometer: __Performance__](guide/performance.md)

    Benchmarks, bundle size, and optimization details

-   [:material-cog: __Architecture__](architecture/overview.md)

    How IFClite works under the hood

</div>
