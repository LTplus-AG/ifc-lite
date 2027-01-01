<table align="center">
<tr>
<td valign="top">
<h1>
<img src="https://readme-typing-svg.demolab.com?font=JetBrains+Mono&weight=700&size=48&duration=2000&pause=5000&color=6366F1&vCenter=true&width=300&height=55&lines=IFClite" alt="IFClite">
</h1>
IFC data and geometry tools for developers.
</td>
<td width="120" align="center" valign="middle">
<img src="docs/assets/logo.png" alt="" width="100">
</td>
</tr>
</table>

<p align="center">
  <a href="https://www.ifclite.com/"><img src="https://img.shields.io/badge/🚀_Try_it_Live-ifclite.com-ff6b6b?style=for-the-badge&labelColor=1a1a2e" alt="Try it Live"></a>
</p>

<p align="center">
  <a href="https://github.com/LTplus-AG/ifc-lite/actions"><img src="https://img.shields.io/github/actions/workflow/status/LTplus-AG/ifc-lite/release.yml?branch=main&style=flat-square&logo=github" alt="Build Status"></a>
  <a href="https://github.com/LTplus-AG/ifc-lite/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MPL--2.0-blue?style=flat-square" alt="License"></a>
  <a href="https://www.npmjs.com/package/@ifc-lite/parser"><img src="https://img.shields.io/npm/v/@ifc-lite/parser?style=flat-square&logo=npm&label=parser" alt="npm parser"></a>
  <a href="https://crates.io/crates/ifc-lite-core"><img src="https://img.shields.io/crates/v/ifc-lite-core?style=flat-square&logo=rust&label=core" alt="crates.io"></a>
</p>

---

# IFClite

Parse, view, query, edit, validate, and export IFC files, entirely client-side. A Rust core compiled to WASM does the parsing and geometry, a WebGPU renderer puts it on screen, and modular npm packages let you pick the pieces you need. Geometry uses an exact-arithmetic CSG kernel. CI compares selected fixtures with IfcOpenShell.

Works with **IFC2X3**, **IFC4 / IFC4X3** and **IFC5 (IFCX)**. Beside IFC (including zipped `.ifczip`), the web viewer opens glTF/GLB, Rhino `.3dm`, LandXML, point clouds (LAS/LAZ, E57, PLY, PCD, PTS, XYZ), DXF reference underlays and [Gaussian splat captures](https://ifclite.dev/docs/guide/gaussian-captures/) (Gaussian PLY, `.splat`, glTF/GLB with `KHR_gaussian_splatting`). Live demo at [ifclite.com](https://www.ifclite.com/) and more info at [ifclite.dev](https://www.ifclite.dev/).

## Get Started

For data automation, start with the headless SDK or CLI:

```bash
npm install @ifc-lite/sdk
```

```typescript
import { readFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(await readFile('model.ifc'));
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete or unknown record coverage');
  console.log(model.bim.query().byType('IfcDoor').count());
} finally {
  model.close();
}
```

[Developer workflows](https://ifclite.dev/docs/guide/developer-workflows/) provides a reference model, runnable data/IDS/edit/export/geometry/service recipes, and expected results. For the terminal, run `npx @ifc-lite/cli info model.ifc --json`.

To scaffold a rendering integration:

```bash
npx create-ifc-lite my-viewer --template react
cd my-viewer && npm ci && npm run dev
```

That gets you a working WebGPU IFC viewer with drag-and-drop loading and orbit/pan/zoom. Other templates: `basic`, `threejs`, `babylonjs`, `server`, `server-native`.

To add IFClite to an existing project:

```bash
npm install @ifc-lite/parser @ifc-lite/geometry @ifc-lite/renderer
```

Prefer the terminal? The whole toolkit is also a CLI:

```bash
npm install -g @ifc-lite/cli
ifc-lite info model.ifc
```

## Parse an IFC file

```typescript
import { IfcParser } from '@ifc-lite/parser';

const parser = new IfcParser();
const buffer = await fetch('model.ifc').then(r => r.arrayBuffer());
const t0 = performance.now();
const store = await parser.parseColumnar(buffer, {
  onProgress: ({ phase, percent }) => console.log(`${phase}: ${percent}%`),
});

console.log(`${store.entityCount} entities, schema ${store.schemaVersion}`);
console.log(`Parsed in ${(performance.now() - t0).toFixed(0)}ms`);
```

## View in 3D

```typescript
import { IfcParser } from '@ifc-lite/parser';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';
import { Renderer } from '@ifc-lite/renderer';

const parser = new IfcParser();
const geometry = new GeometryProcessor({ enableInstancing: false }); // repeated parts arrive as ordinary meshes
const renderer = new Renderer(canvas);

await Promise.all([geometry.init(), renderer.init()]);

const arrayBuffer = await file.arrayBuffer();
const store = await parser.parseColumnar(arrayBuffer);
const meshes = [];
for await (const event of geometry.processAdaptive(new Uint8Array(arrayBuffer))) {
  if (event.type === 'batch') meshes.push(...event.meshes);
}

// Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors.
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];
const model = selectModelMeshes(meshes) // without type geometry
  .filter((m) => !notBuilt.includes(m.ifcType ?? ''));
renderer.loadGeometry(model);
renderer.fitToView();
renderer.render(); // draws one frame; call it again (e.g. per requestAnimationFrame) after camera changes

// Pick an entity at (x, y) in CSS pixels, relative to the canvas
const hit = await renderer.pick(120, 240);
if (hit) console.log(`Picked expressId ${hit.expressId}`);
```

Three details in this example decide what you see:

- **Repeated parts:** for larger files a worker pool packs opaque parts that repeat often into `event.instancedShards`, and they are then missing from `event.meshes`. `enableInstancing: false` delivers every part in `event.meshes`. Models with many repeats can then need more memory and draw calls.
- **Type geometry:** IFC type objects such as door or window types can carry a shape of their own that has no place in the building. `selectModelMeshes()` leaves these shapes out. Only when a file has no placed geometry at all (a type library) does it keep the types that no element uses.
- **Rooms and openings:** rooms, zones, openings and virtual elements can arrive as meshes too. They are not built parts and can cover walls, doors and windows, so the example leaves them out by `ifcType`.

On Vite 7, this needs the [worker and WASM config from the Quick Start](https://ifclite.dev/docs/guide/quickstart/#2-or-add-to-existing-project).

For Three.js or Babylon.js, parse and extract geometry the same way, feed `model` to your engine, and move every mesh by `mesh.origin ?? [0, 0, 0]`: positions are relative to it. See [Three.js integration](https://ifclite.dev/docs/tutorials/threejs-integration/) and [Babylon.js integration](https://ifclite.dev/docs/tutorials/babylonjs-integration/).

For measurements or export, [convert a mesh vertex to IFC world coordinates](https://ifclite.dev/docs/guide/geometry/#from-a-mesh-vertex-to-ifc-coordinates) using the model’s `coordinateInfo`.

## Query entities

```typescript
import { IfcQuery } from '@ifc-lite/query';

const query = new IfcQuery(store);

// All external load-bearing walls
const walls = query
  .ofType('IfcWall', 'IfcWallStandardCase')
  .whereProperty('Pset_WallCommon', 'IsExternal', '=', true)
  .whereProperty('Pset_WallCommon', 'LoadBearing', '=', true)
  .execute();

console.log(`${walls.length} external load-bearing walls`);

for (const wall of walls) {
  console.log(wall.name, wall.globalId);
}
```

`query.sql()` runs SQL through DuckDB-WASM. It is browser-only (it starts a Web Worker and selects its bundle from jsDelivr), and `@duckdb/duckdb-wasm` is imported by bare name at run time: bundlers such as Vite do not see that import, so installing the package is not enough and the page also has to resolve the name (for example with an import map).

```typescript
const result = await query.sql(`
  SELECT type, COUNT(*) AS n FROM entities GROUP BY type ORDER BY n DESC LIMIT 10
`);
console.table(result.rows);
```

## Validate against IDS

```typescript
import { parseIDS, validateIDS, createTranslationService } from '@ifc-lite/ids';
import { createDataAccessor } from '@ifc-lite/ids/bridge';

const idsSpec = parseIDS(idsXmlContent);
const accessor = createDataAccessor(store);
const modelInfo = {
  modelId: 'my-model',
  schemaVersion: store.schemaVersion,
  entityCount: store.entityCount,
};
const translator = createTranslationService('en');
const report = await validateIDS(idsSpec, accessor, modelInfo, { translator });

for (const spec of report.specificationResults) {
  console.log(`${spec.specification.name}: ${spec.passRate}% passed`);
}
```

## Edit properties (with undo)

```typescript
import { MutablePropertyView } from '@ifc-lite/mutations';
import { PropertyValueType } from '@ifc-lite/data';

const view = new MutablePropertyView(store.properties, 'my-model');

view.setProperty(
  wallExpressId,
  'Pset_WallCommon',
  'FireRating',
  'REI 120',
  PropertyValueType.Label,
);

console.log(view.getMutations()); // change history for undo / export
```

## Export

```typescript
import { exportToStep, ParquetExporter, Ifc5Exporter } from '@ifc-lite/export';
import { GeometryProcessor } from '@ifc-lite/geometry';
import { selectModelMeshes } from '@ifc-lite/geometry/geometry-class';

// Assumes `store`, `meshes` and `arrayBuffer` from the steps above.
const bytes = new Uint8Array(arrayBuffer);

// IFC STEP, applies any pending mutations
const stepText = exportToStep(store, { schema: 'IFC4', applyMutations: true });

// glTF / GLB, CSV and JSON-LD are assembled in Rust (ifc-lite-export)
// via the GeometryProcessor
const gp = new GeometryProcessor();
await gp.init();
await gp.ensureExtras(); // loads the export functions
const glb = gp.exportGlbFromMeshes(selectModelMeshes(meshes));  // Uint8Array (no re-mesh)
const csv = gp.exportCsv(bytes, 'entities', ',', /* includeProperties */ true);
const jsonld = gp.exportJsonld(bytes);

// Parquet: columnar, queryable from DuckDB / Polars
const parquet = await new ParquetExporter(store).exportTable('entities');

// IFC5 / IFCX: JSON + USD geometry
const geometryResult = await gp.process(bytes);
const ifcx = new Ifc5Exporter(store, geometryResult).export({ includeGeometry: true });
```

## Work from the terminal

The [`ifc-lite` CLI](https://ifclite.dev/docs/guide/cli/) covers the full toolkit: inspect, query, schedule, validate, export, create, diff, clash-check, merge, convert, and script IFC models without writing a line of app code.

```bash
ifc-lite info model.ifc                                  # schema, entities, storeys
ifc-lite query model.ifc --type IfcWall --json           # entities with properties
ifc-lite schedule model.ifc --preset door                # door schedule, csv/json/md/html
ifc-lite ids model.ifc requirements.ids                  # IDS validation
ifc-lite clash model.ifc --matrix --bcf clashes.bcfzip   # clash detection to BCF
ifc-lite diff model-v1.ifc model-v2.ifc                  # model comparison
ifc-lite merge arch.ifc struct.ifc mep.ifc --out fed.ifc # federation
ifc-lite convert model.ifc --schema IFC4 --out out.ifc   # schema conversion
ifc-lite view model.ifc                                  # 3D viewer + REST API
ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"
```

Building AI tooling? `ifc-lite mcp model.ifc` starts a [Model Context Protocol](https://ifclite.dev/docs/guide/cli/) server (stdio or HTTP) so agents can query and edit BIM data directly, and `ifc-lite ask model.ifc "how many walls?"` answers natural-language questions.

## Choose your setup

| Setup | Best for | You get |
|-------|----------|---------|
| [**Browser (WebGPU)**](https://ifclite.dev/docs/guide/quickstart/) | Viewing and inspecting models | Full-featured 3D viewer, runs entirely client-side |
| [**Three.js / Babylon.js**](https://ifclite.dev/docs/tutorials/threejs-integration/) | Adding IFC support to an existing 3D app | IFC parsing + geometry, rendered by your engine |
| [**CLI**](https://ifclite.dev/docs/guide/cli/) | Scripting, CI pipelines, AI agents | The whole toolkit from the terminal, JSON output everywhere |
| [**Server**](https://ifclite.dev/docs/guide/server/) | Teams, large files, repeat access | Rust backend with caching, parallel processing, streaming |
| [**Build for Desktop**](https://ifclite.dev/docs/guide/desktop/) | Your own offline native app, very large files (500 MB+) | Extension points to wrap the packages in Tauri, with an optional native-Rust geometry fast path |
| [**Python (native wheel)**](https://ifclite.dev/docs/api/python/) | Analysis, scripting, scientific Python | `pip install ifclite-geom` runs the geometry kernel in-process, meshes straight to numpy |

Not sure? Start with the browser setup. You can add a server or switch engines later.

## Pick your packages

| I want to... | Packages |
|--------------|----------|
| Parse an IFC file | `@ifc-lite/parser` |
| View a 3D model (WebGPU) | + `@ifc-lite/geometry` + `@ifc-lite/renderer` |
| Use Three.js or Babylon.js | + `@ifc-lite/geometry` (you handle the rendering) |
| Query properties and types | + `@ifc-lite/query` |
| Edit properties (with undo) | + `@ifc-lite/mutations` |
| Validate against IDS rules | + `@ifc-lite/ids` |
| Generate 2D drawings | + `@ifc-lite/drawing-2d` |
| Create IFC files from scratch | `@ifc-lite/create` |
| Export to glTF / IFC / Parquet | + `@ifc-lite/export` |
| Detect clashes | + `@ifc-lite/clash` |
| Diff two model versions | + `@ifc-lite/diff` |
| BCF topic tracking | + `@ifc-lite/bcf` |
| Filter and colorize in 3D by rules | + `@ifc-lite/lens` |
| Build schedules and property tables | + `@ifc-lite/lists` |
| Script models with the `bim.*` API | + `@ifc-lite/sdk` |
| Real-time collaboration (CRDT on IFCX) | + `@ifc-lite/collab` + `@ifc-lite/collab-server` |
| Embed the viewer in any page (iframe) | + `@ifc-lite/embed-sdk` |
| Connect to a server backend | + `@ifc-lite/server-client` (+ `parquet-wasm` + `apache-arrow` for Parquet) |
| Give AI agents BIM access (MCP) | + `@ifc-lite/mcp` |

Full list: [API Reference](https://ifclite.dev/docs/api/typescript/) (npm packages, Rust crates, and the `ifclite-geom` Python wheel).

## Performance

- **Streaming first render:** geometry is processed in batches, so the first triangles are on screen while the rest of the file is still parsing.
- **Geometry checks** compare selected models against IfcOpenShell reference outputs. The [parity workflow](https://github.com/LTplus-AG/ifc-lite/blob/main/.github/workflows/ifcopenshell-parity.yml) lists the pull request and nightly fixtures and applies an allowlist for known differences.
- **Geometry processing** uses multiple threads in the native engine. The browser viewer streams batches from workers so rendering can begin while processing continues.
- **Parse speed:** a fast STEP tokenizer feeds a columnar parse; see the [performance guide](https://ifclite.dev/docs/guide/performance/) for viewer load times and test conditions.
- **Schema coverage:** 100% of IFC4 (776 entities) and IFC4X3 (876 entities).
- **Footprint:** one lazily fetched engine WASM module plus small per-package JS wrappers; the Rhino `.3dm` and CityJSON exporters fetch a second module (`@ifc-lite/wasm/rhino`) only when used, and GeoParquet export its own (`@ifc-lite/wasm/geoparquet`). See the [bundle budgets](https://github.com/LTplus-AG/ifc-lite/blob/main/tests/perf-ratchets/bundle.json) for the enforced size limits.

See [benchmarks](https://ifclite.dev/docs/guide/performance/) for full numbers across model sizes and hardware.

## Examples

Ready-to-run projects in [`examples/`](examples/):

- [**Headless workflows**](examples/headless-workflows/) - Node entry points for data extraction, IDS validation, editing, geometry export and a local service
- [**Three.js Viewer**](examples/threejs-viewer/) - IFC viewer using Three.js (WebGL)
- [**Babylon.js Viewer**](examples/babylonjs-viewer/) - IFC viewer using Babylon.js (WebGL)
- [**Collab Demo**](examples/collab-demo/) - real-time collaborative editing over websockets
- [**Three.js Collab**](examples/threejs-collab/) - collaborative 3D viewing in Three.js

## Documentation

| | |
|---|---|
| **Start here** | [Quick Start](https://ifclite.dev/docs/guide/quickstart/) · [Installation](https://ifclite.dev/docs/guide/installation/) · [CLI Toolkit](https://ifclite.dev/docs/guide/cli/) · [Browser Requirements](https://ifclite.dev/docs/guide/browser-requirements/) |
| **Guides** | [Parsing](https://ifclite.dev/docs/guide/parsing/) · [Geometry](https://ifclite.dev/docs/guide/geometry/) · [Rendering](https://ifclite.dev/docs/guide/rendering/) · [Querying](https://ifclite.dev/docs/guide/querying/) · [Exporting](https://ifclite.dev/docs/guide/exporting/) |
| **BIM features** | [Federation](https://ifclite.dev/docs/guide/federation/) · [Gaussian Captures](https://ifclite.dev/docs/guide/gaussian-captures/) · [BCF](https://ifclite.dev/docs/guide/bcf/) · [IDS Validation](https://ifclite.dev/docs/guide/ids/) · [2D Drawings](https://ifclite.dev/docs/guide/drawing-2d/) · [Property Editing](https://ifclite.dev/docs/guide/mutations/) |
| **Customization** | [Extensions](https://ifclite.dev/docs/guide/extensions/) · [Authoring Extensions](https://ifclite.dev/docs/guide/extension-authoring/) · [Flavors](https://ifclite.dev/docs/guide/flavors/) |
| **Tutorials** | [Build a Viewer](https://ifclite.dev/docs/tutorials/building-viewer/) · [Three.js](https://ifclite.dev/docs/tutorials/threejs-integration/) · [Babylon.js](https://ifclite.dev/docs/tutorials/babylonjs-integration/) · [Custom Queries](https://ifclite.dev/docs/tutorials/custom-queries/) · [Extending the Parser](https://ifclite.dev/docs/tutorials/extending-parser/) |
| **Deep dives** | [Architecture](https://ifclite.dev/docs/architecture/overview/) · [Data Flow](https://ifclite.dev/docs/architecture/data-flow/) · [Performance](https://ifclite.dev/docs/guide/performance/) |
| **API** | [TypeScript](https://ifclite.dev/docs/api/typescript/) · [Rust](https://ifclite.dev/docs/api/rust/) · [WASM](https://ifclite.dev/docs/api/wasm/) · [Python](https://ifclite.dev/docs/api/python/) |

## Contributing

You need Node.js 22 (22.22.3 or later) or 24 (24.11.1 or later), not 23, and
pnpm 10 (`corepack enable` provides the pinned pnpm).
The WASM bundle is built from `rust/`, which needs the nightly
toolchain and `wasm32-unknown-unknown` target pinned in `rust-toolchain.toml`
plus `wasm-pack`. Run `rustup toolchain install` in the clone to install the
pinned toolchain up front, so the first build does not stop to fetch it. Without
Rust, `pnpm build:wasm:fetch` downloads the prebuilt WASM runtime from npm
instead; see the [setup guide](https://ifclite.dev/docs/contributing/setup/).

```bash
# 1. Rust toolchain (one-time)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
cargo install wasm-pack   # or: curl https://rustwasm.github.io/wasm-pack/installer/init.sh -sSf | sh

# 2. Clone and build
git clone https://github.com/LTplus-AG/ifc-lite.git
cd ifc-lite
rustup toolchain install   # installs the nightly and target pinned in rust-toolchain.toml
corepack enable
pnpm install && pnpm dev   # builds every package, then serves the viewer at localhost:3000
```

If you need IFC fixtures for tests, benchmarks, or stress tests, fetch them with:

```bash
pnpm fixtures           # download every fixture (idempotent, hash-verified)
pnpm fixtures:check     # CI-friendly: exit 1 if anything is missing or stale
```

The fixtures are stored on a GitHub Release and catalogued in
[`tests/models/manifest.json`](tests/models/manifest.json). See
[`tests/models/README.md`](tests/models/README.md) for the full design and
maintainer workflow.

See the [Contributing Guide](https://ifclite.dev/docs/contributing/setup/) and [Release Process](RELEASE.md).

## Community

- [Discord](https://discord.gg/NtGyhM9pCX) - share apps and demos, ask integration questions, and meet other builders
- [GitHub Discussions](https://github.com/LTplus-AG/ifc-lite/discussions) - questions, ideas, show-and-tell
- [Issues](https://github.com/LTplus-AG/ifc-lite/issues) - bug reports and feature requests
- [Releases](https://github.com/LTplus-AG/ifc-lite/releases) - changelog and version notes

## License

[MPL-2.0](LICENSE) - use, modify, redistribute. Source files modified under MPL must remain MPL.
