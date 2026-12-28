# The terraced building as IFC

`build.ts` writes the building the page zooms into: `public/world/model/terrace.ifc` (IFC4X3, EPSG:2056), its mesh and its facts.

    pnpm install && pnpm build:wasm:fetch            # once, from the root of the repository
    pnpm turbo build --filter=@ifc-lite/landing^...  # the packages it runs on
    pnpm --filter @ifc-lite/landing run model

Then, from `apps/landing`:

    ifc-lite ids public/world/model/terrace.ifc world/ifc/requirements.ids        # passes
    ifc-lite ids public/world/model/terrace-rev02.ifc world/ifc/requirements.ids  # fails: the OG2 slab has no fire rating

`terrace.glb` (21 MB, for Blender only) and `terrace-rev02.ifc` are not in the repository, this writes them. `pnpm --filter @ifc-lite/landing run typecheck:model` checks the types here. No CI job runs it, because it needs the built packages.

| File | What it holds |
|---|---|
| `grid.ts` | grid and storeys from `../anchors.json` |
| `structure.ts`, `node.ts`, `fasteners.ts` | slabs, piers, core; the bolted transfer frame in OG2; bolts, nuts, welds |
| `facade.ts`, `balustrade.ts`, `outside.ts`, `roof.ts` | envelope, terraces, entrance, roof plant |
| `interior.ts`, `doors.ts`, `spaces.ts`, `services.ts` | partitions, stairs, doors, rooms, air, sprinklers, power, light |
| `model.ts`, `writer.ts`, `step.ts` | the author: `IfcCreator` for the spatial structure, rooms, georeferencing and single extruded bodies; appended records for assemblies, meshes, openings, shared shapes, systems and classification |
| `tessellate.ts`, `shade.ts`, `facts.ts`, `check.ts` | our kernel's triangles to GLB, shading normals, `terrace.json`, build checks |

A GlobalId is derived from the element's name, so it stays the same from run to run and between revisions. Express ids do not.
The bolt head comes from `public/world/mesh/head.json`, which `world/blender/mesh_kernel.mjs` writes with the same kernel.
