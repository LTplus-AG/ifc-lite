# @ifc-lite/rhino3dm

## 0.3.2

### Patch Changes

- [#15786](https://github.com/LTplus-AG/ifc-lite/pull/15786) [`466a34a`](https://github.com/LTplus-AG/ifc-lite/commit/466a34aeba0c57f1c997a4f0953a93dcff85032d) Thanks [@louistrue](https://github.com/louistrue)! - Replace the remaining `as unknown as` casts in `readXlsxTable` and `readApi` with exact `ArrayBuffer` narrowing and an exhaustive runtime binding guard, with no public API or behavior change.
- Updated dependencies [[`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/data@7.6.0
  - @ifc-lite/encoding@2.6.1

## 0.3.1

### Patch Changes

- [#14510](https://github.com/LTplus-AG/ifc-lite/pull/14510) [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts, most of them in favour of the checks that already run. No behaviour change.
- Updated dependencies [[`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0)]:
  - @ifc-lite/data@7.4.1
  - @ifc-lite/encoding@2.6.0

## 0.3.0

### Minor Changes

- [#14295](https://github.com/LTplus-AG/ifc-lite/pull/14295) [`9de4a90`](https://github.com/LTplus-AG/ifc-lite/commit/9de4a90a10689e047ea6552cac83bb68cbc0335c) Thanks [@louistrue](https://github.com/louistrue)! - Migrate Rhino import and export to the RhinoCommon-generated rhino3dm 9.3 beta bindings. Preserve text after emoji and rare CJK characters in Rhino 7 and 8 archives. The Rhino adapter, CLI and MCP server now require Node.js 22 or later.

### Patch Changes

- Updated dependencies [[`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82)]:
  - @ifc-lite/data@7.4.0

## 0.2.1

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.
- Updated dependencies [[`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c)]:
  - @ifc-lite/data@7.2.1
  - @ifc-lite/encoding@2.5.1

## 0.2.0

### Minor Changes

- [#9880](https://github.com/LTplus-AG/ifc-lite/pull/9880) [`1cf1510`](https://github.com/LTplus-AG/ifc-lite/commit/1cf15109f8085a0b807989f4aaae5041233769cd) Thanks [@louistrue](https://github.com/louistrue)! - Add `readRhino3dm`, which reads a Rhino `.3dm` into plain `RhinoImport` data: Z-up metres, typed arrays, double-precision origins, layers, colours, Attribute User Text as property sets, and IFC identity (`IFC::GlobalId`, `IFC::Class`) for files ifc-lite exported. Blocks come back as definitions plus instance transforms (or baked with `bakeInstances`), and point clouds, curves and text dots as data. Failures throw `RhinoReadError` with a `code`.

- [#10265](https://github.com/LTplus-AG/ifc-lite/pull/10265) [`3568c01`](https://github.com/LTplus-AG/ifc-lite/commit/3568c01859e37b7aaac3e081b9951d46353a7815) Thanks [@louistrue](https://github.com/louistrue)! - `readRhino3dm` adds `hiddenByObject` and `hiddenByLayer` to each entity and to every mesh, instance, point cloud, curve and text dot record: the two causes `hidden` folds together, the object's own flag and a layer on its path off. A merged entity's is true only when all its objects' are. `hidden` is unchanged. The fields are required, so code that builds these records by hand must set them. The shared shape is exported as `RhinoImportVisibility`. The viewer uses them so that showing an entity Rhino hides draws a state Rhino can be in: when its least hidden parts all need the same one action (Show Objects, or turning layers on), a part that needs the other too is left out ([#10214](https://github.com/LTplus-AG/ifc-lite/issues/10214)).

- [#9883](https://github.com/LTplus-AG/ifc-lite/pull/9883) [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2) Thanks [@louistrue](https://github.com/louistrue)! - Rhino .3dm export stamps the layers that stand for the project and the spatial structure (site, building, storey) with `IFC::GlobalId` and `IFC::Class` layer user text, and storeys with `IFC::Elevation` in metres, so a reader can rebuild the IFC spatial tree from the layer table. `RhinoLayer` in the scene manifest gains a required `userStrings` field, which `writeRhino3dm` writes with `Layer.setUserString`.

- [#10102](https://github.com/LTplus-AG/ifc-lite/pull/10102) [`d137af4`](https://github.com/LTplus-AG/ifc-lite/commit/d137af41a4fc4e623a50e365fa89ceb0cac0235b) Thanks [@louistrue](https://github.com/louistrue)! - `readRhino3dm` charges a mesh's vertices to `maxTriangles`: a mesh costs its triangles or a third of a triangle per vertex, whichever is more. Curves and point clouds were already charged by vertex; the budget is now counted in whole thirds of a triangle, so parts that fill it exactly are no longer refused by float rounding (three 5-point curves at `maxTriangles: 5` drew two). A mesh with few triangles over a large vertex array was nearly free before. Meshes whose triangles use every vertex cost the same as before. Each mesh, instance, point cloud, curve and text dot record now carries `hidden`, the flag of the object that drew it, so an entity merged from a group of visible and hidden parts keeps which part Rhino hides ([#10070](https://github.com/LTplus-AG/ifc-lite/issues/10070)).

- [#9416](https://github.com/LTplus-AG/ifc-lite/pull/9416) [`3fd7a97`](https://github.com/LTplus-AG/ifc-lite/commit/3fd7a971ee651fffec45421bac3bcf1106d231cf) Thanks [@louistrue](https://github.com/louistrue)! - Add a lazy RhinoScene v1 to Rhino 7/8 3dm adapter with validated binary references, double precision meshes, layers, materials, groups, block instances and IFC user text.

- [#9977](https://github.com/LTplus-AG/ifc-lite/pull/9977) [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/rhino3dm` exports `MAX_3DM_BYTES` and `tooLarge3dmMessage`, from a module that imports nothing, so a caller can check the size cap on the main thread without loading rhino3dm. The viewer uses them for its pre-copy check instead of a copy of the number and sentence. File sizes in both `too-large` messages now round up: a file just over the cap read "This file is 400 MB; the reader handles up to 400 MB", and now reads 401 MB.

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - The IFC class lookups read the entity tables through their getters (`getEntitiesIfc4x3()`, `getEntitiesIfc4Express()`, `getEntitiesIfc2x3()`), so a bundle that includes the Rhino importer no longer keeps the eager table constants on its startup path. Same lookups, same results.

- [#10032](https://github.com/LTplus-AG/ifc-lite/pull/10032) [`71b590a`](https://github.com/LTplus-AG/ifc-lite/commit/71b590aaed61180398e55155663215164cbde1e3) Thanks [@louistrue](https://github.com/louistrue)! - A Rhino block member that inherits its material from the instance placing it now resolves its colour and transparency from that material ([#9987](https://github.com/LTplus-AG/ifc-lite/issues/9987)). Two rules were wrong. A member with `ColorFromMaterial` plus `MaterialFromParent` took the instance's object colour; it now takes the diffuse colour of the instance's material, so a red instance carrying a blue material draws such a member blue. And an inherited material's transparency was skipped, on the theory that the instance's colour already carried it; it does not, so a member with its own colour and an inherited glass material now comes back faded instead of opaque.
  
  `ON_3dmObjectAttributes::ApplyParentalControl` in openNURBS, the function Rhino itself uses, settles both: it overwrites a "by parent" material with the instance's and leaves the colour source alone, which leaves the member indistinguishable from one that owned that material. It was run over all 144 combinations of a member's and an instance's two sources, and the resolution table with its citations is in `docs/architecture/rhino-3dm-import.md`.
  
  Members whose colour or transparency comes from the instance's material are now baked per placement, because one instance record carries one colour. A member that only inherits the material stays in the shared definition when no material a block instance hands down is transparent, since nothing can then fade it: without that gate, 5,000 placements of one 3,200-triangle member came back as 5,000 mesh records and 375 MB of geometry, all the same colour, where one definition holds 0.08 MB. The gate is measured over what the instances resolve to, not over the material table, so a transparent material the file stores but nothing uses does not bake anything. Both the instanced and the baked mode draw the same colours and the same triangle count. The neighbouring rules were already right and are now covered: `ColorFromLayer` on a member reads the member's own layer and never the instance's, `ColorFromParent` takes the instance's resolved colour, both sources fall back to the object's own layer at top level, and nesting resolves against the direct parent.

- [#10075](https://github.com/LTplus-AG/ifc-lite/pull/10075) [`51c2a82`](https://github.com/LTplus-AG/ifc-lite/commit/51c2a823c7aab6ce8d8be44257f09c6f0d6f7212) Thanks [@louistrue](https://github.com/louistrue)! - Six robustness fixes in the Rhino `.3dm` reader and writer ([#10021](https://github.com/LTplus-AG/ifc-lite/issues/10021)).
  
  - What the triangle budget draws no longer depends on `bakeInstances`. It was charged per block with `bakeInstances: false` and per mesh with `true`, so a block of two 12-triangle boxes at `maxTriangles: 12` refused the file in one mode and returned one box in the other. A placement whose block reach keeps the f32 range is now admitted whole or left out whole in both modes; what a placement draws beside those meshes, and the meshes of a placement the reach refuses, are charged one part at a time, as before and the same either way.
  - `readRhino3dm` and `writeRhino3dm` reacquire the wasm module until it is the one still in use, through one helper that runs the parse or the write in the same step as its check. One recheck left a third read, waiting through two aborts in a row, parsing with a module that had just been discarded; the writer had no recheck at all.
  - The block walk checks the placement limit on every reference, skipped ones included, so it stops on the reference that spends the budget instead of walking to the end of the block it is in.
  - A composed transform no longer carries the rounding noise `IFC::WorldFromModel` is allowed in its last row: that noise grows with the translation it meets, and an identity frame holding 1e-17, composed with a placement a million metres out, refused every block instance under a frame that had been accepted.
  - Layer paths are built from the parent order the reader settles on, not from rhino3dm's `Layer.fullPath`, which follows `ParentId` with no visited set and does not return for a cyclic chain. Paths of well-formed files are unchanged.
  - A table row the binding does not hand out is reported as a damaged file instead of escaping as a `TypeError`.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b)]:
  - @ifc-lite/data@7.0.0
