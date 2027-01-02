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

Examples on this page were written for release 20.1.0 (`@ifc-lite/sdk` 16.0.0).

| Task | Start here |
|---|---|
| List walls with values from the element and its type | [Wall script below](#parse-an-ifc-file) |
| Edit a copy and verify the export | [Edit script](https://ifclite.dev/docs/guide/developer-workflows/#edit-a-copy-and-verify-it) |
| Add up slab volumes | [Slab volume script](https://ifclite.dev/docs/guide/developer-workflows/#add-up-slab-volumes) |
| Show a file, track progress, cancel, click and open another file | [WebGPU page with Vite](https://ifclite.dev/docs/guide/quickstart/#2-or-add-to-existing-project) |
| Place several files in one scene | [Shared scene](https://ifclite.dev/docs/guide/federation/#draw-several-files-in-one-scene) |

To scaffold a ready-made starter:

```bash
npx create-ifc-lite my-viewer --template react
cd my-viewer && npm ci && npm run dev
```

That gives you a WebGPU IFC viewer with drag-and-drop loading and orbit/pan/zoom.
Other templates: `basic`, `threejs`, `babylonjs`, `server`, `server-native`.

To add IFClite packages to an existing app:

```bash
npm install @ifc-lite/parser @ifc-lite/geometry @ifc-lite/renderer
```

Prefer the terminal? Use the CLI directly (or see [Developer workflows](https://ifclite.dev/docs/guide/developer-workflows/) for runnable recipes and a reference model):

```bash
npx @ifc-lite/cli info model.ifc --json
# Or install globally:
npm install -g @ifc-lite/cli
ifc-lite info model.ifc
```

## Parse an IFC file

For queries and edits, start with `openModel`. Install `npm install @ifc-lite/sdk`
and run this as `walls.mts` with `npx tsx walls.mts model.ifc`. It prints each
wall's **effective** `FireRating` and its source (`element`, `type`, `missing`,
or `review`), not both values at once.

```typescript
import { readFile } from 'node:fs/promises';
import { openModel } from '@ifc-lite/sdk/headless';

const model = await openModel(await readFile(process.argv[2] ?? 'model.ifc'));
try {
  if (model.report.completeness !== 'complete') throw new Error('Incomplete or unknown scan');
  const { bim } = model;
  const ratings = (sets: ReturnType<typeof bim.properties>) =>
    sets.filter(s => s.name === 'Pset_WallCommon')
      .flatMap(s => s.properties.filter(p => p.name === 'FireRating'));
  const rows = bim.query().byType('IfcWall').toArray().map(({ ref, globalId, name }) => {
    const own = ratings(bim.properties(ref));
    const hits = own.length ? own : ratings(bim.typeProperties(ref)?.properties ?? []);
    const value = hits[0]?.value;
    const valid = hits.length === 1 && typeof value === 'string' && value.trim() !== '';
    return {
      expressId: ref.expressId,
      GlobalId: globalId,
      Name: name || null,
      FireRating: valid ? value : null,
      source: !hits.length ? 'missing' : !valid ? 'review' : own.length ? 'element' : 'type',
    };
  });
  console.table(rows);
} finally {
  model.close();
}
```

For a source-only `IfcDataStore` without an editing session, use
[`parseModel`](https://ifclite.dev/docs/guide/parsing/#load-step-data-without-a-viewer).
When piping JSON to another program, see
[Developer workflows](https://ifclite.dev/docs/guide/developer-workflows/#first-useful-result)
for keeping `IFC_DEBUG=true` logs off standard output.

## View in 3D

Start with the [complete Vite WebGPU page](https://ifclite.dev/docs/guide/quickstart/#2-or-add-to-existing-project).
It checks record coverage, discards late results on cancel or file replacement,
waits for the final upload before picking, and replaces the renderer for each
new file. Three rules decide what you see:

- **Repeated parts:** pass `{ enableInstancing: false }` to `GeometryProcessor` when reading only `event.meshes`, otherwise larger files pack repeats into `event.instancedShards`.
- **Type geometry:** use `isPlacedGeometryClass(geometryClassOf(m))` so unplaced type shapes never appear in a building (reserve `selectModelMeshes()` for a type-library browser).
- **Rooms and openings:** leave out `IfcSpace`, `IfcSpatialZone`, `IfcOpeningElement`, `IfcOpeningStandardCase`, and `IfcVirtualElement` so they do not cover built parts.

For Three.js or Babylon.js, add `mesh.origin ?? [0, 0, 0]` to each part's
vertices once. See [Three.js](https://ifclite.dev/docs/tutorials/threejs-integration/),
[Babylon.js](https://ifclite.dev/docs/tutorials/babylonjs-integration/), and the
[shared multi-file scene](https://ifclite.dev/docs/guide/federation/#draw-several-files-in-one-scene)
(restoring render offsets alone cannot align different map conversions).

For measurements or export, [convert a mesh vertex to IFC world coordinates](https://ifclite.dev/docs/guide/geometry/#from-a-mesh-vertex-to-ifc-coordinates) using the model’s `coordinateInfo`.

## Query entities

Use `bim.query().byType(...)` as the default: it includes subtypes automatically.
Search **all** matching sets on the element before its type so you know whether
each value came from the element or its type and can spot duplicate or
conflicting entries. Use `bim.property` when you want occurrence values alone.

For fluent store-only filtering (`IfcQuery`, occurrence properties only, explicit
concrete subtypes such as `IfcWallStandardCase` and `IfcWallElementedCase`), see
the [Querying Guide](https://ifclite.dev/docs/guide/querying/). For browser-only
analytics via `query.sql()`, see [SQL queries](https://ifclite.dev/docs/guide/querying/#sql-queries)
(it loads DuckDB-WASM in a Web Worker from jsDelivr, needs a runtime import map
for `@duckdb/duckdb-wasm` in bundlers such as Vite, and leaves the `properties`
and `quantities` tables empty on a STEP parse).

## Validate against IDS

Check `status`, applicability counts, `error`, `cardinalityResult`, and
`targetScope` — this reports coverage and rule status, not a blanket pass
verdict (see [What a check covers](https://ifclite.dev/docs/guide/developer-workflows/#what-a-check-covers)
and the [IDS guide](https://ifclite.dev/docs/guide/ids/#quick-start)). Install
`@ifc-lite/parser` and `@ifc-lite/ids` and run this as an `.mts` file next to
`model.ifc` and `requirements.ids`.

```typescript
import { readFile } from 'node:fs/promises';
import { parseModel } from '@ifc-lite/parser';
import { parseIDS, validateIDS, createTranslationService } from '@ifc-lite/ids';
import { createDataAccessor } from '@ifc-lite/ids/bridge';

const { store, report: scan } = await parseModel(await readFile('model.ifc'));
if (scan.completeness !== 'complete') throw new Error('Incomplete or unknown scan');
const idsSpec = parseIDS(await readFile('requirements.ids', 'utf8'));
const report = await validateIDS(
  idsSpec,
  createDataAccessor(store),
  { modelId: 'model.ifc', schemaVersion: store.schemaVersion, entityCount: store.entityCount },
  { translator: createTranslationService('en') },
);

if (report.targetScope) console.warn('Subset run:', report.targetScope.entityCount);
for (const spec of report.specificationResults) {
  const checked = spec.passedCount + spec.failedCount;
  console.log(spec.specification.name, spec.status, `${checked}/${spec.applicableCount} checked`);
  if (spec.error) console.error(spec.error);
  if (spec.cardinalityResult?.passed === false) console.warn(spec.cardinalityResult.message);
}
```

## Edit properties

Use the [headless SDK](https://ifclite.dev/docs/guide/scripting-sdk/#open-a-headless-model)
(`bim.mutate.setProperty`) in scripts. The
[edit script](https://ifclite.dev/docs/guide/developer-workflows/#edit-a-copy-and-verify-it)
skips walls with ambiguous values, edits only missing ratings, reopens the exported
bytes to verify the values, and writes a new file with `{ flag: 'wx' }`
so the input stays intact. For in-memory undo/redo history directly on an
`IfcDataStore`, use `MutablePropertyView` from `@ifc-lite/mutations` (see
[Property Editing](https://ifclite.dev/docs/guide/mutations/)).

## Export

For STEP exports in scripts, use `bim.export.ifc` with `onWarnings` and create
new files exclusively (`{ flag: 'wx' }`). For slab volume totals, use the
[slab volume script](https://ifclite.dev/docs/guide/developer-workflows/#add-up-slab-volumes)
(see [What the total covers](https://ifclite.dev/docs/guide/developer-workflows/#what-the-total-covers)).
For other formats on the command line use `ifc-lite export model.ifc --format …`.
In scripts use `bim.export.*`. `@ifc-lite/export` and `GeometryProcessor`
exporters are for your own pipeline; see the
[Exporting Guide](https://ifclite.dev/docs/guide/exporting/).

## Work from the terminal

The [`ifc-lite` CLI](https://ifclite.dev/docs/guide/cli/) covers the full toolkit: inspect, query, schedule, validate, export, create, diff, clash-check, merge, convert, and script IFC models without writing a line of app code.

```bash
ifc-lite info model.ifc                                  # schema, entities, storeys
ifc-lite query model.ifc --type IfcWall --json           # entities with properties
ifc-lite schedule model.ifc --preset door                # door schedule, csv/json/md/html
ifc-lite ids model.ifc requirements.ids                  # IDS validation
ifc-lite clash model.ifc --matrix --bcf clashes.bcf      # clash detection to BCF
ifc-lite diff model-v1.ifc model-v2.ifc                  # model comparison
ifc-lite merge arch.ifc struct.ifc mep.ifc --out fed.ifc # federation
ifc-lite convert model.ifc --schema IFC4 --out out.ifc   # schema conversion
ifc-lite view model.ifc                                  # 3D viewer + REST API
ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"
```

Building AI tooling? `ifc-lite mcp model.ifc` starts a [Model Context Protocol](https://ifclite.dev/docs/guide/mcp/) server (stdio or HTTP) so agents can query and edit BIM data directly, and `ifc-lite ask model.ifc "how many walls?"` answers natural-language questions.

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
| Parse / query / edit in a script | `@ifc-lite/sdk` (`openModel`) |
| Open STEP in your own pipeline | `@ifc-lite/parser` (`parseModel`) |
| View a 3D model (WebGPU) | + `@ifc-lite/geometry` + `@ifc-lite/renderer` |
| Use Three.js or Babylon.js | + `@ifc-lite/geometry` (you handle the rendering) |
| Query a store you already parsed | `@ifc-lite/query` |
| Edit properties (with undo) | + `@ifc-lite/mutations` |
| Validate against IDS rules | + `@ifc-lite/ids` |
| Generate 2D drawings | + `@ifc-lite/drawing-2d` |
| Create IFC files from scratch | `@ifc-lite/create` |
| Export from your own pipeline | + `@ifc-lite/export` |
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
