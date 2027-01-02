# IFC-Lite + Babylon.js Example

IFC viewer using `@ifc-lite/geometry` + `@ifc-lite/parser` with Babylon.js.

**Features:** progressive geometry streaming, vertex-color batching, object
picking, a full IFC properties panel (attributes + property sets + quantities),
and a spatial hierarchy tree with two-way selection sync.

## How it works

1. Geometry streams progressively via `@ifc-lite/geometry` (WASM). Each batch is
   vertex-color-batched and added to the scene immediately.
2. On `complete`, the whole model is rebuilt as a single optimised mesh and the
   temporary batch groups are disposed one frame later (no visual pop).
3. In parallel, `@ifc-lite/parser` builds a columnar data store for entity
   attributes, property sets, and the spatial hierarchy tree.

`model-meshes.ts` loads the model. It delivers every part as an ordinary mesh
(`enableInstancing: false`) and leaves out type geometry: shapes of IFC type
objects that have no place in the building. It also leaves out rooms,
zones, openings and virtual elements: they are not built parts and can cover
walls and doors.

The `ifc-to-babylon.ts` bridge converts engine-agnostic `MeshData` from
`@ifc-lite/geometry` into Babylon.js meshes. It moves each mesh by its `origin`
(render position = origin + position) and creates a right-handed scene. Without
the first, every element ends up around the zero point. Without the second, the
building is mirrored. The `ifc-data.ts` module wraps
`@ifc-lite/parser` for entity attribute and property-set lookups.

## Quick start

Run these commands **inside `examples/babylonjs-viewer`** or a standalone copy of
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

## Hosting

Vite's dev and preview servers send the headers `Cross-Origin-Opener-Policy: same-origin`
and `Cross-Origin-Embedder-Policy: require-corp` (see `vite.config.ts`). Send them
from your own server too, so that the geometry workers can share one copy of the
file. Without them the viewer still works, but every worker needs its own copy.
For large files it then starts fewer workers, or loads on the main thread.

## Key files

| File | Purpose |
|------|---------|
| `src/main.ts` | Babylon.js scene setup, streaming loader, picking, panel wiring |
| `src/load-model.ts` | Shows a model batch by batch; a second file stops the load of the first one |
| `src/model-meshes.ts` | Loads the model: every built part, without type geometry |
| `src/ifc-to-babylon.ts` | `MeshData` -> Babylon.js conversion + triangle-map for picking |
| `src/ifc-data.ts` | `@ifc-lite/parser` wrapper - data store + entity attribute/pset queries |

## Tutorial

For a step-by-step walkthrough, see the
[Babylon.js integration tutorial](https://ifclite.dev/docs/tutorials/babylonjs-integration/).

## License

MPL-2.0
