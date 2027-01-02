# @ifc-lite/renderer

## 9.8.1

### Patch Changes

- [#16188](https://github.com/LTplus-AG/ifc-lite/pull/16188) [`dce79f3`](https://github.com/LTplus-AG/ifc-lite/commit/dce79f3d4f9be310b942218d82ed0e29c51682cd) Thanks [@louistrue](https://github.com/louistrue)! - Refresh renderer bounds on first access after a full scene clear when no extent-defining overlay remains, so the next camera fit uses the current meshes and point clouds.

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

- [#16264](https://github.com/LTplus-AG/ifc-lite/pull/16264) [`a6c2c30`](https://github.com/LTplus-AG/ifc-lite/commit/a6c2c302001e80ffee85c68b535d02fdda2e90d2) Thanks [@louistrue](https://github.com/louistrue)! - Clicking a visible element in perspective view while another mesh batch arrived through `addMeshes()` or `loadGeometry()` could drop the click as an empty miss because the bounds sync needlessly invalidated the camera's perspective pick snapshot. Perspective `addMeshes()` and `loadGeometry()` uploads now preserve in-flight perspective pick snapshots while still updating orthographic near/far planes and keeping lane-route and clear/edit readback guards intact.

- [#16242](https://github.com/LTplus-AG/ifc-lite/pull/16242) [`e0fa54c`](https://github.com/LTplus-AG/ifc-lite/commit/e0fa54cb8a3476b793a5324e897157e02ca49a6e) Thanks [@louistrue](https://github.com/louistrue)! - Move `@webgpu/types` from `devDependencies` to `dependencies` and ship TypeScript < 6.0 declaration entry points that reference it, so projects on TypeScript 5.x with strict settings and `skipLibCheck: false` can import `@ifc-lite/renderer` (all four entry points) and `@ifc-lite/drawing-2d` without installing or configuring `@webgpu/types` themselves. Projects on TypeScript 6.0 and newer continue to receive the plain `dist/*.d.ts` files so the built-in `DOM` WebGPU declarations do not collide with `@webgpu/types`.
  
  A project on TypeScript 5.x that already depends on `@webgpu/types` needs a single installed version of it, `0.1.44` or a later `0.1.x`; two different copies declare the same globals twice.
- Updated dependencies [[`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05)]:
  - @ifc-lite/geometry@12.2.0

## 9.8.0

### Minor Changes

- [#15999](https://github.com/LTplus-AG/ifc-lite/pull/15999) [`a4dbc0b`](https://github.com/LTplus-AG/ifc-lite/commit/a4dbc0b2ef74f338e75b545810fcc839a8dad720) Thanks [@louistrue](https://github.com/louistrue)! - Show individual tree locations from the worldwide site plan on loaded terrain as switchable 3D symbols. The Site panel identifies symbolic dimensions, assumed ground levels and missing coverage.
  
  `Renderer.setLineOverlay` accepts a separate `trees` channel. It uses the overlay line colour and leaves the scene bounds unchanged.

- [#15819](https://github.com/LTplus-AG/ifc-lite/pull/15819) [`c24b060`](https://github.com/LTplus-AG/ifc-lite/commit/c24b0604d3542818f722e7f42ef3edd8d3bfb255) Thanks [@louistrue](https://github.com/louistrue)! - A very large IFC file whose placements do not reflect where its geometry sits, such as a city model with every object at the origin, now opens framed on the whole model, responds to Home, and shows the detailed objects around the camera. Until now it opened to an empty view around the origin and always loaded the same tiles.
  
  The streaming scanner reads the point lists of `IfcTriangulatedFaceSet`, `IfcTriangulatedIrregularNetwork` and `IfcPolygonalFaceSet` and transforms their bounds through each product's placement. When more than one in ten resolved products has a bounding box that extends over 16 m from its placement, the opening view and Home use the drawn bounds, and neighbouring products share a tile that has the bounds of what it draws. Other models keep their bounds and tiles.
  
  When the graphics memory cannot hold every detailed tile, the tiles in the picture now come before all others, and each counts by the part of it that the picture shows. Until now a tile that is kilometres long could keep out small ones that were entirely in the picture. Tiles outside the picture only use memory that is left, so they no longer take turns while the camera moves.
  
  The coarse preview stays visible until a detailed tile can be drawn in its place when there is room for both. All files cached for streaming are scanned once more when they are opened again (manifest version 12).
  
  `UnboundedStreamScanner` exposes a new `prodPoints` column (`first, min, max` per product in file units, `NaN` when unavailable). The `pendingPoints` column and `resolveLateProducts()` preserve the first point and bounds when a parent placement is found in a different scan window. `UnboundedTileLayer.setHlodBoxes()` accepts an optional `modelBounds` argument included by `getBounds()` and preserved across stand-in proxy updates.

### Patch Changes

- [#16105](https://github.com/LTplus-AG/ifc-lite/pull/16105) [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b) Thanks [@louistrue](https://github.com/louistrue)! - Correct the first examples in the READMEs: they now receive every part of the model (`enableInstancing: false`) and leave out type geometry, the shapes of IFC type objects that have no place in the building.
- Updated dependencies [[`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf)]:
  - @ifc-lite/geometry@12.1.4
  - @ifc-lite/data@7.6.1

## 9.7.0

### Minor Changes

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - If memory runs out while a whole model is moved (`setModelTranslation`), its shapes, their batches and their boxes now all stay at the old place or all stand at the new one. Whatever is still missing is finished by the next call, also when it names the same place. Before, such a call was skipped, part of the model stayed at its old place, and shapes that arrived in between could be drawn or picked in the wrong place ([#14787](https://github.com/LTplus-AG/ifc-lite/issues/14787)).
  
  `Scene.demoteCompact` can now be given the ids of the entities whose compact meshes are to be drawn from buckets again; without them it still moves every one.
  
  `Scene.withEntityMoves` groups a synchronous edit of drawn and hidden meshes so retrying an interrupted move applies its displacement once. The scene also retries unfinished instance uploads at an unchanged model pose.

- [#15755](https://github.com/LTplus-AG/ifc-lite/pull/15755) [`2b83bc3`](https://github.com/LTplus-AG/ifc-lite/commit/2b83bc37633b73cd7588facf40aab8052f54c3f2) Thanks [@louistrue](https://github.com/louistrue)! - Outside Switzerland, the roads of the 2D site plan are also drawn on the loaded terrain in 3D. They follow its surface and stop where it has a gap or ends. Only the outline of the road is drawn, not the borders between neighbouring road areas: dark grey on a plain ground, light with a dark edge on aerial images, in every theme. Buildings hide the roads behind them. Bridges and tunnels stay in the plan only. Where an area holds more than can be drawn, the roads nearest to the site come first, and the Site panel states how far they reach and what was left out.
  
  `Renderer.setLineOverlay` has a new independent channel, `roads`, which never changes the scene bounds. It is drawn 2 CSS pixels wide and 0.01 % of its distance in front of the terrain, 6 cm at 600 m.
  
  `Renderer.setOverlayTheme` takes the optional `roads`: the colour of the `roads` line channel (`line`) and, if wanted, of an edge of 1 CSS pixel (`casing`). Without `roads` the channel takes the overlay line colour and has no edge. The other channels do not change.
  
  `readOsmStreetscape` reads OpenStreetMap's `layer` too: a road above or below another one is reported as elevated or subsurface also where no bridge or tunnel is tagged.

### Patch Changes

- [#15542](https://github.com/LTplus-AG/ifc-lite/pull/15542) [`768f91b`](https://github.com/LTplus-AG/ifc-lite/commit/768f91be8cbe16df2cbef8e7bd01ef30e06b666c) Thanks [@louistrue](https://github.com/louistrue)! - Count each shared texture once in the scene's GPU memory estimate while retaining the buffer sizes of every textured mesh.

- [#15515](https://github.com/LTplus-AG/ifc-lite/pull/15515) [`14cbbd3`](https://github.com/LTplus-AG/ifc-lite/commit/14cbbd3843cb3122b20572984c394131769ba548) Thanks [@louistrue](https://github.com/louistrue)! - Accept scan alignment landmarks on unchanged surfaces when picking falls back to the CPU. `PickResult.cpuRay` now tells hosts that `worldXYZ` lies on the exact pointer ray, and whether the raycast could test everything on screen.

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15750](https://github.com/LTplus-AG/ifc-lite/pull/15750) [`00f616f`](https://github.com/LTplus-AG/ifc-lite/commit/00f616f5a7467f609971de9c3a36eed15eaec30d) Thanks [@louistrue](https://github.com/louistrue)! - Annotation lines and the outlines of section caps are now cut by the section planes and the clip box on Apple GPUs. Before, they were drawn whole there. Their fills, the model, its shadows, point clouds and picking were not affected.

- [#15677](https://github.com/LTplus-AG/ifc-lite/pull/15677) [`d2a1edc`](https://github.com/LTplus-AG/ifc-lite/commit/d2a1edcfde6af7b746e80426eb5f3e106ea3307d) Thanks [@louistrue](https://github.com/louistrue)! - Remove textured GPU draws and resources when deleting an entity after CPU geometry release, and prune matching dedicated meshes and pending triangle counts from the non-compact float32 upload queue on entity removal.

- [#15803](https://github.com/LTplus-AG/ifc-lite/pull/15803) [`6ddefab`](https://github.com/LTplus-AG/ifc-lite/commit/6ddefabb816d798110704600239426827e8de615) Thanks [@louistrue](https://github.com/louistrue)! - Batch per-page compact-geometry streaming uploads and buffer growths into single queue writes and one copy submission per append, batch shadow-pass instanced RTE compute dispatches and render-pass state bindings, and remove per-draw uniform and normal-packing allocations. Rendered pixels, picking, and shadow outputs remain unchanged.

- [#15756](https://github.com/LTplus-AG/ifc-lite/pull/15756) [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a) Thanks [@louistrue](https://github.com/louistrue)! - Reduce repeated searches in large scenes when parts leave compact pages or move to cold storage, unused uniform pages are released, level-of-detail proxies are scheduled, and appearance previews are prepared. Drawing order and picking stay the same.

- [#15797](https://github.com/LTplus-AG/ifc-lite/pull/15797) [`017eb32`](https://github.com/LTplus-AG/ifc-lite/commit/017eb32ab817306c38cdcdb281ec28592720c8ce) Thanks [@louistrue](https://github.com/louistrue)! - Consolidate flat-mesh GPU pick uniform and ID uploads into reusable staging buffers, eliminate per-triangle vector allocations in CPU triangle raycasting, and remove per-call array allocations in lane-pick bounds checks while keeping picking results identical.

- [#15712](https://github.com/LTplus-AG/ifc-lite/pull/15712) [`402ee9f`](https://github.com/LTplus-AG/ifc-lite/commit/402ee9f1d45b18b1fcedaac6f518eb387dd0278e) Thanks [@louistrue](https://github.com/louistrue)! - Fix three cases where a click or marquee could select the wrong element. The `hiddenIds` and `isolatedIds` passed to `pick()` and `pickRect()` now also apply to instanced geometry, so an element that is filtered out no longer blocks the one behind it. Very large element ids are picked whole instead of being cut to 30 or 31 bits. A pick returns no hit when its element or point cloud was edited, removed, moved, hidden or relabelled before the answer arrived.

- [#15548](https://github.com/LTplus-AG/ifc-lite/pull/15548) [`e436674`](https://github.com/LTplus-AG/ifc-lite/commit/e4366749f05ba0d8090a576166a8a97c0b25f10f) Thanks [@louistrue](https://github.com/louistrue)! - Keep stored models when reading or decoding them is interrupted, preserve pending turns if Undo runs out of memory, and compare scans against the latest model positions before the next redraw ([#15335](https://github.com/LTplus-AG/ifc-lite/issues/15335)).
- Updated dependencies [[`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`44aabfe`](https://github.com/LTplus-AG/ifc-lite/commit/44aabfe0a2a531fe7f3efc605c355470f65a905e), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/data@7.6.0
  - @ifc-lite/spatial@1.16.6

## 9.6.1

### Patch Changes

- [#15427](https://github.com/LTplus-AG/ifc-lite/pull/15427) [`a1a62d1`](https://github.com/LTplus-AG/ifc-lite/commit/a1a62d1e7f515a7faad93982ce5fae12f287c4d2) Thanks [@louistrue](https://github.com/louistrue)! - Reuse staging memory and upload lane-picking uniforms once per pass across all drawable batches.

- [#15427](https://github.com/LTplus-AG/ifc-lite/pull/15427) [`a1a62d1`](https://github.com/LTplus-AG/ifc-lite/commit/a1a62d1e7f515a7faad93982ce5fae12f287c4d2) Thanks [@louistrue](https://github.com/louistrue)! - Reuse colour-override routing for unchanged transparent batches and allocate promotion sets only when a batch needs separate draws.

- [#15427](https://github.com/LTplus-AG/ifc-lite/pull/15427) [`a1a62d1`](https://github.com/LTplus-AG/ifc-lite/commit/a1a62d1e7f515a7faad93982ce5fae12f287c4d2) Thanks [@louistrue](https://github.com/louistrue)! - Avoid rebuilding the list of faded instanced entities on every camera move when the X-Ray exemptions are unchanged.
- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528), [`a8606c0`](https://github.com/LTplus-AG/ifc-lite/commit/a8606c0ec7443218d732fb7710d618aa034d38db), [`a8606c0`](https://github.com/LTplus-AG/ifc-lite/commit/a8606c0ec7443218d732fb7710d618aa034d38db)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/geometry@12.1.1
  - @ifc-lite/spatial@1.16.5

## 9.6.0

### Minor Changes

- [#15112](https://github.com/LTplus-AG/ifc-lite/pull/15112) [`096d8e7`](https://github.com/LTplus-AG/ifc-lite/commit/096d8e761a8fb086bdbdadd700a3ba48178f667e) Thanks [@louistrue](https://github.com/louistrue)! - Repeated parts of an added model (drawn with GPU instancing) now move with the rest of the model when it is aligned to the open model's map position. Before, ordinary walls moved and repeated parts stayed at the model's old position, although the model was reported as aligned; the model's bounds left them out too. This covers models with the same and with different coordinate systems, a changed anchor, and models that have repeated parts only. Between different coordinate systems a repeated part keeps one transform while that is estimated to be within 1 mm; an element with a larger part is drawn as an ordinary mesh.
  
  `@ifc-lite/renderer` adds `Renderer.setModelInstanceFrame(modelIndex, frame)` and `getScene().measureModelInstances(modelIndex, map, tolerance)`, `getScene().translateInstancedEntity(expressId, delta)`, `getScene().getInstancedEntitySource(expressId)`, `getScene().instancedSourceMove(expressId, delta)`, `getScene().getModelInstanceFrame(modelIndex)`, `emptyInstanceExtent`, `measureShardInstances` and `sourceDisplacement` to work with a frame before anything is drawn, and `materializeShardOccurrences` takes the frame as an optional last argument.

- [#15003](https://github.com/LTplus-AG/ifc-lite/pull/15003) [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0) Thanks [@louistrue](https://github.com/louistrue)! - A decoded instance can carry an `offset`, a move that is added to its placement in double precision. The renderer draws and reads back the instance at the moved place, also for moves of a centimetre at national-grid coordinates.

- [#15051](https://github.com/LTplus-AG/ifc-lite/pull/15051) [`63317e3`](https://github.com/LTplus-AG/ifc-lite/commit/63317e3868857c04acf340463dc265e1fab7aa0d) Thanks [@louistrue](https://github.com/louistrue)! - Sloped faces of repeated parts are lit from the right side when a part is stretched unevenly, for example because its model was lined up with another one whose plan and height scales differ. This shows in the photoreal view, in streamed tiles and in exports; in the ordinary 3D view only when a part is stretched more than about 11 to 1. The renderer exports `instanceNormalMatrix`, the matrix that turns the normals of a repeated part.

- [#14959](https://github.com/LTplus-AG/ifc-lite/pull/14959) [`808ff14`](https://github.com/LTplus-AG/ifc-lite/commit/808ff141012b84cfc94da216e2912c84f130d6a3) Thanks [@louistrue](https://github.com/louistrue)! - "Fade the rest (X-Ray)" now keeps the chosen elements solid on a model reopened from the browser's stored copy, as on its first opening. Until now they were faded together with every other element of the same colour. Coloured elements that sit among see-through ones of the same material are also drawn solid again on a reopened model. The shapes stay on the graphics card; nothing is read back into memory. New `Renderer.pendingFrameTables()` tells a caller that saves pictures when the last frame could not yet hide or fade single elements in a very large colour group; the viewer then renders again before it takes the picture, and leaves the picture out if the graphics card does not get ready within 5 seconds ([#14772](https://github.com/LTplus-AG/ifc-lite/issues/14772)).

### Patch Changes

- [#15301](https://github.com/LTplus-AG/ifc-lite/pull/15301) [`2175d82`](https://github.com/LTplus-AG/ifc-lite/commit/2175d8278739057702d3d4f4e884aa480e477e37) Thanks [@louistrue](https://github.com/louistrue)! - Released geometry replayed during Exploded or storey-mode switches now consolidates compatible per-slice GPU fragments into bucket batches in bounded-VRAM waves instead of leaving one draw call per slice per bucket ([#15080](https://github.com/LTplus-AG/ifc-lite/issues/15080)).

- [#15300](https://github.com/LTplus-AG/ifc-lite/pull/15300) [`4dd8c53`](https://github.com/LTplus-AG/ifc-lite/commit/4dd8c53fbdc08a65ef0e15e00a0f74cb1f41b980) Thanks [@louistrue](https://github.com/louistrue)! - Speed up triangulation of curved and multi-hole section cut caps while dragging a section plane, producing identical triangles and vertex order.

- [#15097](https://github.com/LTplus-AG/ifc-lite/pull/15097) [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068) Thanks [@louistrue](https://github.com/louistrue)! - The scene, the photoreal view and the GLB reader now turn the normals of a repeated shape with the same code: the new entry point `@ifc-lite/geometry/linear-map` with `normalMap`, `transformNormals` and `linearDeterminant`. `instanceNormalMatrix` of `@ifc-lite/renderer` is that `normalMap`. Tests write unevenly stretched and mirrored copies as GLB, read them back and check every normal.

- [#14689](https://github.com/LTplus-AG/ifc-lite/pull/14689) [`a1ecdce`](https://github.com/LTplus-AG/ifc-lite/commit/a1ecdce4fab1299cb2d1543cddc6b7fc15484020) Thanks [@louistrue](https://github.com/louistrue)! - A streamed model whose view needs more tiles than the GPU memory holds keeps the most important ones. The viewer used to load every wanted tile and let the pool evict the oldest, which were the most important. Now only a less important tile ever makes room, and no more of them than needed. A tile that certainly has no room beside the more important ones is not loaded again, also not with each camera move. When eight in a row turned out to be too large, others that will hardly fit are not prepared either, so the viewer no longer prepares dozens of tiles it can't show. A lack of room for shared shapes never stops tiles that need none. Prepared tiles are kept on disk also when they found no room, and when the browser gives no more space, the oldest of them go. How much is visible at the same time still depends on the GPU memory. A file whose tiles all state the same place, such as Manhattan-V2 ([#14545](https://github.com/LTplus-AG/ifc-lite/issues/14545)), can show fewer objects than before: 49,152 instead of 66,560 there, and of the 2,000 nearest in one view 463 instead of 967. All its tiles count as equally important, so the first ones stay, which are larger. The GPU memory is full in both cases. Every buffer needs its memory in one piece, so the plan looks for gaps that are long enough, not only for enough bytes. `UnboundedTileLayer.isFull()` tells the caller when it is nothing unusual that a tile finds no room, `fitsBeside()` whether the memory for tiles can hold a tile next to others, and `tilePoolBytes()` how much of it a tile takes at least.

- [#15097](https://github.com/LTplus-AG/ifc-lite/pull/15097) [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068) Thanks [@louistrue](https://github.com/louistrue)! - Mirrored copies of a repeated shape no longer come out inside out where the viewer works from the meshes it holds: in the IFCX, GLB and KMZ exports, the world view and the photoreal view. Solar analysis reads from the order of the triangles which faces look up, so it could take the wrong side of such a copy.
  
  The engine now hands over every repeated shape in the order of the shape itself and says so with a mark at the end of the instanced shard. A mirrored copy is turned over when that mark is present. A copy squeezed so flat that its stored matrix no longer says whether it mirrors is handed over as a mesh of its own. Models stored in the browser by an earlier version have no mark and behave as before until they are read from the file again.
  
  `decodeInstancedShard` reports the mark as `ownOrder`, and `encodeInstancedShard` writes it with `{ ownOrder: true }`. `Scene.iterateInstancedPieces()` yields `indices` in the order of the occurrence. `@ifc-lite/geometry/linear-map` also has `reverseTriangles`.

- [#15071](https://github.com/LTplus-AG/ifc-lite/pull/15071) [`95e4d46`](https://github.com/LTplus-AG/ifc-lite/commit/95e4d468a7a3df1e7f8ccb022cbadb030ac6128b) Thanks [@louistrue](https://github.com/louistrue)! - Elements that own both plain (flat) and repeated (instanced) shapes now keep the union of both in `Scene.getEntityBoundingBox` and `boundingBoxes` regardless of upload order, both before and after `releaseGeometryData()` / `finishEphemeralStreaming()`, so camera framing, CPU picking, rectangle selection, and zone bounds include all parts ([#15027](https://github.com/LTplus-AG/ifc-lite/issues/15027)).

- [#14752](https://github.com/LTplus-AG/ifc-lite/pull/14752) [`48ca409`](https://github.com/LTplus-AG/ifc-lite/commit/48ca4095f4708bd3c4e5c1417140e2b8a30c42fa) Thanks [@louistrue](https://github.com/louistrue)! - `Scene.addInstancedShard` takes an optional count of the instanced occurrences known to follow, so a stored scene engages the GPU instance pool before its first shard uploads instead of uploading every template twice. Preparing a shard's occurrences no longer allocates per occurrence; the prepared bytes are unchanged. Uploading a model that was never moved no longer copies its occurrence records and anchors, and grouping identical templates no longer hashes every byte of each.

- [#14959](https://github.com/LTplus-AG/ifc-lite/pull/14959) [`808ff14`](https://github.com/LTplus-AG/ifc-lite/commit/808ff141012b84cfc94da216e2912c84f130d6a3) Thanks [@louistrue](https://github.com/louistrue)! - Moving the mouse over a small model no longer makes its see-through parts look stronger. The copies made to find the element under the mouse were drawn on top of the elements themselves, in glass and in everything faded by "Fade the rest (X-Ray)", which also cost many extra draw calls per frame ([#14925](https://github.com/LTplus-AG/ifc-lite/issues/14925)).

- [#15003](https://github.com/LTplus-AG/ifc-lite/pull/15003) [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0) Thanks [@louistrue](https://github.com/louistrue)! - With geometry kept only on the GPU (`?perf.gpuOnly`), a model made of repeated shapes only is no longer left out of clash detection, exports, sections and measuring without a message once a second model is added. Its shapes are read back from the stored copy, or the tool says that they are unavailable ([#14894](https://github.com/LTplus-AG/ifc-lite/issues/14894)).

- [#15267](https://github.com/LTplus-AG/ifc-lite/pull/15267) [`1ae2b80`](https://github.com/LTplus-AG/ifc-lite/commit/1ae2b80d5a6bd9aaa3742a1771b804c60c6c81f6) Thanks [@louistrue](https://github.com/louistrue)! - Grouping many distinct instanced geometry templates that share the same sampled hash now indexes crowded buckets by their full geometry hash instead of scanning every group in the bucket linearly, keeping full-array comparison on matches and continuing to match groups after `releaseCpu()` drops their CPU arrays ([#15098](https://github.com/LTplus-AG/ifc-lite/issues/15098)).

- [#15306](https://github.com/LTplus-AG/ifc-lite/pull/15306) [`81f477a`](https://github.com/LTplus-AG/ifc-lite/commit/81f477a0fc7b2aca0132ca966473bb670a1fc31b) Thanks [@louistrue](https://github.com/louistrue)! - Measuring, snapping, section hover, and zoom-to-cursor stay responsive on large models with tens of thousands of repeated parts. Surface picking now indexes repeated parts after a short warm-up at the current scene state (reusing the renderer's flat spatial tree) instead of scanning every part on each pointer move, and triangle raycasting avoids per-triangle temporary allocations, while keeping small models and single-move drags on the direct scan with identical hit selection, tie-breaking, visibility, section clipping, and edit updates.

- [#15316](https://github.com/LTplus-AG/ifc-lite/pull/15316) [`384e956`](https://github.com/LTplus-AG/ifc-lite/commit/384e956718d7382606e622414e51e9c18ddd1290) Thanks [@louistrue](https://github.com/louistrue)! - Reopened models served from the browser's stored copy now work in deviation analysis and selection quantity mesh areas without reloading the file or keeping all shapes in memory:
  
  - **BIM ↔ scan deviation:** deviation analysis reads stored flat shapes alongside instanced shapes, keeps the uploaded BVH across COPC point-cloud LOD refreshes, and refuses unreadable, displaced, or mid-run-changed models instead of comparing against only instanced triangles.
  - **Selection mesh areas:** the selection quantities panel computes triangulated surface areas from stored flat shapes on demand when an element of a reopened model is selected, shows loading while reading, and withholds rescaled or unreadable stored areas rather than showing `0 m²`.

- [#15132](https://github.com/LTplus-AG/ifc-lite/pull/15132) [`4720d74`](https://github.com/LTplus-AG/ifc-lite/commit/4720d744484dfa0d542e475a177af9e083aabbe9) Thanks [@louistrue](https://github.com/louistrue)! - Measuring and snapping now read the stored ordinary shapes of a model reopened from the browser cache, so surface hits and magnetic edge/vertex/corner snaps match the first opening. Stored shapes are read on demand with single-flight coalescing, indexed with a BVH for fast raycasts, refused cleanly if the stored copy is unreadable or the model was turned or aligned, and released as soon as you leave the Measure tool.

- [#15189](https://github.com/LTplus-AG/ifc-lite/pull/15189) [`bcce5cb`](https://github.com/LTplus-AG/ifc-lite/commit/bcce5cb92585c8b41f80c1ff7bf8b8d97fc28383) Thanks [@louistrue](https://github.com/louistrue)! - Site-context building outlines, appearance editing and re-meshing now read back the stored shapes of a model reopened from the browser's copy ([#14770](https://github.com/LTplus-AG/ifc-lite/issues/14770)). Site-context subject matching finds the model's own building outline after reopening and reports a refusal when stored shapes are unreadable or displaced. Re-meshing and appearance editing promote a reopened model's stored flat shapes into live geometry while keeping GPU-instanced templates and the camera in place, so edits never leave ghost snapshot geometry behind and refuse cleanly when the stored copy cannot be read or was turned.

- [#15135](https://github.com/LTplus-AG/ifc-lite/pull/15135) [`b1db5b5`](https://github.com/LTplus-AG/ifc-lite/commit/b1db5b5520cf4066e3bc66dff1868d3470c561b3) Thanks [@louistrue](https://github.com/louistrue)! - Opening the same file again draws its parts in the same order, so see-through parts blend to the same colours, for example with "Fade the rest (X-Ray)". Before, the order followed the order in which the shapes were loaded. Overlapping see-through copies of one repeated part, and repeated parts in very large models, can still differ from load to load.

- [#15158](https://github.com/LTplus-AG/ifc-lite/pull/15158) [`eba0abe`](https://github.com/LTplus-AG/ifc-lite/commit/eba0abe39e7924a5eb5a950c83a1236d3ef167bc) Thanks [@louistrue](https://github.com/louistrue)! - Reduce WebGPU uploads for meshes whose local indices fit in one byte. The renderer expands them to the same 32-bit draw indices in the existing compute pass.

- [#14689](https://github.com/LTplus-AG/ifc-lite/pull/14689) [`a1ecdce`](https://github.com/LTplus-AG/ifc-lite/commit/a1ecdce4fab1299cb2d1543cddc6b7fc15484020) Thanks [@louistrue](https://github.com/louistrue)! - `UnboundedTileLayer` holds far more of a model in the same GPU memory. Its buffers were handed out in pages of 64 KiB, but most shared shapes and instance groups are far smaller. 512 different shapes filled their pool, every further tile with a new shape was refused, and a tile with more than 512 shapes of its own could never load. Pages now have 1 KiB.
  
  `uploadTile()` takes a new optional parameter `room`: the tiles that may leave for the new one, the least important first, and how many tiles may stay. Then no other tile leaves, only as many as needed, and none when all of them together are not enough. This counts the memory for tiles, for shared shapes and for product tables. `memoryFreed()` tells when to try again. Tiles and product tables each take less than 80 % of their memory, as before. Without `room` the tiles drawn longest ago leave, as before.

- [#15048](https://github.com/LTplus-AG/ifc-lite/pull/15048) [`1efa12c`](https://github.com/LTplus-AG/ifc-lite/commit/1efa12c9ae4254644affd027818bc3d24c006b44) Thanks [@louistrue](https://github.com/louistrue)! - A tile of a streamed model is shown when one of its own shared shapes lies in the middle of nearly full GPU memory ([#14890](https://github.com/LTplus-AG/ifc-lite/issues/14890)). Such a shape used to stay where it was and split the free memory into gaps that were too short for the tile's other shapes. It is now loaded again in another place, unless a tile that stays visible uses it.
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/geometry@12.1.0

## 9.5.0

### Minor Changes

- [#14884](https://github.com/LTplus-AG/ifc-lite/pull/14884) [`396128c`](https://github.com/LTplus-AG/ifc-lite/commit/396128cf8a6d2e0412e72f7471022f93eac66b35) Thanks [@louistrue](https://github.com/louistrue)! - `Camera.getMoveCount()` tells whether somebody has moved the camera. It rises with every change of the view a caller makes and with every tween it starts, but not while a tween or inertia that is already running moves the camera on. An app that computes a view in the background needs this to drop a late result: the camera is moved from many places, and comparing poses cannot tell a new move from the end of an earlier animation.
  
  `animateTo` and `animateToWithUp` apply the pose at once when the duration is not a finite number. Before, the camera did not get there and the returned promise never resolved.

### Patch Changes

- [#14613](https://github.com/LTplus-AG/ifc-lite/pull/14613) [`84afde6`](https://github.com/LTplus-AG/ifc-lite/commit/84afde6eacb922903c24b042d37fcb3ecace17d8) Thanks [@louistrue](https://github.com/louistrue)! - A click or hover on a small model in the moment before its scene is finished no longer stops the viewer from saving that scene, so the next open is fast again ([#14580](https://github.com/LTplus-AG/ifc-lite/issues/14580)). Selecting an element in that moment could have the same effect. The capture now ignores the mesh copies made for picking and highlighting; any other individual mesh still prevents it.

- [#14550](https://github.com/LTplus-AG/ifc-lite/pull/14550) [`0c07f36`](https://github.com/LTplus-AG/ifc-lite/commit/0c07f36f02f5b4df8acfd5c7b14e78053bb5c243) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: move the appearance editing of `Scene` into `SceneAppearanceLayer` (`scene-appearance-layer.ts`) and its bucket batch building into `SceneBatchLayer` (`scene-batch-layer.ts`). Rendering and the public API are unchanged.

- [#14550](https://github.com/LTplus-AG/ifc-lite/pull/14550) [`0c07f36`](https://github.com/LTplus-AG/ifc-lite/commit/0c07f36f02f5b4df8acfd5c7b14e78053bb5c243) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: move the state of `Scene` into a `SceneCore` base class (`scene-core.ts`) and its GPU-instancing methods into `SceneInstanceLayer` (`scene-instance-layer.ts`). Rendering and the public API are unchanged.

- [#14550](https://github.com/LTplus-AG/ifc-lite/pull/14550) [`0c07f36`](https://github.com/LTplus-AG/ifc-lite/commit/0c07f36f02f5b4df8acfd5c7b14e78053bb5c243) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: move the mesh registry, bucket keys and shared frames of `Scene` into `SceneGeometryLayer` (`scene-geometry-layer.ts`) and its GPU/host residency into `SceneResidencyLayer` (`scene-residency-layer.ts`). Rendering and the public API are unchanged.

- [#14550](https://github.com/LTplus-AG/ifc-lite/pull/14550) [`0c07f36`](https://github.com/LTplus-AG/ifc-lite/commit/0c07f36f02f5b4df8acfd5c7b14e78053bb5c243) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: move the partial batches, colour overrides and textured meshes of `Scene` into `SceneOverrideLayer` (`scene-override-layer.ts`) and its entity removal, movement and placement into `SceneEntityLayer` (`scene-entity-layer.ts`). Rendering and the public API are unchanged.

- [#14781](https://github.com/LTplus-AG/ifc-lite/pull/14781) [`7318d29`](https://github.com/LTplus-AG/ifc-lite/commit/7318d2964b5f9504df3d6907591dab0093bed0cc) Thanks [@louistrue](https://github.com/louistrue)! - A scene drawn from its stored snapshot without source meshes now reports the triangles of all its elements, not only the GPU-instanced ones.

- [#14630](https://github.com/LTplus-AG/ifc-lite/pull/14630) [`a155e0a`](https://github.com/LTplus-AG/ifc-lite/commit/a155e0a8de9dcb5d80c791645c96de9120b12a98) Thanks [@louistrue](https://github.com/louistrue)! - No outline is drawn between the tiles of a terrain any more. Terrain is cut into tiles that are entities of their own, and the edge pass drew each cut as an object outline, a grid on the ground. The outlines of the model on the terrain, of a selected tile and between ordinary elements are unchanged. This applies wherever two meshes with `smoothNormals` touch: as inside one mesh, only a crease or a step of more than about 1% of the view distance gets a line. In an HDR render, an opaque mesh with a roughness below 0.55 and no colour override keeps its outline, because reflections use that value; terrain is matte and not affected. The faded surroundings of the X-Ray view follow the same rule.
- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`b851dac`](https://github.com/LTplus-AG/ifc-lite/commit/b851dac810a39147b296e44e4494057799ebd0b1)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/geometry@12.0.1

## 9.4.1

### Patch Changes

- [#14530](https://github.com/LTplus-AG/ifc-lite/pull/14530) [`e90c825`](https://github.com/LTplus-AG/ifc-lite/commit/e90c825c70b5ba753bdbbd4444a6d5b0f624b911) Thanks [@louistrue](https://github.com/louistrue)! - Move the frame, picking and overlay members of `Renderer` into base classes. No behaviour change.

- [#14530](https://github.com/LTplus-AG/ifc-lite/pull/14530) [`e90c825`](https://github.com/LTplus-AG/ifc-lite/commit/e90c825c70b5ba753bdbbd4444a6d5b0f624b911) Thanks [@louistrue](https://github.com/louistrue)! - Move the lifecycle and the mesh and point-cloud content of `Renderer` into base classes. No behaviour change.

- [#14530](https://github.com/LTplus-AG/ifc-lite/pull/14530) [`e90c825`](https://github.com/LTplus-AG/ifc-lite/commit/e90c825c70b5ba753bdbbd4444a6d5b0f624b911) Thanks [@louistrue](https://github.com/louistrue)! - Move the state and the host objects of `Renderer` into base classes. No behaviour change. The published types no longer list most of the class's internal members, so bracket access such as `renderer['device']` no longer type-checks.

- [#14481](https://github.com/LTplus-AG/ifc-lite/pull/14481) [`ca79153`](https://github.com/LTplus-AG/ifc-lite/commit/ca7915312b3a61ffe552b33e01e0773242272c2a) Thanks [@louistrue](https://github.com/louistrue)! - Split the renderer's frame body into modules for the drawing buffer, the main pass and the post passes. No behaviour change.

- [#14595](https://github.com/LTplus-AG/ifc-lite/pull/14595) [`75ae605`](https://github.com/LTplus-AG/ifc-lite/commit/75ae6055285edd2ba971b0c0e69479cd2a9185d9) Thanks [@louistrue](https://github.com/louistrue)! - Sun shadows appear for every loaded scene. The shadow map was fitted to tracked model bounds, which a host that uploads geometry to the scene directly leaves unset or behind, so shadows were missing or covered only one of several models. It is now fitted to what the scene draws.
- Updated dependencies [[`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5)]:
  - @ifc-lite/spatial@1.16.4
  - @ifc-lite/data@7.4.1
  - @ifc-lite/geometry@12.0.0

## 9.4.0

### Minor Changes

- [#14395](https://github.com/LTplus-AG/ifc-lite/pull/14395) [`63559ab`](https://github.com/LTplus-AG/ifc-lite/commit/63559abdc963bff346ec9a18fcc0542196c9c9f7) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded source-neutral context resource accounting (`ContextBudgetLedger`) and model placement getters in `@ifc-lite/renderer`, and wire canonical city-model / worldwide context ingestion, terrain clipping & restoration, rights-gated offline freeze export, `WorldwideContextSection`, progressive `ViewerContextStreamSession`, architectural look-dev presets, and the live `GeodeticTrustBadge` in `@ifc-lite/viewer`.

- [#14159](https://github.com/LTplus-AG/ifc-lite/pull/14159) [`311e00d`](https://github.com/LTplus-AG/ifc-lite/commit/311e00d77a137027be45688e00f26c377d6b67e1) Thanks [@louistrue](https://github.com/louistrue)! - `SceneContents.appendToBatches` accepts the optional `sourceCounted` argument that `Scene` already takes. Pass `true` for meshes that are not model geometry, such as an authoring preview: they are drawn but neither change `getTriangleCounts()` nor mark the count as incomplete.

- [#14353](https://github.com/LTplus-AG/ifc-lite/pull/14353) [`b95ec32`](https://github.com/LTplus-AG/ifc-lite/commit/b95ec32767be85860fc32c37c2fa08e8c22da816) Thanks [@louistrue](https://github.com/louistrue)! - Add optional `onTilesChanged` notification callback to `UnboundedTileLayer` so hosts can schedule a redraw when async `popErrorScope()` product-buffer verification or queued page upload drains complete.

### Patch Changes

- [#14371](https://github.com/LTplus-AG/ifc-lite/pull/14371) [`d8bf017`](https://github.com/LTplus-AG/ifc-lite/commit/d8bf017973395dbd9ee7e0dbc272afeb70cec328) Thanks [@louistrue](https://github.com/louistrue)! - Replace the O(n) `Array.filter` scan in `DrawGroups.leave` with an indexed O(1) swap-remove so draw-group membership removal under `GpuInstancePool` scales linearly with group size instead of quadratically, releasing each group's index map when it empties.

- [#14389](https://github.com/LTplus-AG/ifc-lite/pull/14389) [`9c30c78`](https://github.com/LTplus-AG/ifc-lite/commit/9c30c7863173c658910331e53b9741742740035c) Thanks [@louistrue](https://github.com/louistrue)! - Correct the fillet angle for vertical tangents in the optional WebGPU extrusion shader. This prevents I-shaped beams from gaining volume on Metal.

- [#14390](https://github.com/LTplus-AG/ifc-lite/pull/14390) [`c3dd3f0`](https://github.com/LTplus-AG/ifc-lite/commit/c3dd3f0a44627f8628cba771523aaae4e47b0226) Thanks [@louistrue](https://github.com/louistrue)! - Reduce WebGPU upload traffic for repeated vertex data in flat geometry and instanced templates. The renderer decodes packed staging buffers on the GPU before expanding vertices into the existing draw layout.

- [#13943](https://github.com/LTplus-AG/ifc-lite/pull/13943) [`080a508`](https://github.com/LTplus-AG/ifc-lite/commit/080a5085ae8c3b71b161b222bfcce5bd82947365) Thanks [@louistrue](https://github.com/louistrue)! - Separate textured and individual mesh shadow draws while preserving visibility filters and camera-relative placement.

- [#14355](https://github.com/LTplus-AG/ifc-lite/pull/14355) [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356) Thanks [@louistrue](https://github.com/louistrue)! - Optimize File-backed out-of-core sparse streaming with 16 KiB LZ4 blocks, bounded single-pass mapped-item affinity routing, uniform per-worker backpressure, and deferred blocked-source handoff; add automatic per-template recovery when `GpuInstancePool` compute-pipeline validation fails.

- [#14004](https://github.com/LTplus-AG/ifc-lite/pull/14004) [`8524058`](https://github.com/LTplus-AG/ifc-lite/commit/8524058901180c6ad704526fc63b071fecbc2e84) Thanks [@louistrue](https://github.com/louistrue)! - Extract entity removal, translation, rotation, and model placement helpers from `Scene` into `scene-entity-removal.ts` and `scene-entity-transforms.ts`.

- [#14013](https://github.com/LTplus-AG/ifc-lite/pull/14013) [`1c6b1c8`](https://github.com/LTplus-AG/ifc-lite/commit/1c6b1c8c5a2b584e0b0ee9e317357fc8caac853d) Thanks [@louistrue](https://github.com/louistrue)! - Extract `Scene` instanced template lifecycle and flat geometry clear helpers into dedicated internal modules (`scene-instanced-lifecycle.ts`, `scene-clear-flat.ts`) with zero public API changes.

- [#14012](https://github.com/LTplus-AG/ifc-lite/pull/14012) [`8cad6eb`](https://github.com/LTplus-AG/ifc-lite/commit/8cad6eb453fc4e4554b42aaf5359502b2ed4e4bd) Thanks [@louistrue](https://github.com/louistrue)! - Extract GPU/host residency, eviction, and cold-tier restore helpers from `Scene` into `scene-residency.ts`.

- [#13931](https://github.com/LTplus-AG/ifc-lite/pull/13931) [`871caf7`](https://github.com/LTplus-AG/ifc-lite/commit/871caf7b05ef77839efb3dbb2a4fe81bb2044dd9) Thanks [@louistrue](https://github.com/louistrue)! - Isolate frame failure diagnostics, retry limits and persistent degradation reporting in each renderer.

- [#14223](https://github.com/LTplus-AG/ifc-lite/pull/14223) [`1d2c7cb`](https://github.com/LTplus-AG/ifc-lite/commit/1d2c7cb14836377708bb501d727b7bd9e3e22398) Thanks [@louistrue](https://github.com/louistrue)! - Build the renderer's two frame-setup host objects once instead of on every frame.

- [#14030](https://github.com/LTplus-AG/ifc-lite/pull/14030) [`573bbb0`](https://github.com/LTplus-AG/ifc-lite/commit/573bbb058833a60e02ce251d8fc21f6890a5d2d4) Thanks [@louistrue](https://github.com/louistrue)! - Extract per-frame visibility, selection/X-Ray bookkeeping, and pre-main-pass setup helpers from `renderer.ts` into `renderer-frame-visibility.ts` and `renderer-frame-setup.ts`.

- [#14018](https://github.com/LTplus-AG/ifc-lite/pull/14018) [`545948f`](https://github.com/LTplus-AG/ifc-lite/commit/545948f3f3525cb68886c94c5464f659871db9e1) Thanks [@louistrue](https://github.com/louistrue)! - Extract `init()`, `initOnce()`, `whenReady()`, `markReady()`, `rejectReadyWaiters()`, and `onDeviceLost()` helpers from `renderer.ts` into `renderer-init-lifecycle.ts`.

- [#14021](https://github.com/LTplus-AG/ifc-lite/pull/14021) [`193e1e6`](https://github.com/LTplus-AG/ifc-lite/commit/193e1e6d6934210b90d1809fddd3d7d5bdfe71ef) Thanks [@louistrue](https://github.com/louistrue)! - Extract live HDR raster-resolve (`setRasterResolveOptions`, `setLiveRendering`, `activateRasterPipeline`) and GPU picking / surface-probe / clip helpers from `renderer.ts` into `renderer-live-hdr-and-picking.ts`.

- [#14416](https://github.com/LTplus-AG/ifc-lite/pull/14416) [`dab115f`](https://github.com/LTplus-AG/ifc-lite/commit/dab115feaab33bcc5e6f7422eb49abef572438b4) Thanks [@louistrue](https://github.com/louistrue)! - Migrate Gaussian splat rendering dependencies from `@luma.gl/core`, `@luma.gl/webgpu`, and `@luma.gl/splats` 9.4.2 to the consolidated luma.gl 10.0.6 packages (`@luma.gl/core` and `@luma.gl/engine`), dropping the now-upstreamed `depthConvention` and `depthInterval` local patch hunks while retaining the `sortMetric` and GPU-only/packed-SH extensions.

- [#14033](https://github.com/LTplus-AG/ifc-lite/pull/14033) [`6f88347`](https://github.com/LTplus-AG/ifc-lite/commit/6f88347fb00bcd29fe58dd35021ecc53b41e3089) Thanks [@louistrue](https://github.com/louistrue)! - Extract overlay forwarding, GPU-instancing toggle, readiness/device gating, color-frame capture gating, and destroy lifecycle helpers from `renderer.ts` into `renderer-overlays-and-readiness.ts`.

- [#14028](https://github.com/LTplus-AG/ifc-lite/pull/14028) [`6a458b2`](https://github.com/LTplus-AG/ifc-lite/commit/6a458b26a62e38c290baa9cb32f5ccb20ac6ba79) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: extract `Scene` flat `MeshData` registry and hydrated mesh disposal helpers into `scene-meshdata-registry.ts`. Rendering and the public API are unchanged.

- [#14031](https://github.com/LTplus-AG/ifc-lite/pull/14031) [`a6ed717`](https://github.com/LTplus-AG/ifc-lite/commit/a6ed7170efe5fffab4fd1101d07ed0018679b0e6) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: extract Scene partial batch partitioning, color overrides, and GPU stats helpers into scene-partial-and-overrides.ts. Rendering and the public API are unchanged.

- [#14032](https://github.com/LTplus-AG/ifc-lite/pull/14032) [`09af248`](https://github.com/LTplus-AG/ifc-lite/commit/09af2484b56b679bd7c8a104a285b21b823f2fe8) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: extract Scene streaming queue, fragment creation, and bounds helpers into scene-queue-and-bounds.ts. Rendering and the public API are unchanged.

- [#14029](https://github.com/LTplus-AG/ifc-lite/pull/14029) [`47376f3`](https://github.com/LTplus-AG/ifc-lite/commit/47376f3824b3729237ae83f18b81411d11bbaa99) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: extract Scene ephemeral finish, CPU release, and color/batch mutation helpers into scene-release-and-colors.ts. Rendering and the public API are unchanged.

- [#14285](https://github.com/LTplus-AG/ifc-lite/pull/14285) [`e1a1a5d`](https://github.com/LTplus-AG/ifc-lite/commit/e1a1a5de17a88267805d04ce8dd90a9078c61855) Thanks [@louistrue](https://github.com/louistrue)! - Refund the full vertex stride, including the entity ID, when removing a mesh so replacement geometry that fits in the same bucket no longer triggers an unnecessary split.

- [#14456](https://github.com/LTplus-AG/ifc-lite/pull/14456) [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf) Thanks [@louistrue](https://github.com/louistrue)! - Split large compact mesh uploads across frames using the time spent placing geometry. Count compact uploads and batch preparation against streaming time budgets so the viewer can handle input between batches.

- [#14456](https://github.com/LTplus-AG/ifc-lite/pull/14456) [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf) Thanks [@louistrue](https://github.com/louistrue)! - Spread the end-of-stream move of compact meshes to merged batches over several turns, so the viewer keeps drawing and handling input while a large model settles. A load whose compact meshes all move to merged batches can now be stored as a finished scene.
- Updated dependencies [[`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4)]:
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/data@7.4.0

## 9.3.0

### Minor Changes

- [#14039](https://github.com/LTplus-AG/ifc-lite/pull/14039) [`cc71e41`](https://github.com/LTplus-AG/ifc-lite/commit/cc71e418811e6efea03906244c1f5613048d6fd0) Thanks [@louistrue](https://github.com/louistrue)! - Add multi-level octree HLOD (`UnboundedHlodOctree`) with perspective/orthographic projection support and `hlodDrawnBoxes`/`hlodOctreeLevels` telemetry on `UnboundedTileLayer` for local IFC streaming ([#13627](https://github.com/LTplus-AG/ifc-lite/issues/13627)).

### Patch Changes

- [#13929](https://github.com/LTplus-AG/ifc-lite/pull/13929) [`ebda302`](https://github.com/LTplus-AG/ifc-lite/commit/ebda3027807c92fa5e8df3afdaba718bfc27ce93) Thanks [@louistrue](https://github.com/louistrue)! - Isolate CPU ray and rectangle selection while preserving flat, instanced and GPU batch picking behavior.

- [#13947](https://github.com/LTplus-AG/ifc-lite/pull/13947) [`fe0d04c`](https://github.com/LTplus-AG/ifc-lite/commit/fe0d04c5e1c25257e7dae6c8565f017df8ec8ed0) Thanks [@louistrue](https://github.com/louistrue)! - Isolate overflow uniform allocation for section overlay lines and preserve cleanup and retry behavior when binding fails.

- [#13925](https://github.com/LTplus-AG/ifc-lite/pull/13925) [`679936e`](https://github.com/LTplus-AG/ifc-lite/commit/679936e3d59b10eb213e9a9e1e07b05d5d43996c) Thanks [@louistrue](https://github.com/louistrue)! - Group raster pipeline compilation and caching by device while keeping transparent, textured, quantized and X-Ray pipelines lazy.

- [#13984](https://github.com/LTplus-AG/ifc-lite/pull/13984) [`7818c21`](https://github.com/LTplus-AG/ifc-lite/commit/7818c21366bc26fd8860ba9d1eef105171e063af) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: the main colour pass's geometry draws (batched, instanced, textured, partial, transparent and selection draws, plus the per-mesh fallback) move out of the renderer's frame body into their own module. Rendering and the public API are unchanged.

- [#14005](https://github.com/LTplus-AG/ifc-lite/pull/14005) [`d70631a`](https://github.com/LTplus-AG/ifc-lite/commit/d70631aded26d45451db0a8bb908913a59b59379) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: extract `Renderer` barrel re-exports to `renderer-exports.ts` and move GPU teardown, authored-owner staging, overlay theme repainting, and external tile-layer wiring helpers into `renderer-lifecycle-helpers.ts`. Rendering behavior and public API are unchanged.

- [#13993](https://github.com/LTplus-AG/ifc-lite/pull/13993) [`080cec9`](https://github.com/LTplus-AG/ifc-lite/commit/080cec91f52e619eb0f343ba77b593dc883ec196) Thanks [@louistrue](https://github.com/louistrue)! - Internal refactor: the scene's streaming finalize (re-grouping streamed meshes and rebuilding their batches, synchronously or time-sliced, with rollback on failure) moves into its own module. Rendering and the public API are unchanged.

- [#14014](https://github.com/LTplus-AG/ifc-lite/pull/14014) [`5c8b514`](https://github.com/LTplus-AG/ifc-lite/commit/5c8b51437f0dbc53c777af6e7ab0a9c858cf7a94) Thanks [@louistrue](https://github.com/louistrue)! - Extract point-cloud, placement-transform, deviation, EDL, batched geometry upload, camera-fit, and highlight-upload helpers from `renderer.ts` into `renderer-uploads-and-clouds.ts`.

- [#13968](https://github.com/LTplus-AG/ifc-lite/pull/13968) [`7fe6d53`](https://github.com/LTplus-AG/ifc-lite/commit/7fe6d535a865a8b42394d95f3812059d10b8f8ef) Thanks [@louistrue](https://github.com/louistrue)! - Isolate procedural sky drawing and retain the sky pass across background toggles.

- [#13957](https://github.com/LTplus-AG/ifc-lite/pull/13957) [`0a627fd`](https://github.com/LTplus-AG/ifc-lite/commit/0a627fd5ba469a09c0dff2c7645275a8e3b68eaa) Thanks [@louistrue](https://github.com/louistrue)! - Share render attachment handling across streamed tile draws and empty MSAA resolves while preserving scene depth and stencil.
- Updated dependencies [[`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1), [`93970b8`](https://github.com/LTplus-AG/ifc-lite/commit/93970b8b55702b387bee30f41d8b62ab68a8f580), [`ecc7967`](https://github.com/LTplus-AG/ifc-lite/commit/ecc7967c39e8bc8336c742e607111994ac4cec40)]:
  - @ifc-lite/data@7.3.1
  - @ifc-lite/geometry@11.2.0

## 9.2.0

### Minor Changes

- [#13589](https://github.com/LTplus-AG/ifc-lite/pull/13589) [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d) Thanks [@louistrue](https://github.com/louistrue)! - Support per-solid GPU tessellation flag readback during compute and GPU-side removal of rejected entities' index ranges before scene adoption.
  
  Accept an IFGP class mask at load time. Products with a solid outside the mask stay in the CPU meshing pipeline.

- [#13658](https://github.com/LTplus-AG/ifc-lite/pull/13658) [`fcdc329`](https://github.com/LTplus-AG/ifc-lite/commit/fcdc329b220cce3d6478f4fea64ba51be1094e30) Thanks [@louistrue](https://github.com/louistrue)! - Allow opt-in WebGPU tessellation for eligible IFC products with a single material colour or an authored surface finish. GPU batches preserve the selected item's colour, metallic and roughness. Products with several solid records, and extrusions whose CPU mesh would open at a nearly collinear profile vertex, stay on the CPU.

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.

- [#13808](https://github.com/LTplus-AG/ifc-lite/pull/13808) [`7c708c1`](https://github.com/LTplus-AG/ifc-lite/commit/7c708c1a3da946ee23fbe61e6e8c4a89569c3f90) Thanks [@louistrue](https://github.com/louistrue)! - Move the scene raster pipeline descriptors out of the `RenderPipeline` constructor into an internal module. The pipelines are built from the same descriptors as before.

- [#13747](https://github.com/LTplus-AG/ifc-lite/pull/13747) [`af44f34`](https://github.com/LTplus-AG/ifc-lite/commit/af44f343326cc93744deb1eacc6a9cca0d17d5ad) Thanks [@louistrue](https://github.com/louistrue)! - Split `snap-detector.ts` into its snap types, candidate finders and magnetic edge lock modules, with no change to snapping behaviour or the public API.
- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`7287b5f`](https://github.com/LTplus-AG/ifc-lite/commit/7287b5ff6b1aa2e70e63e62f6d2e0e5bb178a998), [`2771e2f`](https://github.com/LTplus-AG/ifc-lite/commit/2771e2f6eb9a186fc637ef5e415a693cea3bfb20), [`d88d301`](https://github.com/LTplus-AG/ifc-lite/commit/d88d3018e8290a3287d09df2d214dd7cac3471e3), [`4b8be1f`](https://github.com/LTplus-AG/ifc-lite/commit/4b8be1f7df24d0f0f596f5597b1e9379ae48f4b1)]:
  - @ifc-lite/geometry@11.1.0
  - @ifc-lite/data@7.3.0

## 9.1.0

### Minor Changes

- [#13195](https://github.com/LTplus-AG/ifc-lite/pull/13195) [`77702a7`](https://github.com/LTplus-AG/ifc-lite/commit/77702a79057566f019c9524524aa86bdd0fed605) Thanks [@louistrue](https://github.com/louistrue)! - Make 3D camera panning adaptive and 1:1 cursor-locked across perspective and orthographic modes: sample the grabbed surface depth `d_pan` at pan start (CPU raycast or gated `[#8769](https://github.com/LTplus-AG/ifc-lite/issues/8769)` GPU depth probe with bounded empty-sky fallback), scale perspective pan by `2 * d_pan * tan(fov / 2) / canvasHeight` and orthographic pan by `2 * orthoSize / canvasHeight` using CSS pixel extents (`[#5383](https://github.com/LTplus-AG/ifc-lite/issues/5383)`), keep pan inertia continuous and scale-invariant, and enforce `[#7493](https://github.com/LTplus-AG/ifc-lite/issues/7493)` RTE envelope admission atomically across mouse drag, wheel/trackpad, and touch pan gestures.

- [#12894](https://github.com/LTplus-AG/ifc-lite/pull/12894) [`d3550b6`](https://github.com/LTplus-AG/ifc-lite/commit/d3550b6cd0e873e040fbee14e630a1bc8578d78b) Thanks [@louistrue](https://github.com/louistrue)! - `Camera.setAnimationClock(now)` times timed tweens (`animateTo*`) by a caller's clock instead of the wall clock, so a camera path can be sampled offline by setting the time and calling `update()`. Any finite clock value works, 0 and negative included. Replacing it during a tween keeps the tween's elapsed time, and a tween never extrapolates before its start.

- [#13193](https://github.com/LTplus-AG/ifc-lite/pull/13193) [`65390de`](https://github.com/LTplus-AG/ifc-lite/commit/65390def0644cac2eb408dcfed1bec69f0c92bdc) Thanks [@louistrue](https://github.com/louistrue)! - Make perspective and orthographic zoom scale-aware with a healthy forward target depth floor, near-plane stray depth-probe protection, conserved-budget tactile standoff detent with deliberate interior push-through and wall-thickness grace, guaranteed fast zoom-out recovery (`<= 25` notches), and behind-eye surface hit cache invalidation across wheel, toolbar, SpaceMouse, and touch pinch gestures.

- [#13223](https://github.com/LTplus-AG/ifc-lite/pull/13223) [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04) Thanks [@louistrue](https://github.com/louistrue)! - Add zero-hydration compact-shell position/index decoding and exact-bounds accumulation (`@ifc-lite/geometry/compact-shell`), zero-materialization `Scene.getInstancedClashSnapshot()` (`@ifc-lite/renderer`), spatial-hash clash clustering, and `ClashChunkWorker`-backed `WasmKernel` (`@ifc-lite/clash`).

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#12962](https://github.com/LTplus-AG/ifc-lite/pull/12962) [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8) Thanks [@louistrue](https://github.com/louistrue)! - Speed up click-to-first-visible-geometry across cold loads, warm reloads, and large models:
  
  - `@ifc-lite/geometry`: add `@ifc-lite/geometry/scout` subpath (`prewarmGeometryWorkers`, `releaseWarmGeometryWorkers`, `startPrefixGeometryScout`), opt-in `GeometryProcessorOptions.deferMainThreadInit` to skip eager main-thread WASM init on parallel worker-pool loads, standby worker handoff in `processParallel`, and HTML boot `WebAssembly.Module` adoption in `compileSharedWasmModule`.
  - `@ifc-lite/renderer`: add opt-in `prewarmAdapterWithTimeout` GPUDevice prewarm, initialize secondary pipelines/overlays/picker lazily, hoist and layout-mask `DrawStream` pipelines across model swaps, and support `RenderOptions.deferPostPasses` to skip speculative shader compiles while loading.
  - `@ifc-lite/viewer`: add HTML boot WASM `compileStreaming` prewarm plugin, synchronous single-`.ifc` pick routing, speculative prefix scout with direct GPU upload and clean authoritative/cache handoff, deferred WebGL context teardown during loads, and targeted store selectors in `ViewportContainer`.

- [#13106](https://github.com/LTplus-AG/ifc-lite/pull/13106) [`8bc1e99`](https://github.com/LTplus-AG/ifc-lite/commit/8bc1e998f004822b890421b16230ef9ec3398171) Thanks [@louistrue](https://github.com/louistrue)! - GPU-driven instancing (off by default, `perf.gpuInstancing`) no longer costs GPU memory on models that do not repeat much. The viewer sets an adaptive threshold: a load stays on the per-template path until it holds 16,384 instanced occurrences, then the pool takes over the templates already uploaded. The pool's tables grow with the occurrences instead of starting at 65,536 of them, and give their growth slack back when the load settles. Templates with identical geometry share one vertex and index buffer, and pooled templates no longer allocate placeholder buffers of their own (about 128 KiB of video memory each on D3D12). Renderer callers can opt into a threshold with `setGpuInstancing(enabled, minOccurrences)`. Omitting the threshold preserves immediate engagement. The viewer's `__ifc_lite_render_stats__()` hook reports occurrences, templates and whether the pool engaged under `instancing`.

- [#13159](https://github.com/LTplus-AG/ifc-lite/pull/13159) [`bdd1213`](https://github.com/LTplus-AG/ifc-lite/commit/bdd12131f7276d4f02489f4a4cbf9952b2f97367) Thanks [@louistrue](https://github.com/louistrue)! - Extend the opt-in `@ifc-lite/renderer/gpu-tessellation` subsystem to cover all 14 IFC parametric extrusion profiles (`RectangleHollow`, `RoundedRectangle`, `IShape`, `AsymmetricIShape`, `LShape`, `UShape`, `TShape`, `CShape`, `ZShape`) and 4-tier arbitrary polygon extrusions with holes (`packArbitraryExtrusions`, `GpuTessellator.dispatchArbitraryExtrusions`).

- [#12958](https://github.com/LTplus-AG/ifc-lite/pull/12958) [`6c6dae8`](https://github.com/LTplus-AG/ifc-lite/commit/6c6dae83a322c327048f6afdfc0029a874b5095b) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in `gpuTessellation` flag (default `false`) on `Renderer`, GPU batch registration (`addGpuTessellatedBatch` / `hasGpuTessellatedBatches`) on `Scene` / `SceneContents` with `PickingManager` `'lanes'` routing, and the `@ifc-lite/renderer/gpu-tessellation` subpath exporting the dominant-load GPU mesh-placement compute pass, fast analytic parametric extrusion dispatch (`GpuTessellator.dispatchParametricExtrusions`), opt-in mesh-equivalence oracle with CPU fallback classifier, and zero-readback `Scene` adapter.

- [#13161](https://github.com/LTplus-AG/ifc-lite/pull/13161) [`f46fd47`](https://github.com/LTplus-AG/ifc-lite/commit/f46fd472d7eaf0db42a9d7e389bab1e18e839125) Thanks [@louistrue](https://github.com/louistrue)! - Extend the opt-in `@ifc-lite/renderer/gpu-tessellation` subsystem with WebGPU compute packers and dispatchers for `IfcSweptDiskSolid`, `IfcRevolvedAreaSolid`, and `IfcSurfaceCurveSweptAreaSolid` (`packSweptDisks`, `packRevolvedSolids`, `packSurfaceCurveSweeps`, and `GpuTessellator.dispatchSweptDisks` / `dispatchRevolvedSolids` / `dispatchSurfaceCurveSweeps`).

- [#13182](https://github.com/LTplus-AG/ifc-lite/pull/13182) [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6) Thanks [@louistrue](https://github.com/louistrue)! - Add lazy IFGP v1 binary decoding, on-demand GPU batch CPU readback (`readbackGpuBatchesAsMeshData`), `Scene.removeGpuTessellatedModel`/`getGpuTessellatedBatches`/`getGpuTessellatedEntityIds`, worker/main-thread `gpuParametric` forwarding in `@ifc-lite/geometry`, and end-to-end viewer streaming/picking/recovery/export integration behind `PERF_FLAGS['gpuTessellation']`.

- [#12975](https://github.com/LTplus-AG/ifc-lite/pull/12975) [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10) Thanks [@louistrue](https://github.com/louistrue)! - Prepare data, parser, and renderer foundations for zero-copy instant model re-open:
  
  - `@ifc-lite/data`: build `EntityTable` lookup indexes lazily and binary-search sorted `expressId` columns on cache/OPFS rehydration.
  - `@ifc-lite/parser`: add opt-in `directLazyLookup: true` on `attachDataStoreAccessors` to resolve single-entity `getProperties`/`getQuantities` via `RelationshipType.DefinesByProperties` when on-demand maps are lazy and unmaterialized (O(degree) for single-set entities; multi-set ordering lazily caches `byType` ranks once per store).
  - `@ifc-lite/renderer`: extend finished-scene snapshots (revision 6) with optional compact GPU pages + LOD1 buffers, zero-copy `Uint8Array` subview decoding, `sceneSnapshotPolicyCompatible` (`f32` snapshot adoption on quantized renderers), `Picker.waitLanesReady()` for immediate lane picking after snapshot adoption, pristine-capture preservation across `requantizeEarlyBatches`, and `queue.writeTexture` upload for `SymbolicTextAtlas`.

- [#13044](https://github.com/LTplus-AG/ifc-lite/pull/13044) [`9eee61b`](https://github.com/LTplus-AG/ifc-lite/commit/9eee61b64f958b5bb83a75a8f6d6cc9744584465) Thanks [@louistrue](https://github.com/louistrue)! - Add optional `preservePerspectivePick` option to `Camera.setSceneBounds` and guard non-finite/inverted bounds; skip redundant `refreshPlacementBounds` on no-op `Renderer.setModelTranslation`, `Renderer.setPointClouds`, `Renderer.setPointCloudTranslation`, and `Renderer.setPointCloudTransform` calls, and keep overlay bounds syncs from shrinking snapshot-seeded camera bounds or invalidating perspective RTE pick snapshots.

- [#13308](https://github.com/LTplus-AG/ifc-lite/pull/13308) [`9803f05`](https://github.com/LTplus-AG/ifc-lite/commit/9803f051f40dfc0af47be5e2325e982144cf0836) Thanks [@louistrue](https://github.com/louistrue)! - Add optional diffuse image-based lighting for the HDR raster renderer. Project a linear equirectangular image once and pass the resulting light probe in the render environment.

- [#13026](https://github.com/LTplus-AG/ifc-lite/pull/13026) [`8e70cb7`](https://github.com/LTplus-AG/ifc-lite/commit/8e70cb7fa7f85b2c1292ae0e27e743f2fb7a8a01) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in exposure (`exposureEv`) and filmic tone mapping (`'aces'` / `'agx'`) to `RasterResolve` while preserving `'none'` at `0 EV` as an exact passthrough ([#12435](https://github.com/LTplus-AG/ifc-lite/issues/12435)).

- [#13284](https://github.com/LTplus-AG/ifc-lite/pull/13284) [`dea8970`](https://github.com/LTplus-AG/ifc-lite/commit/dea89702fd1dadb814788ba050dce779e38ba6e2) Thanks [@louistrue](https://github.com/louistrue)! - Resolve the opt-in raster HDR target from scene-linear colour and expose exposure and tone mapping through Renderer.setRasterResolveOptions.

- [#13325](https://github.com/LTplus-AG/ifc-lite/pull/13325) [`9270163`](https://github.com/LTplus-AG/ifc-lite/commit/927016397245fa14b344900347b3cf6ec58827f4) Thanks [@louistrue](https://github.com/louistrue)! - Add optional screen-space reflections to the linear HDR renderer before temporal antialiasing.

- [#13290](https://github.com/LTplus-AG/ifc-lite/pull/13290) [`46052ad`](https://github.com/LTplus-AG/ifc-lite/commit/46052adcdc75ded18d08d6b5742d7c5faf1589ed) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in temporal anti-aliasing for the HDR raster target. Color history is reprojected with depth rejection and discarded after visibility edits.

- [#13687](https://github.com/LTplus-AG/ifc-lite/pull/13687) [`f1bbac3`](https://github.com/LTplus-AG/ifc-lite/commit/f1bbac3bbf9572d35181649535fa06c34cb85aef) Thanks [@louistrue](https://github.com/louistrue)! - Add runtime Live rendering on SDR viewports. Support prefiltered HDR environment reflections, optional voxel daylight and procedural finishes on the experimental raster path.

- [#13024](https://github.com/LTplus-AG/ifc-lite/pull/13024) [`70c5695`](https://github.com/LTplus-AG/ifc-lite/commit/70c5695d3817a40696e0f2916ed3d7800f63d470) Thanks [@louistrue](https://github.com/louistrue)! - Add zero-copy instanced geometry traversal (`iterateFlatMeshData` / `iterateInstancedPieces`) to `SceneContents` and use it in Render mode scene collection so Render rebuilds transform template-local geometry directly instead of materializing transient world-space copies of every instance ([#12881](https://github.com/LTplus-AG/ifc-lite/issues/12881)).

- [#13025](https://github.com/LTplus-AG/ifc-lite/pull/13025) [`e987d32`](https://github.com/LTplus-AG/ifc-lite/commit/e987d3200128bb8c335238906185a0ceec5e330a) Thanks [@louistrue](https://github.com/louistrue)! - Support section planes, extra section planes, clip boxes and entity colour/lens overrides in photoreal Render mode ([#12386](https://github.com/LTplus-AG/ifc-lite/issues/12386)). If clipping removes all visible geometry, Render stops and reports that the view is empty.

- [#12042](https://github.com/LTplus-AG/ifc-lite/pull/12042) [`617c535`](https://github.com/LTplus-AG/ifc-lite/commit/617c53544a7a0344706f45636750c4dafeda8512) Thanks [@louistrue](https://github.com/louistrue)! - `OverlayTheme` takes optional `selectionOutline` and `hoverOutline` colours (sRGB-direct), so the selection and hover outlines follow the overlay theme like the selection fill does; omitted, they keep the historic selection blue. The viewer names its 3D highlight groups as theme tokens, `highlight-primary` (selection fill, outline and section cap), `highlight-secondary` (hover pre-highlight outline) and `highlight-muted` (the hovered section cap), and drives the renderer and the section caps from them.

- [#13178](https://github.com/LTplus-AG/ifc-lite/pull/13178) [`2f7dac1`](https://github.com/LTplus-AG/ifc-lite/commit/2f7dac1cf18156dd430b9df9ad229d9c11d9e8ae) Thanks [@louistrue](https://github.com/louistrue)! - Add the `@ifc-lite/renderer/unbounded` O(1)-VRAM streaming tile & HLOD layer (`UnboundedTileLayer`, backed by fixed-page GPU pools, RTE section-plane/clip-box uniforms, O(tile) hide/isolate/multi-select visibility patching, and dedicated untagged 32-bit GPU picking) plus `Renderer.setExternalTileLayer` / `getExternalTileLayer` hooks.

### Patch Changes

- [#13268](https://github.com/LTplus-AG/ifc-lite/pull/13268) [`de14d5c`](https://github.com/LTplus-AG/ifc-lite/commit/de14d5ce86db198f63fc074e1f2d61922df81777) Thanks [@louistrue](https://github.com/louistrue)! - Extract scene entity bounds, placement queries, and textured mesh uploads into internal renderer modules. Remove an unused pipeline field and document the expected device-loss error handling.

- [#13191](https://github.com/LTplus-AG/ifc-lite/pull/13191) [`71ee87c`](https://github.com/LTplus-AG/ifc-lite/commit/71ee87ce854c041a0d4c69c05d2b80ba3f597581) Thanks [@louistrue](https://github.com/louistrue)! - Replace spherical-angle camera orbiting with a continuous orthonormal rigid-frame turntable (exact `±90.0°` horizon-locked stop, smooth horizontal plan-spin at `±90.0°`, zero diagonal wobble or pivot drift on off-center pivots, and singularity-free quaternion frame interpolation for preset tweens).

- [#13450](https://github.com/LTplus-AG/ifc-lite/pull/13450) [`e7081a2`](https://github.com/LTplus-AG/ifc-lite/commit/e7081a2fe1bb8a9c00de4b57d6a2e1f063e7a48a) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#13592](https://github.com/LTplus-AG/ifc-lite/pull/13592) [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.

- [#12953](https://github.com/LTplus-AG/ifc-lite/pull/12953) [`e4fec30`](https://github.com/LTplus-AG/ifc-lite/commit/e4fec30cab14c68b053f15f6f3b9f816c9884c52) Thanks [@louistrue](https://github.com/louistrue)! - Reduce geometry upload traffic during streaming by expanding compact vertex and index data on the GPU.

- [#13186](https://github.com/LTplus-AG/ifc-lite/pull/13186) [`8ebc987`](https://github.com/LTplus-AG/ifc-lite/commit/8ebc98755bf03d44d26467c50ec7c0b13b01a645) Thanks [@louistrue](https://github.com/louistrue)! - Make selected elements see-through without changing the IFC. The Elements ribbon has a Transparent toggle, an Opacity menu (10 to 90%) and Reset transparency; the element context menu has the same toggle and an Opacity submenu. Reset Colors also makes transparent elements solid again. In the renderer, `RenderOptions.transparencyOverrides` now also fades GPU-instanced occurrences, which it previously skipped.

- [#13320](https://github.com/LTplus-AG/ifc-lite/pull/13320) [`b15ee0a`](https://github.com/LTplus-AG/ifc-lite/commit/b15ee0af96af149aca177ead950e3ddd9595827c) Thanks [@louistrue](https://github.com/louistrue)! - Keep GPU uploads compressed during scene snapshot capture while preserving full-precision normals for instant reopen.

- [#13587](https://github.com/LTplus-AG/ifc-lite/pull/13587) [`80872e8`](https://github.com/LTplus-AG/ifc-lite/commit/80872e8cd26d5deb43c7cd66d82ec13ffcecf8cb) Thanks [@louistrue](https://github.com/louistrue)! - Keep opt-in GPU extrusions on the CPU when placement precision or polygon topology makes tessellation unsafe. Reject collapsed GPU cap triangles before adopting the mesh.

- [#13167](https://github.com/LTplus-AG/ifc-lite/pull/13167) [`86abecd`](https://github.com/LTplus-AG/ifc-lite/commit/86abecda6771b9ceee68b208c711be635e80663c) Thanks [@louistrue](https://github.com/louistrue)! - Support profile holes on GPU-tessellated surface-curve sweeps (open and closed) and partial revolved solids via shared Eberly hole bridging in WGSL.

- [#12895](https://github.com/LTplus-AG/ifc-lite/pull/12895) [`9ab8730`](https://github.com/LTplus-AG/ifc-lite/commit/9ab87304a3a72e06cd6be5959408aba342b2dd7b) Thanks [@louistrue](https://github.com/louistrue)! - Bolt holes and other millimetre detail no longer draw jagged ([#12879](https://github.com/LTplus-AG/ifc-lite/issues/12879)). The renderer stores vertices on a lattice of about 1 mm, and a snapped vertex moves up to 0.85 mm. An Ø18 mm hole in 36 segments has 1.6 mm edges, so its outline came out as an irregular polygon; a 1 mm pier between two openings on a rotated plate stretches by 38–95%. The lattice guard measured loss as a share of an element's area: collapsed faces ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068)) and faces turned past 20° ([#11444](https://github.com/LTplus-AG/ifc-lite/issues/11444)). A hole or 1 mm clearance is a sliver of its plate's area, and snapping moves its outline mostly within the plate's plane, so neither share caught it.
  
  The guard now also counts triangles whose edges the lattice distorts. A triangle is distorted when snapping moves one end of any of its edges, relative to the other, by more than 25% of its length, and severely distorted past 35%. An element with more than 23% of its triangles distorted (or more than 15% severely distorted) stays on exact f32 vertices, in a bucket of its own; the rest of its colour still quantizes.
  
  - `@ifc-lite/renderer`: scene routing and the batch gate apply the rule. Scene snapshots move to revision 5, so a reopen does not adopt batches built under the old guard.
  - `@ifc-lite/wasm`: the compact encoder refuses such a mesh, counted under `Collapse`, so it reaches the renderer as an f32 mesh.
  - `@ifc-lite/viewer`: compact cache entries are keyed `-cg2`. An entry written before this release still holds jagged rows, so the next open misses that compact entry and parses again unless a usable exact f32 entry is already cached (exact f32 entries are kept).
  
  Elements with fine millimetre detail now take 16 more bytes per vertex. Counting triangles rather than edges keeps full weight on bolt holes and 1 mm clearances (one short rim/gap edge per triangle) without triple-counting uniformly fine hardware: across typical corpus models this moves 2.7–14.6% of vertices to f32 (4.8% on FZK-Haus, 6.0% on dental_clinic, 10.9% on skolebygg, 14.6% on Snowdon-Str), and up to 34.4% on the door-heavy ISSUE_098.

- [#12980](https://github.com/LTplus-AG/ifc-lite/pull/12980) [`4e24a2e`](https://github.com/LTplus-AG/ifc-lite/commit/4e24a2edbee19f66d033eb1891ba1b750d7fdb7f) Thanks [@louistrue](https://github.com/louistrue)! - Add a versioned OPFS zero-copy snapshot cache, lazy viewport pre-warming, and COOP/COEP-preserving offline app-shell Service Worker for instant, offline-capable model re-open.

- [#13630](https://github.com/LTplus-AG/ifc-lite/pull/13630) [`f52bd7c`](https://github.com/LTplus-AG/ifc-lite/commit/f52bd7cd6c8877b9929db43c950fb5e5e3cc70ad) Thanks [@louistrue](https://github.com/louistrue)! - Extract batched mesh classification, uniform template setup, pipeline selection, and draw helpers from `Renderer.renderFrame` into `renderer-batch-pass.ts`.

- [#13616](https://github.com/LTplus-AG/ifc-lite/pull/13616) [`46d8439`](https://github.com/LTplus-AG/ifc-lite/commit/46d84396612990541aa9982e5cac556b8f89ee4b) Thanks [@louistrue](https://github.com/louistrue)! - Extract camera pose, projection, bounds, adaptive fit, and surface-zoom state helpers into `camera-pose-ops.ts` to bring `camera.ts` below the 400-line module budget with no behavioral or public API changes.

- [#13525](https://github.com/LTplus-AG/ifc-lite/pull/13525) [`3830c3c`](https://github.com/LTplus-AG/ifc-lite/commit/3830c3c893a78056b21f74ba8ab1e4f8e3a6682e) Thanks [@louistrue](https://github.com/louistrue)! - Decompose per-frame individual mesh uniform packing, sun shadow pass encoding, and procedural sky pass drawing out of `Renderer` into `renderer-environment-passes.ts` and replace `RendererRecoveryHost` and `PointCloudStreamHost` casts with typed live host adapters.

- [#13560](https://github.com/LTplus-AG/ifc-lite/pull/13560) [`f89baf5`](https://github.com/LTplus-AG/ifc-lite/commit/f89baf5f5e41a9c645c5349cc02b5ec656b279ea) Thanks [@louistrue](https://github.com/louistrue)! - Extract main shader vertex stage WGSL into `packages/renderer/src/shaders/main-vertex.wgsl.ts`.

- [#13487](https://github.com/LTplus-AG/ifc-lite/pull/13487) [`03171c9`](https://github.com/LTplus-AG/ifc-lite/commit/03171c99dc6de5eaecf6c4daa940e8474acb8ee0) Thanks [@louistrue](https://github.com/louistrue)! - Decompose GPU pick pass pipeline setup, target/slot resource management, and pass encoding out of `picker.ts` into `picker-pass.ts`.

- [#13497](https://github.com/LTplus-AG/ifc-lite/pull/13497) [`1ef55ab`](https://github.com/LTplus-AG/ifc-lite/commit/1ef55ab8992bfd305de273c9c00085c3458876e6) Thanks [@louistrue](https://github.com/louistrue)! - Extract attachment texture management (`pipeline-attachments.ts`) and group(1) environment/shadow resources (`pipeline-environment.ts`) out of `pipeline.ts`, replacing the `device.limits` double-cast with a typed check.

- [#13572](https://github.com/LTplus-AG/ifc-lite/pull/13572) [`4fb7fcd`](https://github.com/LTplus-AG/ifc-lite/commit/4fb7fcd9eefbc4ebcb4d2a3ff0a7448a1c5d57cd) Thanks [@louistrue](https://github.com/louistrue)! - Extract point-cloud render options, draw state interfaces, and sanitization helpers from `point-cloud-renderer.ts` into `point-cloud-options.ts`.

- [#13541](https://github.com/LTplus-AG/ifc-lite/pull/13541) [`161c85c`](https://github.com/LTplus-AG/ifc-lite/commit/161c85c45984beeca80c28265c3897ab94111132) Thanks [@louistrue](https://github.com/louistrue)! - Extract point-cloud DDA ray-march and neighborhood query helpers from `point-cloud-spatial-index.ts` into `point-cloud-spatial-query.ts`.

- [#13494](https://github.com/LTplus-AG/ifc-lite/pull/13494) [`be6c77b`](https://github.com/LTplus-AG/ifc-lite/commit/be6c77b5599c4792acbe8704ce8f33b798101ca2) Thanks [@louistrue](https://github.com/louistrue)! - Decompose ray-AABB, ray-triangle, and clip math primitives out of `scene-raycaster.ts` into `ray-primitives.ts`.

- [#13595](https://github.com/LTplus-AG/ifc-lite/pull/13595) [`d510aa6`](https://github.com/LTplus-AG/ifc-lite/commit/d510aa6770b5c8ab7d337034a647bbf0aa73342a) Thanks [@louistrue](https://github.com/louistrue)! - Eliminate 23 `Scene` host `as unknown as` casts across `Scene`, device recovery, released-scene recovery, and quantized requantization via typed host contracts, while omitting internal host members from `ReleasedSceneRebuildContext.scene` so public consumer types stay unchanged.

- [#13531](https://github.com/LTplus-AG/ifc-lite/pull/13531) [`6120f2d`](https://github.com/LTplus-AG/ifc-lite/commit/6120f2df1af4a0fa173a261dac6e4eee5a1b1e39) Thanks [@louistrue](https://github.com/louistrue)! - Extract instanced occurrence appearance and visibility helpers (`setInstancedSelection`, `setInstancedVisibility`, `setInstancedColorOverrides`, `setInstancedGhosting`, and occurrence flag/colour lane writers) from `Scene` into `scene-instanced-appearance.ts`.

- [#13601](https://github.com/LTplus-AG/ifc-lite/pull/13601) [`17fb63d`](https://github.com/LTplus-AG/ifc-lite/commit/17fb63d5c9c8f95a9a76459c1a72bf229d7fcd03) Thanks [@louistrue](https://github.com/louistrue)! - Extract section 2D overlay GPU pipeline initialization, stride alignment, and draw-resource helpers into `section-2d-overlay-resources.ts`.

- [#13536](https://github.com/LTplus-AG/ifc-lite/pull/13536) [`73ae50c`](https://github.com/LTplus-AG/ifc-lite/commit/73ae50cf84b9189e8309af56a20b1fef2853d6ee) Thanks [@louistrue](https://github.com/louistrue)! - Extract WebGPU resource creation, pipeline construction, and uniform packing helpers from `shadow-pass.ts` into `shadow-pass-resources.ts`.

- [#13579](https://github.com/LTplus-AG/ifc-lite/pull/13579) [`fd02b18`](https://github.com/LTplus-AG/ifc-lite/commit/fd02b1869b39930a1387321b2d147b3d61870d16) Thanks [@louistrue](https://github.com/louistrue)! - Extract the instanced opaque, textured, instanced transparent, and transparent individual mesh draw sub-passes from `renderer.ts` into `renderer-subpasses.ts`.

- [#13502](https://github.com/LTplus-AG/ifc-lite/pull/13502) [`ac15e34`](https://github.com/LTplus-AG/ifc-lite/commit/ac15e34debb4ee98a4820fd7dd2799743bb07982) Thanks [@louistrue](https://github.com/louistrue)! - Extract symbolic text layout and uniform packing out of `symbolic-overlay-pipelines.ts` into `symbolic-text-layout.ts`.

- [#13639](https://github.com/LTplus-AG/ifc-lite/pull/13639) [`bf181c2`](https://github.com/LTplus-AG/ifc-lite/commit/bf181c2c9dfa37bd591c914cd1a98ac03ac0aec9) Thanks [@louistrue](https://github.com/louistrue)! - Eliminate the remaining 4 production `as unknown as` casts in `packages/renderer` via a read-through replay-state view (each access one plain property read or write on the scene, in the same order and number as before) and a generic `scoped<T>` Gaussian helper. `replayReleasedGeometry` outcomes are unchanged, including for transparent proxies and forwarding facades, scenes from another loaded copy of the package, and custom `SceneContents` adapters that carry none, or only some, of the scene's replay state: values are held opaque and checked only where an operation needs their shape, as the cast's value would have failed there.

- [#12979](https://github.com/LTplus-AG/ifc-lite/pull/12979) [`e58b34f`](https://github.com/LTplus-AG/ifc-lite/commit/e58b34fc45bdaae56adba4056fdce7f214993cc5) Thanks [@louistrue](https://github.com/louistrue)! - Use `Renderer.prepareDirectSnapshotPicking(withInstanced)` to initialize the lazy picker before a GPU-only snapshot commit. Refuse the commit when the adopted batches are incomplete or the GPU picker cannot draw them. Discard pick requests if the viewport or camera changes while the GPU pick pipelines initialize. Treat a snapshot with a missing JSON table as a cache miss.

- [#13310](https://github.com/LTplus-AG/ifc-lite/pull/13310) [`3c3d339`](https://github.com/LTplus-AG/ifc-lite/commit/3c3d339174a42a8a5dcbaff18fada87791681863) Thanks [@louistrue](https://github.com/louistrue)! - Raster temporal anti-aliasing reuses its resolve bind group for each history target instead of creating a new one every frame. The jitter offsets and the clip-space jitter are now defined once and shared by the main and relative-to-eye matrices.

- [#13192](https://github.com/LTplus-AG/ifc-lite/pull/13192) [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617) Thanks [@louistrue](https://github.com/louistrue)! - Carry the IFC appearance style through flat and instanced meshes so Render can apply authored transmission and reflection.

- [#13086](https://github.com/LTplus-AG/ifc-lite/pull/13086) [`e9e6e51`](https://github.com/LTplus-AG/ifc-lite/commit/e9e6e5150cbd36498348dfd797e7f426b529d51a) Thanks [@louistrue](https://github.com/louistrue)! - A model heading set under Reposition turns the whole model about its pivot again ([#13079](https://github.com/LTplus-AG/ifc-lite/issues/13079)). The scene's placed copy of a mesh now follows the vertex arrays the heading bake swaps in, instead of drawing the old, unturned vertices around the turned origin, which spun every element about its own local frame.

- [#13586](https://github.com/LTplus-AG/ifc-lite/pull/13586) [`ecad463`](https://github.com/LTplus-AG/ifc-lite/commit/ecad463451487a765cc0398b9f57f04e0cdd9834) Thanks [@louistrue](https://github.com/louistrue)! - Keep opt-in WebGPU revolved solids within the bounds tolerance across adapters and use the CPU fallback for profiles that straddle the rotation axis.

- [#13054](https://github.com/LTplus-AG/ifc-lite/pull/13054) [`1133cf1`](https://github.com/LTplus-AG/ifc-lite/commit/1133cf1e47970c73f113363b5fb1e56896c6b4ec) Thanks [@louistrue](https://github.com/louistrue)! - Coalesce spatially nearby RTE line overlay partitions within the ±8,192 m precision envelope in `WorldLineBuffer.upload` and lazily allocate a per-channel overflow uniform buffer for draws beyond the 256-slot shared uniform range so overlays with >256 anchors no longer throw `RangeError` ([#13050](https://github.com/LTplus-AG/ifc-lite/issues/13050)).

- [#13067](https://github.com/LTplus-AG/ifc-lite/pull/13067) [`75789d1`](https://github.com/LTplus-AG/ifc-lite/commit/75789d10b6ecaa2b8029f8455874fadef9492535) Thanks [@petruconduraru](https://github.com/petruconduraru)! - By default, generated plans and sections now omit interior cut lines between touching walls, slabs, roofs or columns of the same kind, model and `IfcMaterial`. That removes the mitre diagonal at an L corner and the line across a T junction. The viewer’s storey plan uses this default. Layered walls join layer by layer, preserving the boundaries between different materials. Pass `likeCuts: false` to the drawing generator to restore the previous unjoined cut polygons and lines.
  
  Each element keeps its own cut polygon for fills, hatching, picking and per-element export groups. A joined polygon carries an optional `outline` that the SVG, DXF and PDF exports, viewer canvas, storey-plan cut overlay and 3D section cap use for stroking. The 3D cap also accepts `outline` and skips stroking the base fill beneath joined layers.
  
  Use the optional `likeCuts` callback to customize which polygons can join. The default key uses the element kind, model and `materialId`. Elements without a `materialId` join only if a custom callback supplies a matching key.

- [#13216](https://github.com/LTplus-AG/ifc-lite/pull/13216) [`be6e056`](https://github.com/LTplus-AG/ifc-lite/commit/be6e056a66b98aec88fb15944ded79e40885c446) Thanks [@louistrue](https://github.com/louistrue)! - X-Ray no longer ghosts an instanced occurrence that carries a deliberate colour override (alpha 0.2 or above). Flat geometry already kept such an element out of the ghost fade, so the same element rendered ghosted or in its override colour depending on whether it was instanced. A user fade (`transparencyOverrides`) still makes it translucent.
- Updated dependencies [[`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617)]:
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/load-trace@0.4.1
  - @ifc-lite/spatial@1.16.3

## 9.0.0

### Major Changes

- [#12759](https://github.com/LTplus-AG/ifc-lite/pull/12759) [`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded) Thanks [@louistrue](https://github.com/louistrue)! - Compact-geometry loads now write the warm-reopen cache. They write the scene snapshot under the rules every snapshot follows, such as an untextured scene with a zero model translation. One of those rules, that the stream put meshes into buckets, is one a compact load can fail: an all-paged load puts none there. One rule is new: the compact pages must have settled by the finalize. A reopen draws the meshes the cold load kept on compact pages from compact pages again, without decoding them to f32; meshes the cold load moved into buckets come back in the snapshot's bucket batches, as before.
  
  - `@ifc-lite/cache` format v29: a geometry chunk that holds a compact mesh carries the new `GeometryChunkFlags.CompactRows` and stores each compact mesh as its GPU records (12-byte quantized vertices and u16 indices), read back as a compact mesh. Every other chunk is laid out as in v28. The viewer's cache key carries the format version, so it never opens an older entry and caches a fresh v29 one; this release does not make `BinaryCacheReader` refuse older formats.
  - `@ifc-lite/renderer`: a finished-scene snapshot can now be captured from a scene that draws compact pages. Beyond the existing capture conditions, which include bucket pieces from the stream, nothing may still be queued for or leaving the pages at the finalize. It holds the bucket batches only. A hydrating reopen queues its compact meshes for pages again, keeping the verdicts the cold load reached.
  - `@ifc-lite/renderer` (breaking): `SceneSnapshot` has a new required `paged` field and `SceneSnapshotBatch` a new required `pieceIndexCounts` field, and the snapshot format moves to revision 4. Hydration now matches the reopen's meshes to the snapshot by structure, not just by count: compact meshes by their sorted `[expressId, vertexCount, indexCount]`, and bucket pieces by entity at each position plus each piece's index count. It refuses on any mismatch. Contents are not compared, so a caller must hydrate a snapshot only with the meshes it was captured from. The viewer does: it attaches a snapshot only to the cache write it was captured with (compare-and-set on that write's `createdAt` and `fullSourceHash`), and a reopen decodes its meshes from that same record. Older snapshots are refused, and a reopen of one falls back to the mesh cache.
    Migration: code that builds a `SceneSnapshot` itself adds `paged` (sorted `[expressId, vertexCount, indexCount]` triples of the compact meshes left on pages; `new Uint32Array(0)` when there are none) and, per batch, `pieceIndexCounts` (each piece's index count, parallel to `expressIds`). Snapshots captured by `Scene` already carry both.
  - `@ifc-lite/viewer`: a compact load is cacheable and keyed apart (`-cg`), so a load with compact geometry off never reads its entry.
  - `@ifc-lite/viewer`: after a scene-snapshot reopen, Home frames the box the original load framed (type-hidden elements left out) instead of the full scene box, so it matches a fresh load.
  - `@ifc-lite/geometry/compact`: `compactDecodedArrays(mesh)` reports the f32 arrays a compact shell has decoded and keeps, without decoding it, so a memory budget can count them.

- [#12679](https://github.com/LTplus-AG/ifc-lite/pull/12679) [`769504d`](https://github.com/LTplus-AG/ifc-lite/commit/769504d3a3157f4ebb1bb45b24efe1a4de5a9e5f) Thanks [@louistrue](https://github.com/louistrue)! - The renderer skips meshes with invalid placed origins and warns once per append. A placed origin is the mesh origin after model translation. The warning covers NaN, infinite, and out-of-float32-range origin coordinates. Other meshes in the same append or streamed chunk still draw. Frame selection rejects out-of-range bounding-box centre frames, and model bounds exclude meshes with invalid placed origins.
  
  This changes frame admission for callers of `Scene.appendToBatches`: an invalid placed origin is refused even when local vertices offset it enough to yield a finite alternate frame.

### Minor Changes

- [#12880](https://github.com/LTplus-AG/ifc-lite/pull/12880) [`ddb092c`](https://github.com/LTplus-AG/ifc-lite/commit/ddb092c3522ea7186f8e64d0b35df4dd8c9ef668) Thanks [@louistrue](https://github.com/louistrue)! - `SceneContents` exposes `getMeshDataPieceList(expressId)`: the pieces stored under an entity, with a colour-merged batch listed whole rather than extracted. Render mode reads piece types through it, so hiding an element no longer copies geometry out of a merged batch just to read its type.

### Patch Changes

- [#12904](https://github.com/LTplus-AG/ifc-lite/pull/12904) [`08508c9`](https://github.com/LTplus-AG/ifc-lite/commit/08508c981a3bcb5085a52b93ef8824f510cc3d05) Thanks [@louistrue](https://github.com/louistrue)! - A compact scene now settles when its owed page trim loses its queued meshes, either to a removal or to a bucket upload that threw. `hasQueuedMeshes()` reports the owed trim so the viewer's drain loop pays it, the way an upload would have: it waits for the pipeline probe while pages exist, and an owed judgment of f32 writes still runs on pages already trimmed. Before, the obligation stayed set and finished-scene snapshots were refused until the scene was reset or new compact work arrived.

- [#12774](https://github.com/LTplus-AG/ifc-lite/pull/12774) [`99c2023`](https://github.com/LTplus-AG/ifc-lite/commit/99c2023b4d0ce38d07cfe36c570b4b26cf6dca6d) Thanks [@louistrue](https://github.com/louistrue)! - Sun shadows no longer change when the camera orbits or zooms. The shadow map keeps one stable fit: anchored on the model, limited to a few fixed zoom levels, snapped to whole texels, and used both while moving and at rest. Its camera window is now clipped against the model conservatively, so visible receivers no longer fall outside the map and render lit. Shadowed frames draw full detail instead of simplified LOD geometry, which had shaded ragged acne and spikes against the full-detail shadow map. Receiver bias now follows the texel size, faces turned away from the sun no longer sample through thin slabs, and the edge filter no longer crawls with the screen.
  
  Simplified (LOD1) geometry no longer shades roofs and slabs dark from above. Clustering moves a face's corners onto vertices of other faces, so its vertex normals could point the wrong way; LOD1 draws now orient faces toward the eye. The manual time-of-day sun (models without a site) now crosses the south at noon, matching the georeferenced study, instead of the north.
- Updated dependencies [[`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a)]:
  - @ifc-lite/geometry@10.1.0

## 8.1.0

### Minor Changes

- [#12400](https://github.com/LTplus-AG/ifc-lite/pull/12400) [`69ff56a`](https://github.com/LTplus-AG/ifc-lite/commit/69ff56a752561400395e9c5a1734511b6ba3df4f) Thanks [@louistrue](https://github.com/louistrue)! - Expose a lazy CPU mesh iterator so viewer consumers can schedule geometry collection and instanced mesh materialization across multiple main-thread tasks.

- [#12446](https://github.com/LTplus-AG/ifc-lite/pull/12446) [`55b2b1a`](https://github.com/LTplus-AG/ifc-lite/commit/55b2b1ae180aaaa55e5675deacf3291c351841c9) Thanks [@louistrue](https://github.com/louistrue)! - Add an opt-in floating-point raster scene target and SDR resolve via the `rasterHdr` constructor option.

### Patch Changes

- [#12492](https://github.com/LTplus-AG/ifc-lite/pull/12492) [`c49ed65`](https://github.com/LTplus-AG/ifc-lite/commit/c49ed65ce055038f6af92dd4f7333965bdb83a0d) Thanks [@louistrue](https://github.com/louistrue)! - Keep click and marquee picking available when an instanced occurrence lies outside the renderer's supported source-coordinate range.

- [#12388](https://github.com/LTplus-AG/ifc-lite/pull/12388) [`42990b9`](https://github.com/LTplus-AG/ifc-lite/commit/42990b9d626dac88a31e50422190f04358681b17) Thanks [@louistrue](https://github.com/louistrue)! - `Scene.isGeometryDataReleased()` stays true while a released scene waits for
  its device-recovery rebuild, as long as the scene holds no CPU geometry.
  Queued CPU geometry can make it return false. A failed attempt's reset, or a
  reshape between attempts, cleared the flag, so the scene read as holding CPU
  geometry it did not have.

- [#12713](https://github.com/LTplus-AG/ifc-lite/pull/12713) [`12ede56`](https://github.com/LTplus-AG/ifc-lite/commit/12ede56f30911bc6400fa1d4e74416b2217f04be) Thanks [@louistrue](https://github.com/louistrue)! - Moving geometry no longer leaves a bucket that cannot be rebuilt. An element move or rotation now routes the moved mesh again when its bucket's f32 frame no longer holds it, and a model placement moves its buckets' routing frames with it. Before, the next rebuild could find no frame holding every member and threw "Unable to resolve a topology-safe GPU frame for mesh geometry".
- Updated dependencies [[`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632)]:
  - @ifc-lite/geometry@10.0.0
  - @ifc-lite/spatial@1.16.2

## 8.0.1

### Patch Changes

- [#12284](https://github.com/LTplus-AG/ifc-lite/pull/12284) [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/data` now exports the one way to yield to the event loop:
  `yieldForPaint()` (a `setTimeout(0)` timer while the tab is visible or there
  is no document, `yieldToTask` while hidden), `yieldToEventLoop()`
  (`scheduler.yield()` where available, else a MessageChannel task or the
  fallback passed in), `yieldToTask()` (a MessageChannel task
  that lets queued React renders run first) and `yieldToTimer()` (a plain
  `setTimeout(0)`, for steps that must run after a queued timer). The local
  copies and inline `setTimeout(0)` yields across these packages now call them.
  
  Yields that used `setTimeout(0)` and now call `yieldForPaint` behave as before
  in a visible tab, in Node and in workers, but no longer slow to one yield per
  second in a hidden tab. The clash kernel and the viewer's model-open check keep
  a plain timer (`yieldToTimer`) because they depend on timer order, so their
  hidden-tab pace is unchanged. The native geometry stream and
  `buildSpatialIndexAsync` keep their exact previous yields (the stream still
  falls back to a timer where `scheduler.yield` is missing, as in WebKit Tauri
  shells). The native Tauri bridge no longer leaks a MessagePort per yield.
  `@ifc-lite/rules`' `yieldToEventLoop` export is now a re-export of the shared
  helper; in Node it uses a MessageChannel instead of `setImmediate`.

- [#12210](https://github.com/LTplus-AG/ifc-lite/pull/12210) [`8dc74db`](https://github.com/LTplus-AG/ifc-lite/commit/8dc74db949f8f0f499a5624caa7104e856daa763) Thanks [@louistrue](https://github.com/louistrue)! - Released-scene device recovery now reads the instanced membership to restore after the replacement GPU device initializes, so a template removal or reshape in that window is applied and a removed model is no longer restaged. A `clear()` in that window fails the attempt. A `clear()` while the recovery module loads now re-checks whether the scene is still released, so the backing is no longer replayed onto the new content.

- [#12259](https://github.com/LTplus-AG/ifc-lite/pull/12259) [`1f1c5fe`](https://github.com/LTplus-AG/ifc-lite/commit/1f1c5fe54cb1456d2c82e221185182ad2bb353ea) Thanks [@louistrue](https://github.com/louistrue)! - Released-scene device recovery ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)) fixes, deferred from [#12210](https://github.com/LTplus-AG/ifc-lite/issues/12210):
  
  - A retry after a failed attempt no longer reports `ok` with nothing drawn. The failed attempt's reset left the scene with no CPU geometry, so the retry took the ordinary restore on an empty scene. Until a recovery succeeds or `clear()` brings new content, the scene now reports `cpu-geometry-released`: the retry rebuilds through the registered `ReleasedSceneRebuild`, or is refused without one.
  - A successful released recovery whose rebuild replayed no flat geometry (instancing only) leaves the scene released. It used to be marked as holding CPU geometry, so the next loss took the ordinary restore of vertex-less templates.
  - Instanced templates added while the replacement device initializes are passed to the rebuild in `instancedModelIndices` instead of being dropped by the reset.
  - With GPU-driven instancing, a released recovery now frees the restaged templates' CPU arrays in the instance pool too, as `releaseGeometryData()` does.

- [#12188](https://github.com/LTplus-AG/ifc-lite/pull/12188) [`049e59f`](https://github.com/LTplus-AG/ifc-lite/commit/049e59f01dfbba85e56e0f52dcc9ae009e4ad6c6) Thanks [@louistrue](https://github.com/louistrue)! - Gaussian splats are now sorted back to front by distance from the camera, as KHR_gaussian_splatting's `cameraDistance` sorting method specifies. They were sorted by projected depth, which orders splats near the edge of a wide field of view differently.
- Updated dependencies [[`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1)]:
  - @ifc-lite/geometry@9.1.0
  - @ifc-lite/data@7.2.0
  - @ifc-lite/spatial@1.16.1

## 8.0.0

### Major Changes

- [#12072](https://github.com/LTplus-AG/ifc-lite/pull/12072) [`57393d7`](https://github.com/LTplus-AG/ifc-lite/commit/57393d7f5f8397006a22a073bedbbbc3857d2cb6) Thanks [@louistrue](https://github.com/louistrue)! - The flat-batch draw stream is no longer optional: every renderer draws its plain opaque whole batches through the stream once the batch set has settled, and selection and hover highlights always find their batches through the entity -> batch index. The per-batch loop still draws everything while a load streams in or the batch set is changing, while the stream's pipelines compile, and every flat batch the stream does not take (partly hidden, X-Ray, transparent, colour overrides that turn a batch transparent, u16 compact pages, evicted batches, and batches outside the eye envelope). Instanced and textured geometry has its own passes, as before.
  
  Breaking: `DrawStreamConfig` loses `stream` and `hlIndex`, and `DRAW_STREAM_CONFIG_KEYS` and `resolveDrawStreamConfig` no longer accept them. `Renderer.setDrawStreamConfig` now only tunes the stream (render bundles, settle delay, node cell, shared arenas, far-field HLOD, frame budget); arenas and HLOD stay off by default. A host that passed `{ stream: true }` can drop the call.
  
  Viewer: the `drawStream` perf flag is gone, with its `perf-draw-stream` PostHog binding, the `m6.stream` URL param, the `__IFC_LITE_M6__` global and the `drawStream` telemetry arm. The ramp was at 100%, so sessions that got its value already drew this way. Sessions that got no value from PostHog (analytics opted out, flags not yet loaded when the renderer started, or a build without a PostHog key) drew through the per-batch loop and now get the stream too. There is no runtime switch back to the per-batch loop: `?m6.stream=0` is ignored, and a rollback is a revert. The `m6.<key>` URL params for the remaining keys (`m6.arena=1`, `m6.hlod=1`, ...) and the `perf.huge` umbrella still tune it.

### Patch Changes

- [#12073](https://github.com/LTplus-AG/ifc-lite/pull/12073) [`ce212fb`](https://github.com/LTplus-AG/ifc-lite/commit/ce212fb4ee11c73e114ff506803f1279c241b255) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`?compactGeom`) no longer depends on when the quantized pipeline probe resolves. A mesh the 1 mm lattice would crumple is now routed to its own f32 bucket while the probe is still pending, as it is after the probe, so a first load (whose probe usually resolves mid-stream) builds the same buckets as a reopen and its compact pages stay paged instead of being decoded beside those meshes. After a GPU device loss, compact pages that a stream end had already judged come back with that judgment: an edit since (a recolour, a move) no longer decodes the rest of its group on the new device.
  
  Viewer: a reopen no longer keeps the previous model in memory after a GPU device recovery (the instanced-shard drain's listener held the geometry of the recovery's render).

- [#12137](https://github.com/LTplus-AG/ifc-lite/pull/12137) [`c1e5af4`](https://github.com/LTplus-AG/ifc-lite/commit/c1e5af4d8f5ae05b664f8f193cb08a2601f34a8e) Thanks [@louistrue](https://github.com/louistrue)! - The snap corner markers are withdrawn as soon as a frame changes what a pick can
  hit: hiding a model or an IFC class, isolating a storey or elements, or cutting a
  section. They used to stay drawn over geometry that was no longer shown until the
  pointer moved, because only a raw hide or isolate change in the viewer cleared them.

- [#12140](https://github.com/LTplus-AG/ifc-lite/pull/12140) [`45a84c7`](https://github.com/LTplus-AG/ifc-lite/commit/45a84c74919a0576fe327639a0981b6e56bbf6fc) Thanks [@louistrue](https://github.com/louistrue)! - The screen-corner snap no longer offers corners behind a wall thinner than its
  depth slack, and no longer rejects corners of the floor under the cursor at a
  flat viewing angle. The plane of the surface under the cursor gives a second
  verdict next to the depth along the cursor ray; where the two disagree, a ray
  through the candidate decides (at most four per pick, nearest candidates
  first). Without a clear answer from such a ray the previous depth rule stands.

- [#12137](https://github.com/LTplus-AG/ifc-lite/pull/12137) [`c1e5af4`](https://github.com/LTplus-AG/ifc-lite/commit/c1e5af4d8f5ae05b664f8f193cb08a2601f34a8e) Thanks [@louistrue](https://github.com/louistrue)! - Moving one model no longer discards the screen-corner candidates, grid and
  markers built for the other models. A Reposition target pick previews the move
  on every pointer move, and each preview used to clear them all, so the corner
  snap and its markers only appeared when the cursor happened to stay on the same
  snapped point. The moved model's own corners are rebuilt at its new place.

## 7.5.1

### Patch Changes

- [#11907](https://github.com/LTplus-AG/ifc-lite/pull/11907) [`a217848`](https://github.com/LTplus-AG/ifc-lite/commit/a217848a4dc9870299308f78f7cde98caa06d0db) Thanks [@louistrue](https://github.com/louistrue)! - A model's batches now share a frame that does not depend on load order. The shared frame used to be the box centre of whichever mesh reached a batch first, and the worker pool's completion order decides that mesh. Views that depend on the frame, such as section cuts through coincident faces, could therefore differ between two loads of the same file: Holter's section view differed in 0.41% of its pixels. While a model has no shared frame, it now takes its own frame (0, 0, 0, plus any model translation) for geometry within 1,024 m of it, where f32 keeps 0.12 mm. Geometry farther away keeps the old rule, so a georeferenced overlay ([#6894](https://github.com/LTplus-AG/ifc-lite/issues/6894)) is unchanged. Measured against the old rule, the new frame changes no more pixels than the old rule changed between its own loads.
  
  Compact geometry (`compactGeom`, off by default) pages draw in the same frame. They used to draw in a store origin of their own, and the shader adds each batch's origin to its vertices in f32, so the same lattice node rounded differently.
- Updated dependencies [[`a217848`](https://github.com/LTplus-AG/ifc-lite/commit/a217848a4dc9870299308f78f7cde98caa06d0db)]:
  - @ifc-lite/geometry@9.0.1

## 7.5.0

### Minor Changes

- [#11746](https://github.com/LTplus-AG/ifc-lite/pull/11746) [`da6019a`](https://github.com/LTplus-AG/ifc-lite/commit/da6019a0fe3d207696e8891f3da1ca19bc1058fe) Thanks [@louistrue](https://github.com/louistrue)! - Corner snapping can publish snap markers. With `screenCornerSnap.markers` set, each magnetic pick lists the eligible, visible, unclipped corners within `markerRadiusPx` (48) of the cursor, nearest first and at most `markerLimit` (12), through `Renderer.cornerMarkers` (`get()` the latest `ScreenCornerMarkers`, `subscribe` to changes). The list comes from the same grid and the same occlusion rule as the snap itself (`ignoreOcclusion` included), carries the index of the corner the pick used, and is empty while the camera is moving. `ScreenCornerIndex.candidatesNear` is the underlying query. Without the option nothing changes.

- [#11753](https://github.com/LTplus-AG/ifc-lite/pull/11753) [`b10442c`](https://github.com/LTplus-AG/ifc-lite/commit/b10442c2a093cbfd4b147fe988d7e11ce3163dbd) Thanks [@louistrue](https://github.com/louistrue)! - Magnetic picking can snap CAD-style to the nearest feature corner on screen. With `snapOptions.screenCornerSnap` set (`{}` for the defaults), `raycastSceneMagnetic` snaps to the nearest corner of an eligible, visible, unclipped mesh whose projection is within `cornerRadiusPx` (10) of the cursor, even when the ray hits another element or nothing, and falls back to the nearest edge within `edgeRadiusPx` (6). Corners outrank edges. `eligibleModelIndices` restricts the search to the models allowed for the pick. Candidates hidden behind the ray-hit surface are skipped unless `ignoreOcclusion` is set, and the per-piece candidates and the screen grid are built in idle time (`requestIdleCallback`, on-screen pieces first) once the view has been still for `settleMs` (120), never inside a pick, so a pick only reads the grid and orbiting never stalls on it. Until the grid of the current view holds pieces the ray-based result stands. Without the option nothing changes.

- [#11420](https://github.com/LTplus-AG/ifc-lite/pull/11420) [`9162048`](https://github.com/LTplus-AG/ifc-lite/commit/9162048a21ea28cef23f25b55b2a030bb7f3e80a) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Expose an optional scene revision for consumers that track pickable instance IDs. Model translations and rotations leave this revision unchanged.

### Patch Changes

- [#11606](https://github.com/LTplus-AG/ifc-lite/pull/11606) [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default): each encoded row carries its first source vertex (`anchors`), where the f32 load takes a mesh's spatial chunk, so pages group meshes by the same buckets even within half a lattice step of a chunk plane. Payloads from an older wasm build, without anchors, keep working (the first record decides, as before).

- [#11606](https://github.com/LTplus-AG/ifc-lite/pull/11606) [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default): pages take the decisions of the bucket batches they stand in for. At the end of a stream each page is rewritten bucket by bucket and gets a LOD1 range per bucket, clustered from its own records with the bucket's cell size. The draw loop culls each part and picks its LOD on the bucket's box. Meshes whose bucket would stay exact f32 ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068), or wider than the lattice range) move to buckets. Nothing changes with compact geometry off.
  
  Compact LOD1 uses the authored corner normals retained by the encoder. Older payloads keep full detail. A stream reconciles each bucket that receives f32 meshes, including when an edit moves another mesh during the same stream.

- [#11889](https://github.com/LTplus-AG/ifc-lite/pull/11889) [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782) Thanks [@louistrue](https://github.com/louistrue)! - Compact geometry (`compactGeom`, off by default) shades faces on the same side as the f32 path, across hard edges too. A welded vertex used to store the sum of its corners' normals. The renderer orients a face by that normal wherever its screen-space derivatives are unreliable, so faces next to a hard edge could light from the wrong side. Each record now stores one authored corner normal, and its low bit says whether the triangles that vertex leads take that normal alone or interpolate it. Triangles keep their corner order, so depth ties between coincident faces fall as on the f32 path, and each triangle's first corner leads it. When that corner's shared vertex cannot lead a flat triangle, the corner draws from a vertex of its own. Smooth corners weld only with corners that store the same normal.
  
  **Breaking (`@ifc-lite/wasm`):** `MeshCollection.encodeCompact(cellSize)` without the new `format` argument now returns an empty batch instead of encoded meshes; pass `format` 2 to get records in the new layout (see docs/api/wasm.md, "Compact LOD normals"). Payloads from this encoder carry `normalModes`. Pages of older payloads keep reading their records as welded sums. `MeshCollection.encodeCompact(cellSize, format)` writes records only for a caller that asks for this format (2): a call without it, as an older `@ifc-lite/geometry` makes, now returns an empty batch and leaves the meshes on the f32 path instead of handing it records it would misread. A host that turns compact geometry on needs `@ifc-lite/renderer` and `@ifc-lite/geometry` from this release together. Nothing changes with compact geometry off: only full-detail draws of pages with `normalModes` pass first instance 1, which is the signal the shader reads.

- [#11525](https://github.com/LTplus-AG/ifc-lite/pull/11525) [`1d1cb55`](https://github.com/LTplus-AG/ifc-lite/commit/1d1cb554291b729a50ca0418ceb285bd3c6bb0ec) Thanks [@louistrue](https://github.com/louistrue)! - Compact pages (`?compactGeom`) give up only the meshes an edit is about. Removing an entity takes its triangles off its page without decoding anything; moving, rotating or recolouring entities moves only those entities to the bucket path; a model move moves only that model's meshes; and a page a frame cannot split moves only its own meshes. A mesh the bucket path refuses stays on its page: an edit call that includes it fails (its other meshes have already moved), while edits of every other mesh keep working instead of throwing the same error, and a frame stops asking for it.

- [#11579](https://github.com/LTplus-AG/ifc-lite/pull/11579) [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9) Thanks [@louistrue](https://github.com/louistrue)! - `?compactGeom` (off by default) comes much closer to what the f32 load draws, and keeps its memory win. It still differs where buckets draw LOD1 (compact pages have none yet) and where the f32 path keeps a whole batch exact ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068)):
  
  - Quantized bucket batches now place their frame origin on the 2^-9 m lattice, so a vertex lands on the same 2^-10 m node whether it is drawn from a bucket or from a compact page. Before, the bucket lattice was offset by an arbitrary sub-step, which moved edges and flipped near-coplanar faces between the two paths.
  - A thin solid whose entire thickness would round to one lattice node stays f32 in ordinary buckets. Compact pages try a finer lattice for the same solid.
  - Compact meshes that arrive while the renderer is still probing its quantized pipelines wait, still compact, instead of being decoded to the bucket path for good. Paging no longer depends on how fast that probe finishes.
  - The spatial index and the symbolic-annotation fill lookup read a compact mesh's row (its box, its counts) instead of its arrays, which decoded every compact mesh of a load and kept the decode.
    The new `compactMeshBounds` export from `@ifc-lite/geometry/compact` reads the bounds without materializing the mesh.
    Callers that construct `CompactPayload.table` directly must append the source vertex count as the seventh value of every row. Regenerate stored six-column payloads before passing them to `compactRow`.
  - The wasm compact encoder writes each mesh's source vertex count, so the camera fit weighs a compact mesh as the f32 load weighs it, and the outlier trim drops the same far meshes.
    The WASM compact table grows from six to seven columns. Upgrade the geometry worker alongside WASM. Earlier workers assume a six-column stride and misread multi-mesh batches with the new encoder.

- [#11874](https://github.com/LTplus-AG/ifc-lite/pull/11874) [`a8ee48c`](https://github.com/LTplus-AG/ifc-lite/commit/a8ee48ca7859e204de8e7e711a27d6ce93257a71) Thanks [@louistrue](https://github.com/louistrue)! - `Scene.setModelTranslation` and `Scene.setModelRotation` no longer move a model's compact pages to buckets when the placement they are given is the one the model already has. A viewer that re-sends unchanged placements on every geometry update used to decode the model's compact meshes once the scene had a device (a second load in the same page), and those f32 meshes then pulled every compact group sharing their buckets off its pages. A real move or turn still moves them as before. Scenes without compact geometry behave exactly as before.

- [#11835](https://github.com/LTplus-AG/ifc-lite/pull/11835) [`0a13170`](https://github.com/LTplus-AG/ifc-lite/commit/0a13170ad428e2979a39c16075e8eeffdfad9187) Thanks [@louistrue](https://github.com/louistrue)! - Keep the selection and hover highlight solid on small or far elements: a batch holding a highlighted entity now draws its full-detail triangles, never its LOD1 indices or an HLOD proxy, so the highlight's redraw ties with it (`FrameStats.batchesFullDetail` counts those batches). A highlight copy built mid-stream follows the encoding of the streaming fragment that draws it, and a copy whose piece moves into another frame or encoding (a finalize swapping its fragment for an f32 bucket) is built again, so neither sits half a lattice step off its base.

- [#11831](https://github.com/LTplus-AG/ifc-lite/pull/11831) [`d7990dc`](https://github.com/LTplus-AG/ifc-lite/commit/d7990dcef82c11bbe52d30fcf0d73f30876cd5c4) Thanks [@louistrue](https://github.com/louistrue)! - The mesh vertex stages now declare their clip position `@invariant`. The selection highlight and its masks redraw a surface over depth written by another shader module (the draw stream, the discard-free opaque twin, the orthographic prepass), with `greater-equal` and no bias. That needs bit-identical positions, which WGSL guarantees across modules only for an invariant position. On Apple GPUs with the draw stream on, the highlight of a selected element showed its base colour through in blocky patches that moved with the camera.

- [#11602](https://github.com/LTplus-AG/ifc-lite/pull/11602) [`80cf23b`](https://github.com/LTplus-AG/ifc-lite/commit/80cf23b6d390effcd2abc25ec67d5d71212499c0) Thanks [@louistrue](https://github.com/louistrue)! - Thin round members such as Ø12 mm rebar no longer draw with crumpled bends and a non-round section. The ~1 mm vertex lattice now also refuses an entity when more than 5% of its area turns its face by over 20° there, not only when more than 1% collapses. The renderer keeps only such entities on f32 positions, in a batch of their own colour, so the rest of that colour stays quantized. The compact encoder moves such a mesh to a finer lattice level.
  
  Cold storage remembers each batch’s original pieces so a restore keeps the rebar in f32 and the wall quantized, even when same-colour pieces of one entity arrive at different times.

- [#11817](https://github.com/LTplus-AG/ifc-lite/pull/11817) [`73b6292`](https://github.com/LTplus-AG/ifc-lite/commit/73b6292d49ec13bc89c6c4defb41e023ca7b1202) Thanks [@louistrue](https://github.com/louistrue)! - Allow model placement bounds to be read at a requested workspace translation while the renderer synchronizes the scene.

- [#11631](https://github.com/LTplus-AG/ifc-lite/pull/11631) [`e61ca15`](https://github.com/LTplus-AG/ifc-lite/commit/e61ca15a0d66caaf36df373a17db713871c56b84) Thanks [@louistrue](https://github.com/louistrue)! - Bucket batches built before the quantized pipeline probe resolved (a small model that finishes loading first) are rebuilt quantized once the pipelines exist and no stream is running, as a load after the probe draws them. Previously they stayed f32 for the rest of the session, so a small model drew differently from the same model loaded a moment later.

- [#11875](https://github.com/LTplus-AG/ifc-lite/pull/11875) [`8731d91`](https://github.com/LTplus-AG/ifc-lite/commit/8731d917cd16f57eebbbf502d36cab246aa2b5be) Thanks [@louistrue](https://github.com/louistrue)! - Reuse streamed vertex buffers when finalizing entities routed to full-precision buckets. Ordinary entities still quantize, and thin rims retain full precision without a second upload when the fragments match the final batch.
- Updated dependencies [[`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595), [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092)]:
  - @ifc-lite/geometry@9.0.0
  - @ifc-lite/spatial@1.15.2

## 7.4.0

### Minor Changes

- [#11424](https://github.com/LTplus-AG/ifc-lite/pull/11424) [`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104) Thanks [@louistrue](https://github.com/louistrue)! - Compact GPU records, end to end and off by default. With `ProcessParallelOptions.compactCellSize` (or `GeometryProcessor.compactCellSize`) set, the geometry workers encode eligible flat meshes as final 12-byte quantized vertices and such a mesh arrives with `MeshData.compact`; its `positions`, `normals` and `indices` decode from the records on first read, so existing consumers keep working. The new `@ifc-lite/geometry/compact` subpath holds the small helpers for these meshes and `loadCompactGeometry()`, which fetches the record decoder on demand; a host awaits it, and the renderer's `loadCompactPages()` for its page code, before asking for compact records, so neither is in a bundle's eager path. The renderer uploads compact meshes into u16 pages without reading a vertex where that is exactly what its bucket path would draw, and moves them back to buckets before any edit, move, recolour or release. `BatchedMesh.indexFormat` names a batch's index width. Nothing changes unless a host passes a cell size.

- [#11370](https://github.com/LTplus-AG/ifc-lite/pull/11370) [`a5811b0`](https://github.com/LTplus-AG/ifc-lite/commit/a5811b0e6092a27947ceff35efdf48cd6fa3fe07) Thanks [@louistrue](https://github.com/louistrue)! - Add an opt-in draw stream for flat colour batches, off by default: once the batch set settles, plain opaque whole batches draw through per-cell render bundles over one bind group, with optional shared geometry arenas, far-field HLOD proxies and an entity-to-batch index for highlight resync. Enable it with `Renderer.setDrawStreamConfig` (`resolveDrawStreamConfig`, `DEFAULT_DRAW_STREAM_CONFIG`, `DRAW_STREAM_CONFIG_KEYS`, `DrawStreamConfig`, `DrawStreamOverrides`). `FrameStats.stream` reports the stream's per-frame counters.

- [#11390](https://github.com/LTplus-AG/ifc-lite/pull/11390) [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9) Thanks [@louistrue](https://github.com/louistrue)! - Add the opt-in global instance plan (`?perf.globalInstancing=1`, off by default). With the flag on, the worker pool asks the pre-pass to plan repeated geometry once per model and arms each worker with that plan, re-arming it after an engine rebuild. The instanced-shard decoder reads the `IFNL` key trailer (`DecodedInstancedShard.templateKeys`). The renderer joins records that share a key into one growable template per model, so each repeated geometry is one template and one draw. A keyed slot only opens while its model sits at the identity pose. It is sealed to an ordinary template before the model moves or the device is recovered; later records of that model upload per shard as before. With the flag off nothing changes.

- [#11470](https://github.com/LTplus-AG/ifc-lite/pull/11470) [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011) Thanks [@louistrue](https://github.com/louistrue)! - The global instance plan (`?perf.globalInstancing=1`) now applies only to sources of at least `GLOBAL_INSTANCING_MIN_BYTES` (10 MiB, the viewer's uncached small-file tier). Smaller files keep the per-batch instancing decision on every path, so the flag no longer turns off the viewer's small-file fast path. The renderer joins keyed instanced records by default, because only the plan writes them. Before, only the viewer's shard drain turned the join on, so a warm reopen that adopted a scene snapshot drew one template per record instead of the cold load's joined templates. Every upload path now draws keyed shards alike. Setting `scene.keyedInstancing.enabled = false` opts out (the viewer does so on an explicit `?perf.globalInstancing=0`), and `Scene.hasKeyedTemplates()` reports whether a model in the scene received keyed shards.

- [#11373](https://github.com/LTplus-AG/ifc-lite/pull/11373) [`36b96cb`](https://github.com/LTplus-AG/ifc-lite/commit/36b96cb1672a1b56edc948a418155b7f3e136a68) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in GPU-driven instancing, off by default: with `Renderer.setGpuInstancing(true)` set before instanced shards stream in, instanced occurrences live in one pool of GPU tables and a compute pass culls (frustum, contribution, hide/isolate) and compacts them into per-geometry regions drawn with `drawIndexedIndirect`. Templates with byte-identical geometry share one draw; a camera move writes one uniform instead of repacking every occurrence; selection, colour overrides, picking, the selection mask and sun shadows draw from the same compacted streams.

### Patch Changes

- [#11503](https://github.com/LTplus-AG/ifc-lite/pull/11503) [`d61d11f`](https://github.com/LTplus-AG/ifc-lite/commit/d61d11f52fc453d2cd9ea5892b98c4849d624b73) Thanks [@louistrue](https://github.com/louistrue)! - Draw stream: prewarming the other discard mode no longer compiles its pipelines synchronously mid-navigation. They now build with `createRenderPipelineAsync`, and prewarm records that mode only once they are ready. Before this, the first orbit with bundles blocked the GPU process for about 113 ms of shader compilation, which showed up as one 120 ms frame.

- [#11405](https://github.com/LTplus-AG/ifc-lite/pull/11405) [`7f0dc47`](https://github.com/LTplus-AG/ifc-lite/commit/7f0dc47ef53508b8d97b626106ce77f97f2d42e8) Thanks [@louistrue](https://github.com/louistrue)! - The opt-in draw stream now culls and picks LOD1 per batch like the per-batch loop. Its members draw in submission order, so coplanar ties and colour overrides on federated revisions resolve the same way with the stream on.

- [#11530](https://github.com/LTplus-AG/ifc-lite/pull/11530) [`72c4b7f`](https://github.com/LTplus-AG/ifc-lite/commit/72c4b7f4ac35a1b71bb4ab0dbd8f474634ca0b5b) Thanks [@louistrue](https://github.com/louistrue)! - The opt-in draw stream no longer compiles a render pipeline on the frame. When it first engages, or when the edge pass switches on or off mid-gesture, it draws with an already built twin that paints the same pixels, or leaves the frame to the per-batch loop until the background build lands. Each such switch used to cost one frame of about 100 ms on Windows GPUs.

- [#11396](https://github.com/LTplus-AG/ifc-lite/pull/11396) [`2f49f98`](https://github.com/LTplus-AG/ifc-lite/commit/2f49f9845560eb41f36186067eff01cbe39ec326) Thanks [@louistrue](https://github.com/louistrue)! - LOD1 no longer depends on the order a model's pieces arrive in. The cluster grid is anchored in world space and each cell elects a canonical representative vertex (smallest position, then normal) instead of the first one referenced, so two loads of one file draw the same LOD1 geometry. `simplifyIndicesByClustering` takes an optional layout object as its fifth argument (`idLaneOffset`, `normalOffset`, `frameOrigin`); a bare number is still read as the entity-lane offset.

- [#11411](https://github.com/LTplus-AG/ifc-lite/pull/11411) [`e186d8c`](https://github.com/LTplus-AG/ifc-lite/commit/e186d8c4e2b3e58fd957946520d06d437a4983d9) Thanks [@louistrue](https://github.com/louistrue)! - Colour-overridden surfaces now win coplanar depth ties deterministically. An override is no longer hidden by an identical uncoloured copy (for example a federated revision), whatever the camera angle or draw order. Surfaces without a colour override keep their depth. In orthographic views the annotation overlay lift also clears the painted levels, so lines and text sit up to a quarter more nudge levels toward the camera.

- [#11368](https://github.com/LTplus-AG/ifc-lite/pull/11368) [`e6d1027`](https://github.com/LTplus-AG/ifc-lite/commit/e6d1027113164b8e0aba6670f35cd323bb271fda) Thanks [@louistrue](https://github.com/louistrue)! - Release CPU geometry fully: `releaseGeometryData` and the end of ephemeral streaming now drop the cached placed copies of each mesh. Those copies share the source's typed arrays, so they kept released geometry alive.
- Updated dependencies [[`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104), [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9), [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708)]:
  - @ifc-lite/geometry@8.4.0

## 7.3.0

### Minor Changes

- [#10785](https://github.com/LTplus-AG/ifc-lite/pull/10785) [`ffa365b`](https://github.com/LTplus-AG/ifc-lite/commit/ffa365bd8a7887b5826dd4bbfd331edf1c39f6c1) Thanks [@louistrue](https://github.com/louistrue)! - Colour-merged batches now record the secondary vertex-lane ids of their pieces as `BatchedMesh.laneIds`, kept through scene snapshots. Hide/isolate classification, the shadow pass, the lane anchor, X-Ray fades, colour-override routing and the selection highlight use primary and secondary ids together, so hiding or isolating an entity that only appears as a secondary id of a merged mesh is drawn correctly, also without CPU geometry.

- [#10506](https://github.com/LTplus-AG/ifc-lite/pull/10506) [`e18117d`](https://github.com/LTplus-AG/ifc-lite/commit/e18117daf0dc60f096d87c10d0567f8b2b7d9d54) Thanks [@louistrue](https://github.com/louistrue)! - Diagnostics for [#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264): `Renderer.visitCpuGeometry(visit)` hands typed-array geometry and index buffers held by the scene and raycast index to a visitor, by holder, without copying anything. This includes streaming fragment pieces and recorded stream runs. The viewer uses it for `__ifc_lite_cpu_geometry_held__()`, which counts each underlying buffer once among the measured holders. JavaScript heap structures are outside the figure. Nothing runs unless the hook is called; no behaviour changes.

- [#10583](https://github.com/LTplus-AG/ifc-lite/pull/10583) [`9cf7b65`](https://github.com/LTplus-AG/ifc-lite/commit/9cf7b65a35dc016f7a09aedc4905f2178d4c6154) Thanks [@louistrue](https://github.com/louistrue)! - GPU picking for large models ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264) S1). Models over the pick-mesh budget (500 missing per-piece pick meshes) no longer fall back to the CPU raycast: click, hover and rectangle picks draw the existing colour batches whole and read the entity from the per-vertex lane, with hide/isolate, section planes, extra planes, crop boxes and section exclusions applied on the GPU. A click reports the GPU's depth-reconstructed world point; on models that keep their CPU geometry, the picked entity alone is raycast on the CPU for its model index and representation item. Rectangle select on large models becomes pixel-exact and depth-tested instead of bounding-box based. The CPU raycast still answers when the batches cannot (pending rebuild, evicted batch, ids beyond the lane range, missing pipelines). Small models keep the per-piece path. The viewer adds the `__ifc_lite_pick_parity__` debug hook that compares the GPU pick with the CPU raycast over a grid.

- [#10884](https://github.com/LTplus-AG/ifc-lite/pull/10884) [`fdaab23`](https://github.com/LTplus-AG/ifc-lite/commit/fdaab23931dd43752bfbc4f5492cae58b26e7c87) Thanks [@louistrue](https://github.com/louistrue)! - Released-geometry readback for instancing and one-ray coverage ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)):
  
  - `materializeShardOccurrences(shard, modelIndex, keyPrefix, wanted?, budgetBytes?)` materializes the occurrences of a decoded instanced shard that is not on the GPU, for example one read back from local storage. It prepares them exactly as `Scene.addInstancedShard` does: opaque occurrences only, composed matrices, and canonical f64 anchors. The result is in the model's own frame, and its `occurrenceKey`s carry `keyPrefix`. With `budgetBytes`, each occurrence is charged before it is expanded, and a `RangeError` is thrown as soon as the budget would be exceeded.
  - `setReadbackRaycastMeshes(meshes, at?)` takes the canvas point the pieces were prepared for. They then answer only the ray through that point (within 1.5 CSS px) under the same view. `readbackRaycastCovers(x, y)` reports whether a ray is covered (never for a non-finite point). `readbackRaycastViewKey()` returns the stamp coverage is bound to (the f64 camera pose and projection, the view-projection matrix, the CSS viewport size and the pick-clip revision): capture it before the pick and install only while it is unchanged. A neighbourhood is not the whole scene, so any other ray could pass an unfed front surface and hit a fed piece behind it.

- [#10880](https://github.com/LTplus-AG/ifc-lite/pull/10880) [`3026352`](https://github.com/LTplus-AG/ifc-lite/commit/3026352e3ba723fc77ba036a7c2d2b74681f8c19) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.setReadbackRaycastMeshes(meshes | null)` hands flat pieces read back from local storage to the next `raycastScene` / `raycastSceneMagnetic` ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)). Measurement and snapping can then work on a scene whose CPU geometry was released. The pieces are tested beside the resident ones, under the same hide/isolate and section clip. The host places them in the current model frame (`getScene().placeAppearanceSource`), keeps them alive, and passes `null` to clear them. Nothing changes for callers that never set any.

- [#10937](https://github.com/LTplus-AG/ifc-lite/pull/10937) [`4ed6e97`](https://github.com/LTplus-AG/ifc-lite/commit/4ed6e97acc108489534907d92e5946a4a41b53f0) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.setReleasedSceneRebuild(rebuild | null)` lets `recoverDevice()` recover a scene whose CPU geometry was released ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)). Without a registered rebuild such a scene is still refused with `cpu-geometry-released`.
  
  With one registered, recovery works as follows:
  1. The renderer replaces the device as usual.
  2. It resets the scene's flat and instanced GPU state while keeping model placements.
  3. It calls the host's `ReleasedSceneRebuild` with a `ReleasedSceneRebuildContext`: the replacement device, pipeline and scene, the model indices that held instanced templates before the loss (`instancedModelIndices`: restage exactly these), plus an `isCurrent()` fence. The host puts its geometry back from its own storage, flat through `replayReleasedGeometry` and instanced through `Scene.addInstancedShard`.
  4. Readiness is published only after the rebuild resolves `true` under the same fence. Restaged instance template vertices are released again, so recovery keeps no CPU geometry.
  
  A newer init/destroy supersedes the recovery. A loss of the replacement device, or a rebuild that resolves `false`, leaves the renderer lost with `scene-restore-failed`, so the host may retry. `Scene.resetReleasedForRebuild()` is the reset step.

- [#10903](https://github.com/LTplus-AG/ifc-lite/pull/10903) [`a4b4ab1`](https://github.com/LTplus-AG/ifc-lite/commit/a4b4ab14d157b22fb803d145b19be4b058a3f9cd) Thanks [@louistrue](https://github.com/louistrue)! - `replayReleasedGeometry(renderer, batches, { signal, isCurrent })` rebuilds a scene whose CPU geometry was released after upload ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264)). The host streams its stored flat meshes back in batches. Each batch is uploaded through the ephemeral streaming path, which keeps GPU fragments and no CPU pieces; until the pass finalizes, the scene's bucket lookup still references each batch's meshes. Per-entity world bounds and per-model placement bounds are kept as the batches pass, so picking, framing and placement keep working. Between batches the replay checks `isCurrent` and the device. The replay is all or nothing: one that errors, is cancelled or is superseded (including by a device swap) removes every fragment it uploaded, and the entity and placement bounds it unioned, before closing the pass, and its result says `superseded`/`cancelled` (or it rethrows) so the host replays again from a clean scene. `unavailable` means there is no device or pipeline. Nothing changes for scenes that keep their CPU geometry.

### Patch Changes

- [#10729](https://github.com/LTplus-AG/ifc-lite/pull/10729) [`dfbd662`](https://github.com/LTplus-AG/ifc-lite/commit/dfbd662d53fcd53cd92b4d7cb800acc0f36f9126) Thanks [@louistrue](https://github.com/louistrue)! - Selection and hover highlight from the colour batches ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264) S3). A batch holding a selected entity is drawn again from its own GPU buffers for the highlight and the selection outline, keeping only the highlighted entities per fragment against a shared GPU id table; the hover outline does the same for the hovered entity. Entities held by batches no longer get highlight copies built from CPU geometry, so the highlight survives a scene whose CPU geometry has been released. An item-level selection keeps its exact copy while the CPU geometry is in memory, and an entity whose batches cannot all draw it (evicted, ambiguous across federated models, or while a larger id table awaits WebGPU's confirmation) keeps the copies, so nothing is highlighted in part. No public API changes.

- [#10636](https://github.com/LTplus-AG/ifc-lite/pull/10636) [`1822664`](https://github.com/LTplus-AG/ifc-lite/commit/182266441ec66e9db3482b42f30d04b0f24193f8) Thanks [@louistrue](https://github.com/louistrue)! - Hide and isolate on the GPU ([#10264](https://github.com/LTplus-AG/ifc-lite/issues/10264) S2). A colour batch with some entities hidden or isolated away is drawn whole from its own buffers, and its hidden entities are discarded per fragment against a shared GPU id table, in the colour and shadow passes and in batch picking. The renderer no longer cuts a sub-batch from CPU geometry to hide entities, so visible batchmates keep drawing and casting shadows even when a scene's CPU geometry has been released. X-Ray and lens colour splits still use sub-batches of the visible entities where the geometry can be partitioned. A larger id table is bound only after WebGPU confirms its allocation; until then, or if it runs out of memory, partly hidden batches are left out rather than drawn with hidden entities, and a pick waits for the pending table. No public API changes.

- [#10924](https://github.com/LTplus-AG/ifc-lite/pull/10924) [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3) Thanks [@louistrue](https://github.com/louistrue)! - Add an inspection snapshot that preserves a mutation view's overlay revision without copying its source.
  Allow scene placement callers to observe a flat mesh just before an in-place move or rotation.

- [#10799](https://github.com/LTplus-AG/ifc-lite/pull/10799) [`e0d3ed0`](https://github.com/LTplus-AG/ifc-lite/commit/e0d3ed0a1158a8848a293f9bd587a885ccb5f90b) Thanks [@louistrue](https://github.com/louistrue)! - Moving or rotating a model no longer drops the hide/isolate, selection and appearance-suppression flags or the colour override and X-Ray fade of its GPU-instanced occurrences. Each per-occurrence write now also updates the CPU instance record that a model move re-uploads in full.

- [#10782](https://github.com/LTplus-AG/ifc-lite/pull/10782) [`259ca3f`](https://github.com/LTplus-AG/ifc-lite/commit/259ca3fcdc2dd78df1131f1ae27289d58b8fb073) Thanks [@louistrue](https://github.com/louistrue)! - Deleted GPU-instanced occurrences no longer reappear. A delete now marks its instance records hidden in the CPU instance data as well as on the GPU, so device recovery and model moves, which re-upload whole instance buffers, keep them hidden, and the opaque instanced pass keeps its discarding shader while any such record exists (until its model is unloaded, since slots are not reclaimed).

- [#10848](https://github.com/LTplus-AG/ifc-lite/pull/10848) [`69a922b`](https://github.com/LTplus-AG/ifc-lite/commit/69a922b25ad0cec80086dbe7cba58d4a274c5a6c) Thanks [@louistrue](https://github.com/louistrue)! - Reserve space for a retained edit allocator when registering a replacement model, so shrinking a source can keep the model editable without reusing earlier entity IDs.
- Updated dependencies [[`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef)]:
  - @ifc-lite/geometry@8.3.0

## 7.2.0

### Minor Changes

- [#8794](https://github.com/LTplus-AG/ifc-lite/pull/8794) [`b39b157`](https://github.com/LTplus-AG/ifc-lite/commit/b39b1578fd76588b4d8d7c267cbb5da50b9e9868) Thanks [@louistrue](https://github.com/louistrue)! - IfcAnnotation overlays now follow the model ([#8767](https://github.com/LTplus-AG/ifc-lite/issues/8767)). In 3D, annotation lines, filled regions and labels are clipped by the section plane, any extra cutting planes and the clip box, the same way the model's geometry is. A label disappears whole once its anchor is cut away. Clipping is opt-in with a new `sectionClipped` flag, default `false`, so existing callers see no change: as an option on `Renderer.setLineOverlay(channel, vertices, { sectionClipped })` (new `LineOverlayOptions` type) and as a field on `SymbolicFillInput` and `SymbolicTextInput`. The grid and the other reference layers are not clipped by this; the grid keeps its existing 1.5 m band around a horizontal cut. In the viewer, annotations also respect isolation: isolating elements, soloing a storey or filtering by class now hides annotations outside that set, the same as it does for meshes.

- [#9684](https://github.com/LTplus-AG/ifc-lite/pull/9684) [`5c7f195`](https://github.com/LTplus-AG/ifc-lite/commit/5c7f195588898d0d437d4e4edff834e469122ab8) Thanks [@louistrue](https://github.com/louistrue)! - Finalizing a streamed load no longer rebuilds geometry the stream already uploaded. Each streamed bucket's final batch is now assembled on the GPU from the fragments that drew its meshes while streaming: a buffer copy, with indices rebased on the CPU. The old path merged, lattice-checked, quantized and uploaded every vertex a second time. A stream also keeps one f32 topology verdict per mesh and frame, instead of re-scanning each mesh four times, and the finalize regroup keeps buckets that no colour change touched. The rendered batches are unchanged: same frames, bounds, indices, LOD1 and decoded vertex positions. Quantized fragments of one bucket now share one lattice origin, which decodes to the same exact positions. A bucket that cannot be proven identical (f32 fragments, a lattice origin that did not fit, a mesh re-keyed while streaming, a fragment drawn before a scene-snapshot capture was armed) takes the full rebuild as before. A scene-snapshot capture keeps the assembly: while one is armed, each fragment keeps the vertex bytes it uploaded, and an assembled batch hands the capture those bytes concatenated in copy order, with its rebased indices and LOD1 indices. The snapshot bytes are what the GPU draws, as before. Load-trace counters `render.finalize.assembled.*`, `render.finalize.rebuilt.*` and `gpu.assembleCopy.*` report which path each bucket took. `quantizeInterleaved` takes an optional `LatticeFrame`, and `simplifyIndicesByClustering` an optional entity-lane offset.

- [#9728](https://github.com/LTplus-AG/ifc-lite/pull/9728) [`d0be5a6`](https://github.com/LTplus-AG/ifc-lite/commit/d0be5a6e959e9c8714793ef4e1e5d0c3b6156247) Thanks [@louistrue](https://github.com/louistrue)! - The first reopen of a cached model now draws its stored scene instead of streaming the cache: a cold load keeps its finished scene and writes it beside the cache entry once the load is interactive and the page is idle. `encodeSceneSnapshotInSlices` encodes a scene snapshot with a yield between slices (same bytes as `encodeSceneSnapshot`); `captureNextFinalize` also reports the mesh each piece was queued from and, through an optional second callback (`SceneCaptureDrop`), why an armed capture ended without a snapshot; the capture callback (`SceneCaptureCallback`) also receives a check that the flat scene is still the captured one, a throw in the capture no longer fails the finalize, and a finalize completes only the capture armed before it started; and `reorderSnapshotPieces` moves a snapshot's piece ordinals to another decode order. `CacheWriteOptions.onGeometryOrder` reports the order the entry stores the meshes in.

- [#8798](https://github.com/LTplus-AG/ifc-lite/pull/8798) [`2787019`](https://github.com/LTplus-AG/ifc-lite/commit/27870190d28396e8048d01918f6b8d9a6d06d36c) Thanks [@OxyzenDigital](https://github.com/OxyzenDigital)! - Section caps accept an optional per-polygon hatch (`CutPolygon2D.hatch`): each cut polygon can carry its own pattern, spacing, angles, width and stroke colour, and any field it omits falls back to `capStyle`. Without `hatch` the cap renders exactly as before ([#8753](https://github.com/LTplus-AG/ifc-lite/issues/8753)).

- [#8801](https://github.com/LTplus-AG/ifc-lite/pull/8801) [`8719cdb`](https://github.com/LTplus-AG/ifc-lite/commit/8719cdbe0390c5f8c1df13e707037094a28e86e6) Thanks [@louistrue](https://github.com/louistrue)! - Zoom and orbit on large or outlier models answer from the last frame's depth under the cursor (`Renderer.probeSurface`) where the CPU raycast is gated: wheel, pinch and toolbar zoom stop short of the surface instead of flying through, and the orbit pivots on what is under the pointer ([#8769](https://github.com/LTplus-AG/ifc-lite/issues/8769)).

- [#10413](https://github.com/LTplus-AG/ifc-lite/pull/10413) [`f4eb6e2`](https://github.com/LTplus-AG/ifc-lite/commit/f4eb6e28a630f249aaedef0a94047f67f93a1beb) Thanks [@louistrue](https://github.com/louistrue)! - Expose numeric per-object triangle counts in lists and model/object information, counting every instanced occurrence without expanding its geometry. Keep compact metadata through CPU geometry release and update subscribers when topology changes.
  
  Renderer hosts publish completion with `setTriangleCountReplayComplete(true)` only after supplying the complete source snapshot, and can query `isTriangleCountReplayComplete()`. A new Scene, cleared source, or source append invalidates the receipt; viewer inspector/list counts remain unavailable during partial replay.

- [#10401](https://github.com/LTplus-AG/ifc-lite/pull/10401) [`74665cd`](https://github.com/LTplus-AG/ifc-lite/commit/74665cd19e167576b7972b23a429784b106a617e) Thanks [@louistrue](https://github.com/louistrue)! - Gaussian captures keep far less memory ([#9018](https://github.com/LTplus-AG/ifc-lite/issues/9018)). The renderer no longer keeps a CPU copy of a capture's rows after upload: the GPU holds the packed rows, and the CPU keeps only the centres, opacities and asset slots the depth sort and clipping read (20 bytes per splat instead of 484). Adding or removing a capture copies the other captures' rows on the GPU. A placement edit, a change of SH layout and device-loss recovery read the rows again from the capture's source. Higher-order SH coefficients are stored on the GPU as half floats when every coefficient fits (worst-case colour error below half an 8-bit step on real captures), otherwise as float32. `GaussianSplatApi.add` additionally accepts a `GaussianSplatRowsInput` whose `rows` is a re-readable `GaussianRowSource`; `gaussianRowsFromAttributes` builds one over arrays the caller keeps, and `GaussianSplatAssetInput` with `attributes` is unchanged (the renderer re-reads those arrays, so they must stay unmodified). `normalizeGaussianAttributes` takes an optional same-shape target that it rewrites in place. The viewer no longer decodes a capture whole: its decoder worker range-reads the dropped file one window at a time and streams bounded slices to the renderer, so neither the worker nor the main thread holds the file bytes or a full decoded copy.

- [#8743](https://github.com/LTplus-AG/ifc-lite/pull/8743) [`2b2a27a`](https://github.com/LTplus-AG/ifc-lite/commit/2b2a27a1873071e5e6f129ba0cdb8ffa7c3410cd) Thanks [@louistrue](https://github.com/louistrue)! - The internal, unqualified Gaussian adapter composes splats with transparent IFC by a nearest-glass split: splats behind the nearest transparent layer draw before it, the rest after it, per sample. This is exact where a sample has at most one transparent layer, and for splats behind or in front of every layer; splats between two layers stay approximate. It covers perspective and orthographic views, 1x and 4x MSAA, and every transparent draw path (including X-Ray ghosts). Frames without transparent IFC keep the single splat pass, and frames without visible splats record nothing extra. `GaussianSplatStats.composition` now reports the last splat frame (`nearest-glass-split`, `no-transparent`, or `over-transparent-approximate` with a fallback reason). Details are in the new `compositionReport`: whether a sample of that frame had two or more transparent layers, and whether the highlight or points, reference images and overlays drew after splats behind the glass. Those keep their established order after transparent IFC. A failed split pass falls back to one splat pass (`split-failed`). `gaussianSplats.setCompositionMode('single-pass')` keeps the old pass. Readiness stays `blocked`: the blocker tuple is unchanged, and the new capability is `nearest-glass-split`. Exports `GaussianComposition`, `GaussianCompositionFallback`, `GaussianCompositionMode`, `GaussianCompositionReport` and `GaussianTransparentLayers`.

- [#9238](https://github.com/LTplus-AG/ifc-lite/pull/9238) [`91aee73`](https://github.com/LTplus-AG/ifc-lite/commit/91aee73db79ca5de09543076a546116cdeafcf9d) Thanks [@louistrue](https://github.com/louistrue)! - Selecting or hovering one object made of tens of thousands of pieces no longer allocates GPU buffers and issues draws per piece. Above 500 pieces, its highlight merges into one mesh per colour and frame, which removes the long main-thread stall at selection. Ordinary objects keep their per-piece highlight. Meshes gain an optional `mergedSelection` field describing what such a merged highlight covers, and `Scene.getMeshDataPieceList` and `Scene.evictHighlightMeshes` are now public.

- [#9040](https://github.com/LTplus-AG/ifc-lite/pull/9040) [`4fa38a4`](https://github.com/LTplus-AG/ifc-lite/commit/4fa38a44dc4a8afb2014e6f6c816673179fbaac5) Thanks [@louistrue](https://github.com/louistrue)! - Measure Point mode: "Live" now ends when the geometry under a resting cursor changes (an undo or redo of a modelling edit, an element moved by a command, geometry streaming in) and when Snap is turned on or off. Selection, hover highlight and idle frames keep it. The renderer gains `getPickGeometryRevision()`, which changes only when the geometry a pick can hit changes.

- [#9007](https://github.com/LTplus-AG/ifc-lite/pull/9007) [`6079027`](https://github.com/LTplus-AG/ifc-lite/commit/607902770a0ecdea2b396f8574e2d7579896f7fe) Thanks [@louistrue](https://github.com/louistrue)! - Measure Point mode: "Live" now ends when a resting cursor's point is hidden, isolated away or cut by a newly drawn section or box, or when the canvas resizes without changing shape. A hover while the camera moves keeps its snap glyph. The renderer gains `getPickClipRevision()`, which changes only when the clip that picks mirror changes.

- [#10402](https://github.com/LTplus-AG/ifc-lite/pull/10402) [`cdfc370`](https://github.com/LTplus-AG/ifc-lite/commit/cdfc370f6f3e7a3f6c63be3a5492db3995095370) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/renderer` exports `isRenderablePointCloud`. Share point cloud origin validation, exclude skipped clouds from pick identity and class counts, and compare pick origins by value ([#10094](https://github.com/LTplus-AG/ifc-lite/issues/10094) items 3a, 3c, 3d).

- [#9512](https://github.com/LTplus-AG/ifc-lite/pull/9512) [`cddb07b`](https://github.com/LTplus-AG/ifc-lite/commit/cddb07b44791f02309c4afada378ac1f5cdf6c2c) Thanks [@Blogbotana](https://github.com/Blogbotana)! - A cold raycast on a large federation no longer spends minutes in the garbage collector, and hiding or isolating no longer rebuilds the BVH ([#9504](https://github.com/LTplus-AG/ifc-lite/issues/9504)). `RaycastEngine` collects the flat pieces once per scene change and builds one BVH over all of them, and visibility filters each ray's candidates. `BVH` now lives in typed arrays and splits in place. New `Renderer.isRaycastCacheWarm()` reports whether the next `raycastScene()` rebuilds anything, so a caller can warm the index off the gesture path. The index releases pieces the host residency budget evicts (new `Scene.onHostEviction()`), and the BVH no longer drops a near-axis ray or a narrow element at georeferenced coordinates: bounds round outward to f32 and only an exactly zero direction component counts as parallel.

- [#9378](https://github.com/LTplus-AG/ifc-lite/pull/9378) [`535ec71`](https://github.com/LTplus-AG/ifc-lite/commit/535ec71c7dd904eb950628d358fa796543b7d61f) Thanks [@louistrue](https://github.com/louistrue)! - New `@ifc-lite/renderer/core` entry: the same `Renderer` without point-cloud rendering and BIM ↔ scan deviation, for pages that only draw IFC meshes. A bundle that imports only this entry leaves out the point splat pipeline and shader, the per-asset spatial index, the point picker, eye-dome lighting and the deviation compute pipeline. Its point-cloud and deviation methods throw an error naming `@ifc-lite/renderer`. `import { Renderer } from '@ifc-lite/renderer'` is unchanged and keeps every point-cloud API.

- [#10139](https://github.com/LTplus-AG/ifc-lite/pull/10139) [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f) Thanks [@louistrue](https://github.com/louistrue)! - Server properties arriving after geometry now extend the model's published ID range in place, so non-meshed entities above the mesh maximum resolve correctly. Offsets never move and the exported `ModelRange` shape is unchanged. A later reservation clamps source growth to the model's overlay headroom: IDs beyond that bound remain unresolvable, are reported, and block authoring. Properties loading and initial failure also block authoring.
  
  `MutablePropertyView.getCreatedExpressIdBounds()` counts only overlay-created IDs: live, created-then-deleted and stashed/undoable creations. Source deletions and source-only allocator floors never block hydration. Pass `.lowest` (across all creations) as the third argument to `FederationRegistry.extendModel`. A higher creation cannot hide a lower collision. The registry refuses source growth across creation claims, partly published ranges and published overlay ownership. If retained creations are above the new source maximum, it publishes any preceding gap as reserved-unused ownership in the same notification as source growth. For source max 990 and retained IDs 1001..1005, ownership grows through 1000; creations remain unpublished until requested, then publish contiguously. The ownership bound includes the gap, whose IDs cannot be allocated again. Local registration and progressive LandXML finalization reserve retained gaps consistently. Retained creations that overlap the loaded source are discarded with a warning on reload and first server hydration. Re-hydration refuses overlap before ownership changes. Reserved gaps permit repeated refreshes. If the retained IDs cannot fit in overlay headroom or the safe global ID limit, properties still load with clamped ownership as needed; creations remain unpublishable and editing stays blocked.
  
  A refresh failure before ownership changes keeps existing properties and edits, including network/decode failures and registry refusals. Errors after ownership may have changed fail the run and block editing; success waits for deferred capacity refreshers. Run-slot explicitly fails the activity row while atomically restoring the previous settled record; a superseded running record becomes idle without forging success. Failure without an existing store still fails the properties run. The tray reports the failure detail.
  
  Allocation permissions use the allocator's actual next ID and batch size, allowing earlier unpublished creations without locking editing. Registry publication and preview own validation: oversized contiguous batches throw `OverlayIdSpaceExhaustedError` (`id-space-exhausted`), with contiguity errors first. All reservations cap allocations at overlay headroom and the global safe ID limit. Allocating viewer views, including cold planners, respect source and permanent publication floors; clearing a published overlay never reuses its IDs. Full model clear drops unchanged views and cached editors in one partial state commit, retaining pending edits for reload under the same model ID.
  
  Hydration commits source data, ownership bounds and capacity together, including superseded settlement. Deferred allocator notifications observe complete creation, restoration (including stashed edits and indexes) and transaction rollback; allocator ticks refresh only their model and reentrant capacity changes drain to stability. Read-only facades do not configure allocators. `highestExistingExpressId(store)` reads compact maxima and deferred IDs without scanning compact keys or redundant compact entity columns, while map/indexless stores retain table-only ID coverage.

- [#8915](https://github.com/LTplus-AG/ifc-lite/pull/8915) [`0f57524`](https://github.com/LTplus-AG/ifc-lite/commit/0f57524cfe347d29d68f53df7fc97f0b1f80d61a) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded CPU Gaussian placement export batches and PCD header inspection for positioned downloads. Preserve unsigned-byte point classifications when reading binary and ASCII PLY files, including streaming and variable-length rows. Keep unsupported classification declarations ignored for compatibility with existing files.
  
  Treat malformed optional ASCII byte classifications as unclassified so geometry remains loadable.

- [#9543](https://github.com/LTplus-AG/ifc-lite/pull/9543) [`ea47d67`](https://github.com/LTplus-AG/ifc-lite/commit/ea47d675b54788e9c7c0dcff1971b8d68d08cd43) Thanks [@louistrue](https://github.com/louistrue)! - Add optional `superseded: true` metadata to recovery failures invalidated by a newer initialization. Preserve the existing `renderer-destroyed` reason and the published failure-reason union so exhaustive consumer switches remain compatible.

### Patch Changes

- [#9100](https://github.com/LTplus-AG/ifc-lite/pull/9100) [`b050465`](https://github.com/LTplus-AG/ifc-lite/commit/b0504659ca6b32dc4886f6e9f68dedd511eec0ec) Thanks [@louistrue](https://github.com/louistrue)! - A WebGPU adapter request that never settles no longer hangs the viewer ([#9076](https://github.com/LTplus-AG/ifc-lite/issues/9076)). Some broken drivers, remote sessions and GPU-less headless browsers leave `navigator.gpu.requestAdapter()` pending forever. `WebGPUDevice.init()` now rejects with "GPU adapter request timed out" after 10 s (`ADAPTER_REQUEST_TIMEOUT_MS`), instead of never settling. The bound is exported as `requestAdapterWithTimeout(gpu, options?)` so other probes share it. The viewer's WebGPU check reports the usual no-GPU guidance in that case, instead of an endless "Loading file 0%". Retry asks for an adapter again.

- [#9065](https://github.com/LTplus-AG/ifc-lite/pull/9065) [`e54abad`](https://github.com/LTplus-AG/ifc-lite/commit/e54abad1c86fa813bae918b365b54bb5ca341deb) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Fix models not rendering on WebGPU implementations that still require a bind group at every slot of a pipeline layout, including empty ones ([#9060](https://github.com/LTplus-AG/ifc-lite/issues/9060)). Pipeline layouts are padded with empty bind group layouts so that the section-exclusions table sits at group 3. The render, shadow, pick and selection-mask passes now bind an empty group to every padded slot. Previously every frame failed with "No bind group set at group index 2", so nothing appeared.

- [#8743](https://github.com/LTplus-AG/ifc-lite/pull/8743) [`2b2a27a`](https://github.com/LTplus-AG/ifc-lite/commit/2b2a27a1873071e5e6f129ba0cdb8ffa7c3410cd) Thanks [@louistrue](https://github.com/louistrue)! - Keep the Gaussian glass split enabled across expected visibility compilation, and contain layer readback failures while releasing mapped buffers and query slots.

- [#10405](https://github.com/LTplus-AG/ifc-lite/pull/10405) [`83d6807`](https://github.com/LTplus-AG/ifc-lite/commit/83d6807b5cdc006bdb9fd622459d0da7cf1dc021) Thanks [@louistrue](https://github.com/louistrue)! - Preserve millimetre precision for point cloud deviations and scan section outlines at map coordinates ([#10094](https://github.com/LTplus-AG/ifc-lite/issues/10094) items 1 and 2).

- [#9370](https://github.com/LTplus-AG/ifc-lite/pull/9370) [`42a2814`](https://github.com/LTplus-AG/ifc-lite/commit/42a281497ada5b7c35f3945735a9ad04dae18220) Thanks [@louistrue](https://github.com/louistrue)! - Edge lines are antialiased and even along their length. A sloped crease drew as a row of dark ticks, aliased over the antialiased geometry. The edge pass averaged its tap directions' votes, so the pixel at each stair step, where two directions cross the edge, drew twice as dark, and it read only the first MSAA sample. It now tests every MSAA sample, puts a sample on a line when any direction crosses an edge, and darkens by the fraction of samples on one. Lines therefore have the same weight at every angle: axis-aligned lines are darker than before and sloped ones lighter. Silhouettes against the background are outlined on every side; before, only some sides were, through a sign error. On an RTX GPU at 2100×1350 the pass takes 2.2 ms instead of 1.7 ms.

- [#9247](https://github.com/LTplus-AG/ifc-lite/pull/9247) [`e52268f`](https://github.com/LTplus-AG/ifc-lite/commit/e52268f1bbb24ac6a8fcf7c990d472cc19723a07) Thanks [@louistrue](https://github.com/louistrue)! - A model that has already loaded stays visible when the next model's streamed geometry is all removed before that stream finishes. `Scene.finalizeStreaming` now lists every bucket's batch even when nothing is left to rebuild. Before, the settled model disappeared and `hasPendingBatches()` returned false, so callers that only rebuild when something is pending never brought it back.

- [#9387](https://github.com/LTplus-AG/ifc-lite/pull/9387) [`6262f84`](https://github.com/LTplus-AG/ifc-lite/commit/6262f848dd2d8432dd12b0260dd7d24b56e79096) Thanks [@louistrue](https://github.com/louistrue)! - Hiding or isolating an entity while a model keeps streaming after a finalize no longer draws some of its pieces twice. A finalized batch keeps drawing until the next finalize replaces it, and its partial batch used to take every piece of its colour bucket, including pieces in newer streaming fragments that those fragments already draw, so translucent entities showed double blending. The partial batch of such a batch now draws only the pieces it holds, the way a streaming fragment's partial does since [#9185](https://github.com/LTplus-AG/ifc-lite/issues/9185). This applies after a placement edit finalizes mid-stream, and to geometry that streams in while a time-sliced finalize runs. While that finalize runs, the old batch also keeps drawing a piece the regroup moved to another colour bucket, and X-Ray and override promotion split it per entity.
  
  Geometry that streams into a colour group while a time-sliced finalize has not yet rebuilt it is no longer drawn twice once that finalize completes: the rebuilt batch leaves it to the streaming fragment already drawing it, and the next finalize takes it in. A colour-merged mesh streamed beside a finalized batch no longer stops X-Ray and override promotion from splitting that batch per entity.

- [#10257](https://github.com/LTplus-AG/ifc-lite/pull/10257) [`c8ab916`](https://github.com/LTplus-AG/ifc-lite/commit/c8ab916c238a7ee9235d1a3be76ed2506f0a4e86) Thanks [@louistrue](https://github.com/louistrue)! - An inline point cloud whose entity is hidden, or left out of an isolation, is no longer drawn or clickable, and is drawn again once shown ([#10215](https://github.com/LTplus-AG/ifc-lite/issues/10215)). Seen with a Rhino .3dm whose point cloud sits on a layer that is off. Streamed scans are unchanged. A `PointPickProvider` now receives the pick's hide and isolate sets as an optional argument.

- [#10120](https://github.com/LTplus-AG/ifc-lite/pull/10120) [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a) Thanks [@louistrue](https://github.com/louistrue)! - Inline point clouds can carry a double-precision origin ([#10029](https://github.com/LTplus-AG/ifc-lite/issues/10029)). `PointCloudAsset` has a new optional `origin` with the same contract as `MeshData.origin`: point i sits at `origin + chunk.positions[3i..3i+3]`, and `chunk.bbox` is relative to it. Absolute float32 positions put a cloud at national-grid coordinates (x = 2,600,000 m in Swiss LV95) on a 0.25 m grid; a producer that sets `origin` avoids that. The renderer uses the origin as the cloud's float64 placement, the path a streamed scan's decode origin already takes, so drawing, picking, snapping and fit-to-view keep millimetres. A cloud whose origin is not finite is skipped with a warning by `setPointClouds` and `addPointClouds` instead of failing the batch.
  
  Inline clouds now move with their model's meshes: the viewer's federation RTC re-base moves them through `origin` (including a model that holds only inline clouds), georeference alignment moves them same-CRS and cross-CRS, and a realign rollback restores them. A moved cloud gets `origin` set even if it had none. A missing (NaN) point stays missing and does not block the model's alignment; streamed scan descriptors are never moved. The 2D scan section places clouds through their origin too. Otherwise a cloud without an origin behaves as before. No reader sets `origin` yet: the IFCX reader narrows to float32 before an origin could be split off, so IFCX clouds load with absolute positions, and the Rhino `.3dm` adapter will adopt it in a follow-up.

- [#9511](https://github.com/LTplus-AG/ifc-lite/pull/9511) [`6e880d7`](https://github.com/LTplus-AG/ifc-lite/commit/6e880d75bc21f085b054e0fc940140517ddb7da3) Thanks [@louistrue](https://github.com/louistrue)! - Orthographic top and bottom views are now exactly axis-aligned ([#9501](https://github.com/LTplus-AG/ifc-lite/issues/9501)). The presets used to stop 0.01 rad (about 0.6°) off the pole, which in orthographic projection drew the walls of every vertical member beside its section: a hollow column showed its inner walls and a band along one face. The presets now sit on the pole with the screen orientation carried by `up`, and `setRotation(azimuth, ±90)` does the same instead of clamping.
  
  Navigation from such a pose keeps the screen orientation:
  - Orbiting first steps to the orbit range's edge. Before, orbiting off a plan BCF viewpoint or a horizontal section's "Set view" spun the screen by 90 to 180° on the first drag and could not tilt out of the plan.
  - Fly look, Walk look, Walk spawn and first-person moves take their heading from screen-up and level `up` to world Y.
  - Rotate left/right turns a plan.
  - An SDK `setCamera` without `up` no longer carries a plan's horizontal up into a side view.
  - Walking with collision off heads toward screen-up on a plan.
  - Collab presence carries the camera's optional `up`, so "jump to peer" reproduces a plan's rotation.
  - `getRotation` reads the heading from the camera's offset, and near the pole from the screen's up, blended continuously. The ViewCube no longer jumps to the end azimuth at the start of a tween to a top/bottom view or flips 180° at its end.

- [#9185](https://github.com/LTplus-AG/ifc-lite/pull/9185) [`54abf61`](https://github.com/LTplus-AG/ifc-lite/commit/54abf616e86a256f0b09896eebeae9dbf9f24b60) Thanks [@vladmihai-del](https://github.com/vladmihai-del)! - While a model streams, a streaming fragment's hide/isolate draw now covers only its own pieces, so an entity whose meshes arrived in two streaming appends is no longer drawn twice by those fragments ([#9081](https://github.com/LTplus-AG/ifc-lite/issues/9081)); translucent entities showed this as double blending. Isolating an element of an overflowing colour group also no longer draws nothing while streaming is being finalized.

- [#9145](https://github.com/LTplus-AG/ifc-lite/pull/9145) [`7b2ff43`](https://github.com/LTplus-AG/ifc-lite/commit/7b2ff4393f7cd638c4e78f584446814e138cd567) Thanks [@vladmihai-del](https://github.com/vladmihai-del)! - Hiding or isolating elements while a model is still streaming no longer blanks parts of it. A streaming fragment now carries its owning bucket's key, so its partial (hide/isolate) batch finds its pieces when that key is more than the bare colour: any federated model after the first (`model<i>~`), entity ids past 2^24 (`p<n>~`), and overflow buckets (`#N`). Before, the isolated element and its same-colour neighbours were not drawn until streaming finished.

- [#9033](https://github.com/LTplus-AG/ifc-lite/pull/9033) [`4a64a6d`](https://github.com/LTplus-AG/ifc-lite/commit/4a64a6d29fe048006fb4b38e758d0ad46020cafd) Thanks [@louistrue](https://github.com/louistrue)! - A capture render (`restoreEvictedForCapture`) no longer leaves `getPickClipRevision()` moved. The capture frame still gets its own revision, because a pick made before the next frame reads through the capture's clip. When the next normal frame shows the same clip as before the capture, the revision returns to its earlier value, so a Live reading under a section survives an IDS or BCF viewpoint export. A real clip change around a capture still moves the revision.

- [#9085](https://github.com/LTplus-AG/ifc-lite/pull/9085) [`2d84cbc`](https://github.com/LTplus-AG/ifc-lite/commit/2d84cbcd541af6427862edb2eec041e9dcf0a8cc) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.getPickGeometryRevision()` now also changes when the point clouds or the source snap curves a magnetic pick snaps to change: a COPC node streaming in or evicted, a scan added, removed, hidden, shown, moved, aligned or relabelled, a class filter change, or a different set of selected-centreline snap curves. A restyle, the same visibility again, or re-installing the same curve set leaves it alone. The viewer's Measure Point "Live" reading now ends when such a change lands under a resting cursor ([#9029](https://github.com/LTplus-AG/ifc-lite/issues/9029), [#9030](https://github.com/LTplus-AG/ifc-lite/issues/9030)).

- [#9236](https://github.com/LTplus-AG/ifc-lite/pull/9236) [`ccaf1dc`](https://github.com/LTplus-AG/ifc-lite/commit/ccaf1dc1771501beb2394a467aa0aa2725f70536) Thanks [@louistrue](https://github.com/louistrue)! - Frame the whole model on a portrait viewport: the opening fit and Home now keep the model inside the narrower horizontal field instead of cropping it at the sides. Landscape and square viewports keep their pose exactly. On a phone, one labelled Panels button replaces the three tiles over the model, and the first-run screen asks "New here?" once.

- [#9251](https://github.com/LTplus-AG/ifc-lite/pull/9251) [`006bf51`](https://github.com/LTplus-AG/ifc-lite/commit/006bf513bd207b287381cf2e661c1a2277dc50ea) Thanks [@louistrue](https://github.com/louistrue)! - A transparent colour batch whose entities only partly carry a colour override no longer vanishes after CPU geometry is released, and a colour-merged piece in such a batch is no longer drawn twice. The promoted/remaining split now checks the same `canPartitionBatch` gate as the X-Ray alpha split. A batch that fails the check draws whole at its native transparent routing, as it did before the split existed. The visible subset of a hidden or isolated batch follows the same rule, and its sub-batch now holds a colour-merged piece once even when the piece holds several visible entities. While a model is still streaming, a fragment fails the check too, so overridden glass in it shows its override colour only once streaming finishes.

- [#10079](https://github.com/LTplus-AG/ifc-lite/pull/10079) [`2823460`](https://github.com/LTplus-AG/ifc-lite/commit/2823460f3fb6e4234421136d2d9dca824dbf9b1a) Thanks [@louistrue](https://github.com/louistrue)! - Reuse textured geometry buffers in the selection highlight and outline passes, avoiding copied highlight geometry and pooling per-draw uniforms while preserving selection appearance and draw order.

- [#9073](https://github.com/LTplus-AG/ifc-lite/pull/9073) [`b80f728`](https://github.com/LTplus-AG/ifc-lite/commit/b80f7284c7b214cd80ef88f99bc05f1d60e5ad96) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Keep small round members in shape under quantized vertices ([#9068](https://github.com/LTplus-AG/ifc-lite/issues/9068)). The 12-byte vertex layout snaps positions onto a ~1 mm lattice. Ø2 mm rods, railing bars and thin pipes came out as jagged prisms, with most of their triangles collapsed. A batch now stays on the f32 layout when the lattice would collapse more than 1 % of any one entity's surface. Ordinary sub-millimetre slivers keep their batch quantized, and derived batches still inherit their source batch's decision. Scene snapshots move to revision 2, so stale quantized snapshots are rebuilt.

- [#8778](https://github.com/LTplus-AG/ifc-lite/pull/8778) [`d4e4533`](https://github.com/LTplus-AG/ifc-lite/commit/d4e4533046dc18eeb3eec1a838221c069cbe9ddb) Thanks [@louistrue](https://github.com/louistrue)! - Support whole-scene Gaussian render-frame translations without rewriting packed local rows or enlarging the precision envelope. Captures can follow a federation origin established after they load.

- [#8825](https://github.com/LTplus-AG/ifc-lite/pull/8825) [`5560708`](https://github.com/LTplus-AG/ifc-lite/commit/5560708619c83ac2e52ac26ea1852477e7c03ad0) Thanks [@louistrue](https://github.com/louistrue)! - Avoid reporting expected teardown failures as errors in the nearest-glass split: a layer-count readback aborted, or a depth-variant pipeline compile rejected, because the renderer was destroyed. The same failures while the renderer is live are still reported.

- [#8743](https://github.com/LTplus-AG/ifc-lite/pull/8743) [`2b2a27a`](https://github.com/LTplus-AG/ifc-lite/commit/2b2a27a1873071e5e6f129ba0cdb8ffa7c3410cd) Thanks [@louistrue](https://github.com/louistrue)! - Reset Gaussian composition reporting when renderer resources are released after device loss, teardown or rebuild.

- [#9051](https://github.com/LTplus-AG/ifc-lite/pull/9051) [`05e2d7d`](https://github.com/LTplus-AG/ifc-lite/commit/05e2d7dd9df47ded6482c18c595e28334b8b1a0b) Thanks [@louistrue](https://github.com/louistrue)! - A colour batch drawn only as a partial sub-batch (some of its elements hidden or not isolated) now counts as drawn for GPU and host residency. It no longer ages out while on screen, so the GPU budget cannot evict it and the host budget cannot demote it to cold, which had dropped its pieces from CPU picking and snapping and restored them again on idle frames.

- [#9133](https://github.com/LTplus-AG/ifc-lite/pull/9133) [`275838e`](https://github.com/LTplus-AG/ifc-lite/commit/275838e1d5b95e4a15e9d8c23ee2b30396896686) Thanks [@louistrue](https://github.com/louistrue)! - A colour batch drawn only as a partial sub-batch (hide or isolate) no longer keeps its full GPU buffers resident. The GPU residency budget can now evict them, because the sub-batch draws from its own buffers; the batch's CPU pieces stay warm for the sub-batch, picks and snaps. A cold parent is restored only to warm for its sub-batch. Sub-batches cut from a replaced or cold-demoted parent now free their GPU buffers.

- [#9262](https://github.com/LTplus-AG/ifc-lite/pull/9262) [`353be4a`](https://github.com/LTplus-AG/ifc-lite/commit/353be4a4052206bd0847b104a0e6c6e5d3c02694) Thanks [@louistrue](https://github.com/louistrue)! - Clearing X-Ray, hide or isolate over many batches that the GPU residency budget evicted no longer leaves gaps in the model. Past the per-frame rebuild cap, a batch now draws last frame's sub-batches until the time-sliced queue rebuilds it, instead of disappearing until then. A capture render no longer rebuilds an evicted batch whose sub-batches were on screen: it draws the same sub-batches, or rebuilds the batch in that frame when the capture shows it whole. An appearance preview of an element in an evicted batch builds its new batches from the CPU pieces without first rebuilding the old batch. Frame stats now count a batch whose CPU pieces are still loading from disk as not resident.

- [#9225](https://github.com/LTplus-AG/ifc-lite/pull/9225) [`d34a365`](https://github.com/LTplus-AG/ifc-lite/commit/d34a365ef7f2c2e5f7fa70b65723d980003e431f) Thanks [@louistrue](https://github.com/louistrue)! - A fully visible colour batch drawn only as sub-batches, per X-Ray alpha or as promoted and remaining halves of a transparent batch with mixed colour overrides, no longer keeps its own GPU buffers resident. The GPU residency budget can now evict them, and the batch is not rebuilt while it stays split. A cold batch that will split gets back only its CPU pieces. With sun shadows on, the shadow pass still casts such a batch whole, so it stays resident. An appearance preview of an element whose batch lost its own buffers this way now rebuilds the batch from its pieces instead of refusing.

- [#9916](https://github.com/LTplus-AG/ifc-lite/pull/9916) [`9108cfe`](https://github.com/LTplus-AG/ifc-lite/commit/9108cfe30153754a90606f9d83328c4bdf9f6345) Thanks [@louistrue](https://github.com/louistrue)! - Orbiting with a large selection is no longer slow ([#9835](https://github.com/LTplus-AG/ifc-lite/issues/9835)). The highlight of a selection used to be one GPU mesh per selected piece, each with its own uniform write and three draws on every frame, and every frame also rebuilt the selected-id set and looked up each selected entity's pieces. Selecting all 16,916 elements of a 326 MB model took a frame from 4 ms to over 400 ms of renderer time and from 1,099 to 31,541 draw calls. A selection whose highlight copies would pass the 500-piece pick budget now pools into merged meshes that retain the per-piece hydration insertion order through selection changes and hide/isolate, one per run of pieces sharing a model and frame origin (the per-entity merge of [#9192](https://github.com/LTplus-AG/ifc-lite/issues/9192), across entities), and the renderer keeps the selection's highlight meshes between frames, redoing them only when the selection, hide/isolate, the model or item scope, or the scene's geometry changes. The highlight itself is drawn from the same vertices by the same pipeline as before. `RenderOptions.selectedIds` is still compared by content on every frame (one lookup per id, no copy), so a new Set and any in-place edit are seen on the next frame as before; only a frame rendered with `isInteracting` re-reads at most 32,768 ids, so swapping ids in place at the same count in a larger Set is seen within a few interactive frames.
  
  Pooled highlights no longer reorder overlapping selected surfaces after hide, isolate or half-selection changes. The old regrouping fallback beyond 500 runs is removed: interleaved models or origins draw once per run, reaching but never exceeding the per-piece cost. Incompatible per-piece origins retain the documented [#9946](https://github.com/LTplus-AG/ifc-lite/issues/9946) limitation; bounded, order-preserving interleaved-frame pooling is tracked in [#10008](https://github.com/LTplus-AG/ifc-lite/issues/10008).

- [#9543](https://github.com/LTplus-AG/ifc-lite/pull/9543) [`ea47d67`](https://github.com/LTplus-AG/ifc-lite/commit/ea47d675b54788e9c7c0dcff1971b8d68d08cd43) Thanks [@louistrue](https://github.com/louistrue)! - Resume canvas size observation when a destroyed renderer is initialized again.

- [#9305](https://github.com/LTplus-AG/ifc-lite/pull/9305) [`162ff58`](https://github.com/LTplus-AG/ifc-lite/commit/162ff58af02713ff1d16a176b327e36595fc4878) Thanks [@louistrue](https://github.com/louistrue)! - While a model streams, overridden glass shows its override colour at once again, and X-Ray fades only the entities it names instead of every same-colour neighbour streamed in with them. A streaming fragment now passes `canPartitionBatch` when it has its own piece list and holds no colour-merged mesh, so it splits by override promotion and by X-Ray alpha the way a finished batch does. Each fragment cuts its subsets from its own pieces, so a mesh split across fragments is still drawn once. Fragments of an ephemeral stream, and fragments streamed in while a scene snapshot hydrates, still draw whole. The GPU and host residency budgets now also wait out a time-sliced finalize, so they no longer evict a bucket batch that is built but not yet shown, or drop its meshes while the old fragments still draw from them.

- [#8743](https://github.com/LTplus-AG/ifc-lite/pull/8743) [`2b2a27a`](https://github.com/LTplus-AG/ifc-lite/commit/2b2a27a1873071e5e6f129ba0cdb8ffa7c3410cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop encoding splats after a split-frame failure and request a sticky single-pass redraw until device recovery or renderer rebuild. Report the failed frame as possibly incomplete.

- [#8895](https://github.com/LTplus-AG/ifc-lite/pull/8895) [`dcc0bda`](https://github.com/LTplus-AG/ifc-lite/commit/dcc0bdac03d03e81a75840497e8c11c4263a1287) Thanks [@louistrue](https://github.com/louistrue)! - Make owned annotation lines, fills and text labels pickable through both GPU and large-model CPU selection. Preserve clipping, visibility, camera-relative precision and upload lifecycle semantics. Anchored line partitions accept one `ownerIds` entry per segment; symbolic fill and text inputs accept `ownerId`.
- Updated dependencies [[`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e), [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331), [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00), [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b), [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432)]:
  - @ifc-lite/geometry@8.2.0
  - @ifc-lite/load-trace@0.4.0

## 7.1.0

### Minor Changes

- [#8690](https://github.com/LTplus-AG/ifc-lite/pull/8690) [`066f42b`](https://github.com/LTplus-AG/ifc-lite/commit/066f42bba33808904be6a2588570451ed8d04df6) Thanks [@louistrue](https://github.com/louistrue)! - Add `Camera.setLensShift(x, y)`, `getLensShift()` and `getActiveLensShift()`: a perspective lens shift (off-axis frustum) in NDC for two-point perspective. Picking, sections, overlays, cursor zoom, ambient occlusion, edge detection, the sky background and shadow focus follow the shift. Orthographic projection ignores it.

- [#8640](https://github.com/LTplus-AG/ifc-lite/pull/8640) [`1ac08ab`](https://github.com/LTplus-AG/ifc-lite/commit/1ac08ab1d03116511281d1c2afd534b75fea2db5) Thanks [@louistrue](https://github.com/louistrue)! - Add an internal, unqualified Gaussian splat adapter, `Renderer.gaussianSplats`, that draws upstream luma.gl splats on the renderer's own WebGPU device and frame. `add()` requires `{ qualification: 'internal-unqualified' }`; `getGaussianReadiness()` stays `blocked` and now also lists the adapter's `capabilities`. Exports the adapter's handle, placement, state, bounds and error types.

- [#8714](https://github.com/LTplus-AG/ifc-lite/pull/8714) [`68a464d`](https://github.com/LTplus-AG/ifc-lite/commit/68a464d27a08df115dae374ca9e47d7f02852c35) Thanks [@louistrue](https://github.com/louistrue)! - The section box caps its cut faces like a section plane does ([#8696](https://github.com/LTplus-AG/ifc-lite/issues/8696)): every box face that cuts through an element gets a cap, with the same Cap settings (Surfaces / Lines, Uniform or Element colour fill, hatch) and the selection highlight. The box bar now has Fill and the Cap popover. The renderer draws a cap per box face from polygons uploaded under `sectionBoxCapKey(face)`, styled by the new `ClipBox` `showCap` / `showOutlines` / `capStyle`.

### Patch Changes

- [#8673](https://github.com/LTplus-AG/ifc-lite/pull/8673) [`87f6ff8`](https://github.com/LTplus-AG/ifc-lite/commit/87f6ff8e91d2d43948929e92e4c1372ee4222106) Thanks [@louistrue](https://github.com/louistrue)! - Measure magnetic snap now follows the active section: it no longer snaps to geometry or scan points the section removed, and snaps to the cut contour, including from straight above a cut solid.

## 7.0.0

### Major Changes

- [#8545](https://github.com/LTplus-AG/ifc-lite/pull/8545) [`3776d1f`](https://github.com/LTplus-AG/ifc-lite/commit/3776d1fd80317a00fe27b6e7019be4a961756238) Thanks [@louistrue](https://github.com/louistrue)! - A scene can now be saved and reopened whole. `encodeSceneSnapshot` and `decodeSceneSnapshot` serialize the batches finalize produced, and `SceneContents` gains the required methods `captureNextFinalize`, `adoptSceneSnapshot`, `hydrateSceneSnapshot`, `abandonSceneSnapshot`, `isSceneSnapshotHydrating` and `sceneSnapshotPolicy`, so a class implementing that interface must add them. The viewer uses them behind the default-off `perf.sceneSnapshot` flag, so a reopen of a single cached model can draw the complete model before its metadata decodes.

- [#8439](https://github.com/LTplus-AG/ifc-lite/pull/8439) [`cb42869`](https://github.com/LTplus-AG/ifc-lite/commit/cb428696fa597c49569d7f7c036352bd6db2040f) Thanks [@louistrue](https://github.com/louistrue)! - Cut per-frame CPU during camera navigation. Colour-batch uniform blocks now live in a shared per-device arena (`BatchedMesh.uniformSlot` replaces `BatchedMesh.uniformBuffer`), so a moving camera uploads every drawn batch with one `queue.writeBuffer` per 256 KiB page instead of one per batch, and an unchanged block is not uploaded at all. Redundant `setPipeline` calls between consecutive batches are skipped, the drawing-buffer size reads the canvas layout only after a `ResizeObserver` report instead of forcing layout every frame, and the GPU residency budget check sums sizes before doing any eviction bookkeeping. `FrameStats.cpuMs` reports the frame's main-thread encode cost, excluding the `getCurrentTexture()` wait.

### Minor Changes

- [#8438](https://github.com/LTplus-AG/ifc-lite/pull/8438) [`4076d40`](https://github.com/LTplus-AG/ifc-lite/commit/4076d40c35b6154c71f0bcfc8daaaad3d5152477) Thanks [@louistrue](https://github.com/louistrue)! - `SceneContents.limitStreamingFragments(maxIndices)` stops the current stream's transient fragment pass near a first-paint target: past it a streamed mesh joins its bucket and is merged and uploaded once, by finalize, instead of twice. The time-sliced finalize also yields through a MessageChannel task instead of `setTimeout(0)`, avoiding the nested-timer clamp.

- [#8356](https://github.com/LTplus-AG/ifc-lite/pull/8356) [`12f0836`](https://github.com/LTplus-AG/ifc-lite/commit/12f0836590ecdd82ece835f216589352b64f3fd2) Thanks [@louistrue](https://github.com/louistrue)! - Add `Camera.isTweening()`: true from the moment a timed pose tween (preset view, frame, home) starts until `update()` has applied its final pose, independent of whether a frame has run since. The viewer exposes it as `cameraCallbacks.isCameraTweening` so hosts and tests can wait on the tween instead of guessing from pose reads.

- [#8440](https://github.com/LTplus-AG/ifc-lite/pull/8440) [`d530caf`](https://github.com/LTplus-AG/ifc-lite/commit/d530caf1f06122727051b7b2ff12754a70b3f4fd) Thanks [@louistrue](https://github.com/louistrue)! - Opaque draws that nothing can clip or hide now use a fragment shader without `discard`, so the GPU can reject hidden fragments before shading them. Opaque batches draw nearest first, and the object-id target is not written on frames where edges are off. The GPU picker allocates its targets on the first GPU pick instead of at startup, and selection-outline targets are freed after a run of frames with nothing selected or hovered. New `Renderer.getRenderTargetBytes()` reports the render-target memory the renderer holds.

- [#8616](https://github.com/LTplus-AG/ifc-lite/pull/8616) [`be14753`](https://github.com/LTplus-AG/ifc-lite/commit/be14753429065a1f4908ab1c83e6a2fba30fd3ef) Thanks [@louistrue](https://github.com/louistrue)! - Add explicit Gaussian raw-to-render normalization and renderer-lifetime readiness reporting. Gaussian native rendering remains blocked pending exact composition and viewer qualification.

### Patch Changes

- [#8432](https://github.com/LTplus-AG/ifc-lite/pull/8432) [`d364e0d`](https://github.com/LTplus-AG/ifc-lite/commit/d364e0d1c7b9ab453e3b7fa31141dab6e1e14fa3) Thanks [@louistrue](https://github.com/louistrue)! - A failed GPU device recovery now says what failed. When a replacement device is lost before recovery finishes, the renderer's `device-init-failed` error carries that device's own loss reason and text (`Replacement GPU device was lost during initialization (unknown): …`) instead of a fixed sentence. The viewer's `device_loss_recovery_failed` event adds the error class and text of the final attempt and of the first attempt when it was retried, the attempt count, elapsed time, a per-page episode number, and the same GPU and page context as the loss event.

- [#8439](https://github.com/LTplus-AG/ifc-lite/pull/8439) [`cb42869`](https://github.com/LTplus-AG/ifc-lite/commit/cb428696fa597c49569d7f7c036352bd6db2040f) Thanks [@louistrue](https://github.com/louistrue)! - Repacking GPU-instanced camera-relative deltas on a camera move no longer allocates per occurrence or re-validates the camera per occurrence; the uploaded high/low lanes are bit-identical.
- Updated dependencies [[`58442c2`](https://github.com/LTplus-AG/ifc-lite/commit/58442c2da84df10227f79d7b2d2c08a7327bebd2), [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31), [`377aad0`](https://github.com/LTplus-AG/ifc-lite/commit/377aad056d5bcaeec5f760d07d9b1afbc2574ca0)]:
  - @ifc-lite/geometry@8.1.0

## 6.5.2

### Patch Changes

- [#8241](https://github.com/LTplus-AG/ifc-lite/pull/8241) [`2602e1d`](https://github.com/LTplus-AG/ifc-lite/commit/2602e1dff65c66299ce275ebd458ec8ccae17122) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `Scene.appendToBatches` now computes the f32 triangle-topology verdict once per mesh and frame and reuses it during bucket routing, instead of scanning every triangle again for each new bucket. Batches, vertex data and bounds are unchanged.
- Updated dependencies [[`87f917e`](https://github.com/LTplus-AG/ifc-lite/commit/87f917e646ee7b9769dfab8b236cfe27432a6196)]:
  - @ifc-lite/geometry@8.0.1

## 6.5.1

### Patch Changes

- [#8179](https://github.com/LTplus-AG/ifc-lite/pull/8179) [`78cb437`](https://github.com/LTplus-AG/ifc-lite/commit/78cb4378af79b998ed1ac4c373dcf2f7adf9254b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `clippingPlaneToSectionPlane` no longer clamps the section position to 0-100. A clipping-plane location outside the given bounds is a legal BCF cut, and it now comes back as a position below 0 or above 100, so a viewpoint's cut stays where it was written instead of moving onto the nearest bound face. A non-finite location gives the midpoint, 50, as a zero-extent axis already did. Callers that need a 0-100 value must clamp it themselves. The `ViewerSectionPlane.position` and renderer `SectionPlane.position` comments now say that values outside 0-100 are cuts beyond the bounds; the renderer already resolved them linearly.
- Updated dependencies [[`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/geometry@8.0.0
  - @ifc-lite/spatial@1.15.1

## 6.5.0

### Minor Changes

- [#7951](https://github.com/LTplus-AG/ifc-lite/pull/7951) [`b9ca25d`](https://github.com/LTplus-AG/ifc-lite/commit/b9ca25d0fbab3f4e7e52905a48ddc2f2936df5ed) Thanks [@louistrue](https://github.com/louistrue)! - Section caps can fill with each element's own colour: `DrawingPolygon.sourceColor` now carries the source sub-mesh colour on every cut polygon that has one, and the cap style gains an optional `fillMode` preference (`'element'`/`'uniform'`) for the app to turn that into per-polygon cap colours (the renderer draws whatever polygon colours it is given). Also, a selected or hovered element's cap polygons are drawn in the highlight colour via the new `RenderOptions.capHighlight`.

- [#7574](https://github.com/LTplus-AG/ifc-lite/pull/7574) [`e41c13d`](https://github.com/LTplus-AG/ifc-lite/commit/e41c13dc7eb716b524ae682dce6ed964faf029f1) Thanks [@louistrue](https://github.com/louistrue)! - Clip against more than one cutting plane ([#7545](https://github.com/LTplus-AG/ifc-lite/issues/7545)). `RenderOptions.extraSectionPlanes` takes up to seven `SectionPlane`s beyond `sectionPlane`, each resolved by the same code as the primary plane (cardinal slider range, building rotation, explicit normal), and a fragment is kept only where every plane keeps it. The mesh, selection-outline, shadow, point-cloud, GPU-pick and CPU-raycast paths all clip against the same resolved list, and a single plane renders exactly as before.

- [#7577](https://github.com/LTplus-AG/ifc-lite/pull/7577) [`996858c`](https://github.com/LTplus-AG/ifc-lite/commit/996858cc5f12e961eee556e8a74258b6e67437bd) Thanks [@louistrue](https://github.com/louistrue)! - Several cutting planes, part two ([#7545](https://github.com/LTplus-AG/ifc-lite/issues/7545)). A cap per plane: `uploadSection2DOverlay(…, planeId)` keys the cap of a plane in `extraSectionPlanes` (`clearSection2DOverlay(planeId)`, `clearSection2DExtraOverlays(keep)`), and every cap and its outline is discarded where another plane removes it. `Renderer.getSectionPlaneFrames()` reports each plane's world-space anchor and rectangle for labels and handles, `SectionPlane.showGizmo = false` hides only the primary preview quad, and `Camera.frameBounds` takes an optional padding multiple so a view can be framed with an exact margin.

- [#8025](https://github.com/LTplus-AG/ifc-lite/pull/8025) [`2fa2916`](https://github.com/LTplus-AG/ifc-lite/commit/2fa291616f1b8f0f4194af3879f9640615926125) Thanks [@louistrue](https://github.com/louistrue)! - Add sectionExcludedIds to keep selected entities whole across section planes, mesh rendering, shadows, picking, raycasting and section caps. Section cutters omit excluded entities from cut segments and polygons. Crop boxes and visibility filters remain independent.

- [#7953](https://github.com/LTplus-AG/ifc-lite/pull/7953) [`c31eb87`](https://github.com/LTplus-AG/ifc-lite/commit/c31eb8704431651aab6e8bf526e084321c025d2c) Thanks [@louistrue](https://github.com/louistrue)! - Add `Camera.setPresetDirection` for diagonal preset views (cube edges and corners), framed and animated like the named presets. The viewer's ViewCube now makes all 12 edges and 8 corners clickable with a hover preview, and follows orbiting without a frame of lag.

### Patch Changes

- [#8053](https://github.com/LTplus-AG/ifc-lite/pull/8053) [`f44a94e`](https://github.com/LTplus-AG/ifc-lite/commit/f44a94ecc67a563ec19c62f6e0efd87450f5ccfc) Thanks [@louistrue](https://github.com/louistrue)! - Treat browser-initiated destruction of the current GPU device as device loss, so recovery and benchmark health reporting run. Suppress intentional teardown by device ownership rather than the browser-reported reason.

- [#7918](https://github.com/LTplus-AG/ifc-lite/pull/7918) [`dcc4fb4`](https://github.com/LTplus-AG/ifc-lite/commit/dcc4fb48a3cecd27e4c1597181a79733316d52e4) Thanks [@louistrue](https://github.com/louistrue)! - Preserve orthographic opaque-surface visibility with shared sample-matched geometric depth before coplanar ranking, including selection and textured draws.

- [#7898](https://github.com/LTplus-AG/ifc-lite/pull/7898) [`8acd071`](https://github.com/LTplus-AG/ifc-lite/commit/8acd0715a5ad266cd57808b9889f6549fbf93631) Thanks [@louistrue](https://github.com/louistrue)! - Fence quantized pipeline validation and batch admission to the current GPU lifetime. Keep replacement uploads on f32 vertices until both replacement variants validate.
- Updated dependencies [[`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`ad3d150`](https://github.com/LTplus-AG/ifc-lite/commit/ad3d1503394047426b12adb5d3da076a552ac3e0), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f)]:
  - @ifc-lite/geometry@7.9.0

## 6.4.0

### Minor Changes

- [#7566](https://github.com/LTplus-AG/ifc-lite/pull/7566) [`d18b452`](https://github.com/LTplus-AG/ifc-lite/commit/d18b452bba5abaf9fa2c60105db40f4caf2c05bb) Thanks [@louistrue](https://github.com/louistrue)! - Export the existing material-alpha floor for shadow casting so World-view glazing uses the same policy as the WebGPU renderer.

## 6.3.3

### Patch Changes

- [#7548](https://github.com/LTplus-AG/ifc-lite/pull/7548) [`8f37748`](https://github.com/LTplus-AG/ifc-lite/commit/8f377482d8b394241a29ea986e8dc259ab6fa298) Thanks [@louistrue](https://github.com/louistrue)! - Restore CPU-backed streaming fragments after device loss before resuming the existing pending queue. Keep replacement devices private until restoration commits, reject changed source ownership, and record opt-in categorical recovery outcomes.

## 6.3.2

### Patch Changes

- [#7484](https://github.com/LTplus-AG/ifc-lite/pull/7484) [`f57c67b`](https://github.com/LTplus-AG/ifc-lite/commit/f57c67bb72483396223c6e04b5a910b930433ac9) Thanks [@louistrue](https://github.com/louistrue)! - Release newly allocated symbolic fill and line buffers when upload or ownership registration fails. The viewer also contains sibling symbolic upload failures and retries retained CPU overlays on graphics-device recovery.

## 6.3.1

### Patch Changes

- [#7505](https://github.com/LTplus-AG/ifc-lite/pull/7505) [`aaae237`](https://github.com/LTplus-AG/ifc-lite/commit/aaae237bf49ffc452c6962d44094c57b8cbfe1ce) Thanks [@louistrue](https://github.com/louistrue)! - Refuse zoom steps outside the supported camera coordinate envelope while preserving the last usable pose and reverse zoom.

- [#7506](https://github.com/LTplus-AG/ifc-lite/pull/7506) [`e296053`](https://github.com/LTplus-AG/ifc-lite/commit/e2960537766a7e8232f383ed1c4395c760b6c0bb) Thanks [@louistrue](https://github.com/louistrue)! - Return no selection when GPU device loss invalidates a completed pick readback, releasing pending buffers exactly once while preserving live-device errors.

- [#7496](https://github.com/LTplus-AG/ifc-lite/pull/7496) [`7bb49aa`](https://github.com/LTplus-AG/ifc-lite/commit/7bb49aa004417f9a2a115f11bf7786716d496954) Thanks [@louistrue](https://github.com/louistrue)! - Reject point and rectangle selection while the camera is outside the supported coordinate envelope, including readbacks that complete after camera invalidation. Picking resumes when the camera returns to a supported pose.

- [#7504](https://github.com/LTplus-AG/ifc-lite/pull/7504) [`41e8fb4`](https://github.com/LTplus-AG/ifc-lite/commit/41e8fb44d8d542fa60d0f9ecbe3585a49e7efb6e) Thanks [@louistrue](https://github.com/louistrue)! - Selecting or hovering an element with an IFC surface texture now tints it solidly instead of z-fighting the texture in patches ([#7503](https://github.com/LTplus-AG/ifc-lite/issues/7503)). The highlight copy was built in the model's colour-batch frame, but textured geometry draws its raw positions against its own origin and is never quantized, so the copy landed a few f32 ulps off the surface it covers. Highlight and hover copies of textured pieces are now built in the textured drawable's own frame and are bit-coincident with it.

## 6.3.0

### Minor Changes

- [#7479](https://github.com/LTplus-AG/ifc-lite/pull/7479) [`90c40f4`](https://github.com/LTplus-AG/ifc-lite/commit/90c40f410bc0fd5203a55892c013827d796624f9) Thanks [@louistrue](https://github.com/louistrue)! - Add optional count-based streaming GPU upload slices for structural benchmark cohorts; preserve the timed upload policy by default.

### Patch Changes

- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e), [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711)]:
  - @ifc-lite/load-trace@0.3.0
  - @ifc-lite/geometry@7.8.1

## 6.2.0

### Minor Changes

- [#6711](https://github.com/LTplus-AG/ifc-lite/pull/6711) [`cf4e0b9`](https://github.com/LTplus-AG/ifc-lite/commit/cf4e0b912ffd050f9da943811f6d3abec87f5265) Thanks [@louistrue](https://github.com/louistrue)! - Add a frame-local RenderOptions.maxPixelRatio cap that preserves the renderer's persistent resolution preference for subsequent idle and capture renders.
  
  Add Renderer.renderWithResult on the shared render path so captures can reject skipped or contained-failure frames before reading the canvas. Preserve the existing void Renderer.render contract.

### Patch Changes

- [#7389](https://github.com/LTplus-AG/ifc-lite/pull/7389) [`e94652b`](https://github.com/LTplus-AG/ifc-lite/commit/e94652baed2cc8c8ef2e179396ad5d002c0c4024) Thanks [@louistrue](https://github.com/louistrue)! - Bound point-pick depth readback to a single GPU sample, sharing the ID staging buffer and releasing per-pick resources after mapping. Release point and rectangle readback buffers when encoding, submission or mapped-range access fails. Also retire all pending readbacks on picker teardown and discard results from a destroyed or replaced picker.
  
  Reject stale viewport selections and hover readbacks after pointer, viewer-state or lifecycle changes, and dispatch the latest hover position when movement stops inside the throttle interval.

- [#7169](https://github.com/LTplus-AG/ifc-lite/pull/7169) [`7e2fcec`](https://github.com/LTplus-AG/ifc-lite/commit/7e2fcec5063d2aaf3ac9d7b2e66c714a965e155a) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in per-pass GPU timestamp samples with bounded readback ownership and cancellation during device loss. Pending maps prevent query-buffer reuse; configuration and recovery advance timing resource epochs.

## 6.1.0

### Minor Changes

- [#6880](https://github.com/LTplus-AG/ifc-lite/pull/6880) [`ee14750`](https://github.com/LTplus-AG/ifc-lite/commit/ee1475098b4727c7e7d6243ec446a4ddebc0acea) Thanks [@louistrue](https://github.com/louistrue)! - Point-cloud chunks can be appended under a key and removed individually ([#6869](https://github.com/LTplus-AG/ifc-lite/issues/6869)): `Renderer.appendPointCloudChunk(handle, chunk, key)` and `Renderer.removePointCloudChunk(handle, key)`. A keyed chunk gets its own snap index, so removing it frees its GPU buffers and takes its points out of measurement snapping while the rest of the asset stays. View-dependent COPC streaming uses this to stream octree nodes in and out of one asset.

- [#6910](https://github.com/LTplus-AG/ifc-lite/pull/6910) [`3b758c9`](https://github.com/LTplus-AG/ifc-lite/commit/3b758c990d2971e6bb6ad4df93dd2e9e0afcb959) Thanks [@louistrue](https://github.com/louistrue)! - Attribute each scan row of the Deviation CSV to the scan's own model ([#6887](https://github.com/LTplus-AG/ifc-lite/issues/6887)). In a federation where a streamed scan (LAS, LAZ, E57, PLY, PCD, PTS, XYZ or COPC) was not model 0, its row named model 0 and left GlobalId, Name and IfcClass empty. The panel now resolves the row's model and entity from the asset's federated id alone, and the viewer binds every streamed scan to its federated id and model index once the model is registered, so picks and `readDeviationDistances()` / `readDeviationAssetStats()` report the scan's model index instead of 0. `Renderer.relabelPointCloudAsset` takes an optional `modelIndex` for that binding.

- [#6877](https://github.com/LTplus-AG/ifc-lite/pull/6877) [`459b77b`](https://github.com/LTplus-AG/ifc-lite/commit/459b77b48ff1ba39a1f2519f7dfc572ae343b508) Thanks [@louistrue](https://github.com/louistrue)! - Add summary statistics to the BIM ↔ scan deviation analysis ([#6872](https://github.com/LTplus-AG/ifc-lite/issues/6872)). The renderer exports `computeDeviationStatistics` and the sliced, abortable `computeDeviationStatisticsAsync`, `countWithinToleranceAsync`, `deviationHistogramAsync` and `summarizeDeviationAssetsAsync`, plus `Renderer.readDeviationDistances()`, which reads every computed point's signed distance into one array grouped by scan asset. Percentiles are exact, by a radix select that copies nothing, and the async variants yield to the event loop every few milliseconds. Statistics cover mean, mean and RMS of |d|, standard deviation, exact P50/P95/P99 and max of |d|, the share within a tolerance, points at the compute clip, and a histogram over the colour ramp's range. `DeviationAssetStats` gains a `statistics` field. The viewer's Deviation panel shows these figures with a tolerance input and a ramp-coloured histogram, and its CSV export reports them per scan asset with a pooled row for several assets.

- [#7006](https://github.com/LTplus-AG/ifc-lite/pull/7006) [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7) Thanks [@louistrue](https://github.com/louistrue)! - Load tracing (`?perfTrace=1`) now covers the parser worker and the post-stream phases. `@ifc-lite/load-trace` adds `createWorkerPhaseTrace` for spans inside one long worker handler. `WorkerParser.parseColumnar` takes an optional `trace` and records `parser.worker` with the worker's `parser.parse`, `parser.entityIndexWait`, `parser.wasmInit`, per-phase `columnar.*`, `parser.spatialReady.serialize` and `parser.transport.serialize` spans under it, plus the main-thread `parser.hydrate`. `Scene.flushPending` and `Scene.finalizeStreamingAsync` take an optional trailing `trace` and record `scene.flushPending` and `scene.finalize` (with `scene.finalize.regroup`). The viewer records streaming batches, camera fit and refit, queue drain, instanced shard decode/upload, the first placed BVH build and the first tier-1 search index on the load that produced them. With tracing off every call site stays a no-op.

- [#6933](https://github.com/LTplus-AG/ifc-lite/pull/6933) [`259c272`](https://github.com/LTplus-AG/ifc-lite/commit/259c27292e621762cf6d29c2e33b3e0376a08c2b) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.getPointCloudPlacement(handle)` returns a copy of a point cloud's exact float64 placement (import alignment and manual placement composed). `getPointCloudTransform` is the float32 GPU copy and rounds map-grid translations (LV95, UTM) by centimetres, so CPU code that maps scan coordinates into the world must use the new getter.

- [#6658](https://github.com/LTplus-AG/ifc-lite/pull/6658) [`b235d3a`](https://github.com/LTplus-AG/ifc-lite/commit/b235d3a96e7ec87ff3b8ce74f9707f2bb3f303c9) Thanks [@hughevans](https://github.com/hughevans)! - Add `Renderer.setMaxPixelRatio(ratio)`, which caps the drawing buffer's device-pixel ratio below the default of 2. Since the drawing buffer follows the display's device pixels, a large viewport on a 2x screen fills four times the pixels it did at CSS resolution, and on a large model that fill is what limits the frame rate. An app can now choose CSS resolution, or anything between, for the frame rate. A non-finite or non-positive ratio falls back to the default.

### Patch Changes

- [#6885](https://github.com/LTplus-AG/ifc-lite/pull/6885) [`f271a0c`](https://github.com/LTplus-AG/ifc-lite/commit/f271a0c581258eb5f5e4f18f9aff1eb9ac9e9da0) Thanks [@louistrue](https://github.com/louistrue)! - Preserve pending GPU picks when viewport synchronization repeats the existing camera aspect ratio. Reject asynchronous picks after actual CSS viewport changes, including proportional resizes that keep the aspect ratio unchanged.

- [#7414](https://github.com/LTplus-AG/ifc-lite/pull/7414) [`a58be10`](https://github.com/LTplus-AG/ifc-lite/commit/a58be102be99c6effab42b22c9311fd233edd820) Thanks [@louistrue](https://github.com/louistrue)! - Under `?perfTrace=1`, count GPU devices created, non-teardown device losses and uncaptured errors (`gpu.devices`, `gpu.deviceLost`, `gpu.uncapturedErrors`), so benchmark samples that lost their device and re-uploaded the scene can be flagged. Tracing off, the device is untouched as before.

- [#6991](https://github.com/LTplus-AG/ifc-lite/pull/6991) [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3) Thanks [@louistrue](https://github.com/louistrue)! - Main-thread health and structural counters ([#6957](https://github.com/LTplus-AG/ifc-lite/issues/6957)), all off unless load tracing is on (`?perfTrace=1`, benchmark runs). `@ifc-lite/load-trace` adds a realm-wide counter registry (`perfCounters`, `perfCount`, `perfTally`, `countCopy`) whose per-load deltas, plus every counter a worker posts back, land on `LoadTraceSnapshot.counters` / `.workerCounters`; a `long-animation-frame` / `longtask` monitor (`startFrameMonitor`) summarised per load and per innermost span as `.mainThread`; `accountWorkerMessages`, one wrapper counting a worker's messages, estimated structured-clone bytes, transferred and shared bytes per direction; and `meterTypedArrayArgs`, which counts the typed-array bytes handed to a wasm API object. The geometry pool, parser, scan and cache-compression workers go through that wrapper, geometry workers meter their wasm ingress and flush counters before the pre-pass worker is terminated, the renderer counts GPU buffer creations, uploaded bytes, `mergeGeometry` calls and finalize rebuilds, and the viewer counts store writes and notifications, full source copies and the per-append model-index re-spread. With tracing off each call site is one boolean test and every wrapper returns its target unchanged.

- [#6734](https://github.com/LTplus-AG/ifc-lite/pull/6734) [`a0fe0e6`](https://github.com/LTplus-AG/ifc-lite/commit/a0fe0e684b07b213ab22b72461cedeacccc7edf3) Thanks [@louistrue](https://github.com/louistrue)! - Orthographic views no longer draw surfaces more than 2.5 cm behind a face in front of it. The per-entity anti-z-fighting depth nudge scaled with depth across the whole scene range, moving surfaces by decimetres on large sites. In orthographic projection it is now bounded to 2.5 cm and never moves a vertex across the near or far plane, and annotation lines and text are lifted above it. On kilometre-scale sites a few coplanar faces whose entities rank close together can swap at grazing angles; ordinary sites rank coplanar faces as before. Perspective rendering is unchanged.

- [#7117](https://github.com/LTplus-AG/ifc-lite/pull/7117) [`5e87f28`](https://github.com/LTplus-AG/ifc-lite/commit/5e87f28dc594d5917befd8e5c105538d74a4f820) Thanks [@louistrue](https://github.com/louistrue)! - Compare selection and hover masks against the scene's depth at matching MSAA samples, so close occluders do not show through visible outlines.

- [#6664](https://github.com/LTplus-AG/ifc-lite/pull/6664) [`b82c290`](https://github.com/LTplus-AG/ifc-lite/commit/b82c29053df5d0f48b514cf2fa6e3682b9b896db) Thanks [@hughevans](https://github.com/hughevans)! - X-Ray context ghosts (`ghostExceptIds`) draw with a lighter fragment stage. A ghost keeps the main shader's discards, flat face normal and diffuse light rig, and skips the specular term, cast shadows, the selection tint and the entity colour override, none of which show at the ghost alpha. Blended geometry gets no hidden-surface removal, so every ghosted layer under a pixel paid for that shading: on a large architectural model, orbiting with one storey solid and the rest ghosted drops from about 70 ms to about 15 ms a frame. Transparency overrides, selected and excepted ids, and natively translucent materials keep the full shader. The ghost pipeline is built on first use and validated asynchronously; until it lands, or if it fails, ghosts draw as before.

- [#6659](https://github.com/LTplus-AG/ifc-lite/pull/6659) [`3f83b6f`](https://github.com/LTplus-AG/ifc-lite/commit/3f83b6f39e4348b0c8ead0544f94d18be8e63e06) Thanks [@hughevans](https://github.com/hughevans)! - Camera inertia runs on the `deltaTime` passed to `Camera.update` instead of on frames. The inertia loop spent and damped each channel once per frame, so the same drag coasted further on a slow frame and stopped sooner on a 120 Hz display: a half-second orbit coasted half as far at 120 Hz and about 1.5 times as far at 30 fps as at 60 Hz. A 60 Hz tick behaves exactly as before. A missing or malformed `deltaTime` counts as one 60 Hz frame, and a tick after a stall spends at most 100 ms of coast.
- Updated dependencies [[`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`91337ca`](https://github.com/LTplus-AG/ifc-lite/commit/91337cad6306d88b7ad1256b0f637039a19e9573), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`8570465`](https://github.com/LTplus-AG/ifc-lite/commit/8570465acd2f68ef9b6f6e180d86af4636f52454), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344)]:
  - @ifc-lite/load-trace@0.2.0
  - @ifc-lite/geometry@7.8.0

## 6.0.1

### Patch Changes

- [#6524](https://github.com/LTplus-AG/ifc-lite/pull/6524) [`970be46`](https://github.com/LTplus-AG/ifc-lite/commit/970be46e1c6d437c7989ad3e8bb9a0896df11185) Thanks [@louistrue](https://github.com/louistrue)! - Preserve valid authored Float32 mesh frames when bounding-box recentering would collapse triangles during GPU upload.
- Updated dependencies [[`1051a74`](https://github.com/LTplus-AG/ifc-lite/commit/1051a74edca83eb3e6104562a7a65e0e645ac45b), [`6dace7b`](https://github.com/LTplus-AG/ifc-lite/commit/6dace7b05927505e9a9529674c635a505ce0c887), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0)]:
  - @ifc-lite/geometry@7.7.0

## 6.0.0

### Major Changes

- [#6278](https://github.com/LTplus-AG/ifc-lite/pull/6278) [`e22698e`](https://github.com/LTplus-AG/ifc-lite/commit/e22698e652364874f2f8f1b1f4aceb922283dfce) Thanks [@louistrue](https://github.com/louistrue)! - Add an independent `centreline` line-overlay channel for selected analytic geometry without expanding model bounds.

### Minor Changes

- [#6148](https://github.com/LTplus-AG/ifc-lite/pull/6148) [`beda708`](https://github.com/LTplus-AG/ifc-lite/commit/beda708206a6cf5f2a7bfc6a993490424d8fa7db) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Colour overrides (`Scene.setColorOverrides`: lens, charts, IDS, compare, 4D) are now shaded in the base pass from a per-entity colour table instead of from overlay batches ([#6076](https://github.com/LTplus-AG/ifc-lite/issues/6076)). Before, every call copied the overridden geometry into new batches, grouped by source bucket and colour, and drew them in a second pass with `depthCompare: 'equal'`, so colouring a whole scene roughly doubled its draw calls and its vertex/index memory, and every call destroyed and rebuilt all of those copies. Now a call builds one storage buffer on the CPU and uploads it with a single `writeBuffer`: an open-addressing hash table keyed by the scene id, 20 bytes per slot at a load factor of at most one half (under 80 bytes per overridden entity past the 16-slot minimum). Opaque batch draws that hold an overridden entity read it in the fragment shader. No batch is built, copied or rebuilt, the draw-call count does not change, and a mesh streamed in after the call is painted by the id it already carries.
  
  The composite is the same as the old overlay's: the override albedo lit by the same irradiance, without the specular term, mixed over the fragment's own colour by the override alpha, with `emphasizeOverrides` unchanged. The opaque promotion of an entity overridden at alpha 0.2 or more (`overlay-routing.ts`) is unchanged. A draw through the transparent pipeline is not painted; the equal-depth overlay could not paint one either, since such a draw writes no depth.
  
  `RenderPipeline` gains `setEntityColorTableBuffer(buffer)`, which the renderer calls once per frame to bind the scene's table at group(1) binding 5. The mesh uniform grows from 92 to 96 floats (`overrideParams`). `RenderPipeline.getOverlayPipeline()` is deprecated: nothing draws with it any more, and it is now built only when called. The `'overlay'` quantized variant is no longer precompiled, so `getQuantizedPipelineVariant('overlay')` returns null.

- [#6381](https://github.com/LTplus-AG/ifc-lite/pull/6381) [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb) Thanks [@louistrue](https://github.com/louistrue)! - The IFC-authored specular finish ([#5582](https://github.com/LTplus-AG/ifc-lite/issues/5582)) now reaches instanced and textured meshes, and finishes authored at type level ([#5984](https://github.com/LTplus-AG/ifc-lite/issues/5984)).
  
  - **Instanced (IFNS) shard.** Trailing field 2, `[metallic, roughness]` (f32, NaN = unauthored), written as shard v3 (stride 100) only when an occurrence in the shard authors a finish. Every other shard stays byte-identical. Older decoders already skip unknown trailing fields, and `@ifc-lite/geometry`'s decoder exposes the new field as `DecodedInstance.metallic` / `.roughness` (plus `carriesFinishes`). The renderer packs each occurrence's finish into spare bits of its instance flags lane, so the instanced record, vertex layout, picker and shadow passes are unchanged. On `AC20-FZK-Haus.ifc` this covers the 42 instanced `IfcMember` 'Kiefer' pieces (roughness 0.9).
  - **Textured meshes** take `MeshData.material` as `TexturedMesh.finish`, which the textured draw prefers.
  - **Type-level finishes.** The wasm batch now joins finishes through `ifc_lite_processing::style::MeshFinishJoin`, so a mesh takes the finish of the style its colour came from. That includes [#957](https://github.com/LTplus-AG/ifc-lite/issues/957) type geometry and occurrences styled on their `IfcMappedItem`.
  - `@ifc-lite/cache` `FORMAT_VERSION` 22 → 23, so entries cached without these finishes re-parse once.

- [#5665](https://github.com/LTplus-AG/ifc-lite/pull/5665) [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21) Thanks [@louistrue](https://github.com/louistrue)! - Extract IFC-authored specular finish and carry it through to the viewer ([#5582](https://github.com/LTplus-AG/ifc-lite/issues/5582)). `ifc_lite_processing::style::extract_surface_style_specular` reads `IfcSurfaceStyleRendering`'s `SpecularColour` / `SpecularHighlight` / `ReflectanceMethod` and maps them to a metallic/roughness pair:
  
  - `ReflectanceMethod` of `METAL`/`MIRROR`, or a chromatic (tinted) `SpecularColour` `IfcColourRgb` (a conductor's Fresnel is wavelength-dependent; a dielectric's is not), sets `metallic = 1.0`.
  - `SpecularHighlight`, when authored, sets roughness directly: an `IfcSpecularRoughness` factor (already 0..1) is used as-is; an `IfcSpecularExponent` (Phong) converts via the standard Karis Phong-to-GGX approximation `roughness = sqrt(2 / (n + 2))`.
  - Otherwise a `SpecularColour` factor (or the luminance of a `SpecularColour` `IfcColourRgb`) sets `roughness = 1 - factor` — the common case for BIM exporters, which populate this factor and nothing else.
  - A non-finite authored value (malformed or overflowed STEP real) is treated as unauthored.
  
  Verified against `AC20-FZK-Haus.ifc`: 'Glas' (`SpecularColour` 1.0) carries an authored roughness of exactly 0.0 with no metal evidence (the shader's `MIN_SPECULAR_ROUGHNESS` guard, not the extractor, keeps its highlight finite); 'Kiefer, glänzend' (glossy pine, 0.75) maps to roughness 0.25, and the plain 'Kiefer' style (factor 0.1) to 0.9.
  
  **How it reaches the viewer, additively.** `ifc-lite-processing`'s public structs are unchanged. `prepass::resolve_geometry_finishes` builds a per-geometry-item finish index over the same styled items (and the same first-wins, same-style choice) as the colour index. Every browser prepass result carries a `styleFinishes` array beside `styleColors`. `@ifc-lite/wasm`'s new `setStyleFinishes` hands it to each instance, and the batch stamps each mesh's `metallic`/`roughness` by its `geometry_item_id`. `@ifc-lite/geometry` exposes it as `MeshData.material`, and the renderer feeds it to `packMeshMaterial` ([#5386](https://github.com/LTplus-AG/ifc-lite/issues/5386)) through the new optional `Mesh.finish` / `BatchedMesh.finish` (`MeshFinish`). `Mesh.material` keeps its `Material` type, and `packMeshMaterial` prefers `finish` over a caller-supplied `Mesh.material`.
  
  The renderer's batch colour key folds the finish in (`chunk-grid.ts`'s `colorKey`, 1/1000 resolution), so two pieces sharing a colour but authoring visibly different finishes never merge into one batch. A batch draws with a single material row.
  
  `@ifc-lite/cache` format v22 stores each mesh's finish (NaN = absent), so a cache-restored mesh keeps its authored gloss and lands in the same batch-key bucket it was evicted from. The viewer's cache key includes the format version, so v21 entries re-parse once.
  
  Not covered yet, tracked in [#5984](https://github.com/LTplus-AG/ifc-lite/issues/5984): server REST and Parquet transports, finishes authored only on a type's `IfcRepresentationMap`, and textured meshes.

- [#6377](https://github.com/LTplus-AG/ifc-lite/pull/6377) [`d09c7b6`](https://github.com/LTplus-AG/ifc-lite/commit/d09c7b642ac987a5fc3adb066a8086e1a302fbf8) Thanks [@louistrue](https://github.com/louistrue)! - The selection outline and the hover pre-highlight now cover GPU-instanced elements (repeated windows, doors, furniture, fasteners), not just flat meshes ([#5745](https://github.com/LTplus-AG/ifc-lite/issues/5745)). Before, a selected instanced element got the blue fill but no outline on its visible silhouette, no dimmed outline where it was hidden behind other geometry, and hovering one drew nothing.
  
  The selection/hover mask pass gains an instanced variant. It draws each template once with the same vertex stage and instance buffer layout as the main instanced draw, and its fragment stage keeps only the selected occurrences (the per-instance selected flag) or those whose entity id matches the hovered id (a small uniform). It writes into the same `maskVisible` / `maskAll` targets, so the outline composite is unchanged. It keeps the same section-plane / clip-box cut and the same slope-tolerant depth test as the flat mask, and skips hidden occurrences.

- [#5748](https://github.com/LTplus-AG/ifc-lite/pull/5748) [`e682e7a`](https://github.com/LTplus-AG/ifc-lite/commit/e682e7a2b7abf6002834e57f2e76eba6ebdc8bb1) Thanks [@louistrue](https://github.com/louistrue)! - Selection outline through occluders, and a hover pre-highlight ([#5390](https://github.com/LTplus-AG/ifc-lite/issues/5390)). The selection highlight pass used a depth test with no depth write, so a fully occluded selection (a wall under a roof, a duct behind a slab) was completely invisible; hovering only fed a tooltip, off by default, with no visual feedback at all.
  
  A new selection/hover mask pass (`selection-mask-pass.ts`) draws the selected geometry into two small single-sample targets: `maskVisible` (rg8unorm: selected/hovered, visible-only) and `maskAll` (r8unorm: selected, drawn regardless of occlusion). The edge pass from [#5385](https://github.com/LTplus-AG/ifc-lite/issues/5385) outlines the mask (`edge-pass.ts`'s new `encodeOutline`, sharing its fullscreen-triangle vertex stage): a solid blue outline on the visible silhouette, a dimmer outline where the selection is hidden behind other geometry, and a thin pre-highlight outline for the hovered entity. The existing re-lit blue highlight fill is unchanged.
  
  - `RenderOptions.hoverOutline?: { id: number; modelIndex?: number } | null` — the entity to pre-highlight (with its federated model), or `null`/absent for none.
  - New viewer setting "Hover highlight" (Main toolbar → Helpers), on by default, independent of "Hover tooltips".

- [#6438](https://github.com/LTplus-AG/ifc-lite/pull/6438) [`224cb06`](https://github.com/LTplus-AG/ifc-lite/commit/224cb065ee4925c7c12b1f5d78c9176c85900334) Thanks [@louistrue](https://github.com/louistrue)! - Large models finish loading sooner after their geometry stream ends ([#6436](https://github.com/LTplus-AG/ifc-lite/issues/6436)). The renderer cannot finalize until its GPU upload queue has drained. That queue drained in 12 ms slices per frame, a budget meant to keep the main thread free for the worker pump while geometry streams, even after the stream had ended. On a 1 GB MEP model that left several seconds of uploads draining with the main thread ~40% idle.
  
  - `Scene.flushPending(device, pipeline, budgetMs?)` takes an optional time slice. It defaults to the existing 12 ms, so current callers are unchanged.
  - The viewer keeps 12 ms while geometry streams or the user navigates, and allows 32 ms otherwise.

- [#6280](https://github.com/LTplus-AG/ifc-lite/pull/6280) [`daa1546`](https://github.com/LTplus-AG/ifc-lite/commit/daa15464098738d72836da12574b1ac6656d4f66) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in exact source-curve magnetic snapping through `Renderer.setSourceSnapCurves`. Returned `SnapTarget.metadata.sourceCurve` identifies the authored segment and its exact length while screen-space picking evaluates lines and signed arcs without using display chords.

### Patch Changes

- [#5986](https://github.com/LTplus-AG/ifc-lite/pull/5986) [`50ffd9f`](https://github.com/LTplus-AG/ifc-lite/commit/50ffd9fab110f47411994e3ab47d5dcf0edc57dc) Thanks [@louistrue](https://github.com/louistrue)! - `setOverlayTheme` now repaints a focused clash pair ([#5490](https://github.com/LTplus-AG/ifc-lite/issues/5490)). The pair is painted through `Scene.setColorOverrides`, whose overlay batches bake the colour in, so a theme switch left the previous theme's tints on screen. Any installed colour override exactly equal to the previous theme's `clashA` / `clashB` is now rebuilt in the new theme's values; other override colours are untouched, and nothing is rebuilt when neither tint changes. `Scene.setColorOverrides` also deep-copies the colours it retains, so a caller that later mutates a tuple it passed in can no longer make `getColorOverrides()` disagree with what is drawn.

- [#6385](https://github.com/LTplus-AG/ifc-lite/pull/6385) [`124037d`](https://github.com/LTplus-AG/ifc-lite/commit/124037d75ef38d0a04a581d92ed0c8fe5fa7bba7) Thanks [@louistrue](https://github.com/louistrue)! - Mark `VisualEnhancementOptions.edgeContrast` `@deprecated`: it has had no effect since [#5746](https://github.com/LTplus-AG/ifc-lite/issues/5746) removed the in-shader derivative edge darkening. Edges come from the screen-space edge pass, controlled by `separationLines`. The option is kept so existing settings still type-check.

- [#6095](https://github.com/LTplus-AG/ifc-lite/pull/6095) [`817e3ef`](https://github.com/LTplus-AG/ifc-lite/commit/817e3ef3fe27e26081fdc43edb1819d1e31a4919) Thanks [@louistrue](https://github.com/louistrue)! - Add export-only `readDeviationAssetStats()` after a completed scan deviation run. It returns signed-distance minimum, maximum and mean per scan asset, with model indices for federation attribution, and releases each GPU staging buffer after readback.

- [#6049](https://github.com/LTplus-AG/ifc-lite/pull/6049) [`cd7fab1`](https://github.com/LTplus-AG/ifc-lite/commit/cd7fab12fbea4aeaa92a36694e3b33e694c763bf) Thanks [@louistrue](https://github.com/louistrue)! - The main mesh shader no longer darkens edges itself ([#5746](https://github.com/LTplus-AG/ifc-lite/issues/5746)). It used screen-space derivatives over a 2x2 pixel quad, so it broke into dashes along entity seams, and with the edge pass ([#5385](https://github.com/LTplus-AG/ifc-lite/issues/5385)) on it darkened every crease a second time. The edge pass, controlled by `visualEnhancement.separationLines`, is now the only source of edges. `visualEnhancement.edgeContrast` is still accepted, so existing settings keep type-checking, but it has no effect. The uniform layout is unchanged: the two flag lanes it used are now always written as 0.

- [#6398](https://github.com/LTplus-AG/ifc-lite/pull/6398) [`c17ee39`](https://github.com/LTplus-AG/ifc-lite/commit/c17ee39bae0b5a3a0c5b0f8b34b061d267d28b68) Thanks [@louistrue](https://github.com/louistrue)! - Hovering and navigating a large model is smooth again with the hover pre-highlight on ([#6392](https://github.com/LTplus-AG/ifc-lite/issues/6392)). On a 127K-element model, hovering went from about 17-21 fps back to 54-60 fps, and orbit and pan from about 33-35 to 45-48 renders per second.
  
  - `PickingManager` now decides that a pick is over the pick-mesh budget from counts alone. Before, every pick walked each visible entity's pieces (including colour-merged extraction) just to reach the same CPU-raycast verdict, and the default-on hover pre-highlight runs that pick up to 20 times a second. The GPU/CPU route of every pick is unchanged.
  - The viewport no longer re-renders on every hover-pick result or every orbit/pan pointermove. It subscribes to the hovered entity instead of the whole `hoverState` (which carries the cursor position), and `clearHover()` no longer notifies subscribers when nothing is hovered.

- [#6415](https://github.com/LTplus-AG/ifc-lite/pull/6415) [`3774b0b`](https://github.com/LTplus-AG/ifc-lite/commit/3774b0b146bc86f3c60c8adffb80c04b35d330d7) Thanks [@louistrue](https://github.com/louistrue)! - The selection and hover outline for GPU-instanced occurrences no longer throws when the camera is more than 1,000 km from the world origin ([#6400](https://github.com/LTplus-AG/ifc-lite/issues/6400)). The instanced mask draw packed a stand-in drawable origin of `[0, 0, 0]`, which was validated against the camera-relative envelope. `vs_instanced` never reads that origin; each occurrence's origin comes from its per-instance delta, as in the instanced colour pass. The mask uniform now carries only the frame fields: view-projection, section plane, clip box and flags. Hover copies and selected meshes pack exactly as before.

- [#6399](https://github.com/LTplus-AG/ifc-lite/pull/6399) [`3c97765`](https://github.com/LTplus-AG/ifc-lite/commit/3c9776501eeaa6a474831dd7cdc08103cdce64ce) Thanks [@louistrue](https://github.com/louistrue)! - Orbiting, panning and zooming models with many GPU-instanced occurrences (MEP
  fittings, fasteners, repeated furniture) no longer stalls GPU submission. The
  camera-relative offset of each occurrence now lives in a separate per-template
  buffer that is refreshed in one upload per template when the camera moves,
  instead of one small upload per occurrence per pass; on a model with ~45K
  instanced occurrences that took orbit from about 45 fps to vsync ([#6393](https://github.com/LTplus-AG/ifc-lite/issues/6393)).
  Shadows, the selection/hover outline and picking read the same buffer, and the
  selection outline no longer draws instanced occurrences from a previous camera
  position or outside the camera-relative range.

- [#6163](https://github.com/LTplus-AG/ifc-lite/pull/6163) [`03171ad`](https://github.com/LTplus-AG/ifc-lite/commit/03171ad20a39650f7ee282d3e5fd04d505f0b2dd) Thanks [@louistrue](https://github.com/louistrue)! - Selecting in a model with an element more than 1,000 km from the camera no longer throws `RTE drawable origin exceeds the ±1000000 m camera-relative envelope` ([#6128](https://github.com/LTplus-AG/ifc-lite/issues/6128)). The pick pass draws every visible mesh without culling, so one far-off element (a stray placement, or a second model on another grid) failed every click; the colour, shadow, instanced, point-cloud and overlay passes had the same latent failure. A drawable outside the camera's relative-to-eye envelope cannot be rasterised in that frame, so each pass now skips it (instanced draws are split into in-envelope runs) instead of failing. Invalid source coordinates still throw.

- [#5422](https://github.com/LTplus-AG/ifc-lite/pull/5422) [`ef87c53`](https://github.com/LTplus-AG/ifc-lite/commit/ef87c538960480b2d28305c198e5e1792f9390df) Thanks [@hughevans](https://github.com/hughevans)! - Keep the X-Ray resolution between frames while X-Ray, selection, visibility and colour overrides are unchanged. The renderer built a fresh `XRayAlpha` every frame, so an orbit with X-Ray or `ghostExceptIds` on walked every id of every batch and re-split the mixed batches on each frame. It now rebuilds only when the partial sub-batch epoch moves.
- Updated dependencies [[`cd11f20`](https://github.com/LTplus-AG/ifc-lite/commit/cd11f203e11701ce8a9d0364baa4255b71a2fd0e), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`72b6b77`](https://github.com/LTplus-AG/ifc-lite/commit/72b6b77e3ef810c5ea9d22b9e9df178e749094c3), [`3f38367`](https://github.com/LTplus-AG/ifc-lite/commit/3f383676a094ad28724b4fd789e240740a865d64), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180)]:
  - @ifc-lite/geometry@7.6.0

## 5.0.0

### Major Changes

- [#5637](https://github.com/LTplus-AG/ifc-lite/pull/5637) [`34750d2`](https://github.com/LTplus-AG/ifc-lite/commit/34750d20244f4151baf0b6d0b017513745914434) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.setOverlayTheme(theme: OverlayTheme)` replaces every hardcoded overlay colour with one call the app makes on theme change: the selection highlight (was the WGSL constant `vec3<f32>(0.3, 0.6, 1.0)`), the section-plane preview accent (was per-axis Material colours plus a custom violet `#9C6BDE`), every overlay line channel and the section-cut outline, and the clash pair / overlap tints. The GPU uniforms it drives are written only on this call, never per frame.
  
  `Renderer.setOverlayLineColor` is removed (superseded by `setOverlayTheme`'s `overlayLine` field) — a breaking change for any consumer calling it directly; migrate to `renderer.setOverlayTheme({ ...DEFAULT_OVERLAY_THEME, overlayLine: yourColor })` (also exported: `OverlayTheme`, `DEFAULT_OVERLAY_THEME`). `RenderPipeline` gains `updateSelectionColor`.

### Minor Changes

- [#5798](https://github.com/LTplus-AG/ifc-lite/pull/5798) [`e7a658d`](https://github.com/LTplus-AG/ifc-lite/commit/e7a658d3f5f7041ec87c43688165d8684817025a) Thanks [@louistrue](https://github.com/louistrue)! - `setClashOverlapBox`, `setClashContactLines` and `setClashIntersectionSolid` accept an optional `color` ([#5490](https://github.com/LTplus-AG/ifc-lite/issues/5490)). Omit it and the overlap marks are drawn in the overlay theme's `clashOverlap`, and are recoloured in place by a later `setOverlayTheme` call, so a theme switch while a clash is focused no longer leaves the previous theme's tint on screen. An explicit `color` behaves exactly as before. `DEFAULT_OVERLAY_THEME`'s clash tints are now the viewer's light-theme clash tokens rather than the retired amber / cyan / magenta; nothing in the renderer read those fields before this change.

- [#5632](https://github.com/LTplus-AG/ifc-lite/pull/5632) [`7b1473c`](https://github.com/LTplus-AG/ifc-lite/commit/7b1473c316fc7c8f490ecd798cac80af9529d950) Thanks [@louistrue](https://github.com/louistrue)! - Replace the separation-line post pass with a real edge pass ([#5385](https://github.com/LTplus-AG/ifc-lite/issues/5385)). The old pass fired only on an entity-id change, read a fixed 1-3 px tap of raw (non-linear, reverse-Z) depth, and thresholded that as a hard boolean; storey joints on a flush facade flickered into dashed lines because the per-pixel slope crossed the threshold, not the geometry, and a wall's own corners or a roof ridge got no line at all since nothing there changes entity id.
  
  `RenderOptions.visualEnhancement.separationLines` keeps its name and now drives the edge pass. It shares the ambient-occlusion pass's depth reconstruction (`depth-reconstruct.ts`/`.wgsl.ts`, [#5384](https://github.com/LTplus-AG/ifc-lite/issues/5384)) to rebuild view-space position and normals, then votes an edge at each of 4 (`low`) or 8 (`high`, + diagonals) tap directions on three cues: an entity-id change, a normal crease past 25 degrees, and a depth silhouette measured in linear view-space units (not raw device depth). The average vote across directions is a coverage estimate, so a line antialiases instead of dashing on/off.
  
  - `radius` (tap distance in pixels) is now clamped to 1-3, was 1-2, so `high` quality has room to space its 8 taps.
  - `quality`, `intensity` and `enabled` are unchanged.
  - The in-shader derivative edge darkening in `main.wgsl.ts` (the `flags.z` block) is left in place: it is a separate, per-fragment effect gated by `edgeContrast`, and this PR keeps that file's changes to zero to stay out of the way of the concurrent specular work there. Follow-up: retire it once the edge pass is confirmed to supersede it visually.

- [#5623](https://github.com/LTplus-AG/ifc-lite/pull/5623) [`40a58c9`](https://github.com/LTplus-AG/ifc-lite/commit/40a58c99afb968c02b8507ff1b5c394e4d107c50) Thanks [@louistrue](https://github.com/louistrue)! - The geometry shader now has a default specular term ([#5386](https://github.com/LTplus-AG/ifc-lite/issues/5386)): a GGX/Smith/Schlick-Fresnel lobe for the sun plus a split-sum environment reflection along the reflection vector, using the `metallicRoughness` uniform the renderer already wrote but the shader never read. Diffuse is weighted down by `(1 - Fresnel) * (1 - metallic)` so a highlight never adds energy on top of full diffuse.
  
  This replaces the old fake glass branch (a fixed tint mix, a flat `glassShine` term, edge desaturation, and a flat 0.7 alpha multiply applied to every translucent material regardless of its actual finish). Glass is now derived from the AUTHORED alpha a mesh was drawn with — not any display fade (X-Ray, compare) applied on top — so a faded opaque wall stays a dielectric and only real translucent geometry reflects as glass, with a roughness low enough to show a sky reflection and a sun glint.
  
  `mesh-material.ts`'s `packMeshMaterial` is the single writer of the mesh uniform's material row across every draw path (flat, batched, textured, instanced template), replacing repeated `mesh.material?.roughness ?? 0.6` literals. The default opaque roughness moved from 0.6 to 0.9 (`DEFAULT_MATERIAL_ROUGHNESS`): at 0.6 the new specular term's highlight washed a whitish film over sunlit coloured roofs; at 0.9 it is a faint, broad sheen that leaves a plain white/grey wall visually unchanged (pinned in `mesh-material.test.ts` and verified with pixel samples before/after this change: a sampled FZK-Haus wall moved by at most 1/255 per channel).
  
  No IFC-authored specular (`IfcSurfaceStyleRendering`'s `SpecularColour`/`SpecularHighlight`/`ReflectanceMethod`) is extracted yet — every draw uses this default unless its `Mesh.material` already supplies metallic/roughness. That extraction is filed separately as [#5582](https://github.com/LTplus-AG/ifc-lite/issues/5582).

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@7.5.2

## 4.2.0

### Minor Changes

- [#5643](https://github.com/LTplus-AG/ifc-lite/pull/5643) [`aad1cbc`](https://github.com/LTplus-AG/ifc-lite/commit/aad1cbc6d88c020063f6483be6335bde6339568e) Thanks [@louistrue](https://github.com/louistrue)! - Widen the procedural sky's below-horizon `ground` falloff and lift the day/golden-hour ground tone, so a downward-pitched camera (the ordinary BIM viewing angle) sees a gradient from the horizon colour instead of an abrupt flat mid-grey fill.

- [#5602](https://github.com/LTplus-AG/ifc-lite/pull/5602) [`df36858`](https://github.com/LTplus-AG/ifc-lite/commit/df368584163d44e0a76d54c4b50836091b07a2d2) Thanks [@louistrue](https://github.com/louistrue)! - Replace "contact shading" with real screen-space ambient occlusion ([#5384](https://github.com/LTplus-AG/ifc-lite/issues/5384)). The old pass took 4 taps (8 on `high`) 1-3 px from each pixel and compared raw reverse-Z depth values, so at BIM viewing distances it measured almost nothing: room corners, wall-floor junctions and a building's contact with its site got no darkening.
  
  `RenderOptions.visualEnhancement.contactShading` keeps its name and now drives an SAO-style pass. It reconstructs view-space positions and normals from the depth buffer (perspective and orthographic cameras), takes a per-pixel rotated spiral of taps inside a world-space radius, ignores geometry beyond that radius, smooths the result with a depth-aware blur, and multiplies it onto the frame. The sky and background are never darkened, and the pass is still paused while navigating on GPUs that miss frames.
  
  - `radius` is now in world units (metres for IFC models), clamped to 0.05-10, default 1. It used to be pixels, clamped to 1-3.
  - `quality`: `'low'` runs at half resolution with 12 taps, `'high'` at full resolution with 16 taps. `'off'` allocates nothing.
  - `intensity` stays 0-1 (clamped); the default is now 0.8.
  - The two AO targets are allocated on the first AO frame, follow the drawing-buffer size, and are released when AO is switched off.

- [#5461](https://github.com/LTplus-AG/ifc-lite/pull/5461) [`262cb2e`](https://github.com/LTplus-AG/ifc-lite/commit/262cb2ea8049f5e64912624996f665eb5fce2ba3) Thanks [@louistrue](https://github.com/louistrue)! - Wheel zoom toward the cursor now approaches the surface under it instead of passing straight through thin objects ([#5393](https://github.com/LTplus-AG/ifc-lite/issues/5393)). `Camera.zoom` takes an optional trailing `surfacePoint`: when zooming in toward one, each notch covers a fraction of the remaining distance along the cursor ray and stops short of the surface, keeping it under the cursor. The viewer picks that point once per wheel gesture with `raycastScene`; empty space, zooming out, fast zoom and orthographic keep the previous behaviour.

## 4.1.0

### Minor Changes

- [#5400](https://github.com/LTplus-AG/ifc-lite/pull/5400) [`b1004c3`](https://github.com/LTplus-AG/ifc-lite/commit/b1004c3f0fe070d01dd7fc8b8d889c3dd990c14b) Thanks [@louistrue](https://github.com/louistrue)! - Stop distorting authored colours ([#5381](https://github.com/LTplus-AG/ifc-lite/issues/5381)). The geometry shader used to multiply sRGB colours by light as if they were linear, then darken near-greys, stretch contrast, boost saturation 1.4x, run ACES and apply a 2.2 power. That turned grass green neon, brown brick crimson and every grey at or below 40/255 pure black, and kept pure white below 202/255.
  
  Colours, overlay tints, texture texels and the selection blue are now decoded to linear before lighting. Highlights roll off with a hue-preserving operator (Khronos PBR Neutral without its toe), and the result is encoded as exact sRGB. The procedural sky uses the same shared functions.
  
  `LightingEnvironment` values keep their meaning and defaults. A fixed calibration converts them to linear irradiance, so the default rig lights a sun-facing horizontal surface at unit irradiance by luma, and every preset keeps its relative brightness. Mid-tone colours on that surface render within about 2% of their authored values per channel (the residual comes from the default sky tint). Colours brighter than about 227/255 roll off with their hue preserved, so pure white lands near 241/255. The rendered look of every model changes.

- [#5466](https://github.com/LTplus-AG/ifc-lite/pull/5466) [`3f0af07`](https://github.com/LTplus-AG/ifc-lite/commit/3f0af07966ecd8493b83315b81a0cdf2c9889d66) Thanks [@louistrue](https://github.com/louistrue)! - Give buildings a lit side and a shaded side ([#5382](https://github.com/LTplus-AG/ifc-lite/issues/5382)). The sun and fill lights used `abs(dot(N, L))`, which lit a face turned away from the sun exactly as brightly as one facing it (a slab's underside came out at 0.91 of its top). The default sun also sat behind the default camera, so both walls seen on open were sunlit. With cast shadows on, shadowed areas went near-black because the ambient was about 0.09 of the key light.
  
  The sun and fill are now one-sided, and the fill comes from the side opposite the sun. The default rig is re-balanced:
  - sun from `normalize(-0.45, 1, 0.6)`, which lights +Z and leaves +X (seen on open) in shade;
  - `sunIntensity` 0.4, `ambientIntensity` 0.775, `skyColor` [0.34, 0.35, 0.36] (near-neutral, so the ambient, now almost half the key, does not tint sunlit whites), `groundColor` [0.24, 0.2, 0.17], `fillIntensity` 0.1, `rimIntensity` 0.05.
  
  A sun-facing horizontal surface stays at unit irradiance (each channel within about 1.5%). Faces turned away from the sun keep about 42% of the key, and a cast-shadowed floor about 48%. Callers passing their own `LightingEnvironment` get the one-sided shading with their values.

### Patch Changes

- [#5436](https://github.com/LTplus-AG/ifc-lite/pull/5436) [`b12b113`](https://github.com/LTplus-AG/ifc-lite/commit/b12b11325a47f1989c855f6e12c1f243da10ef9a) Thanks [@louistrue](https://github.com/louistrue)! - IfcAnnotation labels now draw with a thin contrasting halo (black around light text, white around dark text), so they stay legible over model geometry and over the empty backdrop in every theme ([#5388](https://github.com/LTplus-AG/ifc-lite/issues/5388)). Glyph quads and atlas UVs are widened by the halo margin; the glyph itself does not move.

- [#5437](https://github.com/LTplus-AG/ifc-lite/pull/5437) [`8fe905e`](https://github.com/LTplus-AG/ifc-lite/commit/8fe905ed4ee6db585da82e6eb15b1b117d45c86b) Thanks [@louistrue](https://github.com/louistrue)! - Render the 3D canvas at the display's device-pixel resolution, and stop flooring its width to a multiple of 64 ([#5383](https://github.com/LTplus-AG/ifc-lite/issues/5383)). The drawing buffer now follows the element's CSS size times `devicePixelRatio` (capped at 2, and lowered uniformly on both axes when the GPU's max texture dimension would be exceeded), so HiDPI screens get a sharp image instead of an upscaled CSS-resolution one, and the buffer's aspect matches the element's, so the view is no longer stretched sideways. Sizes authored in CSS pixels stay the same on screen at every density: point-cloud splats, symbolic text, section-cap hatching, contact shading, separation lines, eye-dome lighting, snap tolerances and the small-object cull thresholds. Picking keeps rendering at CSS resolution, so a click costs the same as before. In the viewer, wheel and pinch zoom-to-cursor and the orbit pivot pair CSS cursor coordinates with the CSS extent instead of the drawing-buffer width, and the scale bar and the adaptive fit read CSS sizes.

- [#5453](https://github.com/LTplus-AG/ifc-lite/pull/5453) [`08f3eca`](https://github.com/LTplus-AG/ifc-lite/commit/08f3eca2222a244402d07e30f7aaab8633967bb5) Thanks [@louistrue](https://github.com/louistrue)! - Make a streaming finalize rebuild only what was streamed since the last finalize ([#5358](https://github.com/LTplus-AG/ifc-lite/issues/5358)). `Scene.finalizeStreaming()` and `finalizeStreamingAsync()` used to dissolve and rebuild every bucket in the scene, so each streamed federated add re-merged and re-uploaded the whole federation (O(N²) over N models) and briefly held two GPU copies of all of it. They now re-group and rebuild only the buckets that received streamed meshes (plus any key already pending). Every other model keeps its batches, its partial-visibility caches and its residency state. The streamed meshes are still re-grouped by their current colour, so deferred style colours applied during streaming still land in the right batch. On a failed GPU upload the bucket map is restored along with the drawables.

- [#5519](https://github.com/LTplus-AG/ifc-lite/pull/5519) [`049d987`](https://github.com/LTplus-AG/ifc-lite/commit/049d9873ebb4a1f312ea0e8f8bef4c55460d3d23) Thanks [@louistrue](https://github.com/louistrue)! - Upload static geometry (batch vertex/index/LOD buffers, instanced template and instance buffers, and their device-recovery rebuilds) with `queue.writeBuffer` instead of `createBuffer({ mappedAtCreation: true })` ([#5429](https://github.com/LTplus-AG/ifc-lite/issues/5429)). On Chromium (Chrome / Edge / WebView2), a mapped-at-creation buffer keeps a shared-memory copy of its full contents for as long as it lives, so a loaded scene carried a hidden second copy of all its GPU geometry in system commit. Every site now goes through one helper, `createStaticGpuBuffer`, which pads payloads to the 4-byte multiple `writeBuffer` requires, so an odd-length upload can never raise an `OperationError` that the device-loss classifier would mistake for a lost device. The `createBuffer failed … when mappedAtCreation == true` RangeError can no longer come from these uploads.
- Updated dependencies [[`8d45322`](https://github.com/LTplus-AG/ifc-lite/commit/8d45322f544ba1c3a6352303dfb048cc5d3836a6), [`5e79d7e`](https://github.com/LTplus-AG/ifc-lite/commit/5e79d7eb6837e238060dde19fa0b4933b832c1a7), [`7e5eb9e`](https://github.com/LTplus-AG/ifc-lite/commit/7e5eb9eb9631bceeefd5f03e6c18ac4cc7e35876)]:
  - @ifc-lite/geometry@7.5.1
  - @ifc-lite/spatial@1.15.0

## 4.0.0

### Major Changes

- [#5161](https://github.com/LTplus-AG/ifc-lite/pull/5161) [`b9d0ff6`](https://github.com/LTplus-AG/ifc-lite/commit/b9d0ff6eab8dca015497c6e8e0598b81ee81a43d) Thanks [@louistrue](https://github.com/louistrue)! - Add explicit bounded federation ID reservations and source-ordered publication for progressive model ingestion.

- [#5084](https://github.com/LTplus-AG/ifc-lite/pull/5084) [`86ffd75`](https://github.com/LTplus-AG/ifc-lite/commit/86ffd751cc783dfc4ee7a9b55508d5c75b844178) Thanks [@louistrue](https://github.com/louistrue)! - Preserve durable LandXML terrain source records alongside render meshes: stable
  surface/point/face IDs, boundary, breakline and contour overlays, explicit
  TIN/GRID/volume render states, and bounded vendor-extension metadata.
  Keep IFC export fail-closed for source-only terrain while retaining JSON mutation deltas.

### Minor Changes

- [#5172](https://github.com/LTplus-AG/ifc-lite/pull/5172) [`f2d9c78`](https://github.com/LTplus-AG/ifc-lite/commit/f2d9c78b2b72264493847adea03ee80167e42242) Thanks [@louistrue](https://github.com/louistrue)! - Expose bounded renderer-owned color-frame capture for strict GPU rendering evidence.

- [#5152](https://github.com/LTplus-AG/ifc-lite/pull/5152) [`a2d99b7`](https://github.com/LTplus-AG/ifc-lite/commit/a2d99b7ead4e07c11000ea3392e9a1f43d91ded6) Thanks [@louistrue](https://github.com/louistrue)! - Add the renderer-owned relative-to-eye precision contract used to migrate all
  GPU and CPU coordinate paths safely to large georeferenced source frames.
  Use the shared frame for CPU camera projection and perspective picking rays,
  preserve non-throwing malformed-pose behavior, and isolate matrix ownership.
  Instanced colour, picker and shadow submissions now share CPU f64
  drawable-minus-camera packing, and line overlays spatially batch compact
  segments while supporting bounded disjoint partition submissions.

- [#5124](https://github.com/LTplus-AG/ifc-lite/pull/5124) [`65d088e`](https://github.com/LTplus-AG/ifc-lite/commit/65d088e3aa7dddc4f27eacf133b4ded33c7aed5d) Thanks [@louistrue](https://github.com/louistrue)! - Expose resident point-cloud visibility control so viewer model visibility also
  excludes streamed scans from drawing, framing, and point picking.

### Patch Changes

- [#5067](https://github.com/LTplus-AG/ifc-lite/pull/5067) [`1a0971c`](https://github.com/LTplus-AG/ifc-lite/commit/1a0971c1f75ad9af1845aa67987532f85ac2dccb) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a stale point-cloud stream destroying a live asset after a device-loss recovery. Point-cloud handle ids are allocated by a per-instance counter that restarts at 1 on the replacement `PointCloudRenderer` that teardown builds, so a still-in-flight stream from before the teardown could carry a handle whose id had been reissued to a new, live asset; a late removal call from that stale stream then deleted the live one. The replacement renderer is now seeded with the outgoing instance's watermark, so an id is never reissued across a teardown and a stale handle resolves to nothing. `removePointCloudAsset` itself is unchanged, and normal removal of a live asset, including bounds recomputation, behaves exactly as before.
- Updated dependencies [[`35e54fc`](https://github.com/LTplus-AG/ifc-lite/commit/35e54fc20bc8a7632b9caec26cdb820e1ee0c0b7)]:
  - @ifc-lite/geometry@7.5.0

## 3.2.0

### Minor Changes

- [#4978](https://github.com/LTplus-AG/ifc-lite/pull/4978) [`1e2e444`](https://github.com/LTplus-AG/ifc-lite/commit/1e2e444a4991b16a448355ac6b494da42339ffd0) Thanks [@louistrue](https://github.com/louistrue)! - Every GPU upload path outside `render()`'s own device-loss containment — `Renderer.addMeshes`, `loadGeometry`, `addMesh`, `ensureMeshResources`, `createMeshFromData` — now gates on `isDeviceLost()` through one guarded helper before touching the device, and classifies a mapped-`createBuffer` `RangeError` caught mid-call as device-loss fallout (not host memory pressure) when the loss latched during that call; a synchronous Safari-style `DOMException` caught this way now also latches `isDeviceLost()` itself, the same as a throw inside `render()` already does. **Minor, not patch**: `addMeshes`, `loadGeometry`, `addMesh`, `ensureMeshResources` and `createMeshFromData` now return the newly-exported `GpuUploadOutcome<void>` instead of `void` — source-compatible for every caller that ignored the return value, but a real return-type change for any caller that typed against `void`. The viewer's `setSpaceOverlayMeshes` (Space Sketch draft ghosts) is now routed through the same containment the streaming path already had, and a `createBuffer failed` load error gets its own `gpu_alloc_failed` bucket (tagged `device_lost_at_time` when known) instead of being folded into `out_of_memory` ([#4885](https://github.com/LTplus-AG/ifc-lite/issues/4885)).

- [#4998](https://github.com/LTplus-AG/ifc-lite/pull/4998) [`bcff7f6`](https://github.com/LTplus-AG/ifc-lite/commit/bcff7f669b26dfb5b89865e8c6e3db83cc01aa74) Thanks [@louistrue](https://github.com/louistrue)! - Add `Renderer.recoverDevice()` and typed `DeviceRecoveryResult` APIs to rebuild a lost WebGPU device and reconstruct the CPU-backed scene in place. Flat and instanced IFC geometry, textures, model placement, selection, visibility, colour overrides, camera state, and quantized-pipeline preference survive recovery; unsupported GPU-only scenes fail explicitly, while point clouds, reference images, and transient overlays are returned as omissions for the host to reload ([#4885](https://github.com/LTplus-AG/ifc-lite/issues/4885)).

- [#4961](https://github.com/LTplus-AG/ifc-lite/pull/4961) [`bd1e3f1`](https://github.com/LTplus-AG/ifc-lite/commit/bd1e3f109c403e0a072f8c5cb561f8bab54cb1d7) Thanks [@louistrue](https://github.com/louistrue)! - Add `Renderer.setModelRotation(modelIndex, angle, pivot)` / `Scene.setModelRotation`, the GPU-instanced counterpart to `setModelTranslation`: it turns a model's instanced occurrences about a render-frame pivot on the vertical (+Y) axis, from a pristine per-instance baseline, so a whole-model rotation can reach instanced geometry ([#4890](https://github.com/LTplus-AG/ifc-lite/issues/4890)). Flat/authored/batched geometry is unaffected — that half is rotated by the caller's own bake. Part of [#4890](https://github.com/LTplus-AG/ifc-lite/issues/4890); the viewer wiring that calls this from the reposition panel ships separately.

### Patch Changes

- [#5031](https://github.com/LTplus-AG/ifc-lite/pull/5031) [`e9c6eb9`](https://github.com/LTplus-AG/ifc-lite/commit/e9c6eb9a8385629a05219e682650a4289b7be0fa) Thanks [@louistrue](https://github.com/louistrue)! - Device-loss recovery follow-ups ([#4885](https://github.com/LTplus-AG/ifc-lite/issues/4885) review): `removePointCloudAsset` keys its stream-epoch guard by handle id, so a caller that rebuilds `{ id }` for cleanup (the viewer's point-cloud lifecycle) actually frees the GPU asset again; and only the current device's `device.lost` signal advances the loss sequence while a loss is latched, so a late upload rejection from the dead device no longer aborts an in-flight recovery as a replacement loss.

- [#5011](https://github.com/LTplus-AG/ifc-lite/pull/5011) [`c230e9a`](https://github.com/LTplus-AG/ifc-lite/commit/c230e9a40b5d56a4e1149f3c7f14bac71cd19de7) Thanks [@louistrue](https://github.com/louistrue)! - Apply zero-duration camera framing synchronously so capture workflows cannot inherit a superseding navigation tween.

- [#5010](https://github.com/LTplus-AG/ifc-lite/pull/5010) [`47f39b8`](https://github.com/LTplus-AG/ifc-lite/commit/47f39b850e2a1d0ebb2fd8654839f917620f3542) Thanks [@louistrue](https://github.com/louistrue)! - Preserve triangle topology for widely separated survey components by validating inherited and automatic f32 frames and precision-partitioning unsafe same-colour batches even when spatial chunking is disabled.

- [#4969](https://github.com/LTplus-AG/ifc-lite/pull/4969) [`6e28171`](https://github.com/LTplus-AG/ifc-lite/commit/6e28171ea15c1b9863e617b729921a38ac6c55d9) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.setModelRotation` now returns a `boolean` (`Scene.setModelRotation`'s own "did anything change" result) and skips its cache clear / placement-bounds refresh when the call was a no-op — an unchanged angle/pivot, or a translation-only viewer update that pushes every model's UNCHANGED heading on every placement edit ([#4890](https://github.com/LTplus-AG/ifc-lite/issues/4890) review). No caller had to change: the return value is additive.
- Updated dependencies [[`e2ca87d`](https://github.com/LTplus-AG/ifc-lite/commit/e2ca87d9b8f25be2ffeabd5843cbadc4154471c0)]:
  - @ifc-lite/geometry@7.4.0

## 3.1.0

### Minor Changes

- [#4894](https://github.com/LTplus-AG/ifc-lite/pull/4894) [`076428b`](https://github.com/LTplus-AG/ifc-lite/commit/076428b45a71292f226462577753085f7d23ba64) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Splitting a wall now removes the source wall's mesh from the store and the scene. Walls and other elements added in the viewer carry per-vertex entity ids that name only themselves, and removal used to treat them as colour-merged meshes and keep them, so the triangle count still drifted and the source reappeared on the next scene rebuild. Removal now keeps only meshes that host other entities (`hostsOtherEntities`).
  
  Pruning also keeps a federated model's pre-alignment snapshot in step with its meshes, so switching the alignment anchor afterwards restores each mesh from its own snapshot, and a mesh recoloured after a bounded-mode release still subtracts its retained counts when removed.

### Patch Changes

- [#4887](https://github.com/LTplus-AG/ifc-lite/pull/4887) [`1606952`](https://github.com/LTplus-AG/ifc-lite/commit/16069523591defe5650b794acebf66e373f4cdb2) Thanks [@louistrue](https://github.com/louistrue)! - Colour overlays (chart buckets, lens colours, IDS pass/fail, compare, 4D)
  now paint on every surface of large models. Overlay batches are grouped by
  their source bucket and inherit that batch's f32/quantized vertex decision
  instead of re-deciding from their own (much wider) extent, so the
  `depthCompare: 'equal'` overlay pass finds bit-identical depth. Previously an
  overlay spanning more than ~64 m fell back to f32 while its base stayed
  lattice-quantized and the colour was silently discarded ([#4832](https://github.com/LTplus-AG/ifc-lite/issues/4832)). Partial
  (visibility) sub-batches inherit the same way, and a derived batch that
  cannot honour an inherited quantization now warns instead of failing
  silently.
- Updated dependencies [[`8ccfa05`](https://github.com/LTplus-AG/ifc-lite/commit/8ccfa0573331dc2ecc602b74945f8cc54229829b), [`603d987`](https://github.com/LTplus-AG/ifc-lite/commit/603d9872bef5d340cccfc76fe0708f2feaafad49), [`6a9fc13`](https://github.com/LTplus-AG/ifc-lite/commit/6a9fc132731132bbbec2d9241242ae99e063a27e)]:
  - @ifc-lite/geometry@7.3.0

## 3.0.1

### Patch Changes

- Updated dependencies [[`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/geometry@7.0.0
  - @ifc-lite/spatial@1.14.19

## 3.0.0

### Major Changes

- [#4566](https://github.com/LTplus-AG/ifc-lite/pull/4566) [`ad8fde2`](https://github.com/LTplus-AG/ifc-lite/commit/ad8fde2c9cd1bdf4c6a6b097e745e84306951e1b) Thanks [@louistrue](https://github.com/louistrue)! - Preview face masks across every resident streaming fragment of one canonical evaluated surface ([#4556](https://github.com/LTplus-AG/ifc-lite/issues/4556)).
  
  - `@ifc-lite/renderer`: `AppearancePartition` now identifies its canonical source item and full triangle count, and every `AppearancePartitionPart` has a side-local `partId`. Repeated IFC geometry item ids are valid across fragments; validation requires canonical coverage to be bounded, disjoint, and complete, plus exact full-surface provenance before install or history replay. `validateAppearancePartition` is exported for hosts that construct history transitions.
  - Viewer: masked previews split selected and retained faces independently in each streaming fragment, preserve full-surface corner ordinals and retained UV/texture/style references, and join/split all fragments through Compare, Discard, Apply, Undo and Redo. Malformed, overlapping, incomplete, reordered and stale fragment provenance is refused.

### Minor Changes

- [#4564](https://github.com/LTplus-AG/ifc-lite/pull/4564) [`3b7d860`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d8609267a25261a55623886fd0a0233c1d24e) Thanks [@louistrue](https://github.com/louistrue)! - Add canonical evaluated-surface identity to exact raycast intersections. `Intersection` now reports the federation `modelIndex`, unambiguous `geometryItemId`, and `sourceTriangleIndex` when the rendered triangle carries valid appearance provenance; `appearanceSourceTriangle()` exposes the same strict mapping for renderer consumers. Exact scene raycasts also honor the renderer's active section plane and crop box.

- [#4552](https://github.com/LTplus-AG/ifc-lite/pull/4552) [`1996e92`](https://github.com/LTplus-AG/ifc-lite/commit/1996e9281b8d36585c3faba940a0f56be4ef706b) Thanks [@louistrue](https://github.com/louistrue)! - Face selection for evaluated occurrence appearance ([#4404](https://github.com/LTplus-AG/ifc-lite/issues/4404), closes the F6 slice).
  
  - `@ifc-lite/renderer`: an appearance preview owner can declare an `AppearancePartition` (`AppearancePreviewOptions.partition`, recorded on `AppearanceChange.partition`, inverted for history with `invertAppearancePartition`). The controller then accepts a replacement that repartitions the owner's items — one evaluated surface into a textured and a retained face set, or the join back — after proving corner-for-corner position equality, identical placement frame and ownership, and that both sides name every triangle of the shared reference surface exactly once. Everything else about the one-to-one contract is unchanged.
  - Viewer: the appearance workspace previews a face-masked plan as two parts of the same product instead of refusing it — the selected faces textured, the rest keeping the source style — and Compare, Discard, Apply, Undo and Redo work on the split. Converted objects gain a **Select faces** editor on their evaluated surface (click toggles a face, a marquee adds faces, Alt removes, "All faces" clears); the selection is session state bound to the planner's `surfaceFingerprint`, is dropped with a visible diagnostic when the planner reports the surface stale or the object already carries a direct tessellated Body (after Apply), never persists to IFC, and clears on model change or reload. Portable IFCZIP export and reopening a face-masked export tessellate the product into its two face sets under one selectable product.

### Patch Changes

- Updated dependencies [[`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798)]:
  - @ifc-lite/geometry@6.0.0
  - @ifc-lite/spatial@1.14.18

## 2.2.0

### Minor Changes

- [#4473](https://github.com/LTplus-AG/ifc-lite/pull/4473) [`bbec5c1`](https://github.com/LTplus-AG/ifc-lite/commit/bbec5c1a3d5c581c157f27946bf4b416470818de) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `RenderOptions.selectedItemId` ([#4382](https://github.com/LTplus-AG/ifc-lite/issues/4382), a follow-up to [#2985](https://github.com/LTplus-AG/ifc-lite/issues/2985)/[#3526](https://github.com/LTplus-AG/ifc-lite/issues/3526)/[#3528](https://github.com/LTplus-AG/ifc-lite/issues/3528)): narrows `selectedId`'s highlight to a single representation item within the product, instead of the whole product.
  
  The renderer hydrates and highlights only the flat or GPU-instanced mesh pieces whose `geometryItemId` matches — the same id a pick already reports via `PickResult.geometryItemId`. Switching `selectedItemId` while `selectedId` stays the same (choosing another item within one still-selected product) disposes the stale item's hydrated piece and instanced selected flag before applying the new one, so the highlight replaces cleanly instead of accumulating. `selectedItemId` has no effect without `selectedId`, and only ever narrows `selectedId`'s own product: every OTHER product in `selectedIds` stays whole-product, matching rect/marquee select. If `selectedId`'s product also happens to be a member of `selectedIds` (e.g. it is the anchor of an extended multi-select), that one product is narrowed too — the filter tracks `selectedId`, not membership in `selectedIds`.

- [#4472](https://github.com/LTplus-AG/ifc-lite/pull/4472) [`bb1c705`](https://github.com/LTplus-AG/ifc-lite/commit/bb1c705c56754e13b197c266e44f6ed715737432) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `SceneContents` (the scene surface `Renderer.getScene()` publishes) now exposes four `Scene` members an external consumer reported reaching for: `getMeshData`, `forEachMeshData`, `getEntityTransform`, `getEntityLocalBounds` ([#4357](https://github.com/LTplus-AG/ifc-lite/issues/4357)).
  
  All four were already public on the `Scene` class and reachable at runtime through the narrowed `getScene()` return type only by a cast; this is a type-only widening, and `SceneContents` still declares nothing `Scene` does not itself implement, so nothing about the existing published members changes.
  
  `getMeshData` is the single-mesh accessor `getMeshDataPieces` does not directly give (the first mesh piece carrying an entity's placement). `forEachMeshData` visits every flat mesh piece, for a consumer that needs the mesh data itself rather than only the id set `getAllMeshDataExpressIds` returns. `getEntityTransform` is the resolved local-to-world placement (row-major 4x4, `Float64Array`) for one entity. `getEntityLocalBounds` is an entity's bounds in its own pre-transform frame, unioned across occurrences — unlike `getEntityBoundingBox`, which is post-transform and world-axis-aligned and cannot be unioned meaningfully across differently-placed occurrences of the same entity.

### Patch Changes

- [#4391](https://github.com/LTplus-AG/ifc-lite/pull/4391) [`473ad56`](https://github.com/LTplus-AG/ifc-lite/commit/473ad56dbe17e958cf31cd9d6cb9bf6c08875649) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix sun shadow occluder collection treating an active-but-empty isolation set the same as no isolation, which let a fully isolated-out textured mesh or standalone mesh keep casting a phantom shadow instead of casting nothing.
- Updated dependencies [[`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b)]:
  - @ifc-lite/geometry@5.0.0
  - @ifc-lite/spatial@1.14.17

## 2.1.0

### Minor Changes

- [#4450](https://github.com/LTplus-AG/ifc-lite/pull/4450) [`5580d5a`](https://github.com/LTplus-AG/ifc-lite/commit/5580d5a6fda38b88af3fe64bda19f9b6c995749e) Thanks [@louistrue](https://github.com/louistrue)! - Add detached multi-part authored-owner staging for native IFC geometry, preserving separate colours and optional textures in one scene publication. Reuse appearance GPU resource allocation and reject stale scene/placement publication.

- [#4408](https://github.com/LTplus-AG/ifc-lite/pull/4408) [`dd91eb1`](https://github.com/LTplus-AG/ifc-lite/commit/dd91eb1580c117f15bc019275a669437c401ae15) Thanks [@louistrue](https://github.com/louistrue)! - Include textured surfaces in scene raycasts and magnetic snapping, preserving nearest-hit occlusion, model scoping, visibility and local origins. RaycastEngine accepts an optional textured-owner enumeration on custom scene adapters; existing SceneContents-only adapters remain compatible.

- [#4283](https://github.com/LTplus-AG/ifc-lite/pull/4283) [`c4b7bc2`](https://github.com/LTplus-AG/ifc-lite/commit/c4b7bc2d9e1ecd84efaa02eafff705a46a2f4323) Thanks [@louistrue](https://github.com/louistrue)! - Add owned reversible appearance previews for finalized textured and untextured geometry, including shared batches. Preserve originals for cancellation, validate grouped commits before consumption, and return CPU-only before/after snapshots for application history.

- [#4415](https://github.com/LTplus-AG/ifc-lite/pull/4415) [`e695110`](https://github.com/LTplus-AG/ifc-lite/commit/e695110acf4bb3e0b3a00324d0c819ccf8886097) Thanks [@louistrue](https://github.com/louistrue)! - Expose whether the last rendered frame applied section, terrain or box clipping so exact correspondence tools can refuse unsupported clipped raycasts.

- [#4255](https://github.com/LTplus-AG/ifc-lite/pull/4255) [`bc26223`](https://github.com/LTplus-AG/ifc-lite/commit/bc26223b5b7e09c8bafcdf7f95afafe033622867) Thanks [@louistrue](https://github.com/louistrue)! - Support absolute model and pointcloud translations without rewriting mesh or scan vertices. Keep model draw origins independent, compose scan alignment and manual offsets in double precision, and retain placement bounds after CPU geometry release. Streaming pointcloud callers can choose a nearby decode origin before narrowing coordinates to float32.

- [#4431](https://github.com/LTplus-AG/ifc-lite/pull/4431) [`b6d65a9`](https://github.com/LTplus-AG/ifc-lite/commit/b6d65a9885b2f8e7a4b5d8c6cd2c572a405dda58) Thanks [@louistrue](https://github.com/louistrue)! - Allow explicitly declared geometry-item remaps in appearance previews while preserving exact geometry and ownership checks. Integrate opt-in mapped-occurrence conversion into image/PDF appearance with conversion disclosure, portable textures and one reversible Apply transaction.

- [#4456](https://github.com/LTplus-AG/ifc-lite/pull/4456) [`d4648ad`](https://github.com/LTplus-AG/ifc-lite/commit/d4648adb76466633733236087e527ff3e3780d81) Thanks [@louistrue](https://github.com/louistrue)! - Allow explicitly opted-in occurrence appearance conversion to preserve evaluated opening cuts, with bounded original opening geometry in the native plan. Add reversible companion presence transitions to renderer appearance transactions so preview, cancellation and history restore exact original geometry.

- [#4281](https://github.com/LTplus-AG/ifc-lite/pull/4281) [`e9f7ee8`](https://github.com/LTplus-AG/ifc-lite/commit/e9f7ee83bd2e537a8ece4e80c4440a3c615d4359) Thanks [@louistrue](https://github.com/louistrue)! - Map authored UVs to canonical triangle corners while preserving streaming provenance and welded-vertex seams. Stage batch GPU allocations with complete cleanup before publishing a replacement.

- [#4376](https://github.com/LTplus-AG/ifc-lite/pull/4376) [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb) Thanks [@louistrue](https://github.com/louistrue)! - Add prepared textured-owner insertion so native annotation creation can upload GPU resources before publishing IFC and history, with deterministic cancellation cleanup.

- [#4418](https://github.com/LTplus-AG/ifc-lite/pull/4418) [`22f3f0d`](https://github.com/LTplus-AG/ifc-lite/commit/22f3f0d0d6e5088908107a183a883b87c35c4ddf) Thanks [@louistrue](https://github.com/louistrue)! - Add reversible, model-owned instance retention for occurrence appearance replacement. Suppressed originals retain their shared geometry and selection state while CPU geometry enumeration and picking exclude them; releasing the lease restores ordinary visibility.

- [#4375](https://github.com/LTplus-AG/ifc-lite/pull/4375) [`fedb41a`](https://github.com/LTplus-AG/ifc-lite/commit/fedb41aeec7d84ab54bb39625c4056ff95264269) Thanks [@louistrue](https://github.com/louistrue)! - Add registered raster references with separate string identity, scene-depth rendering, cancellable GPU uploads and independent picking.

- [#4175](https://github.com/LTplus-AG/ifc-lite/pull/4175) [`ef70500`](https://github.com/LTplus-AG/ifc-lite/commit/ef70500d316a454b3e668d943ae95430c2cfe53c) Thanks [@Blogbotana](https://github.com/Blogbotana)! - X-Ray now fades the entities named in `RenderOptions.transparencyOverrides` / `ghostExceptIds`, not their whole colour batch ([#4129](https://github.com/LTplus-AG/ifc-lite/issues/4129)).
  
  Flat geometry is drawn as merged colour batches with one uniform alpha per draw, so an override on a single entity used to fade every batchmate that happened to share its colour — a consumer asking to X-Ray one roof slab got the whole roof, and anything keyed on its own X-Ray set (picking, counts, exports) then disagreed with what was on screen. That was the documented contract; this changes it.
  
  A batch whose entities no longer resolve to one alpha is now partitioned into one cached sub-batch per distinct alpha, reusing the same partial sub-batch machinery that already draws a subset of a batch under hide/isolate and colour-override promotion. No vertex format, shader, or pipeline change, and a batch that needs no split still draws exactly as before.
  
  Where a batch cannot be partitioned — its CPU geometry was released or evicted, it is colour-merged (many entities per `MeshData`, tagged per vertex), or it carries more than 8 distinct alphas — the renderer falls back to the previous whole-batch minimum alpha, so degrading fades too widely, never drops geometry. `ghostExceptIds` gains the same granularity: an excepted entity sharing a batch with ghosted ones now stays solid on its own, without having to be co-selected.
  
  Two ordering fixes come with it, both reachable before this change: partial sub-batches are cached per requesting slot rather than per colour, so two slots trading id sets between frames can no longer destroy a clone the other is drawing from; and transparent sub-batches are drawn after every opaque one in that pass, since a ghost writes no depth and an opaque draw landing after it painted straight over it.
  
  The sub-batch cache epoch now also carries the SELECTION set, because selection exempts an entity from fading and therefore decides which subset it lands in. The cache's fast path returns a cached clone without re-reading the id set it was handed, so an input missing from the epoch surfaced as a stale subset on screen rather than an extra rebuild. Selection only counts while X-Ray is active, so ordinary clicks still cost nothing.
  
  Alpha-split slots orphaned by an X-Ray edit — a batch that stops needing a split, or a group count that shrinks — are now retired on the frame the state changes, instead of being pinned until hide/isolate and X-Ray are all switched off. These clones sit outside the GPU residency budget, so nothing else would have reclaimed them during a long X-Ray session.
  
  Rebuilding a colour batch now releases its cached sub-batches too. A slot key embeds the batch id and the replacement gets a fresh one, so the old clones were stranded with live GPU buffers — reachable whenever more geometry landed in a bucket while hide/isolate was on, such as a federated model add. Every other batch-destroying path already cleared the cache; this one did not.

### Patch Changes

- [#4230](https://github.com/LTplus-AG/ifc-lite/pull/4230) [`5e66c93`](https://github.com/LTplus-AG/ifc-lite/commit/5e66c93d98ddb3ec75ebe7e819d6ea15aa2b03c1) Thanks [@louistrue](https://github.com/louistrue)! - Preserve UVs and shared texture resources when large meshes are split for streaming, fixing white rendering of textured captured objects above the fragment limit.
  
  Hydrate picking geometry for models containing only textured meshes, making captured objects selectable by click and rectangle selection.
  
  Share decoded RGBA textures across surfaces and streaming fragments with reference-counted GPU ownership.

- [#4217](https://github.com/LTplus-AG/ifc-lite/pull/4217) [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65) Thanks [@louistrue](https://github.com/louistrue)! - Add the missing MPL-2.0 file headers these packages ship without ([#4087](https://github.com/LTplus-AG/ifc-lite/issues/4087)).
  
  `packages/renderer/src/{bvh,raycaster,snap-detector}.ts`, `packages/geometry/src/huge-file-error.ts` and three test files carried no license notice at all. `scripts/add-license-headers.mjs --check` now runs in CI, so the omission cannot recur. No behaviour, API surface or output changes: every edit is a four-line comment at the top of a file.

- [#4340](https://github.com/LTplus-AG/ifc-lite/pull/4340) [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3) Thanks [@louistrue](https://github.com/louistrue)! - Keep construction projection scoped to the same floor after repositioning a model. Remove unused declarations left after the atomic-overlay and batch-upload refactors, and clarify the renderer contract for rebuilding surviving instance bounds during a flat-geometry reset.
- Updated dependencies [[`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`7427343`](https://github.com/LTplus-AG/ifc-lite/commit/742734300487f78df8192dc6fd4126615b63b966), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f)]:
  - @ifc-lite/geometry@4.4.0

## 2.0.1

### Patch Changes

- [#4007](https://github.com/LTplus-AG/ifc-lite/pull/4007) [`dfc543b`](https://github.com/LTplus-AG/ifc-lite/commit/dfc543b58306b7e457628365e75afb18e1fcfde4) Thanks [@louistrue](https://github.com/louistrue)! - Avoid allocating string cell keys for bounded LOD neighborhoods while preserving full entity IDs, representative selection and triangle order.
- Updated dependencies [[`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10)]:
  - @ifc-lite/geometry@4.3.0

## 2.0.0

### Major Changes

- [#3360](https://github.com/LTplus-AG/ifc-lite/pull/3360) [`bcd716a`](https://github.com/LTplus-AG/ifc-lite/commit/bcd716a0bd5291b431b5d52c0910be47685224d6) Thanks [@louistrue](https://github.com/louistrue)! - **BREAKING.** Five changes to what `@ifc-lite/renderer` publishes. `Renderer.getScene()` now returns a measured interface instead of the `Scene` class, and `Scene` itself is no longer exported. The four 3D line-overlay channels collapse from 24 per-channel methods into one `setLineOverlay(channel, vertices)`, and `Section2DOverlayRenderer` is no longer exported either. `PickingManager` is unexported as well, for the reason below.
  
  ## `getScene()` returns `SceneContents`
  
  `Renderer` published 70 methods, and several handed the implementation straight across the package boundary. `getScene()` returned `Scene` (4,429 lines, 86 public methods), so the interface a consumer had to learn was `Renderer` plus the whole of that class, and every method added to `Scene` silently became published API. That is the definition of a shallow module: an interface about as complex as the implementation behind it.
  
  `getScene()` now returns `SceneContents`, an interface naming the 46 members actually reached from outside the package. It is exported from the package root, so a consumer can name the type it is holding. The other 40 stay behind the seam.
  
  The member list is a measurement, not a design sketch. Every `renderer.getScene()` call site in `apps/viewer` and `apps/viewer-embed` was resolved with the TypeScript checker and the returned value followed through locals, class fields, object-literal properties, parameters and named-function returns until it was dereferenced, with no unfollowable escapes. A second, independent type-directed sweep over every property access whose object type resolves to `Scene` agreed, and found one extra member the flow scan structurally cannot see (a scene passed to a parameter typed as a caller-side structural interface), which is included. `Scene` did NOT gain an `implements` clause: that would let the class's surface drift wider again without the interface noticing, so the check that `Scene` still satisfies the shape is the `return` inside the accessor, which stops compiling the moment a signature diverges.
  
  `getCamera()` is deliberately unchanged and still returns `Camera`. The same measurement found callers using 39 of `Camera`'s 44 public methods, so an interface there would have frozen five members and named itself a narrowing it had not performed.
  
  `getPipeline()` and `getGPUDevice()` are likewise not narrowed. The scan found zero `RenderPipeline` members and exactly one `GPUDevice` member (`queue`, for `queue.onSubmittedWorkDone()`) reached from outside the package: every other call site takes the handle, null-checks it, and passes it straight back into a `SceneContents` upload method typed for the real `GPUDevice` and `RenderPipeline`. A narrower return type there would break those call sites and buy nothing.
  
  `Renderer.getRaycaster()` and `Renderer.getSnapDetector()` are removed. Both were dead: a repo-wide search, including the aliasing forms a plain identifier search misses (`renderer['getRaycaster']`, `.bind`, destructuring off a `Renderer`), found no caller anywhere. `Raycaster` and `SnapDetector` are both exported from the package root and neither takes constructor arguments, so a consumer that wants either can construct it directly. Reaching the `Renderer`'s own instances is no longer possible: `raycastEngine` is private with no accessor. Building your own `RaycastEngine` is possible and needs nothing unpublished. Its constructor took the concrete `Scene`; it takes `SceneContents` now, because the six scene members it reaches (`getMeshes`, `getBatchedMeshes`, `getMeshDataPieces`, `getInstancedEntityIds`, `getInstancedEntityBounds`, `getInstancedMeshDataPieces`) are all already in `SceneContents`. `new RaycastEngine(renderer.getCamera(), renderer.getScene(), canvas)` type-checks against the built declarations. It is a fresh engine and not the `Renderer`'s: it has its own BVH cache, and no point-cloud snap provider until you call `setPointCloudProvider`. Nothing in this repository did any of that, and if you were, say so in an issue and the accessor comes back with a stated contract rather than by accident.
  
  ## `Scene` is no longer exported
  
  Narrowing `getScene()` closed the accessor path and left the export path open. `export { Scene }` still stood in the package barrel, so the sentence `SceneContents` exists to falsify, "every method added to `Scene` silently became published API", stayed literally true: `scripts/api-surface.json` still recorded `Scene: class`, and `import { Scene } from '@ifc-lite/renderer'` still handed a consumer the whole 4,429-line class. It is removed, so `SceneContents` is now the only way across the boundary. Nothing outside `packages/renderer/src` imported `Scene` by name: `useGeometryStreaming.ts` was the last one and it moved to `SceneContents` earlier in this same major.
  
  `PickingManager` goes with it, and the reasoning is worth stating because it was the one thing unexporting `Scene` forced. Its constructor takes the concrete `Scene`, so once `Scene` is internal a consumer could hold the class and never build one. It could not be narrowed the way `RaycastEngine` was: it also reaches `raycast`, `selectRect`, `getInstancedTemplates` and `isGeometryDataReleased`, and the `SceneContents` measurement found none of those four reached from outside the package. Publishing them would have widened a measured interface into a brand, purely to keep an unused export constructible. So it is unexported instead. Nothing outside `packages/renderer/src` constructs one; picking goes through `Renderer.pick` and `Renderer.pickRect`. If you were constructing one directly, open an issue and it gets a stated constructor contract rather than an accidental one.
  
  ## One `setLineOverlay` for the four line-overlay channels
  
  `Renderer` published `uploadAnnotationLines3D`/`clearAnnotationLines3D`, `uploadAlignmentLines3D`/`clearAlignmentLines3D`, `uploadGridLines3D`/`clearGridLines3D` and `uploadDxfLines3D`/`clearDxfLines3D` — eight methods, each a one-line forward to `RendererOverlays`, which forwarded again to `Section2DOverlayRenderer`, which held four upload/clear/has/draw quartets over four `WorldLineBuffer` fields. A fifth channel cost four new methods on `Section2DOverlayRenderer`, two on `RendererOverlays` and two more on the published `Renderer`. It now costs five table rows and no new methods: `LINE_OVERLAY_CHANNELS`, `SECTION_2D_UNIFORM_SLOT_INDEX`, `SECTION_2D_UNIFORM_SLOT_COUNT`, the `lineOverlays` record and `CHANNEL_EXPANDS_MODEL_BOUNDS`. Four of those five refuse to compile if you skip them; `SECTION_2D_UNIFORM_SLOT_COUNT` is a hand-written literal that does not, and deriving it from the slot index is a follow-up.
  
  Removed:
  
  - `Renderer.upload*Lines3D` / `Renderer.clear*Lines3D` for all four families
  - `Section2DOverlayRenderer` itself, which is no longer exported: `import { Section2DOverlayRenderer } from '@ifc-lite/renderer'` stops resolving, and that class export is the break. Its 16 `upload*/clear*/has*/draw*Lines3D` methods for the same four families go with it, but as an internal refactor rather than a published method removal, because the class carrying them is internal now. Of the 24 methods this section collapses, only the eight on `Renderer` are a break a consumer can call today.
  
  Added: `setLineOverlay(channel, vertices)` on `Renderer`, and on the now-internal `Section2DOverlayRenderer` behind it, plus the `LineOverlayChannel` type and the `LINE_OVERLAY_CHANNELS` array so callers can name a channel. `null` clears; an array too short for a whole segment clears too, exactly as an empty array did before.
  
  The channels stay independent where independence is real. Each still owns its own vertex buffer and its own uniform slot: the four draws are encoded into one render pass and `queue.writeBuffer` lands before the pass runs, so a shared buffer or a shared slot would give all four whatever the last write said ([#1277](https://github.com/LTplus-AG/ifc-lite/issues/1277)). What collapsed is the lookup, which is the only thing that was ever duplicated.
  
  Behaviour is unchanged, including the one way the four channels differ: annotation and alignment uploads still grow the scene AABB and re-fit the camera, so an annotation-only or alignment-only file with no `IfcProduct` meshes is still framed by Home / fit-to-view instead of being clipped by the near/far range; grid axes ([#967](https://github.com/LTplus-AG/ifc-lite/issues/967)) and the DXF reference layer ([#2043](https://github.com/LTplus-AG/ifc-lite/issues/2043)) still do not, so ticking either visibility toggle still does not reframe the camera. That split now lives in one `CHANNEL_EXPANDS_MODEL_BOUNDS` table rather than in which of four methods a caller happened to pick.
  
  The clash-overlap box is deliberately not a channel. It draws in its own colour rather than the shared overlay colour, and callers reach it through `setClashOverlapBox` / `setClashContactLines`, which carry that colour. `setClashBoxLineColor`, `uploadClashBoxLines3D` and friends are unchanged.
  
  ## Migrating
  
  ```ts
  renderer.uploadGridLines3D(v);  // → renderer.setLineOverlay('grid', v);
  renderer.clearGridLines3D();    // → renderer.setLineOverlay('grid', null);
  ```
  
  `import { Scene }` and `import { Section2DOverlayRenderer }` no longer resolve. Annotate the scene with `SceneContents`, and drive the line overlays through `Renderer.setLineOverlay`.
  
  Code that only calls methods on the value `getScene()` returns needs no change. Code that annotates it as `Scene` should annotate it as `SceneContents`; that was the single break inside this repository. Code that needs a `Scene` member absent from `SceneContents` has found a gap in the measurement, so please open an issue naming the member: adding one is a published-API decision rather than a detail, and the interface's module doc says so at the top.

### Minor Changes

- [#3856](https://github.com/LTplus-AG/ifc-lite/pull/3856) [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb) Thanks [@louistrue](https://github.com/louistrue)! - Let a caller supply the viewport aspect ratio a BCF 3.0 camera requires.
  
  `v3_0/visinfo.xsd` makes `<AspectRatio>` a required child of both camera types
  and the writer refuses to invent one, but `ViewerCameraState` had no field for
  it. Every viewpoint `createViewpoint` produced was therefore unwritable as BCF
  3.0, and `writeBCF` throws for the whole archive on the first such camera, so a
  single captured viewpoint meant no export at all. `ViewerCameraState` now
  carries an optional `aspectRatio` that `cameraToPerspective`/`cameraToOrthogonal`
  pass through and `perspectiveToCamera`/`orthogonalToCamera` return. A caller
  that supplies nothing still gets no `AspectRatio`, as BCF 2.1 requires.
  
  `@ifc-lite/renderer` gains `Camera.getAspect()`, which reports the ratio the
  projection is built from. That is the drawing buffer's ratio, not the CSS box's
  (the render loop floors canvas width to a multiple of 64 for WebGPU texture row
  alignment), and it is the one BCF wants: a viewpoint's snapshot PNG comes from
  the same buffer, so the written ratio describes the image actually in the
  archive.

- [#3367](https://github.com/LTplus-AG/ifc-lite/pull/3367) [`37ce0d0`](https://github.com/LTplus-AG/ifc-lite/commit/37ce0d0ab9587b8bb1098dc05cc4e3a44c6f4741) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Implement the embed viewer's `?controls=` param / `EmbedOptions.controls` ([#2934](https://github.com/LTplus-AG/ifc-lite/issues/2934)). It was parsed since the embed shipped and never applied — there was no gate anywhere in the camera controller to restrict orbit, pan, or zoom against.
  
  `@ifc-lite/renderer`'s `Camera` gains `setInteractionMode('orbit' | 'pan' | 'all' | 'none')`, implemented at the single choke point every gesture already shares (`CameraControls.orbit`/`.pan`/`.zoom`), so mouse, touch, keyboard, and spacemouse input are all restricted together: `'orbit'` allows only orbit, `'pan'` only pan, `'none'` freezes the view (orbit, pan and zoom), `'all'` is unrestricted (the default, unchanged for every existing consumer). Programmatic moves — `setCameraRotation`, `setPresetView`, `zoomExtent`, `frameBounds`, and therefore the embed's `SET_CAMERA` command and `?camera=`/`?view=` params — are untouched by any mode. That includes the SpaceMouse fit buttons, which call `frameBounds`/`zoomExtent` directly and so still reframe the view under `controls=none`.
  
  `@ifc-lite/embed-protocol` and `@ifc-lite/embed-sdk` had their `controls` (and, leftover from the earlier [#2934](https://github.com/LTplus-AG/ifc-lite/issues/2934) fixes, `hideAxis`/`hideScale`) doc comments corrected from "NOT YET IMPLEMENTED" to describe the real behaviour — no type changes.

- [#3899](https://github.com/LTplus-AG/ifc-lite/pull/3899) [`c3f0da3`](https://github.com/LTplus-AG/ifc-lite/commit/c3f0da3ccaf6bc98c02ae254c37eeef01c308ba1) Thanks [@louistrue](https://github.com/louistrue)! - fix(viewer): colouring an assembly now reaches parts whose meshes stream in later ([#3890](https://github.com/LTplus-AG/ifc-lite/issues/3890))
  
  Hide and isolate are whitelists the renderer re-matches mesh ids against, so a part that streams in after the action is caught the moment its mesh lands. Colour was not: `pendingColorUpdates` is a one-shot signal that is flushed and nulled, and `scene.setColorOverrides` builds overlay batches once from `meshDataMap`, so a part with no mesh at flush time was never painted at all.
  
  The colour channel now hands the scene back its own retained override map once the geometry counter settles and the mesh queue has drained, which rebuilds the overlay batches with the late meshes included. It does that only when an override id it was waiting on has actually arrived, so an active overlay does not pay a rebuild after every later streaming burst, and it costs nothing when nothing is coloured. Because the map is read from the scene at that moment rather than remembered, a targeted `resetColors` is not repainted and a correction made in the meantime is the colour that lands.
  
  GPU-instanced occurrences need their own half of this and cannot use the counter: a streaming event carrying only instanced shards appends through `appendInstancedShards`, which never changes `geometryResult`, so the counter does not move. `Scene.addInstancedShard` now applies a recorded colour override to occurrences arriving in the shard, mirroring the late-selection seeding that already sat beside it.
  
  `SceneContents` gains `getColorOverrides`, `hasMeshData` and `isInstancedEntity`. The first exposes the retained map the catch-up re-applies; the other two are the O(1) presence probes it needs, since `getMeshDataPieces` and `getInstancedMeshDataPieces` answer the same question but materialize geometry to do it.

- [#3399](https://github.com/LTplus-AG/ifc-lite/pull/3399) [`c230fba`](https://github.com/LTplus-AG/ifc-lite/commit/c230fba047d44f79ae36d271446700ad22c62bb3) Thanks [@louistrue](https://github.com/louistrue)! - Stop grid BUBBLES from framing the camera.
  
  **The second half of [#3359](https://github.com/LTplus-AG/ifc-lite/issues/3359).** Routing grid lines to their own `grid` channel ([#3381](https://github.com/LTplus-AG/ifc-lite/issues/3381)) fixed the line half: the renderer decides whether a 3D line overlay grows the scene AABB per CHANNEL, and `grid` deliberately does not, because a grid reaches past the model envelope and framing on it throws the model off screen ([#967](https://github.com/LTplus-AG/ifc-lite/issues/967)).
  
  Bubbles never travelled that route. A grid bubble is a text plus a fill, and both reach the renderer through `uploadAnnotationTexts3D` / `uploadAnnotationFills3D`, which have no channel to key a policy on and grew the bounds unconditionally. They are also the outermost grid content there is, sitting `BUBBLE_OFFSET_M` beyond each axis endpoint, so with the lines correctly routed an annotations-off / grid-on session still reframed the camera on grid extent.
  
  **Added:** an optional `definesExtent?: boolean` on `SymbolicTextInput` and `SymbolicFillInput`. `false` draws the item without letting the scene AABB grow to it. It defaults to `true`, so an existing caller that omits it keeps the behaviour it had — that is what makes this additive rather than breaking. (The one deliberate exception is the fill re-fit described below.) Per ITEM rather than per call because both uploads REPLACE the whole array, so a caller cannot split one annotation call and one grid call. That is a property of today's pipeline, not of the problem; a channel-keyed upload matching `setLineOverlay` would delete the flag, and it needs per-channel buffers.
  
  **One behaviour change beyond the flag:** `uploadAnnotationFills3D` used to re-fit the camera's scene bounds on every call, including a clear that changed nothing. It now re-fits only when a fill actually moved the bounds, which is how `uploadAnnotationTexts3D` and `setLineOverlay` have always behaved.
  
  **The trade-off, stated:** a model whose only content is the symbolic grid now has nothing defining an extent, so the camera keeps the placeholder AABB the geometry pipeline seeds when there are zero meshes. That is consistent with how `grid` already treated the lines, so it makes one rule out of two rather than introducing a second. Real IFCs with grids nearly always carry meshes.
  
  The viewer now passes its annotation records straight to the two uploads instead of remapping them field by field. They are structurally assignable to the renderer's input types and the renderer copies only its declared fields, so the mapping was a hand-written field list whose only real property was that `definesExtent` could be forgotten from it. `definesExtent` is required on the viewer's own record types, so an omission is now a compile error at the point the record is built.

- [#3528](https://github.com/LTplus-AG/ifc-lite/pull/3528) [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c) Thanks [@louistrue](https://github.com/louistrue)! - Carry the originating `IfcRepresentationItem` id on GPU-instanced occurrences, so a host can drill from a rendered instanced piece back to the entity in the IFC source ([#2985](https://github.com/LTplus-AG/ifc-lite/discussions/2985)).
  
  The instancing path has always been per representation item — `collect_submeshes_from_item_inner` emits one sub-mesh per item and tags it with that item's express id, which is why a two-solid `IfcRepresentationMap` instanced N times produces two templates rather than one. The id was computed at every step and then dropped: `RawInstanceOccurrence` had no field for it even though the colour lookup one line up already read `sub.geometry_id`, and the `InstanceMeshRef` the browser batch hands the encoder had none either, which lost it for the template as well as for its occurrences. A flat mesh reported `geometryItemId`; the same geometry, instanced, reported nothing — and "no item id" is indistinguishable from "this geometry has no item", so the loss was silent.
  
  The IFNS wire format goes to version 2 to carry it. Header word 7, written as a literal `0` and read by nobody in v1, becomes the instance record STRIDE IN BYTES: 88 for the base record (templateIndex, entityId, colour, transform), 92 when it also carries the trailing `itemId` u32. The stride is now DERIVED from that word in one place per language rather than repeated as a literal in four, and the encoder derives it from the DATA — a model whose producer names no representation item writes 88-byte records rather than 4 bytes of zeros per occurrence (~800 KB on a 200k-occurrence model, written, cached verbatim and re-read on every load).
  
  A stride rather than a flags word, because per-instance fields are APPEND-ONLY in a fixed canonical order and the stride is what tells a reader how many trailing fields are present. A decoder must REJECT a flag bit it does not know — an unknown bit changes the stride unknowably — so flags buy no forward compatibility over the version word they duplicate. A stride the decoder READS buys exactly that, and both suites prove it against bytes rather than prose: a synthesised version-3 shard at stride 96 (base + itemId + 4 bytes of a field that does not exist yet) decodes here with every known field intact and the unknown tail stepped over.
  
  Both decoders became PERMISSIVE on version: v1 (stride 88, no trailing fields) and any version at or above 2 whose declared stride is readable and valid. So the v1 shards already sitting in browser caches still load, reporting no item id rather than failing. The strictness moved to where it belongs — the stride: below the 88-byte base record, not a multiple of 4, or too large for the instance table it implies to fit the buffer, is refused, because a mis-strided read yields plausible garbage instead of an error. Version 0 is refused. The claim is tested against bytes rather than asserted: a real v1 shard, frozen in both the Rust and the TypeScript suite and never regenerated, is decoded by the current decoders and round-tripped through the cache section.
  
  The alignment rule is there because the two statements of the format have to refuse the same shards. The TypeScript decoder views the pooled data as `Float32Array` over the shard buffer, so an odd stride pushes that offset off a 4-byte multiple (stride 90 with one template and one instance lands on 170) and the view constructor throws an opaque `RangeError`; Rust reads the identical bytes through byte slices and decoded every base field happily. On a shard the permissive-version rule promises to read, one side used to succeed and the other to fail with the wrong error.
  
  **ONE CACHE INVALIDATION, DELIBERATELY.** `@ifc-lite/cache`'s `FORMAT_VERSION` moves 15 → 16, so the viewer's cache key (`ifc-<bytes>-<fingerprint>-v<FORMAT_VERSION>…`) moves with it and every existing entry misses once and re-meshes. That cost buys a closed deploy-skew window. The InstancedShards section stores shard bytes VERBATIM and never re-encodes, so a v2 shard this build writes into IndexedDB would otherwise sit under a key an OLDER bundle also matches — a tab opened before the deploy, an edge still serving the previous build, a rollback. That bundle's decoder is a strict `version !== 1` throw, and `useGeometryStreaming` swallows it with a `console.warn`: every instanced occurrence disappears while the flat geometry keeps drawing, so it reads as missing geometry rather than as a version error. The bump splits the keyspace instead — the old bundle looks for v15, misses, re-parses, and writes v1 shards it can read; this build looks for v16. No shared key.
  
  Belt and braces beside that key, because shard bytes travel by more routes than one key: the encoder writes **version 1** whenever the derived stride is the bare 88-byte base record, with header word 7 at the literal `0` v1 wrote there. Such a shard carries no trailing field, so it IS a v1 shard byte for byte and a pre-[#2985](https://github.com/LTplus-AG/ifc-lite/issues/2985) decoder reads it. Only a widened 92-byte record claims v2.
  
  The stride predicate is read off the occurrences the encoder actually WRITES — the collated template occurrences plus the flat singletons — not off the input mesh slice. `collate_refs` drops members (an empty non-instanceable mesh, an all-empty representation group), so a batch whose only id-bearing entry was a dropped one used to declare 92 and then write `0` into every record it emitted: the zero-filled widened record the data-derived stride exists to prevent, and a `carriesItemIds: true` that lied to the consumer.
  
  Two smaller gaps on the same terrain close with it, neither needing a wire change. A sub-threshold occurrence that recovers FLAT (`recover_flat` in the browser batch, `recover_orphan_occurrences` in the native finalize) never reaches the shard at all, so its id rides the recovered `MeshData` through `with_style_metadata` instead. And `Scene.getInstancedMeshDataPieces` now stamps `geometryItemId` on each materialized piece, so an exporter or a source-navigation consumer reading instanced geometry is not worse off than one reading flat geometry.
  
  The id stays CPU-side. It is deliberately absent from the GPU per-instance vertex buffer, whose 88-byte layout is packed identically by the instanced pipeline, the shadow pass and the picker: this is host-query data ("which entity produced this piece"), not shading data.
  
  New surface: `DecodedInstance.itemId?` and `DecodedInstancedShard.carriesItemIds` (`@ifc-lite/geometry`), `InstancedRenderTemplate.itemIds?` (`@ifc-lite/renderer`), `item_id` fields on `InstanceMeshRef` / `DecodedInstance` / `RawInstanceOccurrence` / `InstanceRecord` and `MeshData::style_geometry_item_id` / `recover_occurrences_flat` in the Rust crates. Minor rather than patch: the wire version moved and every one of those is an addition to a public surface. `carriesItemIds` is REQUIRED, not optional, and that is the one thing here breaking for a TypeScript consumer who constructs a `DecodedInstancedShard` by hand rather than receiving it from `decodeInstancedShard` (only tests in this repo do). It is required on purpose: it is what a consumer keys the per-occurrence id column off, so an omitted flag would read as "no ids" and drop them silently — absence looking exactly like success, which is the defect this whole change is about.
  
  BREAKING FOR THE RUST CRATES, and this changeset cannot express it. `ifc-lite-geometry` and `ifc-lite-processing` are published to crates.io, and four `pub` structs that callers construct literally gain a `pub` field: `InstanceMeshRef.item_id` and `DecodedInstance.item_id` in geometry, `RawInstanceOccurrence.geometry_item_id` and `InstanceRecord.geometry_item_id` in processing. None is `#[non_exhaustive]`, so any downstream exhaustive struct literal stops compiling — and both breaks are demonstrated in-repo, since the field additions broke the literals in `rust/export/src/gltf.rs`, `rust/export/src/usd/tests.rs` and three `rust/processing/tests/` files. Measured against the published 7.1.1 with `cargo +stable semver-checks check-release -p <crate> --baseline-version 7.1.1 --release-type minor`: both report `constructible_struct_adds_field` and "semver requires new major version" (196 checks, 195 pass, 1 fail). `scripts/sync-versions.js` derives the Cargo version from the highest npm package version, so a `minor` here would ship 7.1.1 → 7.2.0 and break anyone pinned to `ifc-lite-geometry = "7"` on an ordinary `cargo update`. The remedy this repo provides is `rust-major-offset.json`, and this PR APPLIES it: `majorOffset` goes from 1 to 2, in its own commit, with the re-synced Cargo manifests and `Cargo.lock` beside it — the shape [#3326](https://github.com/LTplus-AG/ifc-lite/issues/3326) established for the 0 → 1 move. `[workspace.package] version` moves 7.1.1 → 8.1.1 as a result, so the crates publish as a major while the npm packages stay on a minor. `node scripts/check-rust-major-offset.mjs` is green on the branch: "Rust crate version 8.1.1: crates run 2 major(s) ahead of npm 6.1.1. 14 internal dependency literal(s) across 8 manifest(s) agree, over 48 workspace package(s) scanned." `scripts/check-rust-semver.mjs` stays the backstop, and it now has something to compare: its "nothing to gate" line appears only when every crate is already on crates.io at the workspace version, and 8.1.1 is not published.

- [#3526](https://github.com/LTplus-AG/ifc-lite/pull/3526) [`d33deb9`](https://github.com/LTplus-AG/ifc-lite/commit/d33deb93e4d40323b76583a2c5ce7e6f0dcdf919) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.pick()` now reports the `IfcRepresentationItem` behind the surface
  that was clicked, not only the owning product, via a new optional
  `PickResult.geometryItemId` ([#2985](https://github.com/LTplus-AG/ifc-lite/issues/2985)). A host can drill from a clicked pane or
  frame back to its own entity in the IFC source.
  
  Both pick paths carry it: the flat-mesh GPU pass and the CPU raycast fallback
  that every model over the pick-mesh budget takes. `RaycastHit.geometryItemId`
  is the CPU half of the same value.
  
  The key is ABSENT, never 0, where there is no item identity to report: the
  single merged-mesh fallback, a cached `IfcMappedItem`, a colour-merged batch
  (the id would belong to no one entity), and — for now — GPU-instanced
  occurrences, for which neither pick route carries a per-occurrence item
  channel. Rectangle select still returns bare express ids.
  
  `PickResult` now lives in `pick-resolve.ts` alongside the code that builds it
  and is re-exported from `types.js`; the exported surface is unchanged.
  
  Documented in the rendering guide under "Which representation item was picked",
  including the drill-to-source step and what an absent key means.

### Patch Changes

- [#3407](https://github.com/LTplus-AG/ifc-lite/pull/3407) [`70acd06`](https://github.com/LTplus-AG/ifc-lite/commit/70acd063b99d5581f74f50e941df3d997cdebe91) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `CameraAnimator`'s inertia loop half-applying a decaying orbit/pan/zoom gesture once `interactionMode` restricts it mid-decay.
  
  `Camera.orbit`/`pan`/`zoom` already gate `resetPresetTracking()` and inertia-queueing on whether the underlying `CameraControls` call applied (a rejected gesture, e.g. under an embed `?controls=none`, must not half-apply). But `CameraAnimator.update()`'s own inertia loop calls the same `CameraControls` methods directly on every decay tick and discarded the boolean result, so it bypassed the gate a second time, one level down. The bug was invisible when a gesture was refused from the start (no velocity is ever queued), and only showed up when `interactionMode` flipped to a restricting value *while inertia from an already-applied gesture was still decaying*: every remaining tick still reset ViewCube preset-view tracking and reported `isAnimating: true`, keeping the render loop alive around a camera that was supposed to be frozen.
  
  Each of the three inertia blocks now only runs its side effects when `CameraControls.orbit`/`pan`/`zoom` reports it applied. On refusal, that channel's velocity is also zeroed instead of left to decay — otherwise it would survive the frozen ticks and get spent in one jump the moment `interactionMode` is lifted back to `'all'`, even though the gesture that produced it was already rejected while frozen.

- [#3651](https://github.com/LTplus-AG/ifc-lite/pull/3651) [`9fb14d1`](https://github.com/LTplus-AG/ifc-lite/commit/9fb14d11896c52e51e0334bdaad33fabf166c136) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `FederationRegistry` now reserves headroom after every federated model's own id range, so a mutation-overlay entity added to a non-last model (AddElement tool, IDS auto-fix, a script) can no longer collide with the next model's already-assigned, real entity ids. `StoreEditor.addEntity` (`@ifc-lite/mutations`) allocates new local expressIds from a per-model watermark that starts right after that model's own `maxExpressId`; with the previous bare `+1` gap between models, the very first entity added to a non-last model produced a global id that landed on the next model's real entity `#0` (and the second addition on its real `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)`, and so on) — the new entity silently resolved as a genuine, unrelated entity in the other model wherever a global id is looked up (annotation placement, storey inference for smart element placement, BCF markup id resolution). The registry now packs a 1,000,000-id reserved block after each model's range before the next model's offset begins, making that collision unreachable for any realistic number of overlay-added entities per model.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3898](https://github.com/LTplus-AG/ifc-lite/pull/3898) [`9bc0dd9`](https://github.com/LTplus-AG/ifc-lite/commit/9bc0dd952b93982eafe1fbe7a9a483d4c3557b61) Thanks [@louistrue](https://github.com/louistrue)! - Frame Selection and Zoom Extents now frame far enough out to keep every corner of the box on screen, in both perspective and orthographic mode, and the ViewCube presets do the same in perspective. The fit came from the box's largest side measured at its centre, which ignores both the near half of the box and the direction it is seen from, so an oblique or portrait framing could crop the selection. Frame Selection also took its view direction from a mis-indexed read of the view matrix, which mirrored the camera on an ordinary orbited pose; it now uses the pose the camera is in.

- [#3385](https://github.com/LTplus-AG/ifc-lite/pull/3385) [`ae3efa1`](https://github.com/LTplus-AG/ifc-lite/commit/ae3efa1f09dd9e16de2d34c51665532a8dfde3f1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Derive `SECTION_2D_UNIFORM_SLOT_COUNT` from `Object.keys(SECTION_2D_UNIFORM_SLOT_INDEX).length` instead of a hand-written `6`, so adding a draw site to the index can no longer leave the shared uniform buffer one slot short of what the index addresses. A test pins `SECTION_2D_UNIFORM_SLOT_INDEX` to be dense — every value from `0` to `SECTION_2D_UNIFORM_SLOT_COUNT - 1` used exactly once — so a sparse index (a slot bumped past the end while leaving a gap, the actual shape of the [#3342](https://github.com/LTplus-AG/ifc-lite/issues/3342) bind-group failure) fails loudly instead of only showing up as a WebGPU bind-group validation error on the new draw site.
- Updated dependencies [[`3efe762`](https://github.com/LTplus-AG/ifc-lite/commit/3efe762a993897fc3ddc029a8de1e5914e27df3f), [`05193c9`](https://github.com/LTplus-AG/ifc-lite/commit/05193c9a9fd878f70bd9d9007199166fee05872b), [`5297514`](https://github.com/LTplus-AG/ifc-lite/commit/52975142846390bb1eb12b723d53c0e275289a90), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2), [`c6ffda4`](https://github.com/LTplus-AG/ifc-lite/commit/c6ffda4789099a45fafdb5fe237c33c6edd9884c), [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f), [`d2fb0e4`](https://github.com/LTplus-AG/ifc-lite/commit/d2fb0e4121ccd19f326837ea574b189ee2a5f6c8), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`f1a006a`](https://github.com/LTplus-AG/ifc-lite/commit/f1a006af952dd670c6486cdb4ef0e8e1e0e280d7), [`fdac473`](https://github.com/LTplus-AG/ifc-lite/commit/fdac4734ce04758d2cd12b365f8b6de624713de6), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`cb9dad2`](https://github.com/LTplus-AG/ifc-lite/commit/cb9dad2df38f1796ab8cb6eefe881ad795876cc9), [`2edd144`](https://github.com/LTplus-AG/ifc-lite/commit/2edd14432999ceeed4c0bb0baf6b2000c1c5b041), [`3ccb417`](https://github.com/LTplus-AG/ifc-lite/commit/3ccb4176f3a61a227bcfc302c3e0b1fb43a6f0ec), [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331), [`a99ecd9`](https://github.com/LTplus-AG/ifc-lite/commit/a99ecd9998dada941dc66e8bcc85ce3864b44065)]:
  - @ifc-lite/geometry@4.2.0
  - @ifc-lite/spatial@1.14.16

## 1.50.0

### Minor Changes

- [#2978](https://github.com/LTplus-AG/ifc-lite/pull/2978) [`f64ecdc`](https://github.com/LTplus-AG/ifc-lite/commit/f64ecdc2129074d2d3def676d6ddd69dffdd785e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Three embed API commands that reported success while doing nothing now work
  ([#2934](https://github.com/LTplus-AG/ifc-lite/issues/2934)). Each was broken at a different link in the chain.
  
  `SET_CAMERA` had no actuator. The handler called the store's
  `setCameraRotation`, which was `set({ cameraRotation })` and nothing more —
  every orientation entry point on the camera was either relative (`orbit`, the
  90° rotate steppers) or named a direction (`setPresetView`), so an absolute
  azimuth/elevation pair had nothing to reach. The host got a `requestId` ack
  *and* a `CAMERA_CHANGED` echo of its own numbers back, while the view never
  moved. `Camera.setRotation(azimuth, elevation)` is new on `@ifc-lite/renderer`
  — the exact inverse of `Camera.getRotation`, absolute and idempotent, keeping
  the target and orbit distance, with the same pole clamp `orbit` uses — and the
  store action now drives it the way `setProjectionMode` drives its own callback.
  
  `RESET_COLORS` cleared the wrong channel, in both directions at once.
  `SET_COLORS` bakes into the mesh colors, while `clearPendingColorUpdates`
  empties the transient overlay channel the lens, IDS, clash and schedule
  overlays own: the host's own override survived the reset, and another
  subsystem's state was destroyed by it. `SET_COLORS` now marks its writes as an
  override, which captures the colors it displaces, and `RESET_COLORS` restores
  those and leaves the overlay channel alone. The loader's own IFC style pass is
  deliberately not treated as an override, so a reset restores the model's IFC
  colors rather than stripping them.
  
  For integrators, that second half is a behaviour change on a published surface
  and not only a fix: `RESET_COLORS` no longer clears `pendingColorUpdates`. A
  host that had been sending it to clear a lens, IDS, clash or schedule overlay
  was relying on a side effect that is now gone, and must clear that overlay
  through the command that owns it. `RESET_COLORS` only undoes `SET_COLORS`.
  
  Also worth knowing before you rely on it: `RESET_COLORS` restores the entities
  the viewer holds in its primary `geometryResult`, which is the FIRST loaded
  model. In a federated embed with more than one model, `SET_COLORS` still
  colours entities in the later models and `RESET_COLORS` does not restore them,
  while both commands ack success. Single-model embeds — the common case — are
  unaffected.
  
  `ENTITY_HOVERED` was declared, exposed by the SDK, and never emitted — the SDK
  tests passed because they fabricated the event themselves. The viewer's hover
  pipeline was already there but gated behind a toolbar toggle the embed has no
  chrome to offer; the embed now enables it and emits on each hover-target
  change.
  
  `SET_CAMERA`'s `zoom` field remains unapplied and is now documented as
  reserved rather than silently dropped: it has no defined meaning on the viewer
  side, and guessing one is worse than saying so.
  
  **RESET_COLORS restored the previous model's colours onto the current one.** `meshColorBackup` holds each element's ORIGINAL colour so the reset can put it back, and it was cleared in exactly one place, `resetMeshColors` itself, and in no teardown path. Its keys are global express ids and those are reused across a model swap, so a backup that outlived its model did not go inert: it named live elements of the next one, and `resetMeshColors` queued the departed model's colours into `pendingMeshColorUpdates` for the renderer to upload.
  
  Reproduced against the real store before fixing: load A with entity 12 red, override it, `resetViewerState()`, load B with entity 12 blue, reset. Entity 12 came back A's red.
  
  The map is also first-write-wins, so one leaked entry was permanent. A later override on the new model declined to record that element's real colour, because the id was already present, and every reset from then on restored the wrong one. It corrupted the feature for the rest of the session rather than for one reset.
  
  Cleared now in `resetViewerState`, `removeModel` and `clearAllModels`, and the three are not the same clear.
  
  `resetViewerState` and `clearAllModels` drop the map whole, because both restart the id space: `clearAllModels` calls `federationRegistry.clear()`, offsets go back to 0, and the next model genuinely is handed the ids the last one used.
  
  `removeModel` purges only the removed model's entries, via `resolveGlobalIdInModel`, the owner-scoped resolver this slice already provides for exactly this question. Dropping the map whole there would take the SURVIVING models' undo with it, and it is not needed for them: `unregisterModel` BURNS the removed range rather than reclaiming it, so no later model can be handed those ids. An earlier draft of this fix did drop it whole, and the effect was worse than the bug in one respect: with a live override on a model that was not the one removed, `resetMeshColors` then had nothing to restore from, leaving the store and the GPU out of step with no action left to reconcile them.
  
  **Module-size budgets, recorded deliberately and with the reason.** The gate that landed in [#3045](https://github.com/LTplus-AG/ifc-lite/issues/3045) requires either a split or a written justification for a raise, so here is the justification.
  
  Seven files are raised and one row is added. Two of the raises are this fix's own lines, four in `store/index.ts` and thirteen in `store/slices/modelSlice.ts`; the other five and the new row are this PR's feature growth (`camera.ts` +71, `dataSlice.ts` +81, `EmbedViewer.tsx` +39, `types.ts` +12, `Viewport.tsx` +9, `handler.ts` +7).
  
  Splitting was considered and rejected for `dataSlice.ts`, which is the one that matters: it crosses 400 for the first time, at 471. It is a Zustand `StateCreator` returning a single object literal, so dividing it is a restructure of the slice's shape rather than a file move, and doing that inside a bug-fix PR trades a contained change for a broad one. **That is debt, not a resolution**, and it should be split on its own.
  
  One hazard worth naming for whoever resolves the next conflict here: `--update` re-records EVERY row that changed, not only the ones a PR touches. It silently pulled two rows for `packages/cli` and `packages/mcp` into this diff, packages this change never opens. Both are restored and the pin recomputed by hand, so the allowlist diff names only files this PR actually grows.
  
  Worth stating for whoever tunes this gate next: **312 of its 314 rows sit at exactly their measured size on main.** A one-line fix to any of them trips it. This PR's two-line teardown fix did, and every future fix to an allowlisted file will arrive needing a split or a raise.
  
  
  **One thing left standing, deliberately.** `pendingMeshRemovals`, `pendingMeshTranslations` and `pendingMeshRotations` are id-keyed exactly like `meshColorBackup` and are cleared in no teardown path either. `pendingMeshRemovals` is worse than the others, because it ACCUMULATES (`new Set(state.pendingMeshRemovals ?? [])`) rather than being overwritten, so a survivor merges into the next model's removals. `clearAllModels` also clears the backup but not `pendingMeshColorUpdates`, on the one path where offsets really do restart. All of that is pre-existing and none of it is what this PR broke, so it is named here rather than folded in.
  
  **A fourth path leaked the backup, and it is the one an embed host hits.** The three teardown clears above do not cover `setGeometryResult` REPLACING geometry, and `useIfcFederation` calls exactly that on an ACTIVE-MODEL SWITCH: no reset, no removal. So switching models left the backup pointing at the model you came from. Reproduced, then fixed by clearing when the geometry's identity changes; a redundant set of the same object keeps a live undo, which is the mistake the `removeModel` clear made in its first draft.
  
  That one was found by review on 2026-08-22, before this round started, and it is worth saying plainly that the three clears alone would have shipped looking complete.
  
  **`SET_CAMERA` acked before the renderer existed.** `setCameraRotation` calls the actuator optionally and then records the pose, and `setCameraCallbacks` only stored the callbacks. An embed host sending SET_CAMERA before `Viewport`'s effect registers gets a success ack and a camera that never moves: success reported for something that did not happen. A rotation accepted with no actuator is now held and replayed on registration, and an already-applied one is not replayed, so registering a second renderer cannot re-fire it.
  
  **`Camera.setRotation` propagated a non-finite TARGET.** The existing guard rejects non-finite ANGLES, and `isUsableDistance` rescues the radius, but every position component is `target.<axis> + ...` and `setTarget` accepts non-finite coordinates. One NaN there made the whole pose NaN, in a method whose contract is that it RECOVERS a pose. It now refuses, the same way it refuses non-finite angles.
  
  **Two review findings are deferred rather than fixed, with reasons.** `dataSlice.test.ts` carries 19 `as any` casts on its mesh fixtures; typing the fixture properly is the right fix and is test-hygiene work on this PR's own suite rather than anything the fixes above touch. And the `ENTITY_HOVERED` tests cover only model-free ids, so the single-model and N-model federation cases are genuinely uncovered. Both are real; neither is a correctness defect, and folding either in would grow a change that has already grown three times.

- [#2959](https://github.com/LTplus-AG/ifc-lite/pull/2959) [`6e51909`](https://github.com/LTplus-AG/ifc-lite/commit/6e519094bb69dff4c550c383bbc89b889a5fcafa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add opt-in frame/pass GPU timing instrumentation, so a perf-sensitive rendering feature (e.g. the sun-shadow work gated on an end-to-end perf verdict) can actually be measured instead of eyeballed.
  
  The renderer had no frame-time or pass-time instrumentation at all — the existing `tests/benchmark/*` suite measures load and streaming KPIs, not per-frame GPU cost. `GpuFrameTimingRecorder` wraps WebGPU timestamp queries (`GPUQuerySet` of type `'timestamp'`, `timestampWrites` on a render pass, resolved into a buffer and read back) to time individual passes and whole frames. Timestamp queries require the `'timestamp-query'` adapter feature, which is not always available: `WebGPUDevice` now requests it opportunistically (only when the adapter already advertises it — never as a hard requirement) and exposes `hasTimestampQueryFeature()`, and `decideTimingMode()` degrades cleanly to a CPU-side frame-delta fallback (`createCpuFrameTicker`, explicitly labelled `'cpu-fallback'` so it is never confused with a GPU number) or to `'disabled'`, rather than throwing or reporting a silent zero.
  
  Statistics (`computeDurationStats`: min/median/p95/max/mean, with an explicit `count: 0` / all-`null` shape for an empty sample) and aggregation (`aggregateFrameTimings`, `passDurationsMs`, `frameTotalMs`) are pure functions with no GPU or clock dependency, so they are fully unit-testable; only query-set creation, pass attachment, and buffer readback touch the GPU, and that surface is kept as thin as possible.
  
  Nothing in the renderer constructs a recorder or requests the feature as required — this is entirely opt-in. A caller creates `GpuFrameTimingRecorder.create(device.getDevice())` (returns `null` when unsupported), attaches `recorder.beginPass(label)` to each render pass's `timestampWrites`, calls `recorder.endFrame(encoder)` before `queue.submit`, and awaits `recorder.readback()` for that frame's samples — see `frame-timing-gpu.ts`'s module doc for the full pattern. Sampling every frame is not recommended for a shipped build (query resolution and the readback have their own cost); sample intermittently.
  
  Producing an actual perf verdict for [#2670](https://github.com/LTplus-AG/ifc-lite/issues/2670) still needs a WebGPU-capable test harness with the `'timestamp-query'` feature (this repo's current Chromium test environment exposes no WebGPU adapter at all), a representative model, and a defined shadows-off-vs-on comparison at a stated shadow-map resolution — none of that is included here.
  
  `nsToMs` now clamps a negative `(endNs - startNs)` delta to `0` instead of returning a physically impossible negative duration — GPU timestamps are not guaranteed monotonic across a device reset, and one such sample used to be able to drag `min`/`mean` negative across an otherwise-healthy stat window. `aggregateFrameTimings`'s `FrameTimingReport` gains an `invalidSampleCount` field so a caller can see when that clamp fired instead of a clamped-0 reading as an ordinary fast frame; `isNegativeDelta` is exported alongside `nsToMs` for callers that want the same check. `frame-timing-gpu.ts`'s query-index allocation, buffer-size arithmetic, and readback timestamp/label pairing — the parts of that file decidable without a live device — are now extracted as pure, unit-tested functions (`queryBufferSizeBytes`, `allocatePassQueryIndices`, `pairTimestampsWithLabels`); only `GpuFrameTimingRecorder`'s actual WebGPU calls remain unverified in this environment.
  
  `pairTimestampsWithLabels` now guards against a `timestamps` buffer shorter than `labels.length * 2` — not reachable through `GpuFrameTimingRecorder.readback()` today (it sizes the readback slice from the same cursor `beginPass` pushed each label against), but the function is exported to be called standalone, and a short buffer used to produce a sample with an `undefined` `startNs`/`endNs` where the type says `bigint`: summing it in `frameTotalMs` either threw a `TypeError` mixing `BigInt` and `undefined`, or silently computed `NaN`, depending on exactly how short the buffer was. A label whose pair does not fully fit is now dropped instead, so the function holds the same "never throws, never fabricates" contract as its siblings for any input shape.
  
  `WebGPUDevice.init()` degrades its `requestDevice()` call in stages rather than surrendering everything at once. The request carries two asks that are not equally important: `requiredLimits` raises `maxBufferSize`/`maxStorageBufferBindingSize` to what the adapter advertises, without which a large model's vertex buffer exceeds the 256 MiB default and nothing renders at all, while `requiredFeatures` asks for the purely opt-in `'timestamp-query'` diagnostic. Sharing one `try`/`catch` between them meant a rejection caused by the newly-requested feature also silently gave up the buffer limits — an opt-in diagnostic costing a user their render. A rejection of the full request is now retried with the limits alone, and only a rejection of *that* reaches the bare `requestDevice()` last resort (still reachable, for the drivers that reject limits they nominally advertise); each degradation is logged rather than silent. The retry is skipped when no feature was requested, where it would be identical to the request that just failed. Covered by tests in both directions against a stubbed adapter: one that accepts everything must still receive both asks, and one that rejects the feature must still end up with the limits.
  
  `passDurationsMs` and `aggregateFrameTimings`'s `report.passes` accumulate into null-prototype maps. Pass labels are caller-chosen free text used directly as keys, so on a plain object literal a label of `__proto__` was silently dropped (the assignment hit the prototype setter and created no own property, losing the pass from the report) and a label of `constructor` read the inherited `Object` function as its running total, string-concatenating instead of summing.
  
  `computeDurationStats([])`'s empty-sample result is frozen. It is a module-level constant returned by reference to every caller, so one caller mutating the object it received would have rewritten what every later empty result reported — turning an honest "nothing was measured" into a fabricated number for the rest of the process.

- [#2930](https://github.com/LTplus-AG/ifc-lite/pull/2930) [`1823d70`](https://github.com/LTplus-AG/ifc-lite/commit/1823d70a581429fb6a7df2272b31d426e0cf2149) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Add sun-cast shadows to the standalone WebGPU viewer ([#2670](https://github.com/LTplus-AG/ifc-lite/issues/2670), Phase 2).
  
  The standalone path had no cast shadows — surfaces were lit as if nothing
  occluded them, reading flat next to a tool like Blender. This adds classic sun
  shadow mapping end to end:
  
  - a depth pre-pass (`ShadowPass`) renders every occluder from the sun into a
    shadow map, fitted with an orthographic light-view-projection
    (`fitSunLightMatrix`) whose lateral extent tracks the camera frustum clipped
    to the model (`cameraFrustumFocusCorners`) while the depth range spans the
    whole model, so a small building on a large site keeps sharp shadows instead
    of spending the whole map on distant terrain;
  - the shared main-family fragment shader samples it with a rotated 12-tap
    Poisson-disk PCF kernel and a slope-scaled bias (normal-offset plus a
    grazing-angle depth term, so a flat ground under a low sun does not ring with
    acne), occluding only the direct sun term — ambient/fill/rim stay lit;
  - the penumbra width follows the sun's angular size (physical, ~0.53° like
    Blender's Sun lamp Angle), exposed as `sunShadows.sunAngleDeg`.
  
  All four geometry paths — flat, lattice-quantized, GPU-instanced and
  surface-textured — both cast (`collectShadowOccluders`) and receive (the shared
  shader / textured derivation), so no part of the model silently stops
  shadowing; a test drives the real `ShadowPass.render` and asserts each path
  issues a depth draw through its own pipeline. Transparent geometry (glass
  windows, and the virtual IfcSpace / IfcOpeningElement volumes) is excluded from
  casting by its material alpha, so daylight passes through windows and openings
  instead of the glass throwing a solid shadow into the void the wall already
  carries.
  
  The shadow map rides the existing environment bind group (group 1), so no
  pipeline-layout churn. Additive and off by default: `RenderOptions.sunShadows`
  (`{ enabled, resolution?, sunAngleDeg? }`) — absent/`enabled: false` skips the
  pass entirely and the shader's `enabled` gate returns fully lit, so the hot
  path pays only a boolean check. The viewer drives it from a Sun & Sky panel
  section (cast-shadows toggle, sun-angle softness, resolution, and a manual
  time-of-day sun for models without georeference).

### Patch Changes

- [#2975](https://github.com/LTplus-AG/ifc-lite/pull/2975) [`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Seven public option fields that nothing reads are now marked `@deprecated`,
  with JSDoc that says what actually happens instead of what the old comment
  promised. No behaviour changes and no export is removed or renamed — the
  values were already ignored at runtime; only the type-level documentation
  changes, so editors now warn at the point a caller sets one.
  
  - `SVGExportOptions.units` (`drawing-2d`) — `export()` never destructures it;
    the exporter emits no dimension annotations and always sizes the sheet in
    millimetres.
  - `OpeningFilterOptions.keepBoundarySegments` (`drawing-2d`) — merged into the
    filter's options object but never consulted; `tolerance` is the only field
    that governs how segments near an opening edge are treated.
  - `DoorSymbolConfig.showThreshold` (`drawing-2d`) — no threshold-rendering code
    exists, so `true` and `false` produce identical geometry.
  - `SnapOptions.snapRadius` (`renderer`) — documented as a world-units snap
    distance, but every proximity check reads `screenSnapRadius` (pixels).
    Snapping is screen-space and zoom-dependent; set `screenSnapRadius` instead.
  - `SectionPlaneRenderOptions.flipped` (`renderer`) — the gizmo renderer never
    reads it. The GPU clip plane flips correctly through separate state, so
    cutting behaviour is unaffected; only the gizmo option is inert.
  - `RenderOptions.enableDepthTest` (`renderer`) — dead on both ends: nothing
    sets it and nothing reads it. Depth comparison is fixed per pipeline at
    construction time and is not configurable through `RenderOptions`.
  - `StreamingOptions.onMetadataBootstrap` (`geometry`) — an unfinished stub. Its
    siblings `onBatch`, `onColorUpdate`, `onComplete` and `onError` are all
    dispatched by the bridge; this one never is, so a callback passed here is
    never called.
  
  Deprecating rather than deleting is deliberate: removing an optional field an
  embedder already passes converts a silent no-op into a TypeScript compile
  error, which is a worse first contact with the problem than a deprecation
  warning that explains it. Removal is left as a separate, explicitly versioned
  decision. See issue [#2731](https://github.com/LTplus-AG/ifc-lite/issues/2731) for the full audit; the findings that carry a
  behaviour decision (the streaming batch ramp-up, `GeometryQuality`, and the
  scale-bar / north-arrow renderer divergence) are deliberately untouched here.

- [#3042](https://github.com/LTplus-AG/ifc-lite/pull/3042) [`8b9bc5a`](https://github.com/LTplus-AG/ifc-lite/commit/8b9bc5a0b2d6541f6a0ec45c10e41b005059e06b) Thanks [@louistrue](https://github.com/louistrue)! - Fix `RangeError: Map maximum size exceeded` when building LOD for a very large batch ([#3028](https://github.com/LTplus-AG/ifc-lite/issues/3028)).
  
  `simplifyIndicesByClustering` memoized cluster representatives in a `Map` keyed per vertex. V8 caps a `Map` at 2^24 - 1 entries, so a batch referencing more than ~16.7 million distinct vertices threw, which rejected the whole geometry finalize and left the viewer showing streaming fragments.
  
  That is reachable from a legitimate file rather than needing a hostile one. Bucket size is bounded in bytes against the GPU's `maxBufferSize`, which is deliberately requested at the adapter maximum so multi-GB models render, and buckets group by spatial cell and colour rather than by model, so a dense federated load co-batches.
  
  The memo is now an `Int32Array` keyed by vertex index: the same lookup, 4 bytes per vertex flat instead of the Map's per-entry overhead, and no ceiling below the index space. The cell map, which is bounded by occupied cells rather than vertices, now bails through the function's existing "simplification does not pay" contract if it ever approaches the same cap, so callers fall back to full-detail LOD0 instead of losing the batch.

- [#3041](https://github.com/LTplus-AG/ifc-lite/pull/3041) [`5ea5f99`](https://github.com/LTplus-AG/ifc-lite/commit/5ea5f9969f3a4a3f8b21eb2a90a1df2be48eb7b0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Bound the point-cloud spatial index by occupied cells, not just by points, so a sparse cloud cannot outgrow V8's `Map` limit.
  
  `PointCloudSpatialIndex` stores its voxel grid as a `Map<number, number[]>` with one entry per occupied cell, and `insertRange` can create a new cell for every point it indexes. V8 throws `RangeError: Map maximum size exceeded` at exactly 2^24 = 16,777,216 entries, but the only limb of the "memory safety valve" was `DEFAULT_MAX_INDEXED_POINTS = 30_000_000` — above that ceiling. On a sparse cloud (airborne LiDAR, a coarse site scan) roughly one point falls in each 0.5 m cell, so occupied cells track indexed points almost 1:1 and the grid would hit the engine limit around 16.8M points, well before the valve could bind. Dense terrestrial scans put many points in one cell and never approach it, which is why the gap went unnoticed.
  
  The two limbs bound different resources and neither implies the other, so both are now enforced: `DEFAULT_MAX_INDEXED_POINTS` still bounds retained position memory, and the new `DEFAULT_MAX_INDEXED_CELLS` (2^24 − 2^20 = 15,728,640) bounds the `Map`. It is set high enough to bind only where V8 would otherwise have thrown, so no cloud that indexes fully today loses coverage, and a caller-supplied budget is clamped below the ceiling regardless. Points landing in an already-occupied cell cost no budget.
  
  Whichever limb binds first closes the index; a chunk that crosses it is truncated to the prefix actually indexed, so the cap bounds retained memory rather than just stopping bookkeeping. Truncation is no longer silent: the index reports it once via `console.warn`, naming which limb bound and the point/cell counts, and exposes `capReason` (`'points' | 'cells' | null`), `cellCount` and `cellCapacity` so callers can explain why the measure tool stops snapping. Points past the cap still render normally.

- [#2981](https://github.com/LTplus-AG/ifc-lite/pull/2981) [`b1f4335`](https://github.com/LTplus-AG/ifc-lite/commit/b1f4335f3bf3c379f4a2afa4f96e5fe1fc3bc97d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix cross-model geometry picking: clicking near a batched mesh could select an element from a different federated model than the one actually under the ray.
  
  `RaycastEngine.collectVisibleMeshData`'s batched-mesh loop looked up candidate geometry with `getMeshDataPieces(expressId)` and no model scope, so when two federated models shared an expressId (a routine occurrence — expressIds are only unique within their own IFC file), the candidate set for a pick silently included every model's pieces for that id, not just the one the batch entry actually belonged to. Batches group by colour, not by model, so two models sharing an expressId and colour can land in the very same batch as distinct entries.
  
  `BatchedMesh` now carries `modelIndices`, parallel to its existing `expressIds` array, populated per entry when `Scene.createBatchedMesh` builds the batch. The raycast engine's batched-mesh loop scopes each entry to its own model index the same way the regular-mesh loop already did, so a pick can only ever resolve to geometry that entry's own model actually owns.

- [#3006](https://github.com/LTplus-AG/ifc-lite/pull/3006) [`50d9f91`](https://github.com/LTplus-AG/ifc-lite/commit/50d9f91af0b49c2b503e5cf8abd0aa83adfd8c34) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a GPU buffer leak when `Scene.createBatchedMesh` fails partway through allocating a color batch.
  
  The batch path allocates a run of GPU buffers per color batch — vertex, then index, then uniform, plus an optional LOD1 index buffer — with no cleanup if a later `device.createBuffer` call in the run throws. `device.createBuffer` genuinely throws in production (already documented elsewhere in this file as a real "createBuffer failed, size (...) is too large" `RangeError`), so a throw on, say, the index buffer left the vertex buffer created just before it allocated, written, and never referenced again: an orphaned GPU buffer per failed batch key, repeating on every retry through `rebuildPendingBatches`.
  
  `appendChunkToNode` and `DeviationPipeline.uploadBvh` already guard this exact shape for their own paired allocations. `createBatchedMesh` now tracks every buffer it creates in the run and destroys all of them before propagating a later throw.

- [#2983](https://github.com/LTplus-AG/ifc-lite/pull/2983) [`c7c8207`](https://github.com/LTplus-AG/ifc-lite/commit/c7c820772ccdf99ecf45032b714b80249fbbc767) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `IfcTextLiteralWithExtent` annotation text with a `"top-middle"` or `"bottom-middle"` `BoxAlignment` rendering left-aligned (and `"bottom-middle"` also rendering vertically mid-height) instead of horizontally centered.
  
  The IFC4 `IfcBoxAlignment` WHERE rule pins the enum to `'top-left', 'top-middle', 'top-right', 'middle-left', 'center', 'middle-right', 'bottom-left', 'bottom-middle', 'bottom-right'`. The word `"middle"` is overloaded in that set: it's the vertical qualifier in `"middle-left"`/`"middle-right"` but the *horizontal* qualifier in `"top-middle"`/`"bottom-middle"`. `parseBoxAlignment` in `symbolic-overlay-pipelines.ts` checked `includes('middle')` without regard to position, so it read every `"*-middle"` value as vertical-middle instead of horizontal-center, and never treated `"middle"` as a horizontal signal at all. Compound values are now split on the hyphen so the first token decides vertical and the second decides horizontal, matching the row-then-column order the enum itself uses.
- Updated dependencies [[`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`932f043`](https://github.com/LTplus-AG/ifc-lite/commit/932f0439fc1625419aae3cf2d9f81a614fb2273c), [`754837b`](https://github.com/LTplus-AG/ifc-lite/commit/754837b066172dad8afcdf1a0104f1a021b5f6e5), [`2273a73`](https://github.com/LTplus-AG/ifc-lite/commit/2273a73127d03ec36d667544da6237479737881a), [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1)]:
  - @ifc-lite/geometry@4.0.0
  - @ifc-lite/spatial@1.14.15

## 1.49.1

### Patch Changes

- [#2714](https://github.com/LTplus-AG/ifc-lite/pull/2714) [`7862e92`](https://github.com/LTplus-AG/ifc-lite/commit/7862e929e7b8644c9df6a87f90f151901d33fc77) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make the section plane's in-plane basis continuous in the normal.
  
  `planeBasis` picked its reference axis with `Math.abs(ny) < 0.9`, switching
  from world-Y to world-X at that threshold. `|ny| = 0.9` is a plane 25.8 degrees
  off horizontal — an ordinary ~6:12 roof pitch — and `setSectionPlaneFromFace`
  reaches it from a face pick, so two picks on roof faces either side of that
  pitch got bases that were nowhere near each other. Measured across the
  boundary: at `nz = 0` the tangent inverted exactly (`dot = -1`, a 180-degree
  flip); at `nz = 0.3` it was an arbitrary 133-degree rotation, the size of the
  jump depending on `nz`; and it was asymmetric — the `ny < 0` crossing did not
  move at all. Nothing pinned it: the existing test asserted only orthonormality,
  which every rotation and sign flip of an in-plane basis satisfies.
  
  That basis is the coordinate frame a face-picked drawing is generated in —
  `useDrawingGeneration` hands `custom.tangent`/`custom.bitangent` to the cutter
  as `customPlane`, and `drawing-generator` works in it — so the jump was a
  drawing that came out rotated between two nearly identical picks. (The cap
  hatch is screen-space and its 2D→3D round-trip uses one basis at both ends, so
  it self-cancels; the module doc's stated victim was in fact immune.)
  
  The threshold is gone. World-Y is now the reference for every normal except
  exactly `±Y`, where the cross product genuinely vanishes; the tangent is
  `normalize(normal × Ŷ)`, which depends only on the normal's azimuth and is
  continuous over the whole sphere minus those two points. Continuity everywhere
  is not available — the hairy-ball theorem forbids a nowhere-zero tangent field
  on a sphere, so some normal has to be singular — and `±Y` is the cheapest place
  for it: the plane is exactly horizontal there, so the drawing is a plan whose
  in-plane rotation carries no meaning. At those two normals the historical basis
  is kept unchanged, so a picked horizontal floor still reproduces the "Down"
  preset's hatch orientation. The branchless Frisvad/Duff construction was
  measured and rejected: its `copysign` variant is itself discontinuous across
  `nz = 0` (`dot = -1` at `n = +X`), and pinning the singularity to one point
  costs `bitangent · Y = -nx`, i.e. every elevation on half the sphere upside
  down. The chosen field keeps `bitangent · Y = sin(tilt) >= 0` everywhere, so
  face-picked elevations stay upright — which the old code did not manage either,
  since its X-fallback pointed the bitangent downward for every `ny > 0.9`.
  
  Behaviour change: for normals with `|ny| > 0.9` — near-horizontal planes,
  including every horizontal-ish face pick except an exactly axis-aligned one —
  the basis is different from before. A section drawing regenerated from such a
  pick can come out rotated relative to one generated before this change, and a
  saved section plane reloads with the new basis. Cardinal presets, exactly
  axis-aligned picks (`±X`, `±Y`, `±Z`) and every normal with `|ny| < 0.9` are
  bit-for-bit unchanged. No golden or snapshot moved: the renderer, drawing-2d
  and viewer suites pass unmodified.
- Updated dependencies [[`c688a12`](https://github.com/LTplus-AG/ifc-lite/commit/c688a1272ec72d575e8ecf78072e0a0084b517ca), [`989ee2c`](https://github.com/LTplus-AG/ifc-lite/commit/989ee2c4e396575529488c17b73e1a884e4e8b9d), [`1cda2d0`](https://github.com/LTplus-AG/ifc-lite/commit/1cda2d04dc66542892dd0181768c027b3d1b4e6f), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`ae5a5ca`](https://github.com/LTplus-AG/ifc-lite/commit/ae5a5caa3e20304085ba14c0708cd026c1d4bf16)]:
  - @ifc-lite/geometry@3.8.4
  - @ifc-lite/spatial@1.14.14

## 1.49.0

### Minor Changes

- [#2688](https://github.com/LTplus-AG/ifc-lite/pull/2688) [`58ae85b`](https://github.com/LTplus-AG/ifc-lite/commit/58ae85bbb9c42506850db1ff2efa1debe379f799) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Phase 1 of the Blender-like lighting work ([#2670](https://github.com/LTplus-AG/ifc-lite/issues/2670)): expose light-hardness and shadow-feel controls in the standalone WebGPU viewer.
  
  **Renderer** — `LightingEnvironment` gains a `sunSoftness` field: the diffuse-wrap that sets the sun terminator, previously hardcoded to `0.3` in the shader. `0` is a crisp light/shadow boundary (harder shadows), larger values soften it (overcast). Resolved into the existing environment uniform (a spare pad slot, no UBO size change) and clamped to `[0, 1]`; omitting it reproduces the historic look exactly.
  
  **Viewer** — the Sun & Sky panel adds two sliders (WebGPU shading, hidden in world-context mode): **Light hardness** (deepens shadows by cutting hemisphere ambient + fill) and **Terminator softness** (trims the preset's `sunSoftness`). Both are user trims composed onto the active preset — switching presets changes the base, the trims persist — mirroring Exposure. Presets now carry per-preset softness (crisp Day/Evening, soft Overcast) so the terminator changes with the sky being simulated. Settings persist in localStorage.

## 1.48.1

### Patch Changes

- [#2428](https://github.com/LTplus-AG/ifc-lite/pull/2428) [`2297fa9`](https://github.com/LTplus-AG/ifc-lite/commit/2297fa9ceeda69d754d77b83aba86152e2dee02b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two `DeviationComputer` bugs in the BIM ↔ scan deviation compute path (`packages/renderer/src/deviation/deviation-computer.ts`):

  - `init()` was not idempotent: calling it a second time without an intervening `destroy()` left the previous run's `bvhFingerprint` in place. The next `compute()` call with the same mesh set would then match that stale fingerprint, skip re-uploading the BVH into the new pipeline, and silently report zero chunks processed — a plausible-looking deviation of zero instead of a loud failure. `init()` now tears down any existing pipeline (releasing its GPU buffers) and resets the fingerprint before creating the new one.
  - `releaseTransientParams()` — which frees the per-chunk uniform buffers from a `compute()` call — was skipped whenever `queue.onSubmittedWorkDone()` rejected (e.g. a lost GPU device mid-submit), leaking those buffers. The release now runs in a `finally` block so it executes on every exit path, including rejection.

- [#2669](https://github.com/LTplus-AG/ifc-lite/pull/2669) [`1419b86`](https://github.com/LTplus-AG/ifc-lite/commit/1419b86206d7bc10c6f80ff6d2c33eb5958466dc) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Fix the model disappearing when a non-Default lighting preset (Day / Overcast / Evening / Night) is selected in the Sun & Sky panel. Two independent bugs on the procedural-sky path, both surfaced only on strict WebGPU implementations (Chromium/Edge on real hardware); permissive drivers such as SwiftShader hid them.

  - **Sky shader compile error (primary).** `sky.wgsl` called `smoothstep(0.0, -0.1, elevation)` with the edges reversed. WGSL requires `low < high`, so Tint rejected the whole shader module ("low 0.0 not less than high -0.1"); the sky pipeline was then invalid and encoding the frame failed, blanking the model. Rewritten as `1.0 - smoothstep(-0.1, 0.0, elevation)` (identical result, valid edges).

  - **Lighting environment bind-group invalidation (latent).** The global lighting environment was bound at `group(1)` before the sky pass, but the sky pipeline's layout is incompatible (its own `group(0)`, no `group(1)`), so drawing the sky invalidates that binding — and the flat batch loop only re-binds `group(0)` per batch. The environment is now (re)bound at `group(1)` after the sky pass and before the first geometry draw, matching what the instanced passes already did. This was masked by the shader bug (the sky never validly drew); it becomes reachable now that the sky compiles.

- [#2655](https://github.com/LTplus-AG/ifc-lite/pull/2655) [`4a0897c`](https://github.com/LTplus-AG/ifc-lite/commit/4a0897cd5ebcfb9f0f79dc181d243bd618853a3a) Thanks [@louistrue](https://github.com/louistrue)! - Reconstruct real model edges in the snap cache, so a snapped edge is the edge a user sees.

  `buildGeometryCache` (the geometry behind measure snapping and the add-element tool, reached through `Renderer.raycastSceneMagnetic` -> `SnapDetector.detectMagneticSnap`) pushed one cache entry per triangle-pair edge and merged nothing. A straight model edge crossed by several triangles therefore arrived as several unrelated segments, and `SnapTarget.metadata.vertices` described the segment under the cursor rather than the edge on the drawing. Measured through the real wasm pipeline on `apps/viewer/public/samples/building-architecture.ifc`: IfcSlab [#52](https://github.com/LTplus-AG/ifc-lite/issues/52) carries a continuous 2.000 m opening edge at x = 5.600, y = 0.000, z = -5.000 .. -3.000, and the cache held it as four coincident/adjacent fragments of 0.200 / 1.800 / 1.600 / 0.200. No cursor position anywhere on that edge produced 2.000, and the other samples carried the same class of per-piece fragmentation.

  Where two fragments overlapped, the winner was a distance TIE broken only by cache array order: at cursor (5.62, 0, -4.5) the 1.800 and 1.600 fragments both returned the bit-identical distance 0.019999901652336227, and `nearbyEdges.sort((a, b) => a.distance - b.distance)` over a stable sort handed the win to whichever triangle the mesher emitted first. That is the [#2388](https://github.com/LTplus-AG/ifc-lite/issues/2388) class — a user-visible number decided by triangle emission order.

  Three stages fix it, in order, because each makes the next answerable.

  **Weld by position first.** The wasm mesh is unwelded across creases on purpose (`rust/geometry/src/mesh_weld.rs` keys vertex identity on exact f32 position bits plus quantized normal and UV, so flat shading survives), while the cache keyed edge identity on vertex INDEX. One physical edge therefore arrived as two independent map entries with one adjacent triangle each, so every edge classified as a "boundary" edge and the coplanarity test below could never fire on real geometry: 100% of cache edges came from the boundary branch on all three committed samples, every edge was in the cache about twice (2.00 / 1.99 / 1.99), and 911 of the 1755 distinct edges of `building-architecture.ifc` were triangulation diagonals that a user could snap to and measure. `snap-weld.ts` welds positions through a uniform hash grid that probes the (at most two per axis) cells able to hold a point within tolerance, the pattern `rust/geometry/src/router/voids/prism_cut/vertex_dedup.rs` uses in the kernel, so a pair straddling a cell boundary cannot be silently dropped the way a plain `Math.floor` bucket drops it. The weld is ORDER-INDEPENDENT by construction: vertices are processed in canonical value order (lexicographic on world position) and each joins the nearest already-accepted representative within tolerance, or becomes one - leader clustering, a pure function of the position multiset. A first-hit scheme in array order welded a tolerance chain (|a-b| <= tol, |b-c| <= tol, |a-c| > tol) into one cluster or two depending on which point arrived first, so reordering triangles changed adjacency and edge classification before any run was built. Leader clustering was chosen over a union-find across all in-tolerance pairs deliberately: union-find is order-independent too, but it transitively collapses a chain of genuinely distinct near-tolerance vertices into one point of unbounded diameter, and welding feeds edge classification, so an over-weld silently moves geometry. Under leader clustering every cluster member sits within tolerance of its representative, bounding cluster diameter at 2x tolerance; both properties (order-independence across all input permutations of a tolerance chain, and the no-collapse bound on a chain of near-tolerance vertices) are pinned by `snap-weld.test.ts`.

  **Tolerance.** One value for every stage, a perpendicular DISTANCE and never an angle: `max(1/65536, maxAbsLocalCoord * 2^-22)`, about 15.3 um at building scale. `2^-22` is the f32 relative quantum already used by `F32_ULP_SCALE` in `packages/clash/src/analysis.ts` and by `rust/geometry/src/kernel/retriangulate_cleanup.rs`; the 1/65536 floor is the CSG kernel's own reconcile-grid resolution, measured in `rust/geometry/src/mesh.rs` as flat in triangle count from 10-50 um and only touching real geometry at ~100 um. It is deliberately not raised to a round 1e-4: `vertex_dedup.rs` records that welding at 1e-4 m collapsed real geometry and took corpus defects from 76 to 90. It is derived from LOCAL coordinate magnitudes because `MeshData.origin` is f64 and cancels in every within-mesh difference, so the f32 quantum lives at the local magnitude, not the world one.

  **Merge collinear runs.** `snap-edge-runs.ts` groups segments onto a supporting line and unions their 1D intervals, rather than chaining by vertex: interval union is the only formulation that handles abutment, overlap, exact duplication and reversed orientation with one mechanism, and the overlapping-fragment case above is produced by two faces subdividing one model edge at different interior points, which a chain walk mishandles. A tessellated curve is NOT fused: candidates are tested against the GROUP's seed line rather than against their predecessor, so collinearity error cannot accumulate along a chain of chords, and the finest arc the Rust tessellator can emit (`calculate_circle_segments` clamps to 8 segments, so a 5 mm radius gives a 3.827 mm chord with a 381 um sagitta) sits 25x above the tolerance. The gap tolerance equals the collinearity tolerance rather than a round centimetre, because two openings aligned on one line in a slab are distinct model edges separated by a real gap.

  Verified end to end on the shipped pipeline: `building-architecture.ifc` goes from 1879 cache edges to 935, `infra-bridge.ifc` from 20608 to 10249, slab [#52](https://github.com/LTplus-AG/ifc-lite/issues/52)'s opening edge reads one run of 2.0000 m, and all three samples report zero split runs WITHIN ANY SINGLE `MeshData` PIECE (`pnpm test:snap-edges`, a new node-tests gate). That scope qualifier is load-bearing: merging happens per piece, so the zero is a per-piece claim, not a per-model one - at model scope the samples still carry cross-piece splits, quantified in the residual limit below.

  **Behaviour a user will notice.**

  - Measured lengths and the highlighted edge now describe the whole visible edge instead of a fragment of it.
  - Snap no longer lands on triangulation diagonals across the interior of a flat face.
  - Sliding along a straight edge no longer freezes. Every interior split of a run used to score valence 2 (two collinear fragments), meet `MIN_CORNER_VALENCE`, and be declared a corner: the snap point stuck there for centimetres of cursor travel and painted corner rings on nothing. Valence now counts distinct edge LINES at a vertex, so a pure split scores 1.
  - A reversed edge lock keeps its junctions. `maintainEdgeLock` reads the cached run in the LOCK's orientation, swapping endpoints and endpoint valences when the caller holds the edge the other way round - but junction parameters were computed along the cached run, so they mirror too (t -> 1 - t). Unmirrored, an interior junction at cached t = 0.2 was looked for at lock-space t = 0.2 instead of 0.8: the real junction lost its vertex snap under a reversed lock and its mirror position claimed it.
  - Real junctions keep their vertex snap. Runs are merged THROUGH a genuine junction (that is what makes the reported length the visible edge), so the junctions are carried on the merged edge and corner detection consults them, gated along the run exactly as an endpoint is. On slab [#52](https://github.com/LTplus-AG/ifc-lite/issues/52) this preserves the corner at (5.600, 0.000, -4.800) where the opening's horizontal edge and its reveal meet the 2 m edge - without it, that point would lose its snap entirely, because the magnetic path never reaches `findVertices` while an edge is nearby. The `edgeLock.isCorner` flag, however, stays restricted to run ENDPOINTS - its pre-change meaning. Its only consumer (`measureHandlers.updateSnapViz`, owned by open PR [#2641](https://github.com/LTplus-AG/ifc-lite/issues/2641)) encodes the corner ring's position as `edgeT < 0.5`, a start/end boolean that cannot express a mid-run position and would draw the pulsing ring at a run end up to half the run away from the snapped junction. The junction's snap TYPE and POSITION are exact through `SnapTarget`; the ring at mid-run junctions is deliberately deferred until that consumer can carry a corner position instead of a start/end boolean.
  - Equidistant candidates now resolve geometrically instead of by array order: closer wins, then the edge that actually spans the cursor over one clamped to its end, then the longer run, then the endpoints lexicographically. Valences and junctions are computed on the same canonically ordered segment set with a symmetric same-line test - computed on the raw array with an asymmetric first-match test, the valence at a junction (which feeds `isCorner` and the corner confidence) read 3 in one triangle emission order and 4 in the other for identical geometry. With both channels canonical, nothing in the chain can be moved by the mesher; the order-independence guard signature covers the welded vertex list, valences and junctions, not just endpoints and lengths.
  - The coplanar cutoff is live for the first time and is NEAR-EXACT: `1 - 1e-6`, a 0.081 degree cutoff. Measured over every two-manifold welded edge of the committed samples, triangulation diagonals of flat faces sit at dot >= 1 - 8.1e-8 (pure f32 noise) while real creases sit at dot <= 1 - 3.66e-5 (0.49 degrees and steeper), so the cutoff sits inside the empty five-decade gap between the populations. A wide cutoff deletes real geometry: at 0.98 (~11.5 degrees), 1093 real creases vanished from `infra-bridge.ifc` alone - among them a 3.500 m deck edge whose faces meet at 3.617 degrees - and that band is where BIM slopes live (a 2% drainage fall is 1.15 degrees, a 6% ramp 3.4 degrees). Erring toward keeping edges on curved and faceted geometry is the conservative direction for snapping: the worst case of too near-exact a cutoff is a benign extra snap edge on a flat face.

  `COPLANAR_THRESHOLD` and the `Math.abs` on its dot were unobservable before this change (widening the constant to 0.5, inverting it to -1, or deleting the `Math.abs` each left the whole renderer suite green, because every measured dot was exactly 1.000000). Both are now pinned from both sides: shallow-crease fixtures at 45 / 3.617 / 2.5 / 0.49 degrees must be KEPT, an exactly coplanar seam (dot 1) and its inconsistently wound twin (dot -1) must be DROPPED.

  No public API change: `SnapTarget`, `SnapType`, `SnapOptions`, `SnapDetector`, `MagneticSnapResult` and `EdgeLockInput` keep their shapes, and `metadata.vertices` remains the two endpoints of the snapped edge — now of the whole run, so a length readout built on it is correct by construction. `MeshGeometryCache` is internal and gained `length`, per-endpoint valences and junctions on each edge while losing the write-only `vertexEdges` map and the `toFixed(4)`-keyed `vertexValence` map (whose keys split at zero, since `(-0.00001).toFixed(4)` is `'-0.0000'` and `(0.00001).toFixed(4)` is `'0.0000'`).

  Known residual limit, unchanged by this work: merging is within one `MeshData`. Mesh fragmentation routinely splits an element into several pieces, and an edge whose segments landed in two pieces still reports the piece's share. Measured at model scope (pooling every piece's cache edges per file): 40 / 51 / 511 cross-piece split runs remain on hello-wall / building-architecture / infra-bridge - e.g. infra-bridge IfcElement [#156](https://github.com/LTplus-AG/ifc-lite/issues/156) is emitted as 14 pieces and one 9.909 m model edge is split across them, so a 0.096 m fragment of it can still be served. The "zero split runs" the gate asserts is strictly per piece and makes no claim at model scope. Merging across pieces would need an expressId-scoped cache, which collides with the per-occurrence keying added for [#1405](https://github.com/LTplus-AG/ifc-lite/issues/1405).

## 1.48.0

### Minor Changes

- [#2574](https://github.com/LTplus-AG/ifc-lite/pull/2574) [`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `Renderer.setClashIntersectionSolid` — draw a clash's true overlap volume as an opaque solid.

  The clash panel used to mark a focused clash with a contact point or a wireframe overlap box. Neither shows depth, shape, or direction the way BIMcollab Zoom / Solibri's opaque intersection-solid presentation does. This adds the render half: a small dedicated GPU pipeline (`ClashSolidPipeline`) that draws an arbitrary triangle mesh opaque, depth-tested and depth-writing like ordinary geometry — unlike the existing `SymbolicFillPipeline` decal it shares a shader with, which deliberately does not write depth because it draws flat annotation fills coplanar with a real surface.

  Depth-writing matters here specifically because the two clashing (parent) elements are meant to be ghosted translucent around the solid: ghosted geometry already renders with `depthWriteEnabled: false`, so the solid — drawn after it in the same pass — shows through the ghost and still resolves correctly against any unrelated opaque geometry in front of it.

  `setClashIntersectionSolid(null)` clears it; it is independent of the existing `setClashOverlapBox` / `setClashContactLines`, which remain the fallback presentation when the caller has no solid to show (e.g. `clashIntersectionSolid` returned a degenerate reason).

### Patch Changes

- Updated dependencies [[`307693c`](https://github.com/LTplus-AG/ifc-lite/commit/307693c678d525ab007773f74e13a308bfe63b34), [`649aa0c`](https://github.com/LTplus-AG/ifc-lite/commit/649aa0ccbc4e67c233b9175a6a2f9c8e1ff310ec)]:
  - @ifc-lite/geometry@3.8.3

## 1.47.0

### Minor Changes

- [#2643](https://github.com/LTplus-AG/ifc-lite/pull/2643) [`2a03d0f`](https://github.com/LTplus-AG/ifc-lite/commit/2a03d0fd0897f0c382c7e9b51947daad1ebb3c28) Thanks [@louistrue](https://github.com/louistrue)! - Add `Renderer.getAdapterInfo()` / `WebGPUDevice.getAdapterInfo()` and the exported `AdapterInfoSnapshot` type: a vendor/architecture identity snapshot copied out of `GPUAdapterInfo` during `init()`. The read is fully defensive (a runtime without `adapter.info`, or one whose getter throws, still initialises and reports `null` - a throwing getter is additionally logged as a console warning rather than swallowed), the strings are copies rather than the live `GPUAdapterInfo`, and the snapshot survives `destroy()` - so it is safe to read at device-loss time, which is what it exists for: enriching GPU device-loss telemetry ([#2624](https://github.com/LTplus-AG/ifc-lite/issues/2624)).

## 1.46.0

### Minor Changes

- [#2607](https://github.com/LTplus-AG/ifc-lite/pull/2607) [`2bb936c`](https://github.com/LTplus-AG/ifc-lite/commit/2bb936c213fdb7ca78d42b14a4cb207fbcfd6f18) Thanks [@louistrue](https://github.com/louistrue)! - X-Ray now reaches 3D World Context, and glass on the map looks like glass.

  The world view drew every element fully opaque no matter its alpha. Clash focus in ghost mode, the Space Sketch preview and layer diff all faded the model in the viewport and changed nothing on the map; authored `IfcSurfaceStyleRendering` transparency was ignored there too. The cause was one line that was never written: a glTF material with no `alphaMode` is `OPAQUE` per spec, so Cesium discarded the per-vertex alpha the exporter had been packing all along.

  The merged GLB now emits up to two primitives over the same vertex buffers — one opaque, one `alphaMode: 'BLEND'` — split by mesh alpha. Splitting rather than blending the whole model keeps the bulk of the geometry out of the translucent pass, where triangles are not depth-sorted against each other. A model with no translucent geometry still emits exactly one primitive, as before.

  `@ifc-lite/renderer` exports `DEFAULT_GHOST_ALPHA` and `OPAQUE_ALPHA_CUTOFF` so the world view matches the viewport's ghosting rather than inventing its own; the ghost alpha was previously a literal inside `Renderer.render`. Selection is exempt from ghosting on the map exactly as it is in the viewport, and the GLB cache key carries a content-based ghost epoch so an equal set does not rebuild.

  One deliberate difference: GPU-instanced occurrences ghost on the map but not in the viewport, because the renderer's instanced pass never receives the ghost set. That is the viewport being wrong, and replicating it to stay symmetrical would have meant copying a defect.

### Patch Changes

- [#2609](https://github.com/LTplus-AG/ifc-lite/pull/2609) [`c9953ec`](https://github.com/LTplus-AG/ifc-lite/commit/c9953ec6691003a2cfada80da28effcdfcf5e56c) Thanks [@louistrue](https://github.com/louistrue)! - X-Ray now fades GPU-instanced geometry too, instead of leaving it solid.

  The instanced pass received only the hide and isolate sets, so ghosting stopped at the flat geometry. On a model whose facade is instanced — repeated panels, mullions, windows — asking to X-ray the building produced a solid facade standing in front of a ghosted interior. The Cesium world view had already started fading them correctly ([#2591](https://github.com/LTplus-AG/ifc-lite/issues/2591)), and that disagreement is what surfaced the gap.

  `Scene.setInstancedGhosting` fades every occurrence outside the except-set to the same `DEFAULT_GHOST_ALPHA` the flat path uses, leaves the selection solid exactly as the flat path does, and reports the result through `hasTransparentInstances()` so the translucent sub-pass actually runs.

  It composes with lens and IDS colour overrides rather than fighting them: the two share the instance colour bytes, so a ghosted occurrence keeps its override's RGB and takes the ghost alpha, and clearing X-Ray restores the override rather than the original colour.

  The per-frame call is a no-op when nothing changed, but "nothing changed" cannot be judged by the ghost set alone — dropping an override writes full alpha, a streaming shard adds occurrences at their uploaded colour, and neither moves the set. Any of those marks the fade dirty so the next frame re-applies it.

- Updated dependencies [[`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d), [`b85b2be`](https://github.com/LTplus-AG/ifc-lite/commit/b85b2be4dd79045f1dd02ed344d102f27ecc2594)]:
  - @ifc-lite/geometry@3.8.2

## 1.45.1

### Patch Changes

- [#2587](https://github.com/LTplus-AG/ifc-lite/pull/2587) [`a38012f`](https://github.com/LTplus-AG/ifc-lite/commit/a38012f6d9fec6b9ea934b22016c9005579a54b7) Thanks [@louistrue](https://github.com/louistrue)! - The hide/isolate rule now has one definition inside the renderer, not six.

  `isEntityVisible` was introduced for the draw paths so the Cesium world view could reach the same verdict the viewport does. Picking and raycasting still restated the rule inline — `pick`, `pickRect`, the pick piece-scan, both raycast-engine loops and the scene's instanced raycast each spelled out "not hidden, and isolated if isolation is active" in their own words. They agreed, but nothing held them together: the world view's disagreement began exactly this way.

  Behaviour is unchanged; this is the same predicate, called instead of copied. The point-cloud query keeps its own rule deliberately — it filters whole assets on `hiddenIds` only, because a point cloud has no per-element ids to isolate on.

## 1.45.0

### Minor Changes

- [#2581](https://github.com/LTplus-AG/ifc-lite/pull/2581) [`645b066`](https://github.com/LTplus-AG/ifc-lite/commit/645b066cfb2ab0f09c076df17cadca9a79d525fe) Thanks [@louistrue](https://github.com/louistrue)! - 3D World Context now hides what you hide: hide and isolate reach the map, not just the viewport.

  The world view renders the model through its own glTF pipeline, so it never inherited the per-frame hide/isolate filtering the WebGPU renderer applies. It honoured type visibility (its mesh list arrives pre-filtered) but nothing else — hide an element, or isolate a storey, and the map kept drawing everything. Since [#2576](https://github.com/LTplus-AG/ifc-lite/issues/2576) gave the world view the GPU-instanced half of the model as well, that gap covered both geometry channels.

  `@ifc-lite/renderer` now exports the rule itself rather than leaving each surface to restate it. `isEntityVisible(expressId, hiddenIds, isolatedIds)` was written out separately at the flat-draw and instanced-draw sites; both now call the shared helper, and so does the world view. `VisibilityEpochTracker` — already used internally for content-based change detection on those two sets — is exported alongside it, so a consumer outside the render loop can tell a real visibility change from a store handing out a fresh Set with identical content.

  Two details the shared rule pins down, both easy to get wrong when restating it: an EMPTY isolation set isolates _nothing_ (it hides everything) and is not the same as `null` (no isolation), and hiding wins over isolation.

## 1.44.1

### Patch Changes

- [#2523](https://github.com/LTplus-AG/ifc-lite/pull/2523) [`bb0c1fe`](https://github.com/LTplus-AG/ifc-lite/commit/bb0c1feab74d0e4b76b66acbabf7bebe45144b25) Thanks [@louistrue](https://github.com/louistrue)! - Section cut caps and `IfcAnnotationFillArea` fills now subtract their holes. The shared triangulator bridged hole rings in but almost never clipped an ear from the bridged ring, so a 4x4 profile with a 2x2 hole covered an area of 2 instead of 12 and any cut through a wall opening or slab void rendered a near-empty cap. Rings are now nested by the even-odd rule, so an island inside a hole fills, matching the 2D canvas and SVG export paths which already fill with `evenodd`. Hole-free profiles are unchanged.

- [#2399](https://github.com/LTplus-AG/ifc-lite/pull/2399) [`7ec9876`](https://github.com/LTplus-AG/ifc-lite/commit/7ec9876202b3fd4d83fda5f23931740a6b0e4e25) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Harden `Scene.flushPending`'s mesh-queue drain loop against a future regression, not an observed bug: today the chunk-end computation is provably always at least one mesh past the read cursor (three constants combine to guarantee this — see the comment at the call site), but nothing at the loop itself said so. Extracted the chunk-end computation into a pure `computeFlushChunkEnd` helper and added a zero-progress `break`, so that if a future change ever broke one of those three invariants the loop would stop instead of spinning the main thread at 100% CPU with zero allocation.

  Also closed a latent gap in the same computation: `meshQueue[i].indices.length` was read unchecked when deciding whether a chunk exceeds the index-volume cap. A `NaN` there would have made the cap silently vacuous (`NaN > cap` is always `false`), producing one indivisible oversized chunk instead of stopping. The cap check is now written in the codebase's established NaN-rejecting form (`!(x <= cap)` instead of `x > cap`), which is a no-op for all valid input and closes the chunk defensively if it ever sees `NaN` or `+Infinity`.

  No behavior change on any real input; this is defensive hardening surfaced while investigating [#2379](https://github.com/LTplus-AG/ifc-lite/issues/2379).

  Also rejects `-Infinity` specifically, which the `!(x <= cap)` form above didn't already close (`-Infinity <= cap` is always `true`, so the check passes it through). Folding it into the running `chunkIndices` total then poisoned that total to `-Infinity` too, making the cap vacuous for every mesh after the malformed one, not just that one mesh. Every non-finite `indices.length` now closes the chunk explicitly, before it can reach either the cap comparison or the running total.

- Updated dependencies [[`0ab480d`](https://github.com/LTplus-AG/ifc-lite/commit/0ab480dd78fbce9f8159b6248579356cfa25bfaa), [`c532d6a`](https://github.com/LTplus-AG/ifc-lite/commit/c532d6a9cb9397a24e718bcfe09f1c515067852d)]:
  - @ifc-lite/geometry@3.8.1

## 1.44.0

### Minor Changes

- [#2479](https://github.com/LTplus-AG/ifc-lite/pull/2479) [`d38e71f`](https://github.com/LTplus-AG/ifc-lite/commit/d38e71feb2778cc2e9a5ee333b4f01339600dc9e) Thanks [@louistrue](https://github.com/louistrue)! - Close the five remaining paths by which a non-finite value reaches camera state: gesture arguments, model bounds, the unprojection basis, the `normalize` floor that both the picking ray and the pose pass through, and a viewpoint restore's reference distance.

  The gestures validated the pose but took their arguments on trust, so a finite pose could be destroyed from the caller's side instead of the file's. `orbit`, `pan` and `moveFirstPerson` each turned a healthy pose non-finite in one call for both NaN and Infinity, and `zoom` did for NaN — its delta clamp `Math.min(|d| * s, MAX)` absorbs Infinity but not NaN, an asymmetry the rest of this family does not share. The inertia velocities are worse than one bad frame: they accumulate in place and are only spent while `Math.abs(v) > minVelocity`, which is false for NaN, so a single poisoned argument would latch orbit, pan or zoom inertia dead for the session, never applied and never decaying. The cursor-anchored zoom divides by the canvas dimensions; the old truthiness test rejected `0` and `NaN` because both are falsy, but accepted a negative width, which mirrors the anchor, and `Infinity`, which pins it to a screen edge — and it never checked the cursor coordinates at all. A non-finite gesture argument now leaves the pose exactly as it found it, and an unusable cursor anchor — a non-finite coordinate or an unusable canvas extent — degrades to the un-anchored zoom, `orthoSize` included, rather than refusing to zoom. In-app event handlers cannot produce these values — wheel and pointer deltas are browser-guaranteed finite, the SpaceMouse driver clamps its axes, the pinch delta is a subtraction rather than a division, and every canvas writer floors the drawing buffer — so the route this guards is the published one, which `docs/guide/quickstart.md` and the `create-ifc-lite` template both teach by wiring raw browser input straight into these methods. `Renderer.resize` is hardened for the same reason: `canvas.width` is an IDL `unsigned long`, so it silently coerces a non-finite argument to `0`, and no pick guard in the package checks the drawing buffer.

  `frameBounds`, `zoomExtent`, `fitToBounds`, `setPresetView` and `fitBoundsAdaptive` all compute a centre and an extent from an AABB and write both into the pose — and, orthographically, into `orthoSize`, which `getOrthoSize()` reads and a saved viewpoint persists, so a bad fit outlived the session. The bounds are not caller-authored constants: every AABB accumulator in the package seeds `min = +Infinity, max = -Infinity` and narrows on a bare comparison, which is false for a non-finite vertex, so a mesh with no finite vertex hands out that inverted sentinel as if it were a real box — `model-bounds-tracker.test.ts` already pinned exactly that value — and `Scene.getEntityBoundingBox` neither filters it nor declines to cache it. An unusable box is now rejected and the camera keeps the pose it had, which is the same policy `setAspect`, `setFOV` and `setOrthoSize` settled on; there is no meaningful clamp for an infinite extent and no previous bounds to fall back to at these stateless entry points. A _degenerate_ box — a flat wall, a single point — is explicitly still framed. The two writers that bypassed `setOrthoSize` (the orthographic zoom and the animator's interpolation) now go through the same clamp, which also catches the reachable overflow of a legitimately huge half-height scaled by one more zoom-out notch.

  `unprojectToRay` returned a `(NaN, NaN, NaN)` ray origin for a non-finite `camera.up`, for both flavours, while the rendered frame stayed perfectly finite. That value leaves the package into picking and measurement, which test hits with comparisons — all false against NaN — so the click read as empty space rather than as an error. The orthographic branch was rebuilding its own screen basis with none of `lookAt`'s degeneracy handling, and that is what settles the design question: because `lookAt` substitutes a deterministic basis when `up` carries no usable orientation, there _is_ a well-defined frame on screen, and the ray must belong to it. `viewBasis` is now the single source of both, so they cannot drift; returning `null` instead would have failed a pick on a frame the user can see and pushed a branch onto every caller of a published API. The same function supplies the ray origin, so a non-finite camera position no longer produces a ray for a pose that was never rendered, and a viewport with no extent reads as a centred cursor rather than as an infinite one.

  The last member of the family is the floor inside `normalize` itself, in both copies of it: `MathUtils.normalize` (published) floored on `len < 1e-10` and the camera controls' private copy on `len > 1e-10`. Both are magnitude tests, so an infinite length passes them, and scaling by `1 / Infinity` turns an infinite component into NaN while the finite ones go to a clean `0` — a result that is neither finite nor the zero vector every caller falls back on, so the degenerate-case branch could not see it. Both are reached from inputs that are finite throughout, which is why no earlier guard in this family caught them: `MathUtils.invert` stores its result in a `Float32Array`, so an inverse component past 3.4e38 saturates to `Infinity` and `unprojectToRay` returned a direction of `{NaN, 0, -0}` — the silent picking miss again, this time in the perspective branch; and `cross(forward, up)` overflows component-wise for an `up` at the top of the double range, which put NaN into all six coordinates of `position` and `target` on one cursor-anchored wheel notch, past an `isUsableUp` that is a finiteness test and therefore accepts `Number.MAX_VALUE`. `normalize` is now total in both places: everything it cannot normalize is the zero vector, which is what its callers already handle.

  On the BCF side, `parsePoint` extracted coordinates with a bare `parseFloat`, which has no out-of-band failure value: `"NaN"` parses to `NaN` and the well-formed literal `"1e999"` parses to `Infinity`. A coordinate, `FieldOfView` or `ViewToWorldScale` that is not a real number is now reported the same way a missing element already was, so the camera is dropped and the rest of the viewpoint — selection, visibility, clipping, snapshot — still applies; every call site already handled that signal, so this adds no new branch. Separately, the conversions that turn a viewpoint into a viewer pose take the viewer's live `camera.getDistance()` as their reference distance, and that value is raw by contract, so once a pose was broken by any route every restore computed `target = viewPoint + direction * NaN` — meaning restoring a known-good viewpoint, the obvious way out, could not repair the camera. `perspectiveToCamera`, `orthogonalToCamera` and `computeMarkerPositions` now fall back to their documented defaults for a reference distance that is not usable, which is one guard at the sink every restore path funnels through rather than one per app-layer consumer; there are six of those, and guarding them individually is the arrangement that produced the gap.

- [#2498](https://github.com/LTplus-AG/ifc-lite/pull/2498) [`11daf52`](https://github.com/LTplus-AG/ifc-lite/commit/11daf5260bdc433d238dc8ba8bca07334aced840) Thanks [@louistrue](https://github.com/louistrue)! - Export `viewBasis`, the orthonormal camera basis `MathUtils.lookAt` renders through.

  `lookAt` has always resolved a degenerate `up` — parallel to the view direction, zero-length, or non-finite — by substituting a deterministic hint, so a plan view still renders a well-conditioned frame. That substitution was only observable inside the package, which left any consumer that has to reconstruct the on-screen basis from `getPosition()` / `getTarget()` / `getUp()` recomputing `cross(forward, up)` itself and inventing a different answer for the same degenerate pose. [#2467](https://github.com/LTplus-AG/ifc-lite/issues/2467) removed one such duplicate inside the package; the Cesium map overlay is the same situation from outside it, and a second answer there means the basemap is rotated against the model precisely in the plan view the overlay is most used in.

  Pure addition: no existing export changes shape or behaviour.

- [#2499](https://github.com/LTplus-AG/ifc-lite/pull/2499) [`b7e9ad4`](https://github.com/LTplus-AG/ifc-lite/commit/b7e9ad4679a0d5d7a92488a5ab92c5b4dba4bb59) Thanks [@louistrue](https://github.com/louistrue)! - Close the four remaining normalize-style floors that reject NaN but admit Infinity, all of which end up in GPU state rather than in camera state, so they misdraw instead of mis-picking. `len > eps` is true for `Infinity` and `Infinity / Infinity` is `NaN`; `!Number.isNaN` does not help, only a finiteness test does.

  `resolveEnvironment` floored the sun direction on `len > 1e-6`, so `sunDirection: [Infinity, 1, 0.3]` normalized to `[NaN, 0, 0]` and `packEnvironmentUniforms` wrote that into the lighting uniform, where `dot(N, sunDirection)` is NaN for every fragment of every surface. `LightingEnvironment` is public `RenderOptions` surface and the viewer also forwards a computed direction from its solar-position hook, so the input is reachable rather than hypothetical. An unusable direction now falls back to the default sun, which is what the same branch already did for a zero-length one. The floor is unchanged and still a lower bound on length: a short direction is a real direction.

  `planeBasis` is now total. It read the caller's magnitudes directly, so each of its magnitude tests answered a question about _length_ while its comment claimed an _angle_, and three separate defects followed. A non-finite component passed both tests — `Infinity > 1e-9` is true, `NaN < 1e-9` is false — and both axes came back all-NaN, which the section gizmo writes into a vertex buffer and the cap renderer uses to lift 2D cut polygons back to 3D. The `|ny| < 0.9` reference-axis pick only measures the angle to world Y for a unit normal, so `[10, 1, 0]` — six degrees off horizontal — was routed down the near-vertical fallback and its hatch axis flipped 180 degrees purely because the caller had not normalised. And the `1e-9` tangent floor scales with the normal, so a short but perfectly valid normal such as `[1e-12, 0, 0]` was declared degenerate and returned a zero-length bitangent, violating the function's own documented unit-length guarantee — as the zero normal already did. Normalising the normal up front fixes all three at once and makes every threshold in the function angular, as the docstring always described them. A normal that carries no usable direction now degrades to the horizontal-plane basis, the same way `resolveSectionPlaneFrame` degrades an unusable section normal to a cardinal preset. This is a behaviour change for callers passing non-unit or degenerate normals, hence minor; every in-repo caller already normalises, so the basis for any normal the viewer actually produces is bit-identical.

  The gizmo quad that consumes that basis needed its own guard. `resolveSectionPlaneFrame` screens a non-finite `sectionPlane.normal` for the clip uniform, but `drawSectionOverlays` does not read the resolved frame — it forwards the raw `RenderOptions.sectionPlane.normal` to the gizmo, whose own check was `nlen < 1e-6`, false for a NaN length and for an infinite one alike. All thirty floats of the preview quad came out NaN. The sibling field `distance` is already screened by `draw()` before this branch is taken, and deliberately gets no second check here.

  The two remaining copies of the camera basis — the billboard axes for world-space text labels, and the sky pass's view ray — now come from `viewBasis` instead of deriving `cross(forward, up)` from the raw pose themselves. This is the drift the unprojection ray closed: three places building the basis the view matrix is built from, disagreeing about degenerate input. Both guarded their two divisors with `Math.hypot(...) || 1` and neither numerator, so a non-finite coordinate anywhere in the pose produced NaN axes; and both let through two _finite_ degeneracies that no finiteness test would have caught — `eye === target`, and an `up` parallel to the view direction, as a plan pose or a restored viewpoint produces — as zero-length axes, which collapses every glyph quad to a point and flattens the sky to one undefined colour. Taking `viewBasis`'s deterministic substitute is also what makes the labels billboard against, and the sky horizon line up with, the basis the frame was actually drawn with.

- [#2464](https://github.com/LTplus-AG/ifc-lite/pull/2464) [`2fcbabc`](https://github.com/LTplus-AG/ifc-lite/commit/2fcbabc2484557c59cf175a7c034232f3f0336cd) Thanks [@louistrue](https://github.com/louistrue)! - Renderer readiness now tracks the objects it describes ([#2448](https://github.com/LTplus-AG/ifc-lite/issues/2448), [#2465](https://github.com/LTplus-AG/ifc-lite/issues/2465)). No exported surface is added or removed, but `whenReady()` can now reject where it previously only ever resolved, which is a behaviour change for consumers of a published package rather than a patch.

  - `whenReady()` and `isReady()` stop reporting the outgoing device as usable while a re-init is queued ([#2448](https://github.com/LTplus-AG/ifc-lite/issues/2448)). Serialising `init()` moved its whole body behind the queue, so the `ready = false` that the release above depends on no longer ran before `init()` returned to its caller: `renderer.init(); await renderer.whenReady();` resolved in the microtask window against GPU objects the queued body was about to destroy. `init()` now revokes readiness synchronously, before it queues anything, `destroy()` revokes it too (a host tearing the renderer down directly left `whenReady()` resolving forever), and `isReady()` requires that state alongside its device and pipeline checks. An init that completes while a LATER one is still queued no longer publishes readiness, since that later call will destroy everything it built. A first `init()` has nothing to invalidate and is unaffected.

  - `destroy()` now invalidates an `init()` that is still in flight ([#2465](https://github.com/LTplus-AG/ifc-lite/issues/2465)). Revoking `ready` was not enough: the init is parked on `await device.init(...)`, so it resumed after the teardown, allocated a complete replacement GPU stack — two pipelines, the picker, the post-processor, the point-cloud and deviation pipelines, the EDL pass, the overlay glyph atlas — that nothing references and no second teardown releases, and then re-published readiness, resolving `whenReady()` waiters against a renderer the host had already torn down. Reachable from the viewer: the viewport's effect cleanup destroys the renderer, React StrictMode unmounts every dev mount while the first `init()` is still awaiting its device, and the mobile/desktop layout swap does the same in production; a consumer that captured the renderer before the teardown (the point-cloud loader holds it across `await whenReady()`) then observes the republish. `destroy()` advances the init generation and `initOnce()` re-checks it after the device resolves, releasing that device and stopping before the allocation. The teardown `init()` performs on the PREVIOUS init's objects deliberately does not advance the generation — it is part of the init running it, and invalidating there would leave every re-init permanently un-ready.

  - A lost GPU device revokes readiness too, through the third door the two revocations above left open. An involuntary loss (driver reset, VRAM exhaustion, GPU-process crash) kills every GPU object the renderer owns and makes `render()` a no-op, but the device is never torn down — `isInitialized()` stays true, the pipeline stays non-null, and `ready` stays set from the init that completed before the loss — so `isReady()` kept answering true and `whenReady()` kept resolving against a renderer that demonstrably was not usable. `isReady()` now requires a live device alongside its other checks, and `whenReady()` rejects with an `Error` whose `name` is `RendererDeviceLostError`. The name is deliberately not `RendererDestroyedError`: a destroyed renderer is finished, a lost one is dead only until the host re-initialises it, and a caller deciding whether to retry needs to tell those apart. Waiters parked when the loss lands are failed rather than left for the init the loss interrupted to flush — `init()` subscribes to the device's loss signal before awaiting it, so a loss during initialisation reaches a renderer that then goes on to publish readiness. A later `init()` re-arms the wait at the call, before its queued body runs, so the documented `renderer.init(); await renderer.whenReady();` recovery is not rejected by the loss it is clearing.

  - `whenReady()` REJECTS when `destroy()` runs, instead of leaving the caller parked forever. Withholding the resolve (above) is only half a contract: "neither resolve nor reject" is not an outcome an `await` can act on, so the caller's async frame stays suspended for the lifetime of the page, holding everything it captured, with no error anywhere and no later event that can free it — a host that remounts builds a NEW `Renderer` rather than re-initialising the destroyed one, so the parked waiter has nothing left to wait for. (When the same instance IS re-initialised, waiters parked across the re-init are still preserved and flushed by that init; the teardown `initOnce()` runs deliberately does not fail them.) The rejection is an `Error` whose `name` is `RendererDestroyedError`, so callers can tell "the renderer went away" from a real failure; `whenReady()` called after `destroy()` rejects the same way rather than parking a new waiter, and a later `init()` re-arms it. Callers that do not handle the rejection will see an unhandled rejection where they previously saw a wait that never returned.

### Patch Changes

- [#2463](https://github.com/LTplus-AG/ifc-lite/pull/2463) [`d092990`](https://github.com/LTplus-AG/ifc-lite/commit/d092990b18fad1e832aa952433c5831465b0eae4) Thanks [@louistrue](https://github.com/louistrue)! - Treat a non-finite camera distance as unusable rather than as small, so a malformed pose cannot be spread by a navigation gesture.

  The same NaN-transparency ran through the navigation gestures, which had all been written as `dist < eps` early returns — a magnitude test, not a finiteness one, since every comparison involving NaN is false. Pan, orbit, zoom and first-person movement therefore acted on a malformed pose and wrote the result back into both the camera position and the camera target, so one non-finite coordinate became all six on the first drag and the pose could never be recovered from; the first-person walk velocity additionally latched, staying dead for the life of the camera because a NaN velocity is neither spent nor damped by the `Math.abs(v) > minVelocity` loop that drives it and nothing else ever resets it; pan inertia latches the same way but clears on the next `stopInertia()`, which the viewer calls whenever the cursor leaves the canvas. Each of those now leaves an unusable pose exactly as it found it, and `getRotation()` — which fell through the same comparison and returned a NaN elevation into the viewer's rotation readout and the measurement handlers — returns its neutral angles instead, the same answer it already gave for a zero-distance pose. `getDistance()` itself is deliberately left unsanitized: it is a measurement read back by the viewpoint-restore path and the BCF overlay's marker scale, and no single substitute is right for every reader, so reporting one would both hide the broken pose and contradict `getPosition()`/`getTarget()`, which are raw.

  The pose's third vector needed the same treatment, and a guard on the distance did not provide it. `up` is authored by the same files as the other two — BCF's `CameraUpVector`, axis-swapped and written straight through by the viewpoint restore, which on its default animated path reaches `camera.up` via `animateToWithUp` without passing the setter at all — and the cursor-anchored zoom derives its screen basis from it and writes the result into the camera target, which the zoom then copies into the camera position. `normalize`'s length floor is a lower bound only, so it absorbs a NaN `up` but scales an infinite one by `1 / Infinity` and hands back NaN: a single infinite component turned an otherwise finite pose fully non-finite in one wheel notch, in both projection modes, and the view-projection matrix stayed finite throughout because `lookAt` scrubs its inputs, so nothing looked wrong until every later gesture refused to move. The cursor anchor is now dropped for an unusable `up`, exactly as it already was for a zero-length or view-parallel one, and the zoom still happens, centred; pan's plan-view fallback, the only other gesture that reads `up`, no longer stalls on an infinite one either. Finiteness is the whole test — a short but valid `up` still steers the anchor, since `animateToWithUp` and viewpoint restore both write `up` unnormalized — and `up` itself is left exactly as authored, so a restored viewpoint is not rewritten on its way back out.

- [#2500](https://github.com/LTplus-AG/ifc-lite/pull/2500) [`0d1083f`](https://github.com/LTplus-AG/ifc-lite/commit/0d1083f69f44afbfb4a91b26891633b1d1b8588c) Thanks [@louistrue](https://github.com/louistrue)! - Split the camera module family along its subject seams. `camera-animation.ts` gave up free framing (`camera-framing.ts`, pure pose pickers), the ViewCube's preset directions (`camera-preset-view.ts`) and first-person navigation (`camera-first-person.ts`); `camera.ts` gave up matrix derivation (`camera-matrices.ts`); the shared `CameraInternalState`/`ProjectionMode` types moved out of `camera-controls.ts` into `camera-state.ts`. No public API change.

  The split surfaced six pre-existing defects in the code it moved, all fixed here:

  - `enableFirstPersonMode` now actually gates `moveFirstPerson`. The flag was written and never read, so an embedder driving `moveFirstPerson` walked the camera whether or not walk mode had been entered. Leaving walk mode, and `Camera.reset()`, now also drop the accumulated walk velocity so it cannot be spent as a lurch on the next model.
  - Fit distances (`frameBounds`, `zoomExtent`, `setPresetView`) honour the horizontal field of view. On a portrait viewport (`aspect < 1`) the horizontal field is the narrower one, and a fit derived from the vertical field alone clipped the box it was asked to frame. Landscape viewports are bit-for-bit unchanged.
  - `zoomExtent` on a degenerate box (`max === min` — a flat wall, a single point) no longer puts the camera on its own target.
  - The orthographic near/far derivation brackets the scene when position and target coincide, instead of centring a range on the camera and clipping the model away.
  - The orthographic projection backstop rejects a zero or negative half-height, not only a non-finite one.
  - A non-finite `buildingRotation`, or a rotation-cycle index outside 0-3, no longer produces a non-finite preset pose.

- [#2498](https://github.com/LTplus-AG/ifc-lite/pull/2498) [`11daf52`](https://github.com/LTplus-AG/ifc-lite/commit/11daf5260bdc433d238dc8ba8bca07334aced840) Thanks [@louistrue](https://github.com/louistrue)! - Report "no geometry" rather than the inverted-empty box for an entity with no usable vertex, and stop caching that answer.

  `Scene.getEntityBoundingBox` seeded a min/max accumulation at `±Infinity` and returned whatever the seed was left as, so a mesh piece with a zero-length positions array produced `{ min: +Infinity, max: -Infinity }`. That value is exactly right as the _seed_ of an accumulation — `ModelBoundsTracker` still relies on it that way, and folding it into a union gives the correct answer — but it is not a box, and it was being handed out as one to every consumer that reads `min`/`max` as coordinates: the CPU raycast pre-filter, rectangle select, the zone-assignment element list, and the BCF marker placement. It also disagreed with `Scene.getBounds()`, the sibling accumulation over the very same `meshDataMap`, which has always screened each vertex with `Number.isFinite` and returned `null` when none survived. `getEntityBoundingBox` now returns `null` in that case, which is the answer the method already gave for an entity with no mesh pieces at all and which every in-repo consumer already handles.

  Caching it was the sharper half. Nothing invalidates this per-entity cache when `addMeshData` later adds a piece, so a single transient empty piece poisoned the entry permanently: an entity that afterwards gained real geometry kept answering with the sentinel for the life of the scene. The "no geometry yet" answer is therefore no longer written to the cache at all, while a real box is still memoised exactly as before. The two other copies of the same loop — the bounds snapshots taken by `finishEphemeralStreaming` and `releaseGeometryData`, now sharing one implementation with it — follow the same rule, which matters more there than anywhere else: after release the keys of that cache _are_ the authoritative entity set, so a cached sentinel published a geometry-less id to every CPU consumer and made the released-path `getBounds()` return the sentinel as the scene box while the pre-release path returned `null` for identical data.

  Non-finite vertices are now skipped instead of being folded in, matching what `getBounds()` and `ModelBoundsTracker` already do. [#1645](https://github.com/LTplus-AG/ifc-lite/issues/1645) records NaN placement matrices as a real input class, and one infinite coordinate previously widened an entity's box to infinity and handed that on to the camera, the raycaster and clash. Finiteness is the entire test: a legitimately huge but finite coordinate — a georeferenced model authored in millimetres sits around 1e9 — is untouched, as is a zero-extent single-point entity.

- [#2502](https://github.com/LTplus-AG/ifc-lite/pull/2502) [`51dd6ef`](https://github.com/LTplus-AG/ifc-lite/commit/51dd6ef30b0198dffab89c6f45fa82ad928ba95b) Thanks [@louistrue](https://github.com/louistrue)! - Split `section-2d-overlay.ts` (1176 lines) along the resource/description seam.

  The WGSL for both pipelines moves to `shaders/section-2d-overlay.wgsl.ts`, the 2D→3D lift and cap triangulation to `section-2d-lift.ts`, and the per-family vertex buffer to a `WorldLineBuffer` value object in `section-2d-line-buffer.ts`. None of those own a shared GPU resource: the two pipelines, the bind-group layout, the bind group and the uniform buffer stay owned by `Section2DOverlayRenderer` and are passed to a draw rather than held. The public API is unchanged.

  Also fixes three defects the split surfaced, all pre-existing:

  - **Every overlay draw in a frame shared one uniform record.** The cut cap and the five world-space line families are encoded into one render pass, and each wrote byte 0 of the same 160-byte buffer. `queue.writeBuffer` is a queue operation applied before the command buffer executes, so the last write won and every draw read it: the clash-overlap box's colour bled onto the annotation, alignment, grid and DXF overlays, and the cut cap lost its fill colour and hatch to the zeroed cap-style tail a line draw writes. Each draw site now owns a slot in the buffer, addressed by a dynamic bind-group offset sized to the device's `minUniformBufferOffsetAlignment`.
  - **A line-list array that was not a whole number of segments produced a fractional vertex count**, which is a WebGPU validation error that fails the whole command buffer — taking every other overlay in the pass with it. Uploads now truncate to complete segments.
  - **`Section2DOverlayRenderer.dispose()` did not release the clash-overlap-box vertex buffer** ([#1277](https://github.com/LTplus-AG/ifc-lite/issues/1277) added the sixth line family and never wired it into disposal), leaking it on every renderer teardown.

  The brick hatch's band parity uses a signed comparison, so it stays correct if the pattern is ever evaluated at a negative coordinate.

- Updated dependencies [[`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd), [`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831), [`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd), [`8bddeca`](https://github.com/LTplus-AG/ifc-lite/commit/8bddeca78313c6a2575e46975471055982389f12), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328)]:
  - @ifc-lite/geometry@3.8.0

## 1.43.0

### Minor Changes

- [#2172](https://github.com/LTplus-AG/ifc-lite/pull/2172) [`ef2accf`](https://github.com/LTplus-AG/ifc-lite/commit/ef2accf9bde98e0e5dd9fcb56a1b82d385f604ff) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Model-tagged instanced-template storage in `Scene`. `InstancedTemplateGPU` now carries a `modelIndex`, `addInstancedShard(device, shard, modelIndex = 0)` takes the owning model, and the new `removeInstancedTemplatesForModel(modelIndex)` frees exactly that model's GPU buffers and occurrences. Template slots are stable — a removal blanks its slots instead of splicing, so no other model's `templateIndex` shifts — and `getInstancedModelIndices()` reports which models hold templates. `getResidentGpuBytes()` counts live templates only.

  Also fixes a latent slot misalignment: after `releaseGeometryData()` a subsequently uploaded shard's CPU template landed at CPU index 0 instead of its GPU slot, so CPU consumers (raycast / measure / section / export) could read a different template's triangles than the occurrence named.

  Behaviour is unchanged for existing callers (`modelIndex` defaults to 0 and the single `addInstancedShard` call site does not pass one).

- [#2423](https://github.com/LTplus-AG/ifc-lite/pull/2423) [`f9f5fb7`](https://github.com/LTplus-AG/ifc-lite/commit/f9f5fb701ea0ace55a68c7d53085774052ee8995) Thanks [@louistrue](https://github.com/louistrue)! - Give the encode region the same device-loss discrimination as the rest of the frame, and report a viewport that degrades without recovering.

  `render()`'s outer catch already told a synchronous device loss (a `DOMException`) apart from host memory pressure on a live device (a `RangeError`). The frame body's own catch — covering encoder work, the render passes and `submit` — did not, so a device that died after `getCurrentTexture()` had succeeded degraded quietly forever: no latch, no `onDeviceLost`, and no re-requested frame. Both catches now run one shared policy.

  Adds `Renderer.onPersistentRenderDegradation(listener)` and the exported `RenderDegradationInfo` type: fired once per renderer when frames have degraded _consecutively_ well past the transient-retry budget, so a wedged viewport can be surfaced to the user and to error tracking by the host. Any frame that completes resets the run, so a session that failed occasionally and recovered every time never reports. The renderer itself files no telemetry.

### Patch Changes

- [#2450](https://github.com/LTplus-AG/ifc-lite/pull/2450) [`341901f`](https://github.com/LTplus-AG/ifc-lite/commit/341901f94c7ae16cb6b2e34542ee2958f1a9ae95) Thanks [@louistrue](https://github.com/louistrue)! - Fix a camera pose that made the entire view-projection matrix NaN, so the viewport rendered nothing.

  `MathUtils.lookAt` had no degenerate-up guard: when the view direction is parallel to `up`, `cross(up, viewDir)` is exactly zero and normalizing it wrote NaN into all sixteen components. Nothing threw — the viewport just went blank. It now substitutes an up hint that carries real orientation, and likewise returns a finite matrix when `up` is zero-length, when `eye` coincides with `target`, and when any input coordinate is non-finite (a malformed viewpoint read from a file reaches the public camera setters unvalidated). The camera's own near/far derivation is guarded the same way, in both projection modes. So are the other three values feeding the projection matrix — the orthographic half-height, the field of view and the aspect ratio — whose existing clamps did not in fact reject a malformed value: `Math.max`/`Math.min` propagate NaN, so `Math.max(0.01, NaN)` is `NaN`, not the floor. Each of those setters now keeps its last usable value instead, which also stops a NaN leaking back out through `getOrthoSize()` / `getFOV()` into a saved viewpoint, and the orthographic half-height is additionally guarded where the projection matrix reads it, since the zoom and the animator write it without going through the setter. Well-conditioned poses are byte-identical to before.

  Three routes reached that pose. The load-path one needed a second fix: `pickFitPolicy`'s linear branch applied its 20-degree downward tilt around world Y, the same axis it was tilting _from_, so for a Y-dominant bounding box the tilt cancelled and the view direction came back exactly parallel to the policy's own up vector. Any tall thin model past the linear gates (aspect > 50, longest >= 100 m) — a mast, chimney, shaft, lift core or turbine tower — auto-fitted to a dead viewport with no user action. Those now tilt away from a genuinely perpendicular axis. The other two routes, an exact overhead pose via `setPosition`/`setTarget` and an externally authored BCF viewpoint restore, are covered by the `lookAt` guard.

  No exported surface change: every function keeps its signature, and only degenerate inputs behave differently.

- [#2239](https://github.com/LTplus-AG/ifc-lite/pull/2239) [`d4d980b`](https://github.com/LTplus-AG/ifc-lite/commit/d4d980bc3847ae94bfb043f447cb893b43d48077) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `Scene.removeInstancedTemplatesForModel` leaving stale cached bounding boxes behind ([#2073](https://github.com/LTplus-AG/ifc-lite/issues/2073)).

  The method already freed a model's GPU-instanced templates and pruned `instancedEntityMap`, but never touched the `boundingBoxes` cache it also feeds. For an id whose occurrences were entirely in the removed model (instanced-only), the cached world AABB lingered after the geometry was gone, so `getEntityBoundingBox()` kept returning a box for nothing and the released-geometry bounding-box raycast could still pick an element with no remaining mesh. For an id shared across models (occurrences in more than one), the cached box is a union built at upload time, so pruning only the removed model's occurrences left the box sized for occurrences that no longer exist.

  An id that also owns flat (non-instanced) geometry is unaffected: that mixed case is owned by `removeMeshesForEntity`'s flat-removal path, which already clears the cache on its own schedule.

  `removeInstancedTemplatesForModel` has no caller yet (step 1 of the [#2073](https://github.com/LTplus-AG/ifc-lite/issues/2073)/[#1912](https://github.com/LTplus-AG/ifc-lite/issues/1912) fix); this closes the gap before step 2 wires it up.

- [#2258](https://github.com/LTplus-AG/ifc-lite/pull/2258) [`e47a8f0`](https://github.com/LTplus-AG/ifc-lite/commit/e47a8f0f56800af1d6cbee3d63dfe9b106c9b343) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `Scene.clearFlatGeometry()`: resets flat/batched geometry (meshes, batches, buckets, textured meshes, colour overlays, streaming state) without destroying GPU-instanced templates. `Scene.clear()` is unchanged (still a full reset — flat geometry AND instanced templates) but is now implemented as `destroyAllInstancedTemplates()` + `clearFlatGeometry()` internally.

  This exists so a caller that reshapes the scene (a visibility toggle, an in-place content mutation, a federated model add) while at least one model is still present can retain that model's instanced geometry instead of losing it permanently — nothing re-uploads GPU-instanced templates once they're destroyed, since the instancing shard bytes are dropped after their one-time drain. Pair `clearFlatGeometry()` with `removeInstancedTemplatesForModel()` for any model that did NOT survive the reshape, to keep the invariant that only present models' instanced geometry stays visible.

  `clearFlatGeometry()` also stops unconditionally clearing `boundingBoxes`: an id with a surviving instanced occurrence keeps its cached box (needed for raycast/measure to keep working on retained geometry); an id with no surviving occurrence anywhere (flat or instanced) still has its box dropped, matching the previous behaviour for pure flat geometry.

- [#2350](https://github.com/LTplus-AG/ifc-lite/pull/2350) [`2618511`](https://github.com/LTplus-AG/ifc-lite/commit/26185118071131a995b2d6a7e9f83bf1c9d578e4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `Scene.finalizeStreamingAsync` (the time-sliced twin of the synchronous streaming finalize, used for large/streamed models) so a mid-rebuild GPU failure — e.g. `createBuffer` OOM — no longer corrupts scene state.

  The chunked rebuild runs across `setTimeout` continuations. A throw inside a later chunk is a separate macrotask, so it was never caught by anything and silently became an unhandled exception: the returned promise stayed unsettled forever, `finalizeInProgress` stayed stuck `true`, `streamingFragments` had already been emptied by the synchronous preamble with no way back, a live `partialBatchCache` entry (backing an active hide/isolate view) had already been destroyed before the rebuild could fail, and `pendingBatchKeys`/`streamingFragments` being cleared unconditionally defeated `releaseGeometryData`'s in-flight guard, letting it run concurrently and further corrupt GPU state.

  The synchronous preamble and every chunked continuation now run under their own `try/catch` that mirrors `finalizeStreamingInner`'s existing contract: on failure, restore the previous `streamingFragments`/`batchedMeshes`, free only the GPU resources this attempt created (not anything still being rendered), leave partial-batch caches alone (they are only dropped once the rebuild has actually succeeded), always clear `finalizeInProgress`, and reject the returned promise so callers can observe the failure.

  Freeing what the attempt created is only half of the restore: the rebuild publishes each new batch into its owning bucket (`bucket.batchedMesh`) as it goes, so freeing those batches while the bucket map still referenced them would have left a dangling pointer — the next bucket-driven access (residency restore, recolour, partial-batch build) touching destroyed GPU resources, surfacing as a device-lost or validation error far from the original failure. Each created batch is now tracked together with its owning bucket and the value it displaced, and the rollback restores that value on the bucket before freeing the batch: `null` for the buckets this attempt built, and the previous shell for a carried cold bucket that a re-grouped mesh landed in — which the restored `batchedMeshes` still holds and which must not be dropped.

- [#2439](https://github.com/LTplus-AG/ifc-lite/pull/2439) [`acdddd9`](https://github.com/LTplus-AG/ifc-lite/commit/acdddd91b205d83374e2f820fcfe17db1c9abc4d) Thanks [@louistrue](https://github.com/louistrue)! - Internal file split: move the overlay layer and the per-frame section-plane resolution out of `index.ts`, which was 3946 lines against the ~400-line house rule (issue [#2425](https://github.com/LTplus-AG/ifc-lite/issues/2425)).

  - `renderer-overlays.ts` (`RendererOverlays`) now owns the section-plane gizmo, the 2D section drawing / cut cap, and the standalone 3D line overlays (IfcAnnotation lines, IfcAlignment centrelines, IfcGridAxis, the DXF reference layer, and the focused clash's box / contact lines). They were already one unit in everything but location: created together in `init()`, destroyed together in `destroy()`, drawn consecutively at the tail of the render pass.
  - `renderer-symbolic-overlays.ts` (`SymbolicOverlays`) owns the symbolic fill + text pipelines, which are a genuinely separate pair of GPU objects sharing no state with the `Section2DOverlayRenderer` behind the cap and the line layers. `RendererOverlays` composes it and keeps the draw order, which is the one thing the two families share.
  - `render-section-plane.ts` (`resolveSectionPlaneFrame`) owns the per-frame clip-plane resolution: the bounds aggregation the section slider is expressed in, the terrain-clip and explicit-plane branches, and the one-shot diagnostic.

  `index.ts` goes 3946 -> 3499 lines.

  **No behaviour change and no public API change.** Every moved method keeps a one-line delegate on `Renderer`, so the exported surface is byte-identical — `scripts/api-surface.json` needs no update. The move was verified against `main` by normalised diff (indentation, comments and the `this.` prefix stripped): the section-plane body, the overlay draw body, the upload facade and the camera-basis math all compare identical, and the nine-call overlay draw sequence is unchanged. The renderer suite stays at 494 tests with the same 111 suites.

  This is a `patch` because consumers do receive different built code even though nothing they can call has changed.

- [#2430](https://github.com/LTplus-AG/ifc-lite/pull/2430) [`641530e`](https://github.com/LTplus-AG/ifc-lite/commit/641530e73c73bda24b6dc69d3a9fd8910ee16ec8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Give the renderer's scene AABB a single owner.

  `Renderer.modelBounds` was a private field written from four unrelated
  concerns — point-cloud upload (`recomputeModelBounds` /
  `expandModelBoundsForPointClouds`), mesh load (`updateModelBounds`), the
  annotation and alignment overlay uploads (`expandModelBoundsWithFlatVertices`),
  and the public `setModelBounds()` — and read by fit-to-view, `getDiagnostics()`
  and the section-plane range. Every bounds-mutating method reached into that
  field, which is why the point-cloud and 3D-overlay surfaces could not be lifted
  out of `index.ts`.

  The value now lives in `ModelBoundsTracker`, which pulls its two inputs (mesh
  bounds, point-cloud bounds) through injected accessors. No behaviour change:
  the tracker deliberately does not notify the camera, because the call sites do
  not all push under the same policy — the point-cloud paths push
  unconditionally (so an emptied scene clears the camera's bounds), the overlay
  paths push only when the value is non-null, the public `setModelBounds()` does
  not push at all, and the section-plane branch of `render()` pushes a separate
  wrapper object. The mutate-then-`setSceneBounds` pairing therefore stays where
  it was, kept atomic by the caller.

  No public API change; `index.ts` drops 117 lines.

- [#2376](https://github.com/LTplus-AG/ifc-lite/pull/2376) [`858fd6b`](https://github.com/LTplus-AG/ifc-lite/commit/858fd6bb0c92140bf6c3752cdc37e705e8202425) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a GPU buffer leak on two paired-allocation paths where a throw on the second `createBuffer` orphaned the first, already-created buffer.

  `appendPointSubBuffer` (point cloud chunk upload) creates a `vertexBuffer` then a `deviationBuffer`; if the second allocation throws (e.g. out of memory — the exact scenario `appendChunkToNode` splits large uploads to survive), the `vertexBuffer` was created and written but never referenced again and never destroyed. `DeviationPipeline.uploadBvh` has the same shape with `nodeBuf` then `triBuf`. Both sites now destroy the first buffer before the error propagates.

  No change to the success path.

- [#2451](https://github.com/LTplus-AG/ifc-lite/pull/2451) [`c589d5a`](https://github.com/LTplus-AG/ifc-lite/commit/c589d5af185d25efc20ec56b8f97849e2a20de7e) Thanks [@louistrue](https://github.com/louistrue)! - Section and lifecycle fixes in the renderer, covering issues [#2447](https://github.com/LTplus-AG/ifc-lite/issues/2447), [#2442](https://github.com/LTplus-AG/ifc-lite/issues/2442) and [#2448](https://github.com/LTplus-AG/ifc-lite/issues/2448). No exported surface changes.

  - Fix the section slider's distance range on a rotated building ([#2447](https://github.com/LTplus-AG/ifc-lite/issues/2447)). The shader clips on `dot(worldPos, normal) = distance`, but the cardinal-axis branch read its range off one axis of the model AABB — the same quantity only while the normal IS that unit axis. With a non-zero `buildingRotation` the slider therefore travelled a shorter span than the model occupies along the direction it cuts, leaving a wedge at each end that the plane could never reach (a 40 x 10 x 20 bbox cut on `side` at 45 degrees spanned -20..20 where the true extent is -21.213..21.213). The range is now the min/max of `dot(corner, normal)` over the eight bbox corners, which collapses to the plain axis extent bit-for-bit when the normal is a unit axis, so unrotated models are unchanged. The `min`/`max` storey override arrives in axis-aligned elevation units and is now honoured only while the resolved normal is still the positive unit axis it is expressed along (every unrotated model, and `axis: 'down'` at any rotation) rather than being compared against a distance along a tilted normal. `uploadSection2DOverlay` shares the same range function, passing the un-rotated axis normal on purpose: its `planePosition` is a world axis coordinate that the 2D-to-3D lift and the upstream cut both depend on, not a plane distance.

  - Reject non-finite explicit section planes ([#2442](https://github.com/LTplus-AG/ifc-lite/issues/2442)). `SectionPlane.normal` / `.distance` are caller-supplied, but only `distance` was checked for finiteness; an `Infinity` component passed the `len > 1e-6` test and wrote `normal = [NaN, NaN, NaN]` into both the shader's clip uniform and the GPU pick's plane. All three components must now be finite, and the computed length must be finite as well as non-degenerate (a finite `1e200` still squares to `Infinity`). Bad input degrades to the cardinal-axis preset instead of propagating.

  - Reject a non-finite `buildingRotation` too ([#2442](https://github.com/LTplus-AG/ifc-lite/issues/2442)). The cardinal-axis branch rotated its normal whenever the angle was neither `undefined` nor `0`, and `Math.cos` is `NaN` for both `NaN` and `Infinity`, so a non-finite angle produced a `NaN` normal and a `NaN` clip distance — the same failure as above on the model-derived sibling input. The angle is not authored by the caller: it is the Z-rotation of the resolved `IfcSite` placement, and a malformed placement direction whose components overflow to `Infinity` normalises to a `NaN` matrix, so `atan2(NaN, NaN)` = `NaN` is what the pre-pass emits and nothing between there and `RenderOptions` filters it. A non-finite angle now degrades to no rotation; finite angles are unchanged.

  - `uploadSection2DOverlay` / `clearSection2DOverlay` now `requestRender()` on every path that changes overlay geometry, including the custom-plane path ([#2442](https://github.com/LTplus-AG/ifc-lite/issues/2442)). Rendering is dirty-flag gated, so a section drawing uploaded or cleared while nothing else dirtied the frame did not appear or disappear until an unrelated interaction drove one.

  - `Renderer.init()` releases the previous init's GPU objects instead of orphaning them ([#2448](https://github.com/LTplus-AG/ifc-lite/issues/2448)). The method's own comment advertises a `destroy()` + `init()` re-init flow, and the obvious device-loss auto-recovery is to call `init()` on the live instance — which leaked two render pipelines, the picker, the post-processor, the point-cloud and deviation pipelines, the EDL pass and the overlay layer's glyph atlas (the `SymbolicTextPipeline` that owns it) per recovery. A first `init()` still destroys nothing.

  - Overlapping `Renderer.init()` calls are serialised ([#2448](https://github.com/LTplus-AG/ifc-lite/issues/2448)). The release above keys on `pipeline`, which only marks a COMPLETED init, so while the first call was awaiting its device the field was still null and a second call walked past the guard — both then allocated a full set of GPU objects and orphaned the first, the very leak the guard closes. `init()` now queues, so the second call waits for the first to settle and then runs in full; a rejected init does not block later ones, and callers still see the rejection.

- [#2283](https://github.com/LTplus-AG/ifc-lite/pull/2283) [`6668c66`](https://github.com/LTplus-AG/ifc-lite/commit/6668c66f02542cfb31e9c9c679e0c80f9a3abc40) Thanks [@louistrue](https://github.com/louistrue)! - Contain a synchronous GPU device loss inside `render()`.

  Safari 26.5 reports device loss by throwing `InvalidStateError` from the next
  GPU call rather than (or long before) resolving `device.lost`. The frame's
  canvas-resize branch calls `RenderPipeline.resize()` outside the inner
  try/catch, so that throw escaped `render()` entirely: the host's animation loop
  never reached its tail `requestAnimationFrame`, and the viewport froze
  permanently with an uncaught exception and no `onDeviceLost` notification.

  `render()` now never throws, and what a throw MEANS depends on its type:

  - a `DOMException` is the device reporting its own death. It latches the same
    `deviceLost` state the async `device.lost` promise would — later frames
    degrade to quiet skips, `isDeviceLost()` reports true, and `onDeviceLost`
    listeners fire once with `reason: 'render-exception'`.
  - anything else costs only that frame. A `RangeError` from a buffer the host
    cannot allocate ("createBuffer failed, size (…) is too large … when
    mappedAtCreation == true") happens on a perfectly live device under memory
    pressure, and is reachable from capture frames
    (`restoreEvictedForCapture`). Latching there would kill the viewport for a
    failure whose blast radius should be one export, so instead the swap-chain
    config is invalidated, the failure is counted in `getDiagnostics()`, and the
    frame is re-requested so rendering actually resumes.

  That re-request matters: hosts consume the dirty flag before calling `render()`,
  so a failed frame has already spent its request and an idle viewer would
  otherwise stay on the stale frame until the user next interacted. It is bounded
  (three consecutive degraded frames) and reset by any frame that completes, so a
  persistently failing path cannot self-perpetuate a throwing frame every tick.

  `onDeviceLost` also replays to a listener that subscribes after the loss has
  already latched, so a loss during `init()` still reaches the host.

- Updated dependencies [[`d89960a`](https://github.com/LTplus-AG/ifc-lite/commit/d89960aaab08387fbd2307c0f238bd112c684933)]:
  - @ifc-lite/geometry@3.7.1

## 1.42.0

### Minor Changes

- [#2114](https://github.com/LTplus-AG/ifc-lite/pull/2114) [`58f0473`](https://github.com/LTplus-AG/ifc-lite/commit/58f0473b792e6bd29b42f16bac41fc398ecb600d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add a 3D DXF reference-layer overlay to the WebGPU renderer: `uploadDxfLines3D` / `clearDxfLines3D` upload a flat `[x,y,z,x,y,z,...]` line-list (mirroring the existing `uploadGridLines3D`/`uploadAlignmentLines3D` pattern — a dedicated buffer, drawn through the shared reference-overlay line pipeline and colour) and render it alongside the grid/alignment/annotation overlays.

  Follow-up to the viewer's DXF import feature (issue [#1782](https://github.com/LTplus-AG/ifc-lite/issues/1782)/[#1929](https://github.com/LTplus-AG/ifc-lite/issues/1929)), which only ever rendered the imported DXF as a 2D drawing-panel underlay. Issue [#2043](https://github.com/LTplus-AG/ifc-lite/issues/2043) adds a 3D viewport toggle for the same DXF data (`apps/viewer`'s `DxfUnderlayPanel`, private package, no changeset needed for that half); this changeset covers the new renderer API those toggles call into.

  Only line paths (walls/boundaries) are lifted to 3D in this iteration — DXF fills/hatches and text labels are not yet rendered in the 3D scene, and per-DXF-layer colour is not carried through (the 3D overlay shares one colour with the grid/alignment/annotation line family, same as those already do among themselves).

### Patch Changes

- Updated dependencies [[`2c47277`](https://github.com/LTplus-AG/ifc-lite/commit/2c47277ee6dfbd9779eb4948d1f2e7b0ea61d00e), [`5371d7d`](https://github.com/LTplus-AG/ifc-lite/commit/5371d7def2671f6568c838879b8be058bb6247c9), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47), [`0ceb99a`](https://github.com/LTplus-AG/ifc-lite/commit/0ceb99a36125a2dfc8775e762d9f4f9ddb69d733), [`a77fbd1`](https://github.com/LTplus-AG/ifc-lite/commit/a77fbd1f4c52a5d13bd51fe37a70d306315df7fa), [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9)]:
  - @ifc-lite/geometry@3.7.0
  - @ifc-lite/spatial@1.14.13

## 1.41.1

### Patch Changes

- [#1974](https://github.com/LTplus-AG/ifc-lite/pull/1974) [`4af7d75`](https://github.com/LTplus-AG/ifc-lite/commit/4af7d7590759bbcc7a39b0b48f06f980bb57414b) Thanks [@louistrue](https://github.com/louistrue)! - Fix textured face sets rendering collapsed toward the world origin ([#1973](https://github.com/LTplus-AG/ifc-lite/issues/1973)).

  `transform_mesh_world_framed` (on by default for wasm) stores each element's vertices relative to a per-element `MeshData.origin`, keeping the world magnitude out of f32 so building-scale coordinates can't collapse adjacent vertices into degenerate fans. The contract downstream is `world = origin + position`.

  The batch path honours it — `mergeGeometry` folds `origin` into the shared frame and draws with `translate(sharedFrameOrigin)`. The textured sub-pass hard-zeroed its model translation, so every textured mesh drew offset by `-origin`. On a typical textured export that is metres: on the reported model, 107 of 109 meshes are textured and every one of them has a non-zero origin, up to ~19 m. The whole model rendered as a crushed heap around the origin. CPU picking uses the correctly placed geometry, so clicking a visible texture selected nothing.

  The zeroing was correct when written: the [#961](https://github.com/LTplus-AG/ifc-lite/issues/961) orphan type-geometry path runs `transform_mesh_local`, which leaves positions absolute and `origin` at zero. [#1793](https://github.com/LTplus-AG/ifc-lite/issues/1793) then added the occurrence path (a `Body` textured `IfcTriangulatedFaceSet`, which is what real exporters write) via `apply_submesh_placement` → `transform_mesh_world`, producing local-frame positions and a non-zero origin — and the textured pass was not updated for it.

  `TexturedMesh` now carries `origin`, applied as the draw's model translation. Interleaved vertex positions stay local: folding the world magnitude back into f32 vertex data would defeat the local frame this origin exists to provide. Both cases are covered — `origin == 0` for the orphan path is a no-op, `origin != 0` for occurrences is the fix.

## 1.41.0

### Minor Changes

- [#1928](https://github.com/LTplus-AG/ifc-lite/pull/1928) [`193cecb`](https://github.com/LTplus-AG/ifc-lite/commit/193cecbfd4bf39384337231d8213842bfef09c0d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix rectangle select returning nothing on batched models. `PickingManager.pickRect` passed `Scene.getMeshes()` straight to the GPU pick pass, but batched geometry lives in `batchedMeshes` and never reaches that list, so Ctrl+drag deterministically produced an empty selection — reproducible at 8 meshes, not just on large models.

  `pickRect` now takes the same route as `pick()`: hydrate the missing individual meshes when that fits the pick-mesh budget, otherwise fall back to CPU. The hydrate-or-fall-back decision both paths share is now a single code path, so they cannot drift again.

  Adds `Scene.selectRect(...)`, the rectangle counterpart of `Scene.raycast(...)`, for the CPU fallback used when geometry data has been released or hydration would exceed the budget. Boxes are clipped against the near and far planes before projecting, so an element crossing the camera plane — the floor, ceiling and surrounding walls whenever you stand inside a model, which is exactly the population this path serves — contributes only its actually-visible screen extent rather than its full projected bounds.

  Three divergences from the pixel-exact GPU pass remain, all of them over-selecting:

  - Bounding-box granularity, so a rect covering only empty space inside an element's bounds still selects it.
  - No depth test, so it selects through occlusion, where the GPU rect pass only ever sees front-most fragments.
  - Whole-box section-plane and crop-box filtering: the CPU path skips an entity only when nothing of its box could be visible, whereas the pick shader discards per fragment, so a rect over the sectioned-away half of a box still selects it.

  Hidden and isolation filtering do apply, per entity, exactly as on the GPU path.

  Point clouds keep working on this path: splats render into the pick pass whether or not per-element mesh buffers were hydrated, so the CPU branch still runs a point-only GPU pass and unions its hits into the bounding-box result. Those point hits carry the section plane (the point picker clips on it) but not the crop box, and not the hidden/isolated sets — unchanged from the existing GPU rect pass, which has never filtered point nodes by those sets. If that point pass fails at readback, the rectangle select degrades to the bounding-box hits and logs, rather than failing outright.

  Closes [#1904](https://github.com/LTplus-AG/ifc-lite/issues/1904).

## 1.40.0

### Minor Changes

- [#1878](https://github.com/LTplus-AG/ifc-lite/pull/1878) [`653a685`](https://github.com/LTplus-AG/ifc-lite/commit/653a685625bda0c983a3123dda73e0d009529f4b) Thanks [@louistrue](https://github.com/louistrue)! - Add IfcMapConversion alignment support for georeferenced point clouds (issue [#1804](https://github.com/LTplus-AG/ifc-lite/issues/1804)).

  `@ifc-lite/pointcloud`: `decodeLasPoints`, `LasStreamingSource`, `LazStreamingSource`, `streamPointCloud`, and the decode-worker protocol all gain an optional `originOffset` (native X/Y/Z) that is subtracted from each decoded LAS/LAZ coordinate in f64, before it is narrowed to f32. Georeferenced scans carry absolute map coordinates (~1e6-1e7 m); narrowing those to f32 first quantises to ~0.5-1 m before any alignment math sees them, defeating sub-metre alignment with an IFC model. All new fields are optional and additive — omitting them reproduces prior behaviour byte-for-byte.

  `@ifc-lite/renderer`: `PointCloudNode` gains an optional per-asset `model` matrix (column-major, 16 floats), consumed by `writePointCloudUniforms` and settable via `PointCloudRenderer.setAssetTransform` / `Renderer.setPointCloudTransform`. Defaults to identity when absent, so existing point-cloud rendering is unchanged; this is the hook the viewer uses to toggle `IfcMapConversion` alignment on/off without re-streaming the scan. The matrix is honoured consistently across the whole point-cloud surface: `PointCloudRenderer.getBounds()` reports world-space (matrix-folded) extents (height-ramp colouring and scene framing agree with where points render), `Renderer.setPointCloudTransform` re-derives the scene bounds, and the BIM↔scan deviation compute pass transforms each point by the same matrix before its closest-triangle query, so deviations are measured in the frame the user sees.

- [#1875](https://github.com/LTplus-AG/ifc-lite/pull/1875) [`33a83dc`](https://github.com/LTplus-AG/ifc-lite/commit/33a83dc61ce6ba1fc3a75869c96ed7afbeb1340f) Thanks [@louistrue](https://github.com/louistrue)! - Measure tool now snaps to real point-cloud (LAS/LAZ/E57/PLY/PCD, streamed or
  inline IFCx) points, not just IFC mesh geometry ([#1860](https://github.com/LTplus-AG/ifc-lite/issues/1860)).

  Each point-cloud asset builds a CPU spatial index (`PointCloudSpatialIndex`,
  internal) incrementally as chunks stream in, since the GPU vertex buffer
  upload otherwise discards positions. `RaycastEngine.raycastSceneMagnetic`
  (used by the measure tool) now queries this index alongside the existing
  mesh raycast. A scan point never hides behind a mesh surface in front of
  it, and it only overrides an existing mesh vertex/edge/face snap when it
  is meaningfully in front of that surface (beyond its own screen-space
  tolerance) — so a scan draped over its as-designed model cannot steal
  intended vertex snaps via capture noise, while a cloud on its own (no
  mesh loaded at all) is fully pickable. Points of LAS classes hidden via
  the class visibility mask are not snappable. The index is disposed with
  its owning `PointCloudNode`, mirroring the existing GPU-buffer teardown.

  Point snapping respects the caller's snap configuration: with every mesh
  snap kind disabled (the viewer's snap toggle OFF) scan points are not
  grabbed either, and an explicit `SnapOptions.snapToPointClouds` overrides
  that default in either direction. The snap tolerance is camera-aware —
  linear in ray depth under perspective, constant under orthographic
  projection.

  Additive API: `SnapType.POINT_CLOUD` on the exported `SnapType` enum, and
  the optional `SnapOptions.snapToPointClouds` flag.

### Patch Changes

- [#1889](https://github.com/LTplus-AG/ifc-lite/pull/1889) [`a58feb3`](https://github.com/LTplus-AG/ifc-lite/commit/a58feb3d193106e79598f764deb01e6559bf2e61) Thanks [@louistrue](https://github.com/louistrue)! - Fold each point cloud's render transform into ray snap queries.

  The spatial index behind measure-tool point snapping stores raw decoder
  positions, while an aligned (georeferenced) asset is drawn through its
  per-asset model matrix. Snapping therefore returned pre-alignment
  coordinates: a measurement landed where the point used to be, not where it
  is drawn. The query now rewrites the ray into each node's local frame and
  converts distances and hit positions back to world space, so snapping
  agrees with the rendering. Unaligned clouds take an unchanged fast path.

- [#1883](https://github.com/LTplus-AG/ifc-lite/pull/1883) [`b23a173`](https://github.com/LTplus-AG/ifc-lite/commit/b23a173775785eea179d7c243948bb86401920f4) Thanks [@louistrue](https://github.com/louistrue)! - Report LAS/LAZ streaming bounds in the frame the points are actually emitted
  in, and single-source the point-cloud model-matrix guard.

  `LasStreamingSource`/`LazStreamingSource` returned the raw `header.bbox` while
  every decoded point has `originOffset` subtracted first, leaving bounds and
  points off by the full offset — at map magnitudes that misdirects scene
  framing, culling and the height-ramp colour range. Both sources now translate
  through the shared `bboxInDecodedFrame` helper.

  `transformAabb` and `writePointCloudUniforms` also carried separate 4x4
  validity checks, neither rejecting non-finite entries; both now share
  `isUsableModelMatrix`, so a degenerate matrix falls back to identity in both
  consumers rather than in only one.

- [#1856](https://github.com/LTplus-AG/ifc-lite/pull/1856) [`319486c`](https://github.com/LTplus-AG/ifc-lite/commit/319486c1ca4fccf7ad3d5ea8187af5c361201131) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.getGPUDevice()` now returns `null` once the GPU device has been lost,
  instead of handing back a zombie device.

  A lost device is not torn down: `WebGPUDevice.destroy()` is the only thing that
  nulls the handle, and it is never called for an involuntary loss (Windows TDR,
  GPU-process crash, driver reset). `isInitialized()` therefore stayed `true` and
  the accessor kept returning the dead `GPUDevice`, so callers went on calling
  `createBuffer()` on it — throwing a `RangeError`, and bypassing both
  `render()`'s own `deviceLost` guard and every `onDeviceLost` listener.

  Returning `null` routes into the `if (!device) return` check that call sites
  already have, so a lost device degrades to "stop uploading" rather than an
  uncaught throw. `isDeviceLost()` / `onDeviceLost()` are unchanged and remain the
  recovery contract.

  `finalizeStreaming()` is now rollback-safe. It detaches the old fragments and
  batches before the replacement GPU buffers exist, so a `createBuffer` failure
  part-way through the rebuild left the scene rendering a half-built — often
  empty — array. Callers that contain the throw to keep the canvas alive would
  therefore have turned a crash into a silently blank model. On failure the
  previous drawables are restored (their GPU resources are still live, since the
  destroy step never runs) and the error is rethrown for the caller to handle.
  Batches the failed attempt had already created are freed, while anything that
  predates it — including cold shells aliased into both the old and the new array
  — is left alone.

- [#1917](https://github.com/LTplus-AG/ifc-lite/pull/1917) [`19dc013`](https://github.com/LTplus-AG/ifc-lite/commit/19dc013d66bd96a8ad7b7a01f9c495c829d4ba8b) Thanks [@louistrue](https://github.com/louistrue)! - `Renderer.pick()` / `pickRect()` no longer drive a destroyed or lost GPU device.

  `render()` and `getGPUDevice()` both early-return once the device is gone; the
  pick path skipped that contract entirely. A pick is a full GPU round trip that
  ends in a `mapAsync` readback, so on a dead device the readback rejects with
  `AbortError: Failed to execute 'mapAsync' on 'GPUBuffer': A valid external
Instance reference no longer exists.` Nothing on the pick path is in a position
  to handle it — the DOM click/contextmenu listeners that reach it are `async`
  functions whose promise nobody awaits — so it escaped as an unhandled
  rejection. And because the picker stayed dead, this was not a one-shot teardown
  race: it fired again on every subsequent click at a frozen viewport.

  `pick()` now resolves `null` and `pickRect()` an empty set once
  `isDeviceLost()` is true or the device is uninitialised, mirroring how
  `render()` degrades to skipping the frame. The GPU call is never issued, so no
  error is being hidden — consumers that want to react to the loss still
  subscribe to `onDeviceLost()`.

  The entry guard cannot close the window between `queue.submit()` and the map
  settling: a pick that was legal when it started is still aborted if the canvas
  unmounts, the model reloads (`Renderer.destroy()` ends in `device.destroy()`)
  or the driver resets while the readback is in flight — same `AbortError`, same
  escaping rejection. `Picker` now treats an `AbortError` from its own readback
  as "the device went away" and degrades to no hit. Only `AbortError` is caught:
  a validation fault rejects with `OperationError` and still propagates.

  Two supporting leaks are closed: `Renderer.destroy()` now also clears the
  picker reference held by the internal picking manager (it previously nulled
  only its own, leaving the manager pointing at a destroyed picker), and `Picker`
  — a public export usable standalone — now honours its own `destroyed` flag in
  `pick()` / `pickRect()` instead of only in `destroy()`.

- Updated dependencies [[`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336), [`3dc3eb5`](https://github.com/LTplus-AG/ifc-lite/commit/3dc3eb56bd372ddd0e317347db1cad888dffd609)]:
  - @ifc-lite/geometry@3.5.0

## 1.39.0

### Minor Changes

- [#1793](https://github.com/LTplus-AG/ifc-lite/pull/1793) [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC4 `IfcImageTexture` surface textures from `.ifcZIP` containers ([#1781](https://github.com/LTplus-AG/ifc-lite/issues/1781)).

  - parser: new `unwrapIfcZipWithResources` surfaces sibling raster images (the files `IfcImageTexture.URLReference` points at) alongside the model entry, keyed by lowercased basename; `unwrapIfcZip` is unchanged.
  - geometry/wasm: `IfcImageTexture` now resolves to a lightweight reference (`textureId` = the `IfcSurfaceTexture` express id, URL, repeat flags) instead of being dropped — the host decodes the image once per id, so a 4096² JPEG shared by dozens of face sets is decoded and uploaded exactly once. `IfcIndexedTriangleTextureMap` with a null `TexCoordIndex` (the SketchUp IFC Manager export shape) now maps UVs 1:1 with the face set's coordinates per spec. Textured face sets on ORDINARY occurrences (direct `Body` items, not just type-product representation maps) now carry UVs + texture through the sub-mesh path, and blob/pixel texture decodes are Arc-shared instead of cloned per face set.
  - renderer: textured meshes with an external image reference render through the existing WebGPU textured pipeline via a refcounted shared-texture registry (one GPU texture per `textureId`, uploaded from the viewer-decoded `ImageBitmap`); per-mesh [#961](https://github.com/LTplus-AG/ifc-lite/issues/961) blob/pixel uploads are unchanged.
  - viewer: `.ifcZIP` loads decode sibling images with `createImageBitmap` and attach them to arriving meshes; textured models skip the binary geometry cache (which cannot persist textures yet) instead of silently losing textures on the second open.

- [#1789](https://github.com/LTplus-AG/ifc-lite/pull/1789) [`7dcf3e1`](https://github.com/LTplus-AG/ifc-lite/commit/7dcf3e1e33101c694f0acc74aa77cf07770c63c5) Thanks [@louistrue](https://github.com/louistrue)! - Point cloud classification toggles ([#1783](https://github.com/LTplus-AG/ifc-lite/issues/1783)). `@ifc-lite/pointcloud` now aggregates a per-class point histogram during streaming decode (`streamPointCloud`'s `onComplete` gains a `classCounts` argument) and exports the ASPRS class-name table plus aggregation helpers (`lasClassificationName`, `createClassificationCounts`, `accumulateClassificationCounts`, `classificationCountEntries`). `@ifc-lite/renderer` extends the splat shader's class-visibility mask from 32 bits to the full 256-bit LAS code range, so user-defined classes (64-255) can be hidden too; `PointCloudRenderOptions.classMask` accepts either the legacy 32-bit number or up to 8 mask words.

### Patch Changes

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`90522d2`](https://github.com/LTplus-AG/ifc-lite/commit/90522d218d5a9c4df0760349b5bfc60916a23f8f), [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72), [`502bdbf`](https://github.com/LTplus-AG/ifc-lite/commit/502bdbf5c4c4c86999f4e662b71ee5b0b16307ae)]:
  - @ifc-lite/geometry@3.3.0

## 1.38.1

### Patch Changes

- [#1775](https://github.com/LTplus-AG/ifc-lite/pull/1775) [`0a1c500`](https://github.com/LTplus-AG/ifc-lite/commit/0a1c500adfd7894b9f1a3f01cc774226b2bdb84b) Thanks [@louistrue](https://github.com/louistrue)! - Fix GPU memory + validation-scope leaks in the WebGPU renderer.

  - Partial sub-batch clones built during hide/isolate are now released when the filter returns to fully-visible (`Scene.dropAllPartialCaches`), instead of staying resident (~2x model VRAM) until the next model reload.
  - Hydrated pick/selection individual meshes are freed on selection change (`Scene.disposeHydratedMeshesExcept`), so they no longer accumulate in VRAM or double-alpha-blend transparent geometry (glass darkening) over their batch copy. Disposal is keyed by the (modelIndex, expressId) pair, so selecting the same express id in a different federated model frees the previous model's mesh too.
  - Per-frame O(total-element-count) work under hide/isolate is cached by a visibility-version epoch: per-batch visibility + visible-id sets are computed once per visibility change, and `getOrCreatePartialBatch` skips its per-frame sort + FNV hash on a cache hit. Change detection is by set CONTENT (not reference), so callers that mutate the same `hiddenIds`/`isolatedIds` Set in place stay correct, and a fresh Set with identical content does not force a cache rebuild; the instanced-occurrence visibility path uses the same contract.
  - Every `pushErrorScope('validation')` is now balanced by a `popErrorScope` on all render paths (null current-texture early-return and thrown frames included), so a leaked scope no longer silently swallows later validation errors and blinds `getDiagnostics().gpuErrors`.
  - `Renderer.destroy()` now calls `GPUDevice.destroy()`, so apps that recreate a renderer per model no longer leak the device/queue/context (the lost-handler already ignores the intentional `'destroyed'` reason).

- Updated dependencies [[`a42b8a9`](https://github.com/LTplus-AG/ifc-lite/commit/a42b8a9cfc559781575dde893b2116a5dc493732)]:
  - @ifc-lite/geometry@3.2.1

## 1.38.0

### Minor Changes

- [#1747](https://github.com/LTplus-AG/ifc-lite/pull/1747) [`01b8b41`](https://github.com/LTplus-AG/ifc-lite/commit/01b8b414bfb72f1893c0c4296153e8f35e44b641) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Add `Renderer.onDeviceLost` so hosts can recover from a lost GPU device instead of a permanently blank canvas.

  When the GPU device is lost for a non-intentional reason — e.g. a Windows TDR driver reset or VRAM exhaustion while rotating/re-opening a large model on a weak or integrated GPU — every pipeline and buffer created from it is dead and the viewport can never present again. Previously the renderer only logged a warning and kept trying to configure the lost device, leaving a permanently blank canvas until a full reload.

  The renderer now:

  - Distinguishes a real loss from an intentional teardown (`GPUDeviceLostInfo.reason === 'destroyed'`) and only reacts to the former.
  - Exposes `Renderer.onDeviceLost(listener)` (returns an unsubscribe) and `Renderer.isDeviceLost()`. Hosts subscribe and typically respond by disposing the renderer and reloading the model. Camera and model state are CPU-side and survive the loss, so the reload restores the model at its current orientation.
  - Makes `render()` a no-op after a loss instead of emitting a stream of GPU validation errors.

## 1.37.0

### Minor Changes

- [#1714](https://github.com/LTplus-AG/ifc-lite/pull/1714) [`9689ea5`](https://github.com/LTplus-AG/ifc-lite/commit/9689ea5276cc107895be56aa9267a4b7b778de2d) Thanks [@louistrue](https://github.com/louistrue)! - Cull GPU-instanced template draws (frustum + contribution) and report instanced frame stats.

  The instanced pass previously drew every template unconditionally — on CATIA-class models that is ~97% of all draw calls (e.g. 8,929 of 9,213), which made orbiting choppy. Each template now carries cull metadata built at shard-upload time (union of occurrence world AABBs + largest single-occurrence bounding-sphere radius): templates are frustum-culled against the union box, and contribution-culled when even the largest occurrence projected at the union box's nearest view depth falls below the active pixel threshold — a conservative upper bound that works for bolts-scattered-everywhere templates whose union box is model-sized. Templates with a selected occurrence are exempt from contribution culling; non-finite occurrence matrices poison a template's metadata so it fails open (never culled); Exploded-mode translates grow the union so moved occurrences can't be culled by pre-move bounds. `FrameStats` gains `instancedDrawn` / `instancedFrustumCulled` / `instancedContributionCulled`.

  Measured on an 883 MB CATIA model: draw calls 9,213 → 2,122 and fast-orbit frame rate 25.5 → 58.4 FPS, with unchanged GPU residency.

### Patch Changes

- [#1716](https://github.com/LTplus-AG/ifc-lite/pull/1716) [`62b68c0`](https://github.com/LTplus-AG/ifc-lite/commit/62b68c06347aab661c3d9417bcf016e565e2c4b1) Thanks [@louistrue](https://github.com/louistrue)! - Add `Scene.getInstancedEntityCount()` (O(1)) so size heuristics — like the viewer's orbit-pivot raycast skip — can account for GPU-instanced entities. On instanced-heavy CATIA-class models the flat mesh/batch census reads deceptively small, and the first pointer-down pivot raycast then materializes tens of thousands of occurrences and builds a BVH over millions of triangles, a visible input-to-first-orbit-frame stall.

- Updated dependencies [[`8f3fafd`](https://github.com/LTplus-AG/ifc-lite/commit/8f3fafd7cc777e60cdc006956f8336680723c440), [`a2c31a1`](https://github.com/LTplus-AG/ifc-lite/commit/a2c31a185e868d15183df8360badb001789bd978), [`a1bbd6c`](https://github.com/LTplus-AG/ifc-lite/commit/a1bbd6c209ded2da1405a8d1c816a193601ae625)]:
  - @ifc-lite/geometry@3.2.0

## 1.36.0

### Minor Changes

- [#1707](https://github.com/LTplus-AG/ifc-lite/pull/1707) [`87516cf`](https://github.com/LTplus-AG/ifc-lite/commit/87516cf5f502b1f770786199b2256c3a215331c3) Thanks [@louistrue](https://github.com/louistrue)! - Opt-in cold (evict-to-disk) residency tier (issue [#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682), phase 3b).

  Three tiers: hot (GPU+CPU) / warm (CPU only, GPU evicted) / cold (metadata shell only, geometry restorable from a `ColdGeometryProvider` — the viewer wires the v13 cache entry with `Blob.slice` partial reads). `Scene.setHostResidencyBudget(bytes)` demotes warm buckets to cold LRU-first; eligibility is strict (pristine only — recoloured/moved/removed buckets are dirty; overflow "#N" sub-buckets excluded; provider present). Cold buckets are sealed (new arrivals route to a fresh sub-bucket), carried through finalize re-grouping as shells, and restored asynchronously on demand. `Scene.getResidentCpuBytes()` reports bucket CPU bytes. Off by default.

- [#1703](https://github.com/LTplus-AG/ifc-lite/pull/1703) [`5f1f8c1`](https://github.com/LTplus-AG/ifc-lite/commit/5f1f8c1a4261e0b8be39f835e88626118a58fef0) Thanks [@louistrue](https://github.com/louistrue)! - Contribution culling + frame/GPU-memory stats (issue [#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682) observability).

  - New opt-in `RenderOptions.contributionCull`: skip colour batches whose world AABB projects below a pixel threshold (raised while the camera moves). Conservative bounding-sphere math; never culls when the camera is inside a batch's bounds. Off by default.
  - New `Renderer.getFrameStats()`: draw calls issued plus batches drawn / frustum-culled / contribution-culled for the last completed frame.
  - New `Scene.getResidentGpuBytes()`: byte-accurate sum of GPU buffers held by colour batches, partial sub-batches, hydrated meshes, textured meshes and instanced templates.

- [#1705](https://github.com/LTplus-AG/ifc-lite/pull/1705) [`972341e`](https://github.com/LTplus-AG/ifc-lite/commit/972341e59d89dcf8d66aaebb7ffedc11523b701f) Thanks [@louistrue](https://github.com/louistrue)! - Opt-in GPU residency budget (issue [#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682), phase 3a of the chunked-residency plan).

  `Scene.setGpuResidencyBudget(bytes)` evicts least-recently-drawn bucket batches (GPU buffers destroyed, CPU meshData + metadata shell kept) once their combined bytes exceed the budget, and rebuilds them on demand when the draw loop wants them again (`requestBatchResidency` + time-budgeted `processResidencyRestores`). Never evicts batches drawn this frame or idle fewer than 30 rendered frames; no-ops during streaming, in ephemeral mode, or after geometry release. `FrameStats` gains `batchesNotResident`. Off by default; pairs with spatial chunk bucketing.

- [#1708](https://github.com/LTplus-AG/ifc-lite/pull/1708) [`7a64fa7`](https://github.com/LTplus-AG/ifc-lite/commit/7a64fa75ba7cfcf22687a51a11a3eefe7bba7083) Thanks [@louistrue](https://github.com/louistrue)! - Opt-in LOD1 as a second index range (issue [#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682), phase 5).

  `Scene.setLodBuildsEnabled(true)` builds a vertex-clustering-simplified index buffer over each bucket batch's EXISTING vertex data at batch-build time (>= 500 source triangles, ~2% AABB-diagonal cell, skipped when it does not pay); `RenderOptions.lod.screenPx` draws it for batches projecting below the threshold. LOD costs index bytes only — no second vertex buffer, per-vertex entityId picking lane preserved, LOD0 geometry untouched (no-weld invariant intact). Off by default.

- [#1711](https://github.com/LTplus-AG/ifc-lite/pull/1711) [`22db0d5`](https://github.com/LTplus-AG/ifc-lite/commit/22db0d53d7c42630673ca6bbca7bfcc208838118) Thanks [@louistrue](https://github.com/louistrue)! - Opt-in 12-byte lattice-quantized batch vertices (issue [#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682), phase 6).

  `Renderer.enableQuantizedBatches()` (after a pipeline probe) switches batch builds to a 12-byte layout: uint16x4 position on a global 2^-10 m lattice + packed octahedral normal, plus the u32 entityId lane. The power-of-two lattice with lattice-aligned per-batch origins makes dequantization BIT-EXACT in f32, so cross-batch coincidence and depth-equal overlay matching survive quantization; batches exceeding the u16 range (64 m) fall back to f32 per batch. Measured: batch GPU bytes -37%, identical draw calls, 0.004% pixel delta. Off by default.

- [#1712](https://github.com/LTplus-AG/ifc-lite/pull/1712) [`afd6d1e`](https://github.com/LTplus-AG/ifc-lite/commit/afd6d1ee6fabcd060b4ed0ab5daa9cdd83ea5745) Thanks [@louistrue](https://github.com/louistrue)! - Opt-in spatial chunk bucketing (issue [#1682](https://github.com/LTplus-AG/ifc-lite/issues/1682), phase 2 of the chunked-residency plan).

  `Scene.setSpatialChunking({ cellSize })` partitions colour buckets by world grid cell, so batches become spatially compact and per-batch frustum/contribution culling fires at chunk granularity. Pure reorganization (pixel-identical rendering, same shared frame origin and draw path); a mesh never splits across cells; recolour, move/rotate re-bucketing, streaming fragments, finalize re-grouping and partial-batch piece filtering are all chunk-aware. Off by default.

## 1.35.2

### Patch Changes

- [#1692](https://github.com/LTplus-AG/ifc-lite/pull/1692) [`4ef69e9`](https://github.com/LTplus-AG/ifc-lite/commit/4ef69e903def842a9d94cd656a5caa176dd344bb) Thanks [@louistrue](https://github.com/louistrue)! - Link-based multiuser collaboration plumbing (ports draft [#937](https://github.com/LTplus-AG/ifc-lite/issues/937)):

  - `@ifc-lite/collab`: STEP → IFCX room seeding (`seedFromStep`), entity placement
    helpers (`usd::xformop` read/write + baselines), shared annotation pins,
    multi-mesh geometry refs (`geomIds` with legacy `geomId` read fallback,
    `addGeometryRef`, `iterGeometries`), presence `role` field, and a browser fix
    for `HttpBlobStore` (bind global `fetch` to avoid "Illegal invocation").
  - `@ifc-lite/collab-server`: signed room tokens (HS256 mint / verify / revoke /
    kick endpoints + `createRoomTokenAuthenticator`), CORS for the HTTP routes,
    disk-backed `FsBlobStorage`, `Room.kickClient` / `RoomManager.peek`, and a CLI
    that wires token auth + disk blobs from `COLLAB_TOKEN_SECRET` /
    `COLLAB_DATA_DIR` (plus a reference Dockerfile + railway.toml).
  - `@ifc-lite/renderer`: `rotateMeshesForEntity/-Entities` — in-place yaw rotation
    of an entity's flat meshes about a pivot (local-frame-origin aware), used by
    live collab placement sync and the viewer's rotate action.

- Updated dependencies [[`7432dd4`](https://github.com/LTplus-AG/ifc-lite/commit/7432dd47b235c9258950ae6ab1f02191b32f774e)]:
  - @ifc-lite/geometry@3.1.5

## 1.35.1

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`26de705`](https://github.com/LTplus-AG/ifc-lite/commit/26de705b8608b9cd75e90411288c7ada96b3352b), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/geometry@3.1.4
  - @ifc-lite/spatial@1.14.12

## 1.35.0

### Minor Changes

- [#1578](https://github.com/LTplus-AG/ifc-lite/pull/1578) [`5a9f384`](https://github.com/LTplus-AG/ifc-lite/commit/5a9f3846047c1920ff32e6833448b41b571d0e5c) Thanks [@louistrue](https://github.com/louistrue)! - Remove the unused `Camera.zoomToFit(min, max, duration)` method. It had no callers anywhere in the repo (viewer, SDK, examples, tests) and was superseded by `Camera.frameBounds` (animated fit, keeps view direction) and `Camera.fitBoundsAdaptive` (aspect-aware fit used by the Home view and post-load auto-fit). The exported `Camera` class and the CI-tracked API surface are unchanged; only the dead convenience wrapper is gone. Callers that need an animated fit-to-bounds should use `frameBounds` (the quickstart cheat-sheet was updated to point at it).

### Patch Changes

- Updated dependencies [[`0762522`](https://github.com/LTplus-AG/ifc-lite/commit/076252241ec4201462f7fcf0555c83606de5fecd), [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db), [`b157b48`](https://github.com/LTplus-AG/ifc-lite/commit/b157b4841bfa795f8a937a9be20c21b645757fbe)]:
  - @ifc-lite/geometry@3.1.0

## 1.34.1

### Patch Changes

- [#1542](https://github.com/LTplus-AG/ifc-lite/pull/1542) [`810f917`](https://github.com/LTplus-AG/ifc-lite/commit/810f9177997953dc821568a3d68ecec0c57b0c56) Thanks [@louistrue](https://github.com/louistrue)! - Add an optional `ownerId` to `DrawingLine2D` so the IfcAnnotation / IfcGridAxis symbolic overlay can carry the express id of the entity that authored each segment. The section-cut and drawing-2d cutters leave it undefined; it lets the viewer drop an annotation's curves when the owning entity is hidden, without a mesh. Supports the terrain/annotation visibility fixes in [#1480](https://github.com/LTplus-AG/ifc-lite/issues/1480).

- Updated dependencies [[`e8997ea`](https://github.com/LTplus-AG/ifc-lite/commit/e8997ea79a473c443e524151fea4ad9470a4f42d)]:
  - @ifc-lite/geometry@3.0.2

## 1.34.0

### Minor Changes

- [#1486](https://github.com/LTplus-AG/ifc-lite/pull/1486) [`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa) Thanks [@Blogbotana](https://github.com/Blogbotana)! - feat(renderer): expose per-element local (object-space) bounding box + placement transform

  Recovering an element's TRUE oriented dimensions (length/width/height for a
  rotated/tilted member) previously required an expensive client-side vertex
  scan + PCA, since `Scene.getEntityBoundingBox` only returns a world-space
  (axis-aligned-to-world) AABB. The geometry pipeline already resolves each
  element's placement and briefly holds its pre-placement, object-space extent —
  this surfaces both instead of discarding them (issue [#1474](https://github.com/LTplus-AG/ifc-lite/issues/1474)):

  - `Scene.getEntityLocalBounds(expressId)` — the element's local (pre-placement)
    AABB, O(1) lookup. Unions across a multi-piece entity's mesh pieces (material
    layers, CSG parts) — all pieces of one element share a local frame, so no
    reconciliation is needed. For a GPU-instanced entity, returns the shared
    template's local box.
  - `Scene.getEntityTransform(expressId)` — the resolved `IfcLocalPlacement`
    chain, row-major 4×4, Y-up metres. For an instanced entity, returns the
    specific occurrence's transform.
  - `MeshData` gains `localBounds`/`localToWorld` (optional, session-only — not
    persisted to the disk/IndexedDB geometry cache, recomputed fresh each load
    like GPU-instancing metadata).

  Both return `null` for a container/assembly with no mesh (e.g.
  `IfcElementAssembly`) or when not captured (older cached geometry). Consumers
  can pair the two to reconstruct an oriented bounding box, or use it as a
  fallback when `Qto_*` `Length`/`Width`/`Height` quantities are absent.

### Patch Changes

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/geometry@3.0.0
  - @ifc-lite/spatial@1.14.10

## 1.33.2

### Patch Changes

- a7f257e: Show the focused clash's REAL contact interface instead of an AABB box (#1402). New `@ifc-lite/clash/contact`: `contactClusters(meshA, meshB)` returns the contact patches — the shared-face polygon for coplanar/flush overlaps (surface), the intersection line for crossings (line), or a point — classified by area/length, via a Moller triangle-triangle test plus shared-face clustering (coplanar pairs Sutherland-Hodgman clipped on their common plane and unioned into a boundary polygon; cross pairs unioned along the intersection line). Computed on demand for the single focused pair. The renderer gains `setClashContactLines()` to draw the contact polygon outlines / intersection lines; the viewer prefers this over the box.
- Updated dependencies [1b148c1]
  - @ifc-lite/geometry@2.13.1

## 1.33.1

### Patch Changes

- 7de2936: Fix measure-snap missing all-but-one piece of a multi-piece flat mesh. The snap geometry cache
  keyed flat meshes on `expressId` alone (instanced occurrences already keyed on `occurrenceKey`,
  `#1405`), assuming one flat mesh per `expressId`. But mesh fragmentation routinely emits one
  entity as several flat `MeshData` pieces — e.g. an `IfcMechanicalFastener` "Bolt assembly" of
  mapped items materialized as 24 pieces sharing one `expressId` — and mapped copies share both
  `expressId` and local positions, differing only in `origin`. So the first piece's deduped
  vertices/edges were served for every other piece, and vertex/edge snap lit up on only one piece
  (one bolt of the group) while the rest fell back to a free-point face hit. The cache now keys
  flat pieces on a cheap content signature (`expressId` + `origin` + buffer sizes + sampled
  vertices), so every piece snaps; genuinely identical world geometry still shares one entry.

  Also fix the measure-snap radius being ~57× too small. `screenToWorldRadius` applied a
  degrees→radians conversion to `fov`, but its only caller passes `Camera.getFOV()`, which is
  already in radians. The shrunken radius made vertex/edge snap require sub-millimetre cursor
  precision and fall back to a face hit on small features (e.g. bolts). The conversion is
  removed; `fov` is treated as radians.

  Also fix the CPU pick/snap mesh collection dropping mapped copies. `collectVisibleMeshData`
  deduped flat pieces on a size-based key (`expressId` + `modelIndex` + buffer sizes), so the
  several flat pieces a mapped entity expands to — identical template geometry at different
  placements (e.g. the 4 bolts of one `IfcMechanicalFastener`) — collided and all but the first
  were dropped from the raycast set. The hidden bolts then returned no ray hit at all, so neither
  pick nor snap could reach them. The key now also includes the per-piece `origin` + first vertex,
  so distinct placements survive while a truly identical piece reached from both the regular and
  batched passes still dedups. (Mirrors the instanced-piece key fix from #1238 for the flat path.)

- Updated dependencies [e6bd2dd]
- Updated dependencies [24e1648]
- Updated dependencies [f9f0784]
- Updated dependencies [7c45192]
- Updated dependencies [6eb46f1]
- Updated dependencies [4f76955]
- Updated dependencies [909c1b0]
- Updated dependencies [3f25a72]
  - @ifc-lite/geometry@2.13.0

## 1.33.0

### Minor Changes

- [#1410](https://github.com/LTplus-AG/ifc-lite/pull/1410) [`32fe7de`](https://github.com/LTplus-AG/ifc-lite/commit/32fe7de75745e0d7088f7979d6a83f238607cf21) Thanks [@louistrue](https://github.com/louistrue)! - Add `Camera.setOrbitAnchorBounds(bounds | null)` / `getOrbitAnchorBounds()` — an outlier-robust orbit-pivot anchor distinct from the full-scene `sceneBounds`. The renderer keeps `sceneBounds` pinned to the full model AABB (needed for near/far clipping and section ranges), but a handful of far-flung meshes can push that AABB's centre into empty space; when the anchor is set, the orbit-pivot fallback rotates around the tighter centre instead. Part of the fix for the model disappearing during orbit on sparse/outlier models ([#1394](https://github.com/LTplus-AG/ifc-lite/issues/1394)).

### Patch Changes

- [#1409](https://github.com/LTplus-AG/ifc-lite/pull/1409) [`76b6a4f`](https://github.com/LTplus-AG/ifc-lite/commit/76b6a4fd1c6f3710127e402c11636917a338ce38) Thanks [@louistrue](https://github.com/louistrue)! - Fix measure-snap missing all-but-one occurrence of GPU-instanced geometry ([#1405](https://github.com/LTplus-AG/ifc-lite/issues/1405)). `Scene.getInstancedMeshDataPieces` materializes one `MeshData` per instanced occurrence, all stamped with the same `expressId` but holding distinct world-space positions. `SnapDetector` cached the deduped vertices/edges/valence keyed on `expressId` alone, so the first occurrence's geometry was served for every later one (whose true world positions are elsewhere) and snap fell back to a free-point face hit — vertex/edge snapping lit up on only a single instance while raycast (which is cache-free) kept working on all of them. Materialized occurrences now carry a stable per-occurrence `occurrenceKey` (new optional field on `MeshData`), and the snap geometry cache keys on `occurrenceKey ?? expressId`, so snap works on every occurrence and the cache no longer collides instanced pieces with a flat mesh of the same `expressId`.

- Updated dependencies [[`76b6a4f`](https://github.com/LTplus-AG/ifc-lite/commit/76b6a4fd1c6f3710127e402c11636917a338ce38)]:
  - @ifc-lite/geometry@2.12.0

## 1.32.0

### Minor Changes

- [#1377](https://github.com/LTplus-AG/ifc-lite/pull/1377) [`2c331ad`](https://github.com/LTplus-AG/ifc-lite/commit/2c331addfc97fc67d2c022f65babb3f08d48c088) Thanks [@louistrue](https://github.com/louistrue)! - Add `Renderer.setClashOverlapBox(box | null)` — draws a world-space AABB as a distinct-colour wireframe box (e.g. the clash overlap region) via the existing overlay line pipeline. Pass `null` to clear. ([#1277](https://github.com/LTplus-AG/ifc-lite/issues/1277)/[#1339](https://github.com/LTplus-AG/ifc-lite/issues/1339))

## 1.31.0

### Minor Changes

- [#1360](https://github.com/LTplus-AG/ifc-lite/pull/1360) [`608e527`](https://github.com/LTplus-AG/ifc-lite/commit/608e5276637430e4a97f1aab0f50267a247fdbe2) Thanks [@Blogbotana](https://github.com/Blogbotana)! - renderer: add `Renderer.setOverlayLineColor(rgba)` so the 3D overlay lines (annotation / alignment / grid) and the section-cut outline are themeable. The line shader previously hardcoded black, leaving these lines invisible on dark backgrounds; the colour now comes from a uniform and defaults to opaque black (no behaviour change unless set). Complements `SymbolicTextInput.color`, which already themes the matching labels.

### Patch Changes

- [#1368](https://github.com/LTplus-AG/ifc-lite/pull/1368) [`1c27802`](https://github.com/LTplus-AG/ifc-lite/commit/1c27802ae79b402e540ff607b73bed29e02d897d) Thanks [@louistrue](https://github.com/louistrue)! - Fix picking of colour-merged fillers (IfcDoor / IfcWindow) under isolation. When a door or window is colour-fused into a batch keyed by its host wall or opening, its expressId lives only in the per-vertex `entityIds`, not in `batch.expressIds`. Picking now seeds its candidate set from the scene's authoritative mesh-data id set (`getAllMeshDataExpressIds()`), so an isolated door/window is hydrated and selectable instead of returning `null` from `pick()`. ([#1358](https://github.com/LTplus-AG/ifc-lite/issues/1358))

## 1.30.1

### Patch Changes

- [#1351](https://github.com/LTplus-AG/ifc-lite/pull/1351) [`18187fa`](https://github.com/LTplus-AG/ifc-lite/commit/18187facd6fa6fec15a23ef5e3263353730c5d8b) Thanks [@louistrue](https://github.com/louistrue)! - Keep small high-aspect elements on the compact camera-fit pose. The linear-infrastructure fit policy (camera positioned inside the bbox looking down the longest axis) is meant for railway / road alignments hundreds of metres long, but it triggered on any high-aspect bounding box regardless of absolute size. A single reinforcing bar viewed alone (e.g. a 4.86 m bar, aspect ~130:1) got framed end-on from inside its own bounding box and rendered as nothing (issue [#1350](https://github.com/LTplus-AG/ifc-lite/issues/1350)). The linear policy now requires the longest axis to be at least 100 m; below that the compact SE-isometric pose frames the whole element. Fixes the rendering half of [#1350](https://github.com/LTplus-AG/ifc-lite/issues/1350).

- Updated dependencies [[`0b73ebb`](https://github.com/LTplus-AG/ifc-lite/commit/0b73ebb785d378651e063ace128ad097991ccfb6)]:
  - @ifc-lite/geometry@2.10.1

## 1.30.0

### Minor Changes

- [#1331](https://github.com/LTplus-AG/ifc-lite/pull/1331) [`5193fdb`](https://github.com/LTplus-AG/ifc-lite/commit/5193fdb5f39a58cff2c4779dffcee5160df87227) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Add `RenderOptions.clipBox` — an axis-aligned, world-space clip box (section / crop box). The fragment shader discards geometry outside the six box planes, so consumers can crop to a real geometry cut instead of bounding-box element isolation. Independent of `sectionPlane`; both can be active. ([#1329](https://github.com/LTplus-AG/ifc-lite/issues/1329))

- [#1335](https://github.com/LTplus-AG/ifc-lite/pull/1335) [`54c86f9`](https://github.com/LTplus-AG/ifc-lite/commit/54c86f96dbb8acbd1c200a53378cbd9b0fa36d4a) Thanks [@louistrue](https://github.com/louistrue)! - Picking now mirrors the active section plane and clip box from the last render, so geometry clipped away by `RenderOptions.sectionPlane` or `RenderOptions.clipBox` is unpickable (single-click `pick` and rectangle `pickRect`), not just invisible. Both pick paths are covered: the GPU picker shaders and the CPU raycast fallback used for batched / large / released-geometry models (the latter falls through a sectioned/cropped surface to the nearest visible one behind it). No consumer wiring is needed: the renderer stashes what it actually clipped each frame and feeds it to the picker, so selection always matches what is visible. Point clouds are clipped by the section plane (matching the point render); the crop box clips triangle meshes only. ([#1329](https://github.com/LTplus-AG/ifc-lite/issues/1329))

## 1.29.2

### Patch Changes

- [#1311](https://github.com/LTplus-AG/ifc-lite/pull/1311) [`207a4fb`](https://github.com/LTplus-AG/ifc-lite/commit/207a4fba4b86b2db67e8784b4d7b05a52cd86960) Thanks [@louistrue](https://github.com/louistrue)! - Reconstruct per-layer section fills from open (cap-free) material-layer bands. The geometry slicer no longer caps the layer interface planes — capping doubled each shared interface into a coincident, non-watertight "ghost face" sheet and ~tripled the triangle count on layered walls. With the interfaces left open, the 2D section's polygon builder is now bidirectional (each open band closes at the interface chord) and, for 3+ layer walls, stitches the disconnected end strips of an interior layer (which has no wall face) back into a closed fill at the interface chords — so every layer keeps its section fill.

  Harden that reconstruction on OPENING-cut walls so the 3D section cap covers every layer (no more wall-reads-hollow in section view). An opening splits each layer into disconnected solid chunks; the old greedy nearest-endpoint stitch hopped an interior layer's strip to the strip ACROSS the opening, emitting one self-overlapping polygon that bridged the void and failed to fill. Closure now runs along the interface lines (the principal/length axis of the band, so it is robust to rotated walls): endpoints are paired CONSECUTIVELY along each interface line, which closes each solid chunk and leaves the opening between chunks empty. Ambiguous layouts fall back to the previous stitch, so no case is made worse.

  Add an opaque base-cap backstop so a 3D section cut can NEVER read see-through, even on a wall the per-layer reconstruction cannot resolve. For each multi-material entity the builder also emits its full closed cross-section (the watertight union of the bands always closes, so this needs no interface stitching), carried in a new `Drawing2D.layerBaseCutPolygons` that ONLY the 3D section overlay consumes (the flat 2D drawing, SVG export, and measure/snap paths are untouched). The overlay draws this opaque base first and the per-layer colours over it, so the colours show where they reconstruct and solid cut material shows everywhere else.

  Fix multilayer walls reading HOLLOW in normal (uncut) 3D, not just in section. The renderer backface-culled material-layer slices on the assumption their winding was reliably outward — correct for the OLD closed per-layer slabs (the cull hid their coincident interface caps). Since the slabs became open bands whose union is the wall's watertight outer skin (no caps), and IFC winding is not reliably outward, culling dropped inward-wound faces and punched holes, so the wall looked like a thin see-through shell. Layer slices now render DOUBLE-SIDED like all other IFC geometry: every face of the watertight skin draws, so the wall reads solid. With no coincident caps left there is nothing to z-fight, so the cull that motivated the special pipeline is removed (the `GEOM_CLASS_LAYER_SLICE` tag stays — it now only marks per-layer section fills).

## 1.29.1

### Patch Changes

- [#1315](https://github.com/LTplus-AG/ifc-lite/pull/1315) [`582fc07`](https://github.com/LTplus-AG/ifc-lite/commit/582fc077272c6a9cc0db87711e2828f41d0983bd) Thanks [@louistrue](https://github.com/louistrue)! - Stop a lost-device `popErrorScope` rejection from surfacing as an unhandled `DOMException`.

  During the first few frames the renderer wraps the render pass in `pushErrorScope('validation')` and reads it back with `device.popErrorScope()`. That promise rejects (`OperationError: Instance dropped in popErrorScope`) when the GPU device is lost while the scope is still pending — something seen in the wild on Windows/Edge when the adapter resets. The `.then()` had no rejection handler, so the rejection escaped the surrounding synchronous `try/catch` and became an unhandled rejection reported as a top-level error. It is now caught and treated like any other device loss: the context is invalidated so it reconfigures on the next frame, with a throttled warning instead of a crash.

## 1.29.0

### Minor Changes

- [#1290](https://github.com/LTplus-AG/ifc-lite/pull/1290) [`07dedbc`](https://github.com/LTplus-AG/ifc-lite/commit/07dedbcaa4f970b26134ae68aef5105761754011) Thanks [@louistrue](https://github.com/louistrue)! - Add `ghostExceptIds` / `ghostAlpha` to `RenderOptions` — an X-Ray _context_ mode
  that fades every non-selected mesh NOT in the set to a translucent alpha, while
  the focused subset stays solid. It feeds the existing `transparencyOverrides`
  alpha path (explicit per-id entries still win, selected meshes stay opaque), so
  callers can ghost "the rest" of a model without building a Map over every
  element. Same id space as `isolatedIds`.

### Patch Changes

- [#1291](https://github.com/LTplus-AG/ifc-lite/pull/1291) [`39400ee`](https://github.com/LTplus-AG/ifc-lite/commit/39400ee5bb48c1554656e1ac7aaf8a06ba2274cf) Thanks [@louistrue](https://github.com/louistrue)! - Fix Exploded level-display mode leaving geometry behind ([#1289](https://github.com/LTplus-AG/ifc-lite/issues/1289)).

  Two independent defects made Exploded mode look broken:

  - GPU-instanced occurrences (repeated geometry emitted via `IfcMappedItem`, e.g.
    windows / mullions) were never lifted with their storey, because the per-entity
    translate only touched the flat `meshDataMap` and not the instanced shard. They
    stayed at their native elevation while the rest of the storey rose ("objects
    left behind"). `Scene.translateInstancedEntity` now shifts each occurrence's
    transform in both the CPU instance record and the GPU buffer, plus its cached
    world AABB, so pick / measure / section / export stay correct. This also fixes
    moving an instanced element with the gizmo.

  - A storey whose `Elevation` attribute is null (common in Revit / ArchiCAD
    exports) was dropped from the elevation map, so Exploded mode had a single
    floor to order ("only one floor"). The spatial-hierarchy builder now falls back
    to the storey's `ObjectPlacement` Z when the attribute is missing.

- Updated dependencies [[`84c9f6e`](https://github.com/LTplus-AG/ifc-lite/commit/84c9f6e09eba2747b37da8f74aa7de23cb9f96d3)]:
  - @ifc-lite/geometry@2.9.2

## 1.28.5

### Patch Changes

- [#1238](https://github.com/LTplus-AG/ifc-lite/pull/1238) [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b) Thanks [@louistrue](https://github.com/louistrue)! - Bring GPU-instanced occurrences to full feature parity with the flat path so they
  behave correctly across every consumer, not just the opaque render:

  - **Hide / isolate**: a per-instance hidden flag (shader discard in both the render
    and pick passes) driven by `Scene.setInstancedVisibility(hiddenIds, isolatedIds)`,
    so hidden/isolated instanced elements neither draw nor are pickable.
  - **Transparency**: a transparent instanced pipeline (alpha blend, no depth write) +
    a second instanced sub-pass for occurrences a lens-ghost / x-ray / compare override
    made translucent — previously they rendered solid. Zero-cost when nothing is ghosted.
  - **CPU consumers**: a compact CPU view of the instanced templates (geometry +
    per-occurrence matrices) yields per-occurrence world AABBs (folded into
    `boundingBoxes`, so `getEntityBoundingBox` / bbox-raycast / BCF resolve instanced
    ids) and lazy on-demand `getInstancedMeshDataPieces` for exact raycast — wired into
    the raycast-engine (measure-snap, section-by-face) with a ray-AABB pre-cull. New
    `getInstancedEntityBounds`, `getInstancedEntityIds`, `getAllInstancedMeshData`,
    `isInstancedEntity` accessors. The memory win holds: geometry is materialized on
    demand, never retained as N full copies.

- [#1238](https://github.com/LTplus-AG/ifc-lite/pull/1238) [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b) Thanks [@louistrue](https://github.com/louistrue)! - Add the WebGPU GPU-instancing draw path: a `vs_instanced` shader entry + parallel
  instanced pipeline (template vertex buffer at slot 0, per-occurrence buffer at
  slot 1 carrying mat4 + entityId + rgba) drawn as `drawIndexed(indexCount,
instanceCount)`, plus `Scene.addInstancedShard` to upload a decoded IFNS shard.
  The fragment shader now reads a `color` interstage varying (equivalent to the
  prior `uniforms.baseColor` for the flat path; per-occurrence for the instanced
  path). The pass is additive and **inert until a shard is fed** (no templates ⇒ no
  draws ⇒ the flat path is byte-identical), so nothing renders through it yet — the
  worker→main shard plumbing is a follow-up.

- [#1238](https://github.com/LTplus-AG/ifc-lite/pull/1238) [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b) Thanks [@louistrue](https://github.com/louistrue)! - Add GPU-instancing render prep (`prepareInstancedRender`, `composeInstanceMatrix`)
  that turns a decoded IFNS shard into render-ready templates: each unique geometry
  once plus a per-instance buffer (mat4 + entityId + rgba) for `drawIndexed(.., instanceCount)`.
  The per-instance matrix folds the constant IFC Z-up→WebGL Y-up swap into
  `SWAP·rel_k·T(origin)`, so instanced occurrences land in the exact same world
  frame the flat path produces (`swap(rel_k·(origin+p)) == swap(origin_k+p_k)`),
  verified GPU-free against an independent re-derivation. Additive and unused by the
  default draw path until the instanced pipeline is wired.

- [#1238](https://github.com/LTplus-AG/ifc-lite/pull/1238) [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b) Thanks [@louistrue](https://github.com/louistrue)! - GPU-instancing review follow-ups: reject truncated instanced-shard cache payloads
  and instances referencing missing templates; carry geometry-diff hashes for
  instanced-only entities so model compare still detects their changes; fix the
  raycast BVH to rebuild on a same-count-different-members instanced set and the
  instanced-piece dedup key collision; tombstone instanced-only entities on
  delete/split; wire instanced occurrences into the CPU enumeration / raycast
  paths; reset instancing metadata in Mesh::clear; guard verify_recomposition
  against vertex-count mismatches; validate the transparent-instanced pipeline via
  a GPU error scope.
- Updated dependencies [[`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b), [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b), [`e753e96`](https://github.com/LTplus-AG/ifc-lite/commit/e753e96f9b76cc406e52a7bd9c36b312dc14bf6b), [`b125ae6`](https://github.com/LTplus-AG/ifc-lite/commit/b125ae60f0a7227ea42dfb0f95230e29c7f645ff), [`7f5e543`](https://github.com/LTplus-AG/ifc-lite/commit/7f5e543fee7b8f92109bf1b581120f3571f1e445)]:
  - @ifc-lite/geometry@2.9.1

## 1.28.4

### Patch Changes

- [#1220](https://github.com/LTplus-AG/ifc-lite/pull/1220) [`a76b782`](https://github.com/LTplus-AG/ifc-lite/commit/a76b78284ea3bd1c4eceee805bdf2f16f4043266) Thanks [@louistrue](https://github.com/louistrue)! - Fix lens/IDS/compare/4D colour overlays silently failing to paint. The
  anti-z-fight depth nudge in the vertex shader folded the per-draw `baseColor`
  into its hash, so the colour-override overlay (drawn over the base geometry
  with `depthCompare: 'equal'`) computed a different nudged depth than the base
  pass — material colour vs. override colour — and every overlay fragment was
  rejected. Symptom: the lens panel reported "N coloured" but the 3D model stayed
  its default colour.

  The depth nudge now reads an 8-bit material-colour salt baked into the high 8
  bits of the per-vertex entity-id lane (low 24 bits remain the picking id, which
  `encodeId24` masks the salt off of), instead of the draw-time `baseColor`. The
  base and overlay passes therefore compute an identical nudge — so the overlay's
  `equal` depth test matches and colour paints — while distinct material layers
  still receive distinct depths, preserving the coplanar-layer separation. Picking
  is unaffected.

- Updated dependencies [[`744f9f8`](https://github.com/LTplus-AG/ifc-lite/commit/744f9f8796a6e8cdcdfb586c47e9019ea7813208)]:
  - @ifc-lite/geometry@2.7.10

## 1.28.3

### Patch Changes

- [#1160](https://github.com/LTplus-AG/ifc-lite/pull/1160) [`631511e`](https://github.com/LTplus-AG/ifc-lite/commit/631511eedb135ea8bfc7caf640edea8862b86a59) Thanks [@louistrue](https://github.com/louistrue)! - Restore per-layer slicing of single-solid walls/slabs with an `IfcMaterialLayerSetUsage`. Slicing turns one solid into one coloured sub-mesh per material layer (geometry_id = the layer's `IfcMaterial`) so the build-up is visible in 3D. The "Merge Multilayer Walls" toggle now does what its label promises for these walls too — "render walls as one solid": with the toggle on, the layer index is not attached, so each wall stays a single swept solid instead of slicing into layers (off, the default, shows the layered build-up).

  The slicing kernel stayed intact, but [#874](https://github.com/LTplus-AG/ifc-lite/issues/874) (mesh-production unification) dropped the `set_material_layer_index` wiring from every pipeline, so the router's index was always `None` and `try_layered_sub_meshes` never fired — layered walls silently rendered as a plain single solid in the browser, native, and server paths. Re-wire it: build the `MaterialLayerIndex` once per load (cached on the IfcAPI for the streaming path, with a cheap substring bail-out so files with no layer set pay nothing) and attach it to every batch router. This also restores the "Merge Multilayer Walls" toggle for models whose sliceable walls carry their geometry as `IfcBuildingElementPart`s — the merged parent now actually draws its sliced solid instead of leaving a gap.

  2D section now shows the layers too. The section cutter carries each sub-mesh's colour onto its cut segments (CPU and GPU paths), and the polygon builder splits one entity's cut into a polygon per material colour — single-material elements still produce one colourless polygon, so their existing per-`ifcType` / per-entity fill is unchanged. When the viewer shows IFC materials, each sliced layer fills with its own `IfcMaterial` colour instead of one colour for the whole wall, and the layer divisions are drawn as outlines — matching the 3D build-up.

  Two follow-on robustness fixes:

  - **3D layer glitch (z-fighting).** Adjacent layer slabs share the parent wall's `expressId`, so the renderer's per-entity depth nudge (keyed on `entityId`) gave their coincident interior interface caps the SAME depth — under `cullMode: 'none'` + MSAA that z-fought into a flickering comb that read as "see inside / not solid". The shader now folds the per-draw `baseColor` into the depth-nudge hash; batches are keyed by colour, so abutting layers (distinct colours) land on distinct depths. Constant per draw, so flat faces stay flat and curved surfaces are unaffected.

  - **Cap watertightness on irregular profiles.** A layer slab's innermost cut is built by two successive plane clips; on a non-convex `IfcArbitraryClosedProfileDef` the two passes deposit geometrically-coincident section vertices that differ by ~1 ULP. `cap_half_space_clip` welded by exact f32 bits, so those twins stayed separate, the boundary chain dead-ended and a cap sub-loop was silently dropped — leaving open edges (a hole you could see through and a section with no fill there). The cap now welds on a spatial grid tied to its on-plane tolerance, collapsing the twins so the loop closes. Single-plane callers (opening cuts) have no such twins and are unaffected.

  - **3D section cut read hollow.** The live 3D section cap (`Section2DOverlayRenderer`) filled each cut polygon with a naive convex fan over the outer ring only, ignoring holes — a long-standing KNOWN LIMITATION. On the concave cross-sections that arbitrary IFC profiles (and material-layer slabs) cut into, the fan inverts and leaves the cut face uncovered, so a sectioned wall read as a hollow shell. The fill now uses the renderer's existing hole-aware ear-clipping (the same one the annotation-fill path uses), so the cut face is solid. The cap also now honours a per-polygon colour: a material-layer wall fills each layer of its 3D section cut with that layer's `IfcMaterial` colour (matching the 3D solids and the 2D section), while single-material cuts keep the uniform cap style + hatch unchanged via a sentinel.

  - **Solid layered 3D walls via backface culling.** Rendering a material-layer wall as N thin coincident-faced layer solids made it shimmer / read as a hollow shell — adjacent layers' interface caps z-fight under the viewer's double-sided rendering (culling is globally off because general IFC winding is unreliable), and same-material adjacent layers can't be depth-separated. The layer slices DO have reliable outward winding, though, so they're now tagged `geometryClass` 3 and the renderer draws that class with a dedicated **backface-culling** pipeline: the build-up stays visible on the wall's faces and edges, but the interior coincident caps never rasterise, so the wall reads as a clean solid (and a section cut through it shows the interior material surface rather than a hollow shell). The 2D/section cut consumes the same class — it never culls — for its per-layer fills. Cache `FORMAT_VERSION` → 9 so stale caches re-mesh with the class-3 slices.

- Updated dependencies [[`631511e`](https://github.com/LTplus-AG/ifc-lite/commit/631511eedb135ea8bfc7caf640edea8862b86a59)]:
  - @ifc-lite/geometry@2.7.6

## 1.28.2

### Patch Changes

- [#1148](https://github.com/LTplus-AG/ifc-lite/pull/1148) [`81a6cdf`](https://github.com/LTplus-AG/ifc-lite/commit/81a6cdf93aa0af2e306f3697c2912f56405e8856) Thanks [@louistrue](https://github.com/louistrue)! - Add `Camera.getSceneBounds()` — an O(1) accessor for the cached scene bounds (the value last passed to `setSceneBounds`). The viewer uses it to anchor the orbit pivot to the scene centre on a raycast miss / large model, instead of the drifting camera target which made repeated rotation feel untethered (issue [#1107](https://github.com/LTplus-AG/ifc-lite/issues/1107)).

- [#1161](https://github.com/LTplus-AG/ifc-lite/pull/1161) [`ef8343b`](https://github.com/LTplus-AG/ifc-lite/commit/ef8343baeb50f6de00c3ca3c31ab15849ebb2528) Thanks [@louistrue](https://github.com/louistrue)! - Keep internal edges/facets visible on selected objects.

  The selection highlight painted every fragment a single flat blue (`color = vec3(0.3, 0.6, 1.0)`), discarding all lighting. Because the viewer's "internal lines" are really the per-face shading step of flat-shaded facets, that flat fill collapsed a selected object into one featureless silhouette — creases and bends disappeared the moment it was highlighted (the faint screen-space edge line alone could not stand in for the lost face-shading cue).

  The highlight now re-lights a selection-blue albedo with the scene's own lighting term instead of overwriting it. The base material colour never enters the result (no green-site / red-roof bleed-through, the reason the flat override existed), but the per-face brightness variation is preserved, so internal edges read on the highlight exactly as they do unselected. A multiplicative gain on the lighting luminance keeps sunlit faces at full selection-blue, with a floor/ceiling clamp so shadowed faces only dim and bright scenes never wash out.

- Updated dependencies [[`69e5425`](https://github.com/LTplus-AG/ifc-lite/commit/69e5425e3d7586fcc2d44a33465806adc0ed53f8), [`bd585c7`](https://github.com/LTplus-AG/ifc-lite/commit/bd585c73de1f39db3c9aac168174012b98b79855), [`200681b`](https://github.com/LTplus-AG/ifc-lite/commit/200681ba17f162aaafaabf56c0723ddba693faf8)]:
  - @ifc-lite/geometry@2.7.3

## 1.28.1

### Patch Changes

- [#1120](https://github.com/LTplus-AG/ifc-lite/pull/1120) [`d5fe21e`](https://github.com/LTplus-AG/ifc-lite/commit/d5fe21ef7e066466ceceedbac5d66b3104c4a7aa) Thanks [@louistrue](https://github.com/louistrue)! - Fix the ghost left when moving (or deleting/splitting) a selected element. The
  per-entity selection-highlight meshes in `Scene.meshes` are frozen position
  copies made at selection time and were only ever cleared by `clear()` — so an
  element moved while selected (the gizmo holds the selection through the drag)
  kept drawing its highlight at the OLD position, a faint duplicate. `Scene` now
  evicts an entity's standalone highlight meshes (freeing their GPU buffers) in
  `translateMeshesForEntity` and `removeMeshesForEntity`, so the highlight is
  re-extracted from the entity's current geometry on the next frame.

- [#1120](https://github.com/LTplus-AG/ifc-lite/pull/1120) [`d5fe21e`](https://github.com/LTplus-AG/ifc-lite/commit/d5fe21ef7e066466ceceedbac5d66b3104c4a7aa) Thanks [@louistrue](https://github.com/louistrue)! - Add `Scene.hasStreamingFragments()` and `Scene.isEphemeralStreaming()`
  accessors. They let the viewer detect an element that was appended during
  streaming and still rendered as a streaming fragment — which, after the element
  is moved (its colour bucket re-batched), would otherwise linger as a ghost
  duplicate at the original position — and finalise the fragments into clean
  buckets (skipping ephemeral mode, where no geometry is retained to rebuild from).

- [#1120](https://github.com/LTplus-AG/ifc-lite/pull/1120) [`d5fe21e`](https://github.com/LTplus-AG/ifc-lite/commit/d5fe21ef7e066466ceceedbac5d66b3104c4a7aa) Thanks [@louistrue](https://github.com/louistrue)! - Fix `Scene.translateMeshesForEntity` skipping single-entity meshes. The move
  gizmo couldn't move an authored element (a baked IfcSpace, or an added
  slab/wall/…) even though its placement and bounding box resolved: those meshes
  tag every vertex with their own entity id for picking, and the translate path
  skipped _any_ mesh with a non-empty `entityIds` (meant to protect shared
  colour-merged meshes from dragging unrelated entities). Now it skips only a
  genuine merge — one whose vertices carry a _different_ entity id — so a
  single-entity mesh (all vertices tagged with the target id) translates as
  expected. Parsed single-entity meshes (empty `entityIds`) are unaffected.

## 1.28.0

### Minor Changes

- [#1114](https://github.com/LTplus-AG/ifc-lite/pull/1114) [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb) Thanks [@louistrue](https://github.com/louistrue)! - Per-element local frame: eliminate f32 "fan" corruption on building-scale and georeferenced models.

  When a mesh is stored at f32 precision while its vertices sit at building-scale world coordinates (a model whose extent reaches ~200 m from the coordinate origin), the f32 mantissa only resolves ~15 µm there, so vertices closer than one ULP collapse to the same value and the triangles joining them fan out as long needles across the model. Lowering the global RTC threshold is the wrong lever (it is reserved for >10 km federation re-basing), and a single global recentre still leaves the model genuinely spanning ~200 m.

  Each element's vertices are now stored RELATIVE to a per-element `MeshData.origin` (the f64 AABB centre, snapped to the kernel reconcile grid `1/65536 m`), so the f32 coordinates stay element-small and collapse-free at any building or georef scale; the world position is `origin + position`. The renderer reconstructs world space with a per-batch model-matrix translate around a single shared scene origin (so abutting elements in different colour batches stay bit-coincident with no seam z-fighting), and the selection-highlight / GPU-picker buffers replicate the batch's exact f32 path so highlights are bit-coincident with no depth bias. The local frame is ON for the wasm (viewer) path and opt-in for native/server, so determinism snapshots and server output stay absolute-coordinate byte-identical.

  Every world-space consumer of element geometry now folds `origin` (`world = origin + position`): camera/scene bounds, the CPU raycast + BVH narrow phase, snap detection, the section cutters (CPU + GPU), the BIM↔scan deviation BVH, the spatial index, clash (world-frame triangles fed to both the TS and Rust kernels), the glTF / IFC5 / Parquet exporters, the Cesium GLB overlay, the construction-projection outline + storey-band derivation, and the federation alignment / mesh-duplicate paths. `MeshData.origin` is serialized in the geometry cache (format version 6, which auto-heals stale entries). Position differences (normals, edge vectors, areas) are origin-invariant and unchanged.

  This composes with the sub-grid sliver hygiene pass: the local frame removes the f32-storage fans, and `Mesh::clean_degenerate` removes the sub-grid slivers the finer-grained CSG host emits.

### Patch Changes

- Updated dependencies [[`d2086aa`](https://github.com/LTplus-AG/ifc-lite/commit/d2086aa0c5ab5e4d4f98cb25498f58a88c24443c), [`4af01aa`](https://github.com/LTplus-AG/ifc-lite/commit/4af01aabe1c669864c3c3d1757789d7de81beaec), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`977b41d`](https://github.com/LTplus-AG/ifc-lite/commit/977b41db04a83d912f85cc9167cd564ffcb0aafb), [`e42b703`](https://github.com/LTplus-AG/ifc-lite/commit/e42b70324a9d5caab23257d52e96df0198d8caa9), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb)]:
  - @ifc-lite/geometry@2.7.0
  - @ifc-lite/spatial@1.14.9

## 1.27.0

### Minor Changes

- [#1069](https://github.com/LTplus-AG/ifc-lite/pull/1069) [`49d146a`](https://github.com/LTplus-AG/ifc-lite/commit/49d146a653f65eb5e265347ed6a9e9e7a21589a4) Thanks [@louistrue](https://github.com/louistrue)! - Sky and lighting options for both rendering paths.

  Renderer: the hardcoded shader lights move into a global lighting-environment
  uniform (group(1)) — sun direction/colour/intensity, hemisphere ambient,
  exposure — with defaults that render pixel-identical to the previous look,
  plus a procedural sky pass (analytic gradient + sun disc, drawn at the
  reverse-Z far plane, tonemapped with the same ACES curve as geometry).

  Viewer: one collapsible, mode-aware Sun & Sky panel. Standalone it offers
  lighting presets (Default, Day, Overcast, Evening, Night), a Sky toggle and
  an exposure trim; in the Cesium world context the model is lit by the sun
  and atmosphere, so the panel swaps presets for the Sky/atmosphere toggle and
  the sun-path study. The study now also lights the model directly: the NOAA
  sun position at the site is mapped into viewer space (inverse of the Cesium
  bridge's ENU frame) with golden-hour/twilight/night photometric fades, so
  daylight studies read identically with and without the 3D world context.

  Cesium: OSM Buildings mode keeps the globe with the satellite base map —
  buildings sit on top of the imagery instead of replacing it, and the globe
  receives the buildings' and model's cast shadows during a sun study.

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Dead-code and dependency hygiene: remove unused internal barrels/shims (clash engine-ts re-exports, collab doc barrel, sdk transport/types) and drop unused dependencies (renderer/cli: @ifc-lite/wasm; cli/mcp: @ifc-lite/encoding; mcp: @types/node out of runtime dependencies; collab: ws devDeps; data: @types/proj4). No public API changes.

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe)]:
  - @ifc-lite/geometry@2.6.1

## 1.26.0

### Minor Changes

- [#1068](https://github.com/LTplus-AG/ifc-lite/pull/1068) [`2113143`](https://github.com/LTplus-AG/ifc-lite/commit/21131434f01807b79a80027863078172d681fb52) Thanks [@louistrue](https://github.com/louistrue)! - Keep contact shading and separation lines visible during camera interaction
  (orbit/zoom/pan and camera animations) instead of unconditionally disabling
  them and popping them back on a settle frame. Adds the optional
  `RenderOptions.interactionFrameIntervalMs` so apps that intentionally cap
  continuous render cadence (large-model throttles) are judged against their
  own schedule rather than display refresh.

  An adaptive governor (`InteractionEffectsGovernor`) measures the cadence of
  interactive frames: effects stay on while the renderer keeps up with the
  display refresh (the post pass costs well under a millisecond on
  discrete/Apple GPUs at CSS resolution — Autodesk's viewer likewise keeps
  effects on during desktop navigation). On GPUs that measurably miss frames
  (integrated GPUs at large canvases), effects degrade for the rest of the
  gesture — the previous behaviour — with up to three re-probes before
  settling on degraded mode for the session.

  Edge contrast is no longer interaction-gated at all: its gated tail is a
  handful of ALU ops (the expensive derivative work always ran), so disabling
  it bought nothing and only made crease darkening pop around gestures in
  orthographic mode.

  The viewer app now also requests a settle frame when a camera tween
  (Home / view cube / zoom-extent) completes, so the last animation frame can
  no longer remain on screen at degraded quality.

### Patch Changes

- [#1067](https://github.com/LTplus-AG/ifc-lite/pull/1067) [`13f54fe`](https://github.com/LTplus-AG/ifc-lite/commit/13f54fe54238051b10a343ede62231044f3741f4) Thanks [@louistrue](https://github.com/louistrue)! - Fix grazing-angle shading artifacts: diagonal lighter/darker bands on flat
  walls and slabs, and dashed/broken separation lines along wall corners.

  Root cause: the derivative-based flat-shading normal
  (`cross(dpdx(worldPos), dpdy(worldPos))`) is numerically sign-unstable at
  grazing view angles — the hemisphere-ambient and rim-light terms then
  band-flip across large regions of a single flat surface (and on the 1–2 px
  z-hash slivers along entity corners, which rendered as dark dashes). The
  normal's direction is now kept from the screen-space derivatives (preserving
  the coplanar-strip scar-line immunity) while its sign is stabilized by the
  interpolated vertex normal, guarded against missing/near-perpendicular
  vertex normals. The textured shader inherits the fix through its anchored
  derivation.

  The separation-lines pass additionally gained a per-axis second-difference
  "crease" gate (3e-4 relative) alongside the existing 5e-4 first-difference
  gate, so depth-continuous wall/wall and floor/wall seams draw consistently
  instead of flickering around the threshold (dashed lines). Coplanar
  continuations stay suppressed: their second difference is bounded by the
  anti-z-fight hash offset (≤2.55e-4). No new texture loads; both changes are
  a few ALU ops — verified flat 60 fps (0 frames >20 ms over 300 forced
  full-effect renders) and zero load-time impact.

## 1.25.4

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/geometry@2.4.1
  - @ifc-lite/spatial@1.14.8
  - @ifc-lite/wasm@2.5.1

## 1.25.3

### Patch Changes

- [#1029](https://github.com/LTplus-AG/ifc-lite/pull/1029) [`cef9989`](https://github.com/LTplus-AG/ifc-lite/commit/cef99897ee287029c6db6bbaafcd2a35508af1be) Thanks [@louistrue](https://github.com/louistrue)! - fix(renderer): double-sided GPU pick pass — back-face culling could cull an
  element's entire camera-facing surface (IFC winding order varies), so clicks
  selected whatever was behind it (e.g. an IfcSpace behind a wall).

  fix(create): space bakes now survive the IFC round-trip —
  `addSpaceToStore` emits geometry in the model's native length unit
  (a space baked into a millimetre model used to export 1000× too small),
  and `resolveSpatialAnchor` no longer fails on models without
  `IfcOwnerHistory` (OPTIONAL from IFC4 onward); builders emit `$` instead.

  fix(viewer): Space Sketch surfaces real bake errors instead of counting
  them as "already a space" skips, reveals the (persisted) Spaces class
  visibility after a successful bake, and the toolbar button is edit-mode
  gated with a distinct icon.

- Updated dependencies [[`7bd0459`](https://github.com/LTplus-AG/ifc-lite/commit/7bd045963b1339a35bd73d1aad18ff29de7db692)]:
  - @ifc-lite/wasm@2.5.0

## 1.25.2

### Patch Changes

- [#1015](https://github.com/LTplus-AG/ifc-lite/pull/1015) [`417ea3f`](https://github.com/LTplus-AG/ifc-lite/commit/417ea3fa5a6a0bcd71b06ba08b83d824af49bf3c) Thanks [@louistrue](https://github.com/louistrue)! - Fix selected-object colour bleeding through the selection highlight. The highlight was a fresnel _glow_ — `mix(litColor, highlightColor, fresnel * 0.5 + 0.2)` — so at a face viewed head-on the mix factor floored at 0.2, leaving ~80% of the lit object colour visible (e.g. the green IfcSite and red roof slab showed through the blue highlight, as a lighting-dependent gradient). The selection highlight is now a single flat colour, so a selected object reads as one uniform blue with no base-colour bleed and no gradient.

## 1.25.1

### Patch Changes

- [#946](https://github.com/LTplus-AG/ifc-lite/pull/946) [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0) Thanks [@louistrue](https://github.com/louistrue)! - Fix a batch of verified findings from a full-codebase review (security, correctness,
  data-loss, and resource/memory leaks). Highlights:

  **Security**

  - collab-server: a malformed WebSocket frame no longer crashes the whole process
    (decode is wrapped; a bad frame is rejected/audited instead of throwing).
  - mcp: the local HTTP transport now validates `Host`/`Origin` and no longer sends a
    wildcard `Access-Control-Allow-Origin`, closing a DNS-rebinding/CSRF hole; the
    `AuthScope.modelIds` allowlist is now enforced at model resolution.
  - server-bin: `extractZip` uses `execFileSync` (argv, no shell), removing command
    injection via archive/destination paths.
  - export / sdk / cli / mcp / lists / viewer CSV exporters now neutralize spreadsheet
    formula injection (CWE-1236) consistently.
  - create-ifc-lite: validates the project name (no path traversal) and drops the
    unused `execSync`-based downloader.
  - embed-sdk: inbound `postMessage` now validates `event.origin`.

  **Correctness / data-loss**

  - parser: `lengthUnitScale` survives the worker transport; the nested STEP list
    parser is string-aware (commas/parens inside quoted values no longer mis-split).
  - mutations: deleting a property from a session-created pset and replaying
    `UPDATE_ATTRIBUTE` / `CREATE_PROPERTY_SET` mutations now work.
  - export: merged-export ID remapping no longer rewrites `#N` inside quoted strings.
  - drawing-2d: GPU section cutter triangle upload/readback use correct WGSL std-layout
    offsets and strides.
  - ifcx: cyclic children no longer abort the parse; spatial children round-trip; the
    mesh transform guards a zero/non-finite homogeneous `w`.
  - data / cache: a `NULL` string property value stays `null` instead of becoming `""`.
  - pointcloud, bcf, server-client, query, viewer-core, viewer store/federation: assorted
    decoding, federation-id, and selection-state fixes.

  **Resource / memory leaks**

  - geometry, query (DuckDB), renderer (GPU buffers), collab (federation presence),
    sandbox (host log capture + runtime), mcp (clash mesh cache), server-bin (signal
    listeners), and the viewer renderer on unmount now release resources deterministically.

  **Hardening (apps, not published)**

  - server: a dedicated `server-release` Cargo profile (`panic = "unwind"`) plus a
    `CatchPanicLayer` contain a malformed-IFC parse panic to the offending request
    instead of aborting the whole server.
  - desktop (Tauri): a Content-Security-Policy is set, and unused `shell:*` /
    `fs:allow-write|mkdir|remove` capabilities (and the unused shell plugin) are removed.

  **Second pass** (additional verified findings)

  - collab-server: S3 log load now follows `ListObjectsV2` pagination (no dropped frames);
    awareness frames are size-capped + rate-limited; path-lock verify runs after role/rate-limit;
    the blob route requires auth and `/metrics` can be token-gated.
  - server-bin: downloaded binaries are SHA-256 verified against a release sidecar (fail-closed on
    mismatch, warn-if-absent for older releases).
  - extensions: inner-ring capability check fails _closed_ for unknown namespaces; signing
    canonicalization is now injective (length-prefixed).
  - correctness/leaks: mutations quantity type+unit preserved on replay; `findByProperty` boolean
    comparisons; Parquet REAL columns kept as Float64; blob GC fail-safe on missing `uploadedAt`;
    spatial-hierarchy + codegen cycle guards; BVH NaN edge; bSDD/playground caches bounded;
    point-cloud GPU asset freed on federation error; mcp `parseColor` rejects non-hex; bcf/SVG/STEP
    output escaping; and more.

- Updated dependencies [[`55fd14e`](https://github.com/LTplus-AG/ifc-lite/commit/55fd14e5017f626567b10622bb41ddac3311e70c), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`90060b7`](https://github.com/LTplus-AG/ifc-lite/commit/90060b7eaad7a07bdab13907c1b52bb24fbc8597)]:
  - @ifc-lite/geometry@2.3.0
  - @ifc-lite/wasm@2.3.0
  - @ifc-lite/spatial@1.14.7

## 1.25.0

### Minor Changes

- [#969](https://github.com/LTplus-AG/ifc-lite/pull/969) [`f3cb460`](https://github.com/LTplus-AG/ifc-lite/commit/f3cb4600bf67f60a200a90bc70c233effbabe76e) Thanks [@Blogbotana](https://github.com/Blogbotana)! - feat(grids): render structural grids in apps/viewer ([#967](https://github.com/LTplus-AG/ifc-lite/issues/967))

  Wire the structural-grid SDK from [#966](https://github.com/LTplus-AG/ifc-lite/issues/966) into the in-repo viewer, mirroring the
  alignment-lines stack (lines-only for now).

  - **`@ifc-lite/renderer`**: `uploadGridLines3D` / `clearGridLines3D` (+ internal
    `hasGridLines3D` / `drawGridLines3D`) — a dedicated grid line buffer drawn
    through the existing line pipeline, independent of the annotation/alignment
    overlays. Unlike alignment, grid lines don't expand model bounds (they sit
    behind a visibility toggle and routinely extend past the envelope). Also frees
    the alignment + grid line buffers on overlay `dispose()`.
  - **`@ifc-lite/viewer`**: `useGridLines3D` hook (mirrors `useAlignmentLines3D`,
    calls `GeometryProcessor.parseGridLines`), wired in `Viewport` and gated by the
    existing `ifcGrid` type-visibility toggle.

  3D tag/bubble labels and full polyline sampling for curved axes are deferred (see
  [#967](https://github.com/LTplus-AG/ifc-lite/issues/967)).

- [#962](https://github.com/LTplus-AG/ifc-lite/pull/962) [`778fc99`](https://github.com/LTplus-AG/ifc-lite/commit/778fc9989fc44bf1be70b81d25a635da7e857719) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC surface textures on tessellated geometry ([#961](https://github.com/LTplus-AG/ifc-lite/issues/961)).

  `IfcBlobTexture` (embedded PNG **and** JPEG) and `IfcPixelTexture` (raw pixel
  literals) are now decoded to RGBA8 entirely in Rust (the `png` and
  `jpeg-decoder` crates) and the per-triangle `IfcIndexedTriangleTextureMap` /
  `IfcTextureVertexList` coordinates are emitted as per-vertex UVs in lockstep with
  the flat-shaded tessellation (the authored texture coordinates are used directly,
  mapping the image ~1:1 like the buildingSMART reference; the whole-shell
  orientation flip is mirrored onto the texture indices so UVs stay aligned). The
  decoded RGBA + UVs ride on `MeshData` across the wasm boundary; the WebGPU
  renderer gains a dedicated textured pipeline that uploads the texture and draws
  textured meshes in their own sub-pass, preserving picking, section-clipping and
  flat-shading. The buildingSMART annex-E "tessellated shape with style" boilers
  now render textured instead of flat white.

  All image/texture decoding lives in Rust so the server, CLI and SDK get the same
  result — the browser only uploads the bytes to the GPU. `IfcImageTexture`
  (external URL) remains out of scope (needs an async fetch resolver).

### Patch Changes

- Updated dependencies [[`778fc99`](https://github.com/LTplus-AG/ifc-lite/commit/778fc9989fc44bf1be70b81d25a635da7e857719), [`778fc99`](https://github.com/LTplus-AG/ifc-lite/commit/778fc9989fc44bf1be70b81d25a635da7e857719), [`f99666a`](https://github.com/LTplus-AG/ifc-lite/commit/f99666ae028a88f1378422dd20900929f026cd2b), [`773b508`](https://github.com/LTplus-AG/ifc-lite/commit/773b5086456de3c61bdde8a72dd3d35325e2e995)]:
  - @ifc-lite/wasm@2.2.0
  - @ifc-lite/geometry@2.2.0

## 1.24.0

### Minor Changes

- [#889](https://github.com/LTplus-AG/ifc-lite/pull/889) [`32c2f01`](https://github.com/LTplus-AG/ifc-lite/commit/32c2f014c668b97247d6cec236e53d1573201662) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcAlignment` as a thin centerline **line** instead of a triangulated
  ribbon, matching how IfcGrid axes and IfcAnnotation curves draw.

  `IfcAlignment` carries its geometry in the `Axis` curve (`IfcAlignmentCurve` or
  `IfcPolyline`), not a `Representation`. Previously the streaming batch mesher
  routed it through the whole-element `IfcAlignmentProcessor`, which sampled the
  directrix into a thin solid ribbon strip — visually wrong for what is a
  centerline. Now the alignment is sampled straight into a line-list overlay:

  - **`@ifc-lite/wasm`** gains `IfcAPI.parseAlignmentLines(content)`, which walks
    every `IfcAlignment`, resolves its `Axis` directrix, samples the centerline
    (1 file-unit station spacing, adaptive cap at 5000 samples) and returns a flat
    `Float32Array` of 3D line-list vertices `[x0,y0,z0, x1,y1,z1, …]` in the
    renderer's Y-up, RTC-subtracted, metres world space — the same frame the mesh
    pipeline produces, so the line lands on the same ground as the terrain.
  - **`@ifc-lite/geometry`** surfaces it as `GeometryProcessor.parseAlignmentLines`.
  - **`@ifc-lite/renderer`** gains `uploadAlignmentLines3D` / `clearAlignmentLines3D`,
    drawing the centerline through the existing line pipeline (separate buffer).

  The batch mesher no longer special-cases `IfcAlignment` into the ribbon
  processor (reverted to the prior skip), so alignments are lines-only — never
  both. In the viewer the centerline renders whenever a model carries an
  alignment (no toggle).

  Regression coverage: `alignment_lines` unit tests in
  `rust/wasm-bindings/src/api/alignment_lines.rs` pin the contract — a planar
  polyline alignment emits an even-count line-list whose start maps to the
  renderer origin and whose extent matches the directrix, and a file with no
  alignment emits an empty array.

### Patch Changes

- Updated dependencies [[`175f8e3`](https://github.com/LTplus-AG/ifc-lite/commit/175f8e3ed93acba35f2efcb57993dd137ff7a241), [`32c2f01`](https://github.com/LTplus-AG/ifc-lite/commit/32c2f014c668b97247d6cec236e53d1573201662)]:
  - @ifc-lite/wasm@2.1.0
  - @ifc-lite/geometry@2.1.0

## 1.23.1

### Patch Changes

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Centralize IFC STEP entity scan selection behind a typed scanner helper, remove the unused duplicate `parseEntityOnDemand` implementation, keep the legacy `parse()` adapter on the shared scan path, route LOD exports through shared/adaptive ingestion paths, persist cache entity-index columns to avoid cache reload rescans, and update public docs away from legacy sync parse/geometry paths.

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/wasm@2.0.0
  - @ifc-lite/geometry@2.0.0
  - @ifc-lite/spatial@1.14.6

## 1.23.0

### Minor Changes

- [#872](https://github.com/LTplus-AG/ifc-lite/pull/872) [`680f979`](https://github.com/LTplus-AG/ifc-lite/commit/680f979385e6073ee99b4b31824490cb0c8d30f0) Thanks [@louistrue](https://github.com/louistrue)! - ROOT-CAUSE fix for visible triangulation / scar lines on flat surfaces
  after every CSG operation (opening subtraction, layer slicing). Switch
  the main fragment shader from interpolated vertex normals to
  derivative-based flat shading for the lit normal, matching the
  industry standard for BIM/CAD viewers (Three.js
  `material.flatShading`, Autodesk Forge, Speckle, xeokit).

  ### Why this is the right fix

  The visible "horizontal striations on walls", "stripes on slabs",
  "triangulation lines" the user reports across the legacy BSP kernel
  AND the Manifold kernel all come from one thing: per-vertex normal
  averaging on a mesh whose strip-boundary vertices carry slightly
  different f32 positions / normals coming out of the CSG. CPU-side
  welding + crease-aware smoothing (the previous attempts on PR [#861](https://github.com/LTplus-AG/ifc-lite/issues/861))
  helps but never fully eliminates it — any per-vertex normal can carry
  sub-ulp noise that the rasteriser amplifies into a visible line at
  strip boundaries.

  `cross(dpdx(worldPos), dpdy(worldPos))` evaluates to the EXACT face
  normal in the fragment shader. Every fragment on a flat face — across
  an arbitrarily-fine triangulation — gets the IDENTICAL normal, so
  coplanar splits become invisible by construction. The CSG kernel can
  emit as many strip triangles as it wants; the rendered surface looks
  like one continuous face.

  ### Trade-off

  Genuinely curved surfaces (cylinder tessellations, BSpline
  approximations) shade with visible facets at the triangle resolution
  the IFC author chose. For BIM that's acceptable — curved surfaces are
  < 5 % of typical model triangle count and the faceting matches
  Revit / ArchiCAD on-screen behaviour at default quality. Future work
  could add a per-primitive smooth-shading flag for explicit smooth
  surfaces; until then, flat-by-default is correct for the dominant case.

  ### Secondary fix

  The edge-enhancement pass also switched from interpolated-vertex-normal
  gradient to face-normal gradient. Without that change the edge
  enhancer would draw the same false dark stripes from vertex-normal
  noise — only the LIT normal would be clean. Now both light and edge
  agree: coplanar adjacent triangles produce zero gradient → no spurious
  edge; real wall-meets-floor creases produce a large gradient → the
  intended outline.

  ### Verification

  `pnpm --filter @ifc-lite/renderer build` typechecks clean. The fix is
  a shader-only change to `packages/renderer/src/shaders/main.wgsl.ts`;
  no Rust or test changes required. Visual verification on deploy
  preview required — load any model that previously showed scar lines
  (BIMcollab Example, ifc4 walls with openings, etc.).

### Patch Changes

- Updated dependencies [[`cc28f46`](https://github.com/LTplus-AG/ifc-lite/commit/cc28f4675b7cdca67ff6c97a6461337e17468fd2), [`df912ca`](https://github.com/LTplus-AG/ifc-lite/commit/df912cafb1f3632abadee5134324165e5c1a084f), [`eada6ad`](https://github.com/LTplus-AG/ifc-lite/commit/eada6ad841d0dd5179088a8ba0b2bc6783d33e8d), [`9e2a644`](https://github.com/LTplus-AG/ifc-lite/commit/9e2a6440ff658f0c5fd58fc23d193fb8ddd897a4), [`b2d6f2a`](https://github.com/LTplus-AG/ifc-lite/commit/b2d6f2a023935446ae8e9b7dc6e436dedd1555ad), [`4632362`](https://github.com/LTplus-AG/ifc-lite/commit/46323626deed90ac5d5221569831ea6fcd6e0889), [`14d69d3`](https://github.com/LTplus-AG/ifc-lite/commit/14d69d3359a0415d7bc8798411483a9f47c75ff3)]:
  - @ifc-lite/wasm@1.20.0

## 1.22.2

### Patch Changes

- [#839](https://github.com/LTplus-AG/ifc-lite/pull/839) [`8c1632c`](https://github.com/LTplus-AG/ifc-lite/commit/8c1632ceb63ff4cfdbac4f2936d54d2d3a7e2f1b) Thanks [@louistrue](https://github.com/louistrue)! - Improve IFC annotation legibility in 3D (issue [#812](https://github.com/LTplus-AG/ifc-lite/issues/812) follow-up):

  - **All annotation text now billboards to the camera.** Previously only
    IfcGridAxis tags rebuilt in the screen-aligned basis; IfcAnnotation
    text (dimensions, leader labels, room tags) kept its authored
    in-plane orientation. In oblique views that text collapsed to a
    smeared sliver of pixels — the "distorted dimension labels in
    FZK-Haus" symptom from the issue. The shader path was already
    per-instance billboard-aware, so the change is just a flag flip at
    upload time; anchor and alignment are unchanged.

  - **Grid bubbles no longer paint a white disc behind the tag.** The
    bubble interior is now transparent, so geometry behind a grid line
    reads through the bubble in 3D. The black outline ring (◯) and tag
    glyph are unchanged — the white ● fill instance has been removed
    from `emit_bubble`, which also drops one text instance per bubble.

  - **Annotation text no longer z-fights coplanar surfaces.** Now that
    every glyph billboards, the quad faces the camera with zero depth
    slope across its screen extent — which means the text pipeline's
    `depthBiasSlopeScale: -0.5` contributes ~0 and only the small `-4`
    constant survives, not enough to beat MSAA jitter on a label drawn
    exactly on a wall/floor face (visible as dimension digits strobing
    against terrain in 3D). The symbolic-overlay text shader now applies
    the same `clip.z + 5e-5 * clip.w` reverse-Z nudge the section-2D
    line pipeline already uses — depth-format-independent, slope-
    independent, and large enough to clear coplanar jitter without
    pulling the label visibly off the surface.

- Updated dependencies [[`8c1632c`](https://github.com/LTplus-AG/ifc-lite/commit/8c1632ceb63ff4cfdbac4f2936d54d2d3a7e2f1b), [`231e494`](https://github.com/LTplus-AG/ifc-lite/commit/231e494e7ee920c5219d7fa5c5c6dde4c2bced2a), [`279d897`](https://github.com/LTplus-AG/ifc-lite/commit/279d897dd6e28214930a6b0fffe01dd813141ee0), [`d83fc42`](https://github.com/LTplus-AG/ifc-lite/commit/d83fc424a6b9d2a786e2dfaabe1dc2fb8746d07c)]:
  - @ifc-lite/wasm@1.19.2

## 1.22.1

### Patch Changes

- [#815](https://github.com/LTplus-AG/ifc-lite/pull/815) [`bc1a85d`](https://github.com/LTplus-AG/ifc-lite/commit/bc1a85dd532386774bcc76025de06b4fcf493937) Thanks [@louistrue](https://github.com/louistrue)! - Make IFC annotation overlays usable in real drawings (issue [#812](https://github.com/LTplus-AG/ifc-lite/issues/812) follow-up
  to the annotation text feature):

  - **3D z-fight fix**: annotation lines, fills, and text pipelines now apply
    a reverse-Z `depthBias` / `depthBiasSlopeScale` so a label drawn exactly
    on a wall/floor face no longer disappears or strobes. This was the user-
    reported "coplanar glitch" — the per-fragment depth-equal pass plus MSAA
    jitter was the actual cause, not line weight. The pipelines remain
    `depthCompare: 'greater-equal'` so foreground geometry still occludes the
    overlay correctly.

  - **Annotations in 2D section views**: the Section 2D panel now overlays
    IfcAnnotation curves, text, and fills on the section drawing when their
    authored storey elevation falls inside the cut's view-range on the cut
    axis. New `showIfcAnnotations` flag on `drawing2DDisplayOptions` (defaults
    on) and a header toggle (Tag icon, next to Symbolic-vs-Cut) wire it up.
    The toggle is currently active only for floor-plan views (`axis='down'`);
    elevation/section axes need a separate coord-reorientation pass and are
    disabled in the UI.

  The 2D path reuses the existing module-global parse cache from
  `useSymbolicAnnotations`, so the WASM symbolic-representation parse runs
  at most once per loaded model regardless of how many overlay surfaces are
  active.

- [#815](https://github.com/LTplus-AG/ifc-lite/pull/815) [`bc1a85d`](https://github.com/LTplus-AG/ifc-lite/commit/bc1a85dd532386774bcc76025de06b4fcf493937) Thanks [@louistrue](https://github.com/louistrue)! - Fix invalid WebGPU pipeline error on the 2D section overlay line pipeline.
  After [#812](https://github.com/LTplus-AG/ifc-lite/issues/812) the line pipeline carried `depthBias` / `depthBiasSlopeScale` /
  `depthBiasClamp` alongside `topology: 'line-list'`, which the WebGPU spec
  rejects ("Depth bias is not compatible with non-triangle topology
  LineList"). The invalid pipeline then surfaced a second error on every
  `set_pipeline` for section cut outlines and 3D annotation lines.

  The depth-bias fields are removed from the pipeline and the equivalent
  reverse-Z decal nudge is now applied directly in the line vertex shader
  (`clip.z + 5e-5 * clip.w`), preserving the [#812](https://github.com/LTplus-AG/ifc-lite/issues/812) coplanar-line fix while
  producing a valid WebGPU pipeline.

- Updated dependencies [[`bdb9978`](https://github.com/LTplus-AG/ifc-lite/commit/bdb997842fe38627fefbcddf250fc0136289bc84), [`ee6dbae`](https://github.com/LTplus-AG/ifc-lite/commit/ee6dbaedcc205b08728fa3e235bc3028d32b65e3)]:
  - @ifc-lite/wasm@1.19.1

## 1.22.0

### Minor Changes

- [#659](https://github.com/LTplus-AG/ifc-lite/pull/659) [`f209e34`](https://github.com/LTplus-AG/ifc-lite/commit/f209e342c306041ea045bc108595676efa671eec) Thanks [@louistrue](https://github.com/louistrue)! - Render IfcAnnotation 2D representations as a 3D drawing-layer overlay
  (closes [#653](https://github.com/LTplus-AG/ifc-lite/issues/653)). Implements the BIMVision-style "model + annotations =
  engineering drawing" effect described by the OP.

  What's covered:

  - **Rust WASM**: new `SymbolicText` and `SymbolicFillArea` types
    carried alongside the existing symbolic polyline output. The parser
    walks `IfcTextLiteralWithExtent.Placement` and
    `IfcAnnotationFillArea.OuterBoundary`/`InnerBoundaries` (across
    `IfcPolyline` and `IfcIndexedPolyCurve`).
  - **TS hook**: `useSymbolicAnnotationsRichData()` returns 3D-lifted
    texts + fills with per-storey resolution. Module-level parse cache
    is now keyed on `byteLength + FNV-1a fingerprints of head/mid/tail`,
    so federated views with same-size IFCs no longer alias each other.
    Storey elevation handling distinguishes "no authored elevation"
    from "elevation = 0.0" (the previous sentinel collapsed both to
    the fallback Y).
  - **Renderer**: two new WebGPU pipelines — `SymbolicFillPipeline`
    (ear-clipping triangulation with rightmost-vertex bridge-edge
    hole stitching, premultiplied-alpha blend) and
    `SymbolicTextPipeline` (Canvas2D glyph atlas → instanced WebGPU
    quads). Both declare matching MSAA sample count + the 2-color-
    target attachment shape used by the main render pass, and run with
    reverse-Z `greater-equal` depth compare so they composite correctly
    against the scene.
  - **Viewport wiring**: `Viewport.tsx` calls the new hook unconditionally
    whenever the user enables the IFC Annotations toggle — no section-
    plane gating, since annotations are a free-floating drawing layer.

  Deferred (no behaviour change, follow-up):

  - `IfcStyledItem` → `IfcFillAreaStyleHatching` resolution. The parser
    stubs in a default opaque dark-grey solid fill; the renderer is
    ready to consume a hatch style once the styled-item index lands.

### Patch Changes

- Updated dependencies [[`f209e34`](https://github.com/LTplus-AG/ifc-lite/commit/f209e342c306041ea045bc108595676efa671eec)]:
  - @ifc-lite/wasm@1.19.0

## 1.21.0

### Minor Changes

- [#723](https://github.com/LTplus-AG/ifc-lite/pull/723) [`b055b11`](https://github.com/LTplus-AG/ifc-lite/commit/b055b118c1ecf5250bb236a74d2da6ee85345c9f) Thanks [@louistrue](https://github.com/louistrue)! - Add `Scene.removeMeshesForEntity(expressId)` and `Scene.translateMeshesForEntity(expressId, delta)` plus their bulk variants so authoring actions can keep the rendered scene in sync with IFC mutations.

  `removeMeshesForEntity` drops GPU buffers + bbox + meshDataMap entry for a tombstoned entity instead of relying on the visibility set — used by the viewer's split / delete pathway.

  `translateMeshesForEntity` applies a renderer-frame delta in place on `MeshData.positions`, clears the entity's bounding-box cache, and marks affected buckets for re-batch on the next `rebuildPendingBatches`. Used by the viewer's `translateEntity` / `setEntityPosition` actions so the visible mesh follows the gizmo and the numeric-move card without a full reload.

  For color-merged meshes (per-vertex `entityIds`), both helpers skip the shared geometry and just de-register / leave-alone the requested entity — the geometry is still real, only the IFC tombstone says we should stop counting it.

## 1.20.1

### Patch Changes

- [#682](https://github.com/louistrue/ifc-lite/pull/682) [`cb15422`](https://github.com/louistrue/ifc-lite/commit/cb15422794118d1743d8a6027e5a1cff1e01e328) Thanks [@louistrue](https://github.com/louistrue)! - Fix lens / Pset colour rules silently failing on IfcSpace, IfcOpeningElement, and other transparent-by-default entity types (issue #677).

  The lens system paints colour overrides through a second pass whose pipeline uses `depthCompare: 'equal'`, so it only paints where the base draw already wrote depth. The transparent pipeline runs with `depthWriteEnabled: false`, so any colour rule targeting an entity that defaults to transparent (IfcSpace alpha 0.3, IfcOpeningElement alpha 0.4, glass, …) was silently dropped — the equality test never matched and the chosen colour never appeared.

  The renderer now consults `scene.getColorOverrides()` when classifying meshes and batches for the opaque-vs-transparent pipeline split. Meshes whose `expressId` carries an override at alpha ≥ 0.2 are promoted to the opaque pipeline so the base draw writes depth, and the overlay paint pass then paints the chosen colour on top. Ghost-tier auto-fades (alpha 0.15) are deliberately left in the transparent path to preserve existing fade behaviour for unmatched entities.

  Transparent batches with **mixed** override membership (e.g. a colour rule targeting only some IfcSpaces) are split into a "promoted" sub-batch (all overridden — opaque routing) and a "remaining" sub-batch (no overrides — transparent routing) via the existing partial-batch cache, so non-overridden batchmates keep their native transparent rendering. The classifier itself only promotes batches where every id is deliberately overridden.

  `Scene.getColorOverrides()` returns a `ReadonlyMap` view and `setColorOverrides` takes a defensive copy, so external callers can't mutate the renderer's pipeline-routing state out from under the overlay batches.

  Pure routing logic lives in a new `overlay-routing.ts` helper that's unit-tested without a GPU device (22 tests).

## 1.20.0

### Minor Changes

- [#650](https://github.com/louistrue/ifc-lite/pull/650) [`2ff772d`](https://github.com/louistrue/ifc-lite/commit/2ff772d0174f8cd6657f7e4090e15bc7744e8158) Thanks [@louistrue](https://github.com/louistrue)! - Arbitrary-normal section planes with face-pick (Bonsai-style) and a
  properly-rendered cap on tilted planes (#243). Click any face in the
  section tool's "Pick" mode to cut through it; the kept half-space
  defaults to the side facing the camera. The cardinal "Down / Front /
  Side" presets are unchanged.

  Renderer:

  - New `planeBasis(normal)` + `nearestCardinalAxis(normal)` exports
    derive a deterministic in-plane basis used by both the cap renderer
    and the 2D cutter — without a single shared derivation the cap hatch
    rotated when state was reconstructed.
  - `SectionPlaneRenderOptions` and `SectionPlane` gain optional
    `normal` + `distance` fields. When set, the shader clips on that
    plane verbatim (no axis mapping, no building-rotation, no
    position-percentage math) and the gizmo renders as a violet quad
    oriented from `planeBasis(normal)`.
  - `Section2DOverlayRenderer.uploadDrawing` accepts an optional
    `customPlane = { origin, tangent, bitangent }`. When supplied it
    replaces the cardinal-axis 2D→3D coordinate swap with
    `origin + tangent·x + bitangent·y`, so the cap silhouette lands
    exactly on the tilted plane (the bug PR #581 hid by suppressing the
    cap entirely for non-cardinal planes).

  Drawing-2d:

  - `SectionPlaneConfig` gains an optional `customPlane`. `SectionCutter`
    uses it verbatim for the plane equation and projects intersections
    to 2D via `(dot(p − origin, tangent), dot(p − origin, bitangent))`,
    matching the cap renderer's lift exactly.
  - `DrawingGenerator` now rebuilds the CPU cutter on each `generate()`
    call so a switch from cardinal to custom (or between custom planes)
    takes effect immediately.

  Tests: 11 new viewer tests covering normalisation, sign-preserving
  cardinal mapping, basis orthonormality, half-space flip, slice
  clearing on cardinal preset, and degenerate-normal handling. 6 new
  renderer tests covering basis derivation across cardinal axes,
  near-axis tilts, and the +Y / −Y reference-axis boundary.

## 1.19.1

### Patch Changes

- [#645](https://github.com/louistrue/ifc-lite/pull/645) [`9d5f927`](https://github.com/louistrue/ifc-lite/commit/9d5f92774f8c1c29061523678aa7b406fa68e3e6) Thanks [@louistrue](https://github.com/louistrue)! - Fix GPU picker silently failing on small models. `Picker.pick()` was
  reading back a 1×1 `depth-only` texel for click-to-world unprojection,
  which WebGPU rejects — depth/stencil-format copies must cover the full
  subresource. Clicks on files small enough to take the GPU picker path
  (≤500 mesh pieces; larger models hit the CPU-raycast fallback) silently
  resolved to `null`, leaving no 3D highlight and no property panel. The
  depth readback now copies the full depth image and indexes the mapped
  buffer client-side; no shader, pipeline, or point-picker changes.
- Updated dependencies [[`1d6e99b`](https://github.com/louistrue/ifc-lite/commit/1d6e99bb23f67e20a192f362ba65ee73a8180f69), [`b6e83d3`](https://github.com/louistrue/ifc-lite/commit/b6e83d3ac4f04fe7c439bf282a25963c6db0b909), [`6f052c3`](https://github.com/louistrue/ifc-lite/commit/6f052c309a99edd1d9a6925d44bbc2aed6cd10a5), [`b8a8206`](https://github.com/louistrue/ifc-lite/commit/b8a82062c4392d05224561dda8a2767a8b7b1857)]:
  - @ifc-lite/wasm@1.16.10
  - @ifc-lite/geometry@1.18.1

## 1.19.0

### Minor Changes

- [#614](https://github.com/louistrue/ifc-lite/pull/614) [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e) Thanks [@louistrue](https://github.com/louistrue)! - Per-class visibility toggles for ASPRS-classified point clouds.

  A new "Classes" section in the point cloud panel exposes a checkbox
  list of every LAS 1.4 standard class (Ground, Vegetation, Building,
  Water, Wires, Bridge deck, ...). Toggling a class hides every point
  with that classification. Works in any colour mode; the swatch
  colours mirror the splat shader's classification palette so the UI
  matches what's on screen.

  Implementation:

  - New `pointCloudClassMask: number` (u32 bitmask, default
    `0xFFFFFFFF`) on the point cloud slice. `togglePointCloudClass(id)`
    flips a single bit; `setPointCloudClassMask(mask)` replaces all 32.
  - `PointCloudRenderOptions.classMask` plumbed through the renderer.
    Stored in uniform slot `flags.w` (was unused).
  - Splat shader checks `(flags.w >> classId) & 1` per vertex; hidden
    classes get a degenerate `clipPos = vec4(0, 0, -2, 1)` so they're
    culled before rasterisation rather than wasted on a fragment-stage
    discard.
  - New `PointCloudClasses` component in the panel renders a
    `<details>` collapsible with "Show all" + per-class toggles. A
    badge surfaces "N of 32 visible" when not all are on.
  - `usePointCloudSync` forwards the mask to
    `setPointCloudOptions({ classMask })`.

  Class ids ≥32 always show — the mask only covers the standard
  range. Custom-labelled scans need a richer UI (deferred).

- [#614](https://github.com/louistrue/ifc-lite/pull/614) [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e) Thanks [@louistrue](https://github.com/louistrue)! - BIM ↔ scan deviation heatmap — GPU compute pipeline that colours each
  scan point by signed distance to the nearest mesh surface. Works with
  every IFC ingest path (STEP / IFCx / GLB / federated) and with every
  point cloud format (inline IFCx + streamed LAS / LAZ / PLY / PCD / E57
  / PTS / XYZ — anywhere `Scene.forEachMeshData` reaches and any node
  the splat pipeline already renders).

  Pipeline:

  1. **Per-triangle BVH** built from `Scene.forEachMeshData()` —
     reaches every CPU-side `MeshData` regardless of source. Median
     split along longest axis, max 16 tris per leaf, flattened to a
     `Float32Array` of 32-byte nodes during the build (no second
     pass).
  2. **Two GPU storage buffers** — nodes + triangles — uploaded once
     per mesh-set change. Cached by a `(meshCount, totalPositions)`
     fingerprint so re-running deviation against the same model is a
     pure dispatch.
  3. **Compute shader** with stack-based BVH descent (workgroup-size
     64). Per point: descend BVH pruning by squared point-to-AABB
     distance, run Ericson §5.1.5 closest-point-on-triangle on every
     leaf candidate, output signed distance via the closest face's
     precomputed normal.
  4. **Per-chunk deviation buffer** allocated alongside the splat
     vertex buffer (`STORAGE | VERTEX | COPY_DST`, 4 bytes per point,
     zero-initialised). Compute reads the vertex buffer's positions
     directly — no CPU copy of streamed clouds needed.
  5. **Splat shader** gains a 2nd vertex buffer (location 4 = `f32`
     deviation), a new `deviation` color mode, and a diverging
     blue → white → red `deviation_ramp`. Uniform block grows by 16
     bytes (new `deviationRange: vec4<f32>` slot for centre + half-
     range), `POINT_UNIFORM_SIZE` 208 → 224.
  6. **Public API** — `Renderer.computeDeviations({ maxRange?,
forceRebuild? })` returns `{ bvhTriangles, bvhNodes,
chunksProcessed, pointsProcessed, bounds, suggestedHalfRange }`.
     Awaits `queue.onSubmittedWorkDone` so callers see populated
     buffers when the promise resolves.
  7. **UI** — new `DeviationPanel` inside `PointCloudPanel`. Compute
     button (gated on `triangleCount > 0`), live progress + duration
     readout, range slider in millimetres (1 mm to 1 m), inline
     blue-white-red legend. Auto-suggests a half-range from the BVH
     bbox (±max-extent / 1000) and auto-switches the colour mode to
     `deviation` on success.
  8. **Slice** — `pointCloudColorMode` gains `'deviation'`, plus
     `pointCloudDeviationCenterOffset`, `pointCloudDeviationHalfRange`
     (default ±5 cm), and `pointCloudDeviationComputed`. Sync hook
     forwards the range to the renderer uniform.

  Sign convention: positive = scan point is on the outward-normal
  side of the closest triangle (typical "scan overshoots wall by
  5 mm"). Negative = inside / behind. Non-watertight BIM (typical
  IFC) means "inside the building" isn't globally defined, but
  per-surface front/back is always meaningful.

  Limitations / future work:

  - The dispatch processes every uploaded point against every
    triangle in the scene; isolated / hidden meshes still contribute
    to the BVH. A `meshFilter` predicate is a natural follow-up.
  - Histogram + auto-range from p5/p95 not yet implemented — the
    default half-range suggestion is a coarse bbox/1000 heuristic.
    Phase B will add a 2nd compute pass with atomic histogram.
  - The BVH walk uses a 64-deep per-thread stack. Pathologically
    unbalanced trees (>64 deep) silently drop the deepest branch.
    Real BIMs don't get there; SAH or surface-area cost would help
    if we ever hit it.

  Verified: full repo typecheck (24/24), 655 viewer tests, viewer
  Vite build green.

- [#614](https://github.com/louistrue/ifc-lite/pull/614) [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e) Thanks [@louistrue](https://github.com/louistrue)! - Near-term UX features from #611.

  **Hover XYZ readback.** GPU pick now also samples the depth texel at
  the click position and unprojects it through the inverse view-
  projection. `PickResult` carries an optional `worldXYZ`. Reverse-Z is
  honoured (depth=1 = near, 0 = far / miss). The hover tooltip shows
  `x, y, z` (2 decimals) under the entity id. Useful for measurement
  hooks and point-cloud picks where the synthetic entity has no
  surface property to display.

  **Solid-color picker.** When the point-cloud panel's colour mode is
  set to `fixed`, a native `<input type="color">` swatch appears.
  Hex round-trips through the existing `[r,g,b,a]` store tuple.

  **Colour-mode legend.** A new `PointCloudLegend` component renders
  inline beneath the colour-mode buttons:

  - Classification → list of ASPRS LAS 1.4 class id / colour swatch /
    label (Ground, Vegetation, Building, ...). Palette mirrors
    `point-shader.wgsl.ts` exactly.
  - Intensity → black-to-white gradient bar with low/high labels.
  - Height → cool-warm gradient bar (blue → cyan → green → yellow →
    red), matching the shader's `height_ramp`.
    RGB and Solid don't render a legend.

  **Cancel button for in-flight streams.** New
  `activeStreamCanceller` field on the loading slice. Both ingest
  sites (`useIfcLoader`, `useIfcFederation`) register
  `() => streamHandle.cancel()` after starting and clear on success /
  error. `StatusBar` shows a Cancel button while the canceller is
  non-null. AbortError on cancel is reported as "Cancelled" rather
  than a scary error string.

- [#614](https://github.com/louistrue/ifc-lite/pull/614) [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e) Thanks [@louistrue](https://github.com/louistrue)! - GPU rectangle pick (marquee select) — meshes + point clouds.

  Hold `Ctrl` (or `⌘` on macOS) and drag with the left mouse button
  in the select tool to draw a rectangle. On release, every entity
  (mesh or point cloud) whose pixel falls inside the rect becomes
  the new selection. A teal-dashed SVG outline tracks the drag.

  Implementation:

  - `Picker.pickRect(x0, y0, x1, y1, …) → Set<expressId>` renders the
    same pick pass as `pick()` and reads back the texel rect, deduping
    hits to a Set. Mesh + point splats both participate (point splats
    share the depth buffer in the pick pass).
  - A new private `Picker.renderPickPass` extracts the shared render-
    pass setup so single-pixel `pick` and rect `pickRect` don't drift.
  - `PickingManager.pickRect` applies the same visibility filtering
    (`hiddenIds`, `isolatedIds`) as `pick`. The CPU-raycast and
    dynamic-mesh-creation fallbacks `pick` uses for very large batched
    models are skipped — rect pick only sees already-hydrated meshes.
  - `Renderer.pickRect` exposes the manager's API.
  - New `RectSelectionOverlay` component renders the dashed SVG box
    while dragging; lives inside `Viewport.tsx` as a sibling of the
    canvas.
  - `useMouseControls` tracks a new `mouseState.isRectSelecting` flag,
    suppresses orbit/pan during the drag, and on mouseup runs
    `renderer.pickRect(...)` and feeds the result into
    `setSelectedEntityIds`. A 4-pixel minimum rect size avoids
    clobbering selection on a stray Ctrl-click.
  - `MouseState.isRectSelecting?: boolean` and a new
    `setRectSelection?` callback added to `UseMouseControlsParams`.

  Lasso (polygonal) pick still pending — covered by issue #611's
  mid-term list. Per-class isolation for points is a separate
  follow-up.

- [#614](https://github.com/louistrue/ifc-lite/pull/614) [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e) Thanks [@louistrue](https://github.com/louistrue)! - Section-plane drag preview — render at 1/4 density during slider
  drag for responsive section-cutting on huge point clouds.

  The splat shader gains a `previewStride` uniform that culls
  `(instance_index % stride) != 0` at the start of `vs_main`. The
  section-plane position slider wires `onPointerDown` to set
  `previewStride: 4` and `onPointerUp` to restore `1`, so scans of
  millions of points stay responsive while the user drags.

  Implementation:

  - `POINT_UNIFORM_SIZE` bumped from 208 → 224 to add a new
    `extras: vec4<u32>` slot. `extras.x` carries `previewStride`;
    `yzw` reserved for future per-frame state.
  - `PointCloudRenderOptions.previewStride?: number` clamped to
    [1, 256] in the renderer.
  - Vertex shader culls hidden instances by writing
    `clipPos = vec4(0, 0, -2, 1)` (outside reverse-Z `[0, 1]`) so they
    drop pre-rasterisation.
  - New `pointCloudPreviewStride` field on the point cloud slice
    (default 1) with `setPointCloudPreviewStride` action.
  - `usePointCloudSync` forwards the stride to
    `setPointCloudOptions`.
  - `SectionOverlay`'s position slider triggers stride 4 on
    drag start (pointer + keyboard), 1 on release. Only flips when
    `pointCloudAssetCount > 0` so IFC-only sessions are unaffected.

  Triangle meshes ignore the stride — they're cheap enough that
  section drag was already smooth.

  Verified: full repo typecheck (24/24), 655 viewer tests, viewer
  Vite build green.

### Patch Changes

- [#614](https://github.com/louistrue/ifc-lite/pull/614) [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e) Thanks [@louistrue](https://github.com/louistrue)! - E57 ScaledInteger codec — bit-packed cartesian / intensity / colour.

  ScaledInteger is the more compact encoding most real-world Faro,
  Trimble, and Leica E57 exports use; previously we threw a clear
  error on these files. This change implements the decoder so they
  load directly.

  Per spec ASTM E2807-11 §6.3.4:

  - `bitsPerRecord = ceil(log2(maximum - minimum + 1))`
  - Bytestream stores `raw_int = original − minimum` packed LSB-first
    within each byte; decoded float = `(raw_int + minimum) * scale + offset`

  Implementation:

  - New `readBitsLE(bytes, bitOffset, bitsPerRecord)` walks a byte
    buffer and reconstructs each value into a JS number using
    `Math.pow(2, n)` instead of `<< n`, so precision holds up to 53
    bits (covers every real exporter — LiDAR + survey kit tops out
    around 32 bits). Wider fields throw a clear error.
  - `readCartesianStream` and `readIntensityStream` now branch on
    field kind: Float / Integer paths unchanged, ScaledInteger path
    bit-walks per record.
  - `writeColorChannel` extended with a ScaledInteger branch that
    remaps `raw → [0, 1]` via the declared min/max range.
  - Per-axis packet capacity computation now varies by field kind
    (Float = `length / byteSize`, ScaledInteger = `length * 8 / bitsPerRecord`)
    via `floatOrSiPointCapacity`.

  The "ScaledInteger throws clearly" error is removed for cartesian,
  intensity, and colour — all three now decode. The earlier multi-scan
  pose rejection stays in place; that's a separate piece of work.

  2 new tests:

  - 8-bit ScaledInteger across all three cartesian axes (round-trip
    through known raw values).
  - 12-bit ScaledInteger that crosses byte boundaries (proves the
    bit-pack walk is correct for non-multiples-of-8).

  Verified: 63 pointcloud unit tests pass, full repo typecheck (24/24),
  viewer Vite build green.

- [#614](https://github.com/louistrue/ifc-lite/pull/614) [`7efc878`](https://github.com/louistrue/ifc-lite/commit/7efc8783314559b674509131f1e203ae7c1fda8e) Thanks [@louistrue](https://github.com/louistrue)! - Near-term batch — correctness + robustness items from #611.

  **`computeBBox` empty / non-finite guards.** Both `e57.ts` and
  `ifcx-points.ts` now return `{0,0,0}/{0,0,0}` for empty arrays and
  skip non-finite triplets. Previously a zero-point or NaN-poisoned
  chunk produced ±Infinity bounds that broke camera fit-to-view and
  section-plane sliders.

  **Magic-byte-first format detection.** `detectPointCloudFormat` now
  probes the buffer (E57 magic, LASF magic, "ply" / "#" / ".PCD"
  ASCII tokens) before falling back to extension. A LAS file
  mistakenly named `*.ply` no longer goes down the wrong decoder. LAS
  vs LAZ still uses the extension to disambiguate (they share the
  LASF magic).

  **E57 packet-bounds + per-stream guards.** Validate that the
  DataPacket header, bytestream-length table, and each individual
  bytestream stay inside `payloadEnd = packetEnd - 4` before reading.
  Corrupt files now fail with a precise "bytestream X runs past
  packet payload" error instead of silently reading into the next
  packet.

  **`e57.ts` split (631 → 4 files).** `e57-page.ts` (header / page CRC
  / section-header resolver), `e57-xml.ts` (prototype + Data3D
  parser), `e57-decode.ts` (per-scan binary decoder), `e57.ts`
  (orchestrator + re-exports). All four under the AGENTS ~400-line
  guideline.

  **`point-cloud-renderer.ts` extract.** Pulled the uniform-block
  writer into `point-cloud-uniforms.ts` (`writePointCloudUniforms` +
  mode index maps). Renderer drops below 400 lines.

  Verified: 62 pointcloud unit tests pass, full repo typecheck
  (24/24).

- Updated dependencies [[`8408c88`](https://github.com/louistrue/ifc-lite/commit/8408c88c4c0a1e848fade6c60474952eca1a4149), [`2334993`](https://github.com/louistrue/ifc-lite/commit/2334993827839b9f5b96ca8008c49543fb597660), [`ba7553a`](https://github.com/louistrue/ifc-lite/commit/ba7553af693939896a840074999b5f6806a94815), [`2ab0e4c`](https://github.com/louistrue/ifc-lite/commit/2ab0e4c0eafc21feb22bfc7cd96c467b8b9ff599)]:
  - @ifc-lite/wasm@1.16.9
  - @ifc-lite/geometry@1.18.0

## 1.18.0

### Minor Changes

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - GPU-based point picking, federation-aware.

  Clicks on point cloud splats now resolve through the existing `Picker`
  flow and return `PickResult{expressId, modelIndex}` exactly like mesh
  picks. Selection / hover / measurement all participate without further
  plumbing.

  How it works:

  - New `PointPicker` runs a second pipeline in the same `r32uint`
    picking pass as the mesh picker. Splats inflate by an extra 2 px of
    click tolerance, then write `0x80000000 | (expressId & 0x7FFFFFFF)`.
  - `Picker.pick()` accepts an optional `pointNodes` + `pointSizing`
    argument. Both pipelines share the same depth buffer, so points
    occlude meshes and vice versa during the pick.
  - Bit 31 of the readback distinguishes mesh vs point hits.
  - `PickingManager` exposes `setPointPickProvider()` so the renderer can
    hand it a fresh node snapshot + sizing per pick — keeps the manager
    decoupled from `PointCloudRenderer`.

  Round mask matches the live splat shader: picking the corner area of a
  splat that's outside the rendered disc returns null, so the click
  target visually matches what the user sees.

  A follow-on will add depth-texel readback to recover the picked world
  position (XYZ + classification + intensity) for hover tooltips —
  deferred so this lands clean.

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Phase 0 of full point cloud loading: render the buildingSMART IFCx
  pointcloud samples (`pcd::base64`, `points::array`, `points::base64`).

  - New `@ifc-lite/pointcloud` package: renderer-agnostic decoders for PCD
    (ASCII / binary / binary_compressed via inline LZF) and the two inline
    IFCx point schemas. Pure TS, no three.js, no WebGPU.
  - `@ifc-lite/geometry` adds `PointCloudAsset` and `GeometryResult.pointClouds`.
  - `@ifc-lite/ifcx` adds `extractPointClouds()` and surfaces decoded scans
    on `IfcxParseResult.pointClouds`. The mesh extractor is unchanged.
  - `@ifc-lite/parser` re-exports the new `PointCloudExtraction` type.
  - `@ifc-lite/renderer` gains a WGSL `topology: 'point-list'` pipeline,
    per-asset GPU buffers, and `Renderer.setPointClouds()` /
    `Renderer.addPointClouds()`. Points share the depth buffer and section
    plane state with the triangle pipeline.

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Phases 1–4 of point cloud loading.

  - **LAS streaming** (`.las` files) — header parser + per-point record decoder
    for ASPRS Point Data Formats 0–10, with auto-detection of "8-bit RGB
    in u16 channels" producers and on-the-fly rescaling.
  - **LAZ streaming** (`.laz` files) — wraps `laz-perf` (Apache-2.0) as a
    runtime dep, decoded inside a Web Worker so the main thread stays
    responsive.
  - **Streaming pipeline** — Blob-backed byte source, decode worker with a
    postMessage protocol that ships chunks back as transferable typed-array
    buffers, host-side controller that paces decode, applies a 25M-point
    memory cap with stride downsampling, and reports progress / completion.
  - **Renderer streaming API** — `Renderer.beginPointCloudStream`,
    `appendPointCloudChunk`, `endPointCloudStream`, `removePointCloudAsset`,
    `setPointCloudOptions`. Streamed assets coexist with IFCx-derived
    assets in separate ownership buckets so `setPointClouds` doesn't clobber
    active streams.
  - **Color modes** — `rgb` / `classification` (ASPRS palette) / `intensity` /
    `height` (cool-warm ramp) / `fixed`. Per-point classification + intensity
    travel through the GPU vertex layout and the WGSL shader picks the
    channel based on the active mode uniform.
  - **Viewer integration** — file picker accepts `.las,.laz` (browser drop +
    native dialog), a small bottom-left panel exposes the color modes when
    point clouds are loaded, and the federation registry's `modelIndex`
    flows through streaming ingest for multi-model picking parity.

  GPU-based point picking is deferred to a follow-up; clicks on points
  return null and don't crash existing mesh selection.

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Point cloud rendering quality: splat pipeline + Eye-Dome Lighting.

  The 1-pixel `point-list` rendering looked great from far away but turned
  into a halftone screen as you zoomed in — `point-list` topology has no
  `gl_PointSize` equivalent in WebGPU, so density was fixed in screen space.

  This swaps the pipeline for instanced 6-vertex quad splats and adds a
  post-pass EDL for depth perception.

  **Splat pipeline**

  - `topology: 'triangle-list'`, vertex buffer `stepMode: 'instance'`,
    6 verts emitted per source point. Vertex shader picks a corner from
    `vertex_index` and inflates clip-space position by the active size.
  - Three size modes:
    - `fixed-px` — every splat is N pixels (1..20)
    - `adaptive-world` — splat covers a world-space radius, projected each
      frame; closer = bigger
    - `attenuated` (default) — adaptive but clamped to [1, N] px so splats
      stay visible at far plane and don't blow up to half the screen up close
  - Round shape: fragment discards corners outside the unit disc, so splats
    render as discs not squares.

  **Eye-Dome Lighting**

  - New `EdlPass` runs after the existing PostProcessor. Samples 4 (low) or
    8 (high) neighbouring depths at radius R px, computes mean log-depth-
    diff, darkens by `1 - exp(-300 * meanLog * strength)`. ~9 texture taps
    per pixel. Only active when point clouds are loaded.
  - Reverse-Z aware (`max(0, log(centre) - log(neighbour))`), early-out at
    the far plane.

  **UI**

  - `PointCloudPanel` gains size-mode buttons, a 1–20 px slider, a 1–100 mm
    world-radius slider (visible in adaptive/attenuated modes), and an EDL
    toggle with a 0–3 strength slider.
  - New `pointCloudSlice` fields: `pointCloudSizeMode`, `pointCloudPointSize`,
    `pointCloudWorldRadius`, `pointCloudRoundShape`, `pointCloudEdlEnabled`,
    `pointCloudEdlStrength`. Slice clamps numeric ranges.

  Renderer API additions: `setEdlOptions({enabled, strength, radiusPx,
highQuality})`. `setPointCloudOptions` now also accepts `sizeMode`,
  `worldRadius`, `roundShape`.

### Patch Changes

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Round 3 of point cloud fixes — correctness gaps that block multi-model
  sessions and silent rendering stalls.

  **Federation relabel for streamed point clouds.**
  `ingestPointCloud` now emits a synthetic entry on
  `geometryResult.pointClouds`. Without this, `useIfcFederation`'s
  `idOffset` fold + `relabelPointCloudAsset` call never fired for
  LAS/LAZ/PLY/PCD/E57 streams, so picked `expressId`s for streamed
  assets collided across federated models.

  **Sync-throw cleanup.** Wrap `streamPointCloud()` in `try/catch`
  inside `ingestPointCloud`. The renderer asset and asset-count
  increment happen before the worker spins up, so a sync throw during
  validation/worker setup used to leak both. We now `removePointCloudAsset`

  - `onCountChange(-1)` before re-throwing.

  **`setPointClouds()` shrinks bounds correctly.** The replace path
  called `expandModelBoundsForPointClouds` (grow-only). Reloading IFCx
  with a smaller scan kept stale extents until `clear`. Switched to
  `recomputeModelBounds()` so bounds re-baseline from current state.

  **`requestRender()` after every mutation.** `appendPointCloudChunk`,
  `setPointCloudOptions`, `setEdlOptions`, `setPointClouds`,
  `addPointClouds`, `clearPointClouds`, `removePointCloudAsset`,
  `endPointCloudStream` now schedule a frame. Previously streamed
  chunks could sit invisible until an unrelated camera move triggered
  the next render.

  **Worker cancel race.** `worker-client.next()` now re-checks
  `signal.aborted` after `await session.send()`. A chunk that won the
  race against `cancel()` would otherwise still call `onChunk` after
  the host returned to the caller.

  **Multi-scan E57 rejection.** `parseE57Xml` now records `hasPose` per
  Data3D entry. `decodeE57` rejects multi-scan files where any entry
  carries a `<pose>` element, with a clear "registered multi-scan;
  re-export as merged" error. Previously such files silently
  concatenated in scan-local space and rendered misaligned.

  Verified: 62 pointcloud unit tests (1 new for pose flag), full repo
  typecheck (24/24), viewer Vite build green.

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Address CodeRabbit + Codex review feedback on PR #608.

  Critical visual / correctness fixes:

  - Point splats rendered ~2× too large because the shader treated the
    user-facing `pointSizePx` (diameter) as the splat radius. Fixed in
    both the live splat shader and the picker shader so click targets
    match the rendered disc.
  - Routed every detected point-cloud format (`ply`, `pcd`, `e57`) through
    the streaming ingest in both `useIfcLoader` (single-file drop) and
    `useIfcFederation` (multi-file). Previously only `las/laz` got the
    pointcloud branch; `ply/pcd/e57` fell through into the IFC STEP path.
  - Federation: applied `idOffset` to `geometryResult.pointClouds` too so
    multi-pointcloud-model loads don't collide on local `expressId`.
  - `expressId` defaulted to `1` on every ingest, so multiple inline LAS
    loads collided. Now uses a process-local synthetic counter.
  - E57 integer color channels are commonly u16 (0..65535); reader was
    forcing u8 reads, distorting RGB. Now picks element width from the
    declared min/max range.
  - PCD `applyStride` preserved positions + colors but dropped intensity
    and classification, so those color modes silently broke on files
    past the 25M-point downsample cap.
  - Inline `uploadAssetToGpu` forwards `intensities` + `classifications`
    (added to `PointCloudAsset.chunk` shape).
  - Model bounds recomputed after `removePointCloudAsset` /
    `clearPointClouds` — previously stayed oversized, breaking
    fit-to-view and section sliders.
  - `usePointCloudLifecycle` disposes a model's GPU asset when the model
    stays in the store but its `pointCloudHandleId` changes (re-stream of
    the same file used to leak the old handle).
  - `resetViewerState` now clears the point-cloud slice runtime fields so
    loading a new file doesn't inherit the previous file's color mode /
    size / EDL state.

  Correctness / robustness:

  - `streamPointCloud`'s host now closes the source on probe + onOpen
    failures (single try/finally wrapping the whole open-and-decode
    flow), so worker-backed sources don't leak the decoder on parse
    errors or aborts.
  - `worker-client.close()` clears cached `info`; subsequent `open()`
    actually re-opens instead of returning stale info next to a null
    `sourceId`.
  - `LasStreamingSource.open()` and `LazStreamingSource.open()` are
    atomic on failure: state is committed only after every step
    succeeds, so a retry rerruns the probe + RGB-scale detection
    cleanly. LAZ also frees malloc'd wasm pointers in the catch path.
  - PLY decoder rejects files where `vertex` isn't the first element
    (decoder reads from `header.bodyOffset`; non-leading vertex would
    silently produce garbage).
  - `decodePointsArray` validates each `colors[i]` is a `[r,g,b]` triple
    before indexing, so malformed schemas fail with a clear message.
  - `useIfcLoader` LAS/LAZ/PLY/PCD/E57 branch is guarded by
    `loadSessionRef` on both error and success paths so a newer load can
    replace an in-flight one without overwriting the newer model state;
    stale renderer handle is freed.

  Critical webhook fixes:

  - `ViewportOverlays.tsx` had three imports between executable code;
    hoisted them above the `const isDesktop = isTauri()` declaration.
  - `edl-pass.ts` used `0u` for `texture_depth_multisampled_2d`'s
    `sample_index`; WGSL spec requires `i32`.
  - `pcd.test.ts` switched from `__dirname` to
    `fileURLToPath(import.meta.url)` so it works outside vitest's
    CommonJS-compat shim.

  UX polish:

  - `PointCloudPanel` toggle buttons expose `aria-pressed` so screen
    readers announce the active option.
  - `pointCloudSlice` setters reject `NaN`/`Infinity` (Math.min/max
    passes them through unchanged).
  - `BlobByteSource.read` clamps a negative `start` to `0`.
  - File-dialog filters split GLB out of the IFC bucket into a "Mesh
    Files" group.

  The flattenMatrix transpose flagged in the review is actually correct
  for USD's row-major-with-translation-in-row-3 convention (verified by
  inspecting the Point_Cloud_S1 sample's transform; the rendered scan is
  at the right world position). Added a clarifying comment so future
  reviewers don't reach for the wrong fix.

- [#608](https://github.com/louistrue/ifc-lite/pull/608) [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1) Thanks [@louistrue](https://github.com/louistrue)! - Round 2 of CodeRabbit review fixes — correctness + robustness.

  P1 (real correctness):

  - Federation: streamed point clouds now get the post-`idOffset` global
    expressId in picking output. New `Renderer.relabelPointCloudAsset()`
    updates a per-asset uniform (`flags.x`) the shader prefers over the
    per-vertex attribute, so federation is just a metadata write — no
    GPU buffer rewrite. `useIfcFederation.addModel` calls it after the
    pointClouds offset is applied.
  - Section-plane range now folds in `pointCloudRenderer.getBounds()`, so
    pure point-cloud scenes don't fall through to `[-100, 100]` and mixed
    scenes don't clip points outside a smaller mesh-only range.
  - `recomputeModelBounds()` now recomputes from scratch (mesh baseline +
    current pc bounds) instead of growing-only. Previously, removing one
    of several point clouds left stale oversized extents until every
    point cloud was gone.
  - `streamPointCloud` validates `chunkSize > 0` upfront; `LasStreamingSource`
    and `LazStreamingSource` reject `maxPoints <= 0`. Prevents
    zero-progress decode loops from accidental misuse.
  - E57 merge uses `some()` instead of `every()`; mixed-attribute files
    no longer drop colour/intensity for the whole merged cloud just
    because one scan lacks the channel.
  - E57 intensity is now allocated for `Integer`-encoded prototypes too
    (was silently dropped); `ScaledInteger` throws a clear error.

  P2 (robustness):

  - `xml-mini` rejects truncated input — unclosed elements throw instead
    of silently returning a partial tree.
  - `worker-client.next()` now sends a `kind: 'abort'` to the worker when
    the signal fires mid-flight. Previously cancel returned to the caller
    while the worker kept decoding.
  - `decodePointsArray` rejects empty arrays (was producing ±Infinity
    bbox); `decodePointsBase64` rejects empty strings (no silent
    downgrade to uncoloured cloud).
  - `transformPositionsZUpToYUp` guards against zero / non-finite
    homogeneous `w` (malformed `usd::xformop` matrices).

  P3 (polish):

  - `POINT_CLOUD_DEFAULTS` is now an exported constant shared by the
    slice initializer and `resetViewerState`, so the two paths can't
    drift.
  - Replaced `as any` cast around `AbortSignal.any` with a typed
    intersection.
  - Doc comment on `pointCloudSizeMode` now matches the actual default
    (`fixed-px`).

  Verified: 61 pointcloud unit tests pass, full repo typecheck (24/24),
  test suite green (22 runs), viewer Vite build emits decode-worker
  chunk correctly.

- Updated dependencies [[`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1)]:
  - @ifc-lite/geometry@1.17.0

## 1.17.0

### Minor Changes

- [#597](https://github.com/louistrue/ifc-lite/pull/597) [`370e084`](https://github.com/louistrue/ifc-lite/commit/370e084e94e8fce930bddf948344c4b639d196f3) Thanks [@joepaddock-uk](https://github.com/joepaddock-uk)! - Add `transparencyOverrides?: Map<expressId, alpha>` to `RenderOptions` for
  per-frame alpha control (X-Ray mode).

  Non-selected meshes/batches whose `expressId` appears in the map render at the
  override alpha through the existing transparent pipeline. Selected meshes are
  exempt so highlight rendering stays opaque. Mixed batches (some entries
  overridden, some not) take the minimum override alpha — the selection
  highlight pass then re-renders selected meshes opaque on top, so the user sees
  selection in full while the rest fades.

  Use case: viewers that want a true see-through "X-Ray" effect (selection visible
  through ghosted geometry) instead of fully hiding non-selected elements via
  `isolatedIds`.

  Per-batch alpha resolution walks `batch.expressIds` per frame. For typical batch
  sizes the cost is well below noise vs. the GPU work, and callers supply a fresh
  Map when contents change (same convention as `hiddenIds`/`isolatedIds`). Routing
  is purely per-frame — no mutation of `batch.color`, so IFC-declared alpha baked
  into cached batches stays untouched.

  Also fixes a correctness bug in partial sub-batch pipeline selection: when
  X-Ray + hide/isolate combine, the pipeline now uses the resolved override alpha
  (via `alphaForBatch`) instead of the parent batch's original `color[3]`, ensuring
  transparent overrides route through the transparent pipeline with proper blending.

### Patch Changes

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - Add the `bim.store.*` namespace — high-level editing of an already-parsed
  `IfcDataStore` via the existing mutation overlay. Closes the merge-roundtrip
  gap from #592 (you can edit `IfcRectangleProfileDef.XDim` or drop a fresh
  `IfcColumn` into a model without round-tripping through a script + re-parse).

  **`@ifc-lite/mutations`** — new `StoreEditor` facade plus four
  `MutablePropertyView` extensions: positional-attribute mutations, overlay
  entity creation/deletion (with watermark seeding), and three helpers used by
  the viewer's undo/redo (`removePositionalMutation`, `restoreFromTombstone`,
  `restoreNewEntity`).

  **`@ifc-lite/create`** — new `in-store/` module: `addColumnToStore` builds a
  12-entity IfcColumn sub-graph (placement, profile, extruded solid,
  representation, product shape, rel-contained-in-spatial-structure) anchored
  to a target `IfcBuildingStorey`. `resolveSpatialAnchor` walks the parsed
  store to find the IfcOwnerHistory, the 'Body' representation context, and
  the storey's local placement.

  **`@ifc-lite/sdk`** — new `StoreNamespace` exposed as `bim.store` on
  `BimContext`. Methods: `addEntity`, `removeEntity`, `setPositionalAttribute`,
  `addColumn`. Backed by `StoreBackendMethods` on `BimBackend`; the
  `RemoteBackend` proxy round-trips them through the transport.

  **`@ifc-lite/sandbox`** — `bim.store.*` is bridged into the QuickJS sandbox
  with full TypeScript types via `bim-globals.d.ts` and an LLM cheat sheet in
  the system prompt. Gated on a new `store: true` permission (default
  `false`, mirrors the existing `mutate` permission pattern).

  **`@ifc-lite/cli`** — `HeadlessBackend.store` is now functional (was a
  no-op before). Scripts run via the CLI can edit a parsed model and export it
  with mutations applied.

  **`@ifc-lite/viewer`** — three new UI surfaces:

  - Raw STEP tab in `PropertiesPanel` — lists every positional STEP argument
    with an inline pen-icon editor for scalar values (numbers, refs, enums,
    null). Mutated rows show a purple dot and tinted background.
  - `EntityContextMenu` gains "Delete entity" (red, calls `removeEntity`
    with toast + undo support) and "Add column here…" (emerald, only enabled
    when the right-clicked entity is an `IfcBuildingStorey`).
  - `AddColumnDialog` modal — storey picker sorted by elevation, position
    (storey-local metres), cross-section, height, name, optional collapsible
    for Description/ObjectType/Tag. Anchor-resolution failures surface
    inline, not as thrown exceptions.

  Plus four new actions on `mutationSlice` (`setPositionalAttribute`,
  `removeEntity`, `addColumn`, dialog open/close) backed by per-model
  `StoreEditor` caches, with undo/redo wired for `UPDATE_POSITIONAL_ATTRIBUTE`,
  `CREATE_ENTITY`, and `DELETE_ENTITY`.

  **`@ifc-lite/parser`** — `package.json` `exports` re-ordered to put `types`
  before `import` so downstream consumers using TS5 `nodenext` resolution
  pick up the type declarations.

  **`@ifc-lite/geometry`** — re-exports `MetadataBootstrapEntitySummary` and
  `MetadataBootstrapSpatialNode` from the package index (used by viewer
  desktop services).

  **`@ifc-lite/renderer`** — `GPUBufferDescriptor` ambient declaration gains
  `mappedAtCreation?: boolean`. Internal change; the renderer was already
  using it at runtime to skip a Mojo IPC round-trip on Chrome/Dawn.

- [#576](https://github.com/louistrue/ifc-lite/pull/576) [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742) Thanks [@louistrue](https://github.com/louistrue)! - Support real alpha-blended colour overlays so 4D phase tints composite
  over the underlying material instead of replacing it. Previously the
  overlay pipeline only respected the RGB channels; alpha below 1.0 produced
  muddy opaque colour. With this change the overlay path honours per-entity
  alpha + skips the glass-fresnel branch, so the 4D animator's preparation
  ghost and palette-intensity slider render as proper translucent tints.
- Updated dependencies [[`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`945bb30`](https://github.com/louistrue/ifc-lite/commit/945bb30061ca044f4a51001f7299c17350ce99cf), [`18c6a37`](https://github.com/louistrue/ifc-lite/commit/18c6a37f1cc1426daa32ee60457dd0580a5257f5)]:
  - @ifc-lite/geometry@1.16.6
  - @ifc-lite/wasm@1.16.7

## 1.16.0

### Minor Changes

- [#561](https://github.com/louistrue/ifc-lite/pull/561) [`8f4df0e`](https://github.com/louistrue/ifc-lite/commit/8f4df0e50e22419353829114b5af80cfd5d45805) Thanks [@louistrue](https://github.com/louistrue)! - 3D section cap with screen-space hatches, driven by exact cut polygons.

  ### `@ifc-lite/renderer`

  - **3D cut surface (cap) rendering.** `Section2DOverlayRenderer` gained
    a fill pipeline that paints the user's cap style on top of the exact
    polygons `SectionCutter` produces from triangle-plane intersection.
    Eight built-in screen-space hatch patterns are supplied via the new
    `section-cap-style.ts` module: `solid`, `diagonal`, `crossHatch`,
    `horizontal`, `vertical`, `concrete` (clean dot grid, ISO 128-50),
    `brick`, `insulation`. Pattern ids match the numeric branches in the
    fill fragment shader and are pinned by unit tests so changes can't
    drift silently. New `Section2DOverlayCapStyle` shape carries fill,
    stroke, pattern id, spacing/angle/width, and a secondary cross-hatch
    angle.
  - **Outline + fill toggle independently.** `Section2DOverlayOptions`
    has new `showFills` and `showOutlines` booleans, both honoured by
    `Section2DOverlayRenderer.draw()`, so callers can hide the cut hatch
    without losing the line drawing or vice versa.
  - **Cap respects model depth.** Both fill and outline pipelines test
    with `depthCompare: 'greater-equal'` (reverse-Z) and don't write
    depth, so when the camera looks through closer model geometry the
    cap is occluded naturally. Cap polygons live exactly on the plane,
    so equal-depth ties tie cleanly with greater-equal.
  - **Cap fill landed exactly on the plane.** Removed the old 0.3 m
    vertical bias that made the hatch visibly drift off the slider
    position; the fill now sits on the cut surface itself.
  - **Depth format unified at `depth24plus-stencil8`.** Main, instanced,
    section-plane preview, and 2D overlay pipelines all declare the same
    depth/stencil format and route through `PIPELINE_CONSTANTS.DEPTH_FORMAT`
    so the literal lives in exactly one place. All in-pass pipelines also
    declare both colour attachments (main colour + objectId, the latter
    with `writeMask: 0`) so WebGPU validation passes regardless of which
    shaders render inside the section render pass.
  - **`flipped` flag plumbed end-to-end.** Main and instanced fragment
    shaders pack `enabled` (bit 0) + `flipped` (bit 1) into one flag slot
    and negate the keep side when flipped — slider position stays where
    it is, only the kept half swaps.
  - **`SectionCapStyle`, `HatchPatternId`, `DEFAULT_CAP_STYLE`, and
    `HATCH_PATTERN_IDS` exported from the package** as the canonical
    styling primitives consumed by the viewer store and the fill shader.
  - **Renderer log on first section enable** (`[Section] Y-up bounds
used for clip: …`) so a user can verify the slider range matches
    their geometry without opening a debugger.

  ### `@ifc-lite/drawing-2d`

  - **Plane equation no longer changes when `flipped`.** Both
    `SectionCutter` and `gpu-section-cutter` now build the plane normal
    from `getAxisNormal(axis, false)` regardless of the flipped flag.
    Previously the flipped normal was paired with an unchanged
    `planeDistance`, which described a different plane (`y = -position`
    instead of `y = position`) — the cutter then looked for intersections
    far outside the model and produced an empty 2D drawing. `flipped` is
    still honoured by `projectTo2D` so the resulting drawing mirrors
    correctly when viewed from the opposite side.

  ### `viewer`

  - **`SectionCapControls` panel.** New compact controls inside the
    expanded Section panel: independent Display toggles for _Surfaces_
    (cap fill) and _Lines_ (outline), hatch pattern dropdown, fill +
    stroke colour pickers, and Spacing / Angle / Width number inputs in
    a 3-col grid. The hatch fieldset disables itself when Surfaces are
    off so users can't tweak settings that don't apply. Every control
    has an explicit `id`/`htmlFor` association via `useId()` for
    assistive tech.
  - **Flip button reflects state.** Now toggles `variant` to `default`,
    carries `aria-pressed`, and swaps `aria-label`/`title` between
    "Flip cut direction" and "Unflip cut direction".
  - **Auto-enable on slider/axis change.** Moving the position slider or
    picking a direction now sets `enabled: true` so users no longer get
    stuck in a no-op "preview mode" wondering why nothing cuts. The
    bottom toggle relabelled "Clip on/off" instead of the old
    "Cutting/Preview" wording that read as if the cut was always live.
  - **2D panel auto-fits on Flip.** `useViewControls` now triggers
    `fitToView` on `sectionPlane.flipped` change as well as axis change,
    so flipping doesn't park the polygons off-screen and leave the
    panel blank.
  - **Cap style persists across reloads.** `showCap`, `showOutlines`,
    and the full `capStyle` (fill, stroke, pattern, spacing, angle,
    width, secondary angle) round-trip to `localStorage` under the keys
    `ifc-lite:section-cap-show`, `ifc-lite:section-outlines-show`, and
    `ifc-lite:section-cap-style`. `resetSectionPlane()` clears them so
    the default button actually resets. `resetViewerState()` (called on
    every IFC load) preserves persisted cap settings and only clears
    axis/position/enabled/flipped — so opening a new file no longer
    wipes the user's hatch and colour choices.
  - **Cap style types deduplicated.** `SectionCapHatchId` and
    `SectionCapStyle` in the viewer store are now re-exports of the
    renderer's `section-cap-style.ts`, so adding a new pattern only
    requires editing the renderer.
  - **localStorage failures are diagnosable.** Every persistence catch
    in `sectionSlice` now logs via `console.warn` instead of a bare
    `catch {}` — quota / private-mode / serialisation failures still
    fall back gracefully but show up in devtools.

### Patch Changes

- Updated dependencies [[`7000011`](https://github.com/louistrue/ifc-lite/commit/7000011d6eb372c2dadf7c82f6e76a0583c6abc1)]:
  - @ifc-lite/wasm@1.16.5

## 1.15.3

### Patch Changes

- [#552](https://github.com/louistrue/ifc-lite/pull/552) [`aeb5edf`](https://github.com/louistrue/ifc-lite/commit/aeb5edf89605d103582f68866c92d69ef6cb4635) Thanks [@louistrue](https://github.com/louistrue)! - Fix `ERR_MODULE_NOT_FOUND` when the published packages are loaded by Node's native ESM resolver (SSR, serverless, Vitest Node mode, CI test runners, etc.).

  Several relative imports in the source omitted the `.js` extension. Under the old workspace `moduleResolution: "bundler"` TypeScript tolerated them and emitted the specifiers verbatim, so `dist/*.js` shipped extensionless relative imports. Bundlers (Vite/webpack/esbuild) resolved them transparently, but Node's native ESM resolver strictly requires the file extension and threw `ERR_MODULE_NOT_FOUND` — most visibly in `@ifc-lite/renderer`'s `dist/snap-detector.js` importing `./raycaster`.

  All offending relative imports have been rewritten to include explicit `.js` (or `/index.js` for directory imports), and every publishable package's TypeScript config now uses `module: "nodenext"` + `moduleResolution: "nodenext"` so the TypeScript compiler rejects extensionless relative imports at build time, preventing regressions. Every published package has been smoke-imported via `node --input-type=module` to verify the fix end-to-end.

## 1.15.2

### Patch Changes

- [#531](https://github.com/louistrue/ifc-lite/pull/531) [`fb6851d`](https://github.com/louistrue/ifc-lite/commit/fb6851dba2491bf8c540d9dbcc7026584da0572e) Thanks [@louistrue](https://github.com/louistrue)! - Fix WGSL shader compilation failure on some GPUs and improve Chrome streaming performance

  - Move dpdx/dpdy calls outside non-uniform control flow to fix shader validation errors on Chrome/Windows GPUs (e.g. RTX 4070)
  - Use mappedAtCreation for vertex/index buffer uploads, eliminating redundant writeBuffer IPC round-trips on Chrome's Dawn backend
  - Increase streaming chunk size from 128 to 512 meshes per append to reduce GPU buffer allocation rounds
  - Remove noisy FederationRegistry "Unknown model" console warnings during single-model loading

- Updated dependencies [[`643b30f`](https://github.com/louistrue/ifc-lite/commit/643b30ff031d389fe0cb1caf7de6989d79629e4b)]:
  - @ifc-lite/geometry@1.16.5
  - @ifc-lite/wasm@1.16.4

## 1.15.1

### Patch Changes

- [#526](https://github.com/louistrue/ifc-lite/pull/526) [`cb59771`](https://github.com/louistrue/ifc-lite/commit/cb59771997e3837a511f584842bce98cd710864e) Thanks [@louistrue](https://github.com/louistrue)! - Fix robust flat normal computation, per-entity raycast and selection highlighting for color-merged meshes, and restore desktop native interaction parity.

- Updated dependencies [[`e8f3dfd`](https://github.com/louistrue/ifc-lite/commit/e8f3dfdc76871ef956701b0d176a9f197929d4dc), [`cb59771`](https://github.com/louistrue/ifc-lite/commit/cb59771997e3837a511f584842bce98cd710864e), [`cb59771`](https://github.com/louistrue/ifc-lite/commit/cb59771997e3837a511f584842bce98cd710864e), [`e8f3dfd`](https://github.com/louistrue/ifc-lite/commit/e8f3dfdc76871ef956701b0d176a9f197929d4dc), [`e8f3dfd`](https://github.com/louistrue/ifc-lite/commit/e8f3dfdc76871ef956701b0d176a9f197929d4dc)]:
  - @ifc-lite/geometry@1.16.4
  - @ifc-lite/wasm@1.16.3

## 1.15.0

### Minor Changes

- [#513](https://github.com/louistrue/ifc-lite/pull/513) [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162) Thanks [@louistrue](https://github.com/louistrue)! - Add CesiumJS 3D Tiles integration with synchronized camera controls, and expose renderer camera state for external consumers.

### Patch Changes

- [#513](https://github.com/louistrue/ifc-lite/pull/513) [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162) Thanks [@louistrue](https://github.com/louistrue)! - Fix tile rendering issues in camera controls and projection handling.

- Updated dependencies [[`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162), [`05fd49f`](https://github.com/louistrue/ifc-lite/commit/05fd49f3fded214c5c5f59c61b0b55fcb7457f7b)]:
  - @ifc-lite/geometry@1.16.3
  - @ifc-lite/wasm@1.16.2

## 1.14.9

### Patch Changes

- [#507](https://github.com/louistrue/ifc-lite/pull/507) [`7b0a5f6`](https://github.com/louistrue/ifc-lite/commit/7b0a5f6a395e49d2dc846b3c955b0ba01b75c88b) Thanks [@louistrue](https://github.com/louistrue)! - Fix partial batch cache key collision by using unique batch id instead of expressIds

- [#507](https://github.com/louistrue/ifc-lite/pull/507) [`7b0a5f6`](https://github.com/louistrue/ifc-lite/commit/7b0a5f6a395e49d2dc846b3c955b0ba01b75c88b) Thanks [@louistrue](https://github.com/louistrue)! - Fix diagonal line artifacts on coplanar entity boundaries in separation lines shader

## 1.14.8

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`7a1aeb7`](https://github.com/louistrue/ifc-lite/commit/7a1aeb7fabdb4b9692d02186fe4254fc561bece4), [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/wasm@1.16.1
  - @ifc-lite/geometry@1.16.2
  - @ifc-lite/spatial@1.14.5

## 1.14.7

### Patch Changes

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Fix I-beam profile shading with corrected circular profile detection threshold, two-sided lighting, and winding reversal for mirrored profiles

- Updated dependencies [[`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0), [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0), [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0), [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0)]:
  - @ifc-lite/wasm@1.16.0
  - @ifc-lite/geometry@1.16.0

## 1.14.6

### Patch Changes

- [#411](https://github.com/louistrue/ifc-lite/pull/411) [`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515) Thanks [@louistrue](https://github.com/louistrue)! - Fix camera pan direction to match intuitive mouse movement.

- [#411](https://github.com/louistrue/ifc-lite/pull/411) [`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515) Thanks [@louistrue](https://github.com/louistrue)! - Fix large model loading with streaming columnar parser, inline scan worker, and improved geometry bridge. Refactor relationship graph for better memory efficiency and add spatial index builder utilities.

- Updated dependencies [[`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515), [`f0da00c`](https://github.com/louistrue/ifc-lite/commit/f0da00c162f2713ed9144691d52c75a21faa18dd), [`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515)]:
  - @ifc-lite/geometry@1.14.4
  - @ifc-lite/spatial@1.14.4
  - @ifc-lite/wasm@1.14.5

## 1.14.5

### Patch Changes

- [#402](https://github.com/louistrue/ifc-lite/pull/402) [`48af93b`](https://github.com/louistrue/ifc-lite/commit/48af93b30b08fefb24997edf26c0898d9beb2d1d) Thanks [@louistrue](https://github.com/louistrue)! - Fix external pivot orbit: use Rodrigues axis-angle rotation (Blender-style turntable) instead of independent spherical-coord clamping. Fixes inverted vertical direction, getting stuck at poles, and model flip when look direction approaches vertical. Adds clampLookVertical to prevent view matrix degeneracy while still allowing views from 89.4° above or below.

- [#396](https://github.com/louistrue/ifc-lite/pull/396) [`de2e949`](https://github.com/louistrue/ifc-lite/commit/de2e9495eb6d10ff247381d56a6991572f39f3cc) Thanks [@louistrue](https://github.com/louistrue)! - Remove all zoom restrictions and implement dolly-zoom for unrestricted scene traversal. Zoom now splits each step between distance reduction and forward travel, preventing the Zeno's paradox effect where the camera asymptotically approaches the target but never passes it. Refactor camera-controls to extract vec3/spherical helpers, eliminate duplicated orbit math, and use named constants.

- [#396](https://github.com/louistrue/ifc-lite/pull/396) [`de2e949`](https://github.com/louistrue/ifc-lite/commit/de2e9495eb6d10ff247381d56a6991572f39f3cc) Thanks [@louistrue](https://github.com/louistrue)! - Orbit now pivots around the 3D point under the cursor. At the start of every orbit drag (mouse or touch), a raycast determines what the user is looking at and uses that as the rotation center. If the cursor is over empty space, falls back to the camera target. Removes the old selection-based orbit center which was less intuitive.

- [#396](https://github.com/louistrue/ifc-lite/pull/396) [`de2e949`](https://github.com/louistrue/ifc-lite/commit/de2e9495eb6d10ff247381d56a6991572f39f3cc) Thanks [@louistrue](https://github.com/louistrue)! - Rework walk mode: arrow keys and WASD now move on a fixed horizontal plane with scene-proportional speed and smooth acceleration (velocity lerping). Shift-to-sprint doubles movement speed. Mouse drag in walk mode does full orbit (look around) instead of partial orbit + zoom. Remove orbit and pan tools from toolbar — orbit is the default mouse behavior and pan is accessible via middle/right-click.

## 1.14.4

### Patch Changes

- [#368](https://github.com/louistrue/ifc-lite/pull/368) [`0f9d20c`](https://github.com/louistrue/ifc-lite/commit/0f9d20c3b1d3cd88abffc27a2b88a234ef8c74c8) Thanks [@louistrue](https://github.com/louistrue)! - Refactor internals across parser, renderer, export, and viewer packages

- Updated dependencies [[`0f9d20c`](https://github.com/louistrue/ifc-lite/commit/0f9d20c3b1d3cd88abffc27a2b88a234ef8c74c8)]:
  - @ifc-lite/wasm@1.14.4

## 1.14.3

### Patch Changes

- Updated dependencies [[`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45), [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0)]:
  - @ifc-lite/wasm@1.14.3
  - @ifc-lite/geometry@1.14.3
  - @ifc-lite/spatial@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.14.2
  - @ifc-lite/spatial@1.14.2
  - @ifc-lite/wasm@1.14.2

## 1.14.1

### Patch Changes

- [#290](https://github.com/louistrue/ifc-lite/pull/290) [`efb5c82`](https://github.com/louistrue/ifc-lite/commit/efb5c82e5ce0567443f348d382bce922e4b270f0) Thanks [@louistrue](https://github.com/louistrue)! - fix: prevent 3D background turning black when toggling spaces/openings/site visibility

- [#290](https://github.com/louistrue/ifc-lite/pull/290) [`efb5c82`](https://github.com/louistrue/ifc-lite/commit/efb5c82e5ce0567443f348d382bce922e4b270f0) Thanks [@louistrue](https://github.com/louistrue)! - fix: eliminate facade flickering during orbit and zoom

  - Restore object-ID pass and post-processing during camera interaction (reverts interaction skip that caused visual pop-in)
  - Add PLANE_EPSILON margin to frustum culling plane checks to prevent floating-point jitter from toggling batch visibility at frustum boundaries
  - Skip fresnel glass effects on selected objects so blue highlight renders correctly instead of appearing white

- [#290](https://github.com/louistrue/ifc-lite/pull/290) [`efb5c82`](https://github.com/louistrue/ifc-lite/commit/efb5c82e5ce0567443f348d382bce922e4b270f0) Thanks [@louistrue](https://github.com/louistrue)! - fix: eliminate z-fighting flicker on coplanar faces

  - Upgrade depth buffer from depth24plus to depth32float across all pipelines for optimal precision with reverse-Z
  - Add per-entity deterministic depth nudge in vertex shaders using Knuth multiplicative hash to prevent coplanar face flicker
  - Refactor depthFormat into InstancedRenderPipeline member to eliminate hardcoded literals

- [#290](https://github.com/louistrue/ifc-lite/pull/290) [`efb5c82`](https://github.com/louistrue/ifc-lite/commit/efb5c82e5ce0567443f348d382bce922e4b270f0) Thanks [@louistrue](https://github.com/louistrue)! - perf: optimize rendering with buffer pooling and frustum culling

  - Add pooled per-frame uniform scratch buffers to eliminate GC pressure from per-batch Float32Array allocations
  - Add frustum culling for batched meshes to skip entire batches outside camera view
  - Build uniform template once per frame with only per-batch color patched, reducing redundant writes
  - Skip post-processing (contact shading, separation lines) during rapid camera interaction for faster frame times

- Updated dependencies [[`efb5c82`](https://github.com/louistrue/ifc-lite/commit/efb5c82e5ce0567443f348d382bce922e4b270f0), [`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607)]:
  - @ifc-lite/spatial@1.14.1
  - @ifc-lite/geometry@1.14.1
  - @ifc-lite/wasm@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.14.0
  - @ifc-lite/spatial@1.14.0
  - @ifc-lite/wasm@1.14.0

## 1.13.0

### Minor Changes

- [#270](https://github.com/louistrue/ifc-lite/pull/270) [`3bc1cda`](https://github.com/louistrue/ifc-lite/commit/3bc1cdabcff1d9992ec6799ddbd83a169152fa3c) Thanks [@louistrue](https://github.com/louistrue)! - Fix GPU buffer overflow on large models and optimize streaming performance

  - Automatically split color-grouped batches into sub-batches that fit within WebGPU's maxBufferSize limit, preventing createBuffer() failures on large IFC models (1+ GB with 10M+ elements)
  - Introduce lightweight fragment batches during streaming to eliminate O(N²) rebuild cost — fragments render immediately and are merged into final batches on stream completion

### Patch Changes

- [#270](https://github.com/louistrue/ifc-lite/pull/270) [`3bc1cda`](https://github.com/louistrue/ifc-lite/commit/3bc1cdabcff1d9992ec6799ddbd83a169152fa3c) Thanks [@louistrue](https://github.com/louistrue)! - Fix mesh batching to handle in-place color mutations during streaming

  Color array references could be reused and mutated in-place between streaming batches, causing incorrect vertex colors when geometry was merged. The fix clones color data at accumulation time to prevent cross-batch contamination.

- Updated dependencies []:
  - @ifc-lite/geometry@1.13.0
  - @ifc-lite/spatial@1.13.0
  - @ifc-lite/wasm@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.12.0
  - @ifc-lite/spatial@1.12.0
  - @ifc-lite/wasm@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.11.3
  - @ifc-lite/spatial@1.11.3
  - @ifc-lite/wasm@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies [[`02876ac`](https://github.com/louistrue/ifc-lite/commit/02876ac97748ca9aaabfc3e5882ef9d2a37ca437)]:
  - @ifc-lite/geometry@1.11.1
  - @ifc-lite/spatial@1.11.1
  - @ifc-lite/wasm@1.11.1

## 1.11.0

### Minor Changes

- [#220](https://github.com/louistrue/ifc-lite/pull/220) [`5a18e6c`](https://github.com/louistrue/ifc-lite/commit/5a18e6cccbc94d244c78a571b9f2c4863326190d) Thanks [@louistrue](https://github.com/louistrue)! - Add basket presentation system with saved views, smart input sources, and presentation dock UI. The basket (pinboard) now supports saving named views with camera viewpoints, section plane state, and canvas thumbnails. Smart input resolution automatically picks the best source (selection, hierarchy, or visible scene) for basket operations. A new floating presentation dock provides set/add/remove controls and a scrollable strip of saved views for rapid scene navigation.

### Patch Changes

- [#232](https://github.com/louistrue/ifc-lite/pull/232) [`ca7fd20`](https://github.com/louistrue/ifc-lite/commit/ca7fd2015923e5a1a330ccbc4e95d259f9ce9c6f) Thanks [@louistrue](https://github.com/louistrue)! - Fix window rendering and interaction regressions for multi-part tessellated elements. The WASM geometry pipeline now correctly triangulates `IfcIndexedPolygonalFaceWithVoids` (including inner loops) and respects optional `PnIndex` remapping, restoring correct window cutouts and subelement colors. Renderer picking, CPU raycasting, and selected-mesh lazy creation now handle all submesh pieces per element/model instead of collapsing to a single piece, and selected highlights are rendered after transparent passes so glass receives the same selection highlight as frames.

- Updated dependencies [[`ca7fd20`](https://github.com/louistrue/ifc-lite/commit/ca7fd2015923e5a1a330ccbc4e95d259f9ce9c6f)]:
  - @ifc-lite/wasm@1.11.0
  - @ifc-lite/geometry@1.11.0
  - @ifc-lite/spatial@1.11.0

## 1.10.0

### Minor Changes

- [#203](https://github.com/louistrue/ifc-lite/pull/203) [`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8) Thanks [@louistrue](https://github.com/louistrue)! - Add visual enhancement post-processing (contact shading, separation lines, edge contrast) and fix geometry parsing / entity type resolution

  **Renderer — visual enhancements:**

  - Add fullscreen post-processing pass (`PostProcessor`) with depth-based contact shading and object-ID-based separation lines for improved visual clarity between adjacent elements
  - Add configurable edge contrast enhancement via shader uniforms with adjustable intensity
  - New `VisualEnhancementOptions` API with independent quality presets (`off` / `low` / `high`), intensity, and radius for contact shading, separation lines, and edge contrast
  - Automatically disable expensive effects on mobile devices

  **Renderer — render pipeline changes:**

  - Add second render target (`rgba8unorm` object ID texture) to all render pipelines (opaque, transparent, overlay, instanced) for per-entity boundary detection
  - Expand vertex format from 6 to 7 floats (position + normal + entityId) across all pipelines and the picker
  - Encode entity IDs into the object ID texture via 24-bit RGB encoding in fragment shaders
  - Depth texture now created with `TEXTURE_BINDING` usage for post-processor sampling
  - Edge contrast rendering made conditional via uniform flags (`flags.z` / `flags.w`) instead of always-on

  **Renderer — geometry & scene:**

  - `GeometryManager` interleaves entity ID into the 7th float of each vertex buffer
  - `Scene` batching writes entity IDs per-vertex into merged buffers for instanced rendering

  **Data — entity type system expansion:**

  - Add ~30 new `IfcTypeEnum` entries: chimney, shading device, building element part, element assembly, reinforcing bar/mesh/tendon, discrete accessory, mechanical fastener, flow controller/moving device/storage device/treatment device/energy conversion device, duct/pipe/cable segments, furniture, proxy, annotation, transport element, civil element, geographic element
  - Add ~11 new type definition enums: pile type, member type, plate type, footing type, covering type, railing type, stair type, ramp type, roof type, curtain wall type, building element proxy type
  - Map `*StandardCase` variants (e.g. `IFCSLABSTANDARDCASE`, `IFCCOLUMNSTANDARDCASE`) to their base enum values for correct grouping
  - Expand `TYPE_STRING_TO_ENUM` and `TYPE_ENUM_TO_STRING` maps with all new types
  - Add new `ifc-entity-names.ts` with 888-line UPPERCASE → PascalCase lookup table (all IFC4X3 entity names) for correct display of any IFC entity type
  - Add `rawTypeName` field to `EntityTableBuilder` storing normalized type name as string index
  - `getTypeName()` now falls back to `rawTypeName` for types not in the enum, eliminating "Unknown" display for valid IFC types

  **Parser:**

  - Add diagnostic `console.debug` logging for spatial entity extraction and `console.warn` on extraction failures

  **WASM / Rust geometry engine:**

  - Replace overly broad geometry entity filter (`starts_with("IFC") && !ends_with("TYPE") && ...`) with explicit whitelist of ~120 IfcProduct subtypes in `has_geometry_by_name`, preventing non-product entities (e.g. `IfcDimensionalExponents`, `IfcSurfaceStyleRendering`) from being sent to geometry processing
  - Add `SolidModel` to the accepted representation types in the geometry router (6 match arms)
  - Use smooth per-vertex normals for extruded circular profiles (cylinder side walls) with `is_approximately_circular_profile` heuristic that detects circular vs polygonal profiles by coefficient of variation of radii from centroid
  - Increase circle tessellation from 24 to 36 segments for profiles (circle, circle hollow, trimmed curve, ellipse)
  - Increase swept disk solid tube segments from 12 to 24 for smoother pipes
  - Fix `PolygonalFaceSet` processing: generate flat-shaded meshes with per-face normals via `build_flat_shaded_mesh` and fix closed-shell winding orientation via `orient_closed_shell_outward`
  - Improve geometry extraction statistics: separate "no representation" (expected) from actual processing failures in diagnostic logging
  - Add `console.debug` logging for entities skipped due to missing representation

  **Viewer app:**

  - Add visual enhancement state to Zustand UI slice with 10 configurable properties (enabled, edge contrast enabled/intensity, contact shading quality/intensity/radius, separation lines enabled/quality/intensity/radius)
  - Wire `VisualEnhancementOptions` through `Viewport`, `useAnimationLoop`, and `useRenderUpdates` via memoized ref pattern
  - Show IFC type name instead of "Unknown" for spatial entities with generic names in the tree hierarchy
  - Expand `useThemeState` hook with all visual enhancement selectors

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/wasm@1.10.0
  - @ifc-lite/geometry@1.10.0
  - @ifc-lite/spatial@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.9.0
  - @ifc-lite/spatial@1.9.0
  - @ifc-lite/wasm@1.9.0

## 1.8.0

### Minor Changes

- [#213](https://github.com/louistrue/ifc-lite/pull/213) [`7ae9711`](https://github.com/louistrue/ifc-lite/commit/7ae971119ad92c05c521a4931105a9a977ffc667) Thanks [@louistrue](https://github.com/louistrue)! - Add basket-based multi-isolation with incremental add/remove

  - Basket isolation system: build an isolation set incrementally with `=` (set), `+` (add), `−` (remove) via keyboard, toolbar, or context menu
  - Cmd/Ctrl+Click multi-select feeds directly into basket operations — select multiple entities, then press `+` to add them all
  - Spacebar as additional shortcut to hide selected entity (alongside Delete/Backspace)
  - Escape now clears basket along with selection and filters
  - Toolbar shows active basket with entity count badge; context menu exposes Set/Add/Remove actions per entity
  - Unified EntityRef resolution via `resolveEntityRef()` — single source of truth for globalId-to-model mapping across all UI surfaces
  - Fix: Cmd+Click multi-select now works reliably in all model configurations (single-model, multi-model, legacy)

- [#205](https://github.com/louistrue/ifc-lite/pull/205) [`06ddd81`](https://github.com/louistrue/ifc-lite/commit/06ddd81ce922d8f356836d04ff634cba45520a81) Thanks [@louistrue](https://github.com/louistrue)! - Add flexible lens coloring system with GPU overlay rendering

  - Color overlay system: renders lens colors on top of original geometry using depth-equal pipeline, eliminating batch rebuild and framerate drops
  - Auto-color by any IFC data: properties, quantities, classifications, materials, attributes, and class
  - Dynamic discovery of available data from loaded models (lazy on-demand for properties, quantities, classifications, materials)
  - Classification system selector in AutoColorEditor (separates Uniclass/OmniClass)
  - Unlimited unique colors with sortable legend

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.8.0
  - @ifc-lite/spatial@1.8.0
  - @ifc-lite/wasm@1.8.0

## 1.7.0

### Minor Changes

- [#204](https://github.com/louistrue/ifc-lite/pull/204) [`057bde9`](https://github.com/louistrue/ifc-lite/commit/057bde9e48f64c07055413c690c6bdabb6942d04) Thanks [@louistrue](https://github.com/louistrue)! - Add orthographic projection, pinboard, lens, type tree, and floorplan views

  ### Renderer

  - Orthographic reverse-Z projection matrix in math utilities
  - Camera projection mode toggle (perspective/orthographic) with seamless switching
  - Orthographic zoom scales view size instead of camera distance
  - Parallel ray unprojection for orthographic picking

  ### Viewer

  - **Orthographic projection**: Toggle button, unified Views dropdown, numpad `5` keyboard shortcut
  - **Automatic Floorplan**: Per-storey section cuts with top-down ortho view, dropdown in toolbar
  - **Pinboard**: Selection basket with Pin/Unpin/Show, entity isolation via serialized EntityRef Set
  - **Tree View by Type**: IFC type grouping mode alongside spatial hierarchy, localStorage persistence
  - **Lens**: Rule-based 3D colorization/filtering with built-in presets (By IFC Type, Structural Elements), full panel UI with color legend and rule evaluation engine

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/geometry@1.7.0
  - @ifc-lite/spatial@1.7.0
  - @ifc-lite/wasm@1.7.0

## 1.5.0

### Minor Changes

- [#162](https://github.com/louistrue/ifc-lite/pull/162) [`463e7c9`](https://github.com/louistrue/ifc-lite/commit/463e7c934abc2fccd0a35a8eab04fbae47185259) Thanks [@louistrue](https://github.com/louistrue)! - Add symbolic representation support for 2D drawings

  - **New Feature**: Added `parseSymbolicRepresentations` WASM API to extract 2D Plan, Annotation, and FootPrint representations from IFC files
  - **New Feature**: Section2DPanel now supports toggling between section cuts and symbolic representations (architectural floor plans)
  - **New Feature**: Added hybrid mode that combines section cuts with symbolic representations
  - **New Feature**: Building rotation detection from IfcSite placement for proper floor plan orientation
  - **Enhancement**: RTC offset streaming events for better coordinate handling in large models
  - **Enhancement**: Geometry processor now reports building rotation in coordinate info
  - **Types**: Added `SymbolicRepresentationCollection`, `SymbolicPolyline`, `SymbolicCircle` types

### Patch Changes

- Updated dependencies [[`463e7c9`](https://github.com/louistrue/ifc-lite/commit/463e7c934abc2fccd0a35a8eab04fbae47185259)]:
  - @ifc-lite/geometry@1.5.0
  - @ifc-lite/wasm@1.5.0

## 1.4.0

### Patch Changes

- 0191843: feat: Add BCF (BIM Collaboration Format) support

  Adds full BCF 2.1 support for issue tracking and collaboration in BIM workflows:

  **BCF Package (@ifc-lite/bcf):**

  - Read/write BCF 2.1 .bcfzip files
  - Full viewpoint support with camera position, components, and clipping planes
  - Coordinate system conversion between Y-up (viewer) and Z-up (IFC/BCF)
  - Support for multiple snapshot naming conventions
  - IFC GlobalId mapping for component references

  **Viewer Integration:**

  - BCF panel integrated into properties panel area (resizable, same layout)
  - Topic management with filtering and status updates
  - Viewpoint capture with camera state, selection, and snapshot
  - Viewpoint activation with smooth camera animation and visibility state
  - Import/export BCF files compatible with BIMcollab and other tools
  - Email setup nudge in empty state for easy author configuration
  - Smart filename generation using model name for downloads

  **Renderer Fixes:**

  - Fix screenshot distortion caused by WebGPU texture row alignment
  - Add GPU-synchronized screenshot capture for accurate snapshots

  **Parser Fixes:**

  - Extract GlobalIds for all geometry entities (not just spatial) to enable BCF component references

  **Bug Fixes:**

  - Fix BCF viewpoint visibility not clearing isolation mode
  - Add localStorage error handling for private browsing mode
  - Fix BCF XML schema compliance for BIMcollab compatibility:
    - Correct element order (Selection before Visibility)
    - Move ViewSetupHints to Components level (not inside Visibility)
    - Write OriginatingSystem/AuthoringToolId as child elements (not attributes)
    - Always include required Visibility element

- c6a3a95: feat: Add shift+drag orthogonal constraint for measurements

  When in measure mode, holding Shift while dragging constrains measurements to orthogonal axes (X, Y, Z). This enables precise horizontal, vertical, and depth measurements.

  - Visual axis indicators show available constraint directions (red=X, green=Y, blue=Z)
  - Snaps to edges and vertices in orthogonal mode for precision
  - Shift+drag before first point allows camera orbit
  - Adaptive performance optimization for complex models

## 1.3.0

### Patch Changes

- [#117](https://github.com/louistrue/ifc-lite/pull/117) [`4bf4931`](https://github.com/louistrue/ifc-lite/commit/4bf4931181d1c9867a5f0f4803972fa5a3178490) Thanks [@louistrue](https://github.com/louistrue)! - Fix multi-material rendering and enhance CSG operations

  ### Multi-Material Rendering

  - Windows now correctly render with transparent glass panels and opaque frames
  - Doors now render all submeshes including inner framing with correct colors
  - Fixed mesh deduplication in Viewport that was filtering out submeshes sharing the same expressId
  - Added SubMesh and SubMeshCollection types to track per-geometry-item meshes for style lookup

  ### CSG Operations

  - Added union and intersection mesh operations for full boolean CSG support
  - Improved CSG clipping with degenerate triangle removal to eliminate artifacts
  - Enhanced bounds overlap detection for better performance
  - Added cleanup of triangles inside opening bounds to remove CSG artifacts

- [#130](https://github.com/louistrue/ifc-lite/pull/130) [`cc4d3a9`](https://github.com/louistrue/ifc-lite/commit/cc4d3a922869be5d4f8cafd4ab1b84e6bd254302) Thanks [@louistrue](https://github.com/louistrue)! - Add IFC5 federated loading support with layer composition

  ## Features

  - **Federated IFCX Loading**: Load multiple IFCX files that compose into a unified model

    - Supports the IFC5/IFCX Entity-Component-System architecture
    - Later files in the composition chain override earlier files (USD-inspired semantics)
    - Properties from overlay files merge with base geometry files

  - **Models Panel Integration**: Show all federated layers in the Models panel

    - Each layer (base + overlays) displayed as a separate entry
    - Overlay-only files (no geometry) shown with data indicator
    - Toggle visibility per layer

  - **Add Overlay via "+" Button**: Add IFCX overlay files to existing models
    - Works with both single-file and already-federated IFCX models
    - Automatically re-composes with new overlay as strongest layer
    - Preserves original files for future re-composition

  ## Fixes

  - **Property Panel Layout**: Long property strings no longer push other values off-screen

    - Changed from flexbox to CSS grid layout
    - Individual horizontal scroll on each property value

  - **3D Selection Highlighting**: Fixed race condition that broke highlighting after adding overlays

    - Geometry now comes exclusively from models Map (not legacy state)
    - Meshes correctly tagged with modelIndex for multi-model selection

  - **ID Range Tracking**: Fixed maxExpressId calculation for proper entity resolution
    - resolveGlobalIdFromModels now correctly finds entities across federated layers

  ## Technical Details

  - New `LayerStack` class manages ordered composition with strongest-to-weakest semantics
  - New `PathIndex` class enables efficient cross-layer entity lookups
  - `parseFederatedIfcx` function handles multi-file composition
  - Viewer auto-detects when multiple IFCX files are loaded together

- Updated dependencies [[`0c1a262`](https://github.com/louistrue/ifc-lite/commit/0c1a262d971af4a1bc2c97d41258aa6745fef857), [`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3), [`4bf4931`](https://github.com/louistrue/ifc-lite/commit/4bf4931181d1c9867a5f0f4803972fa5a3178490), [`07558fc`](https://github.com/louistrue/ifc-lite/commit/07558fc4aa91245ef0f9c31681ec84444ec5d80e)]:
  - @ifc-lite/wasm@1.3.0
  - @ifc-lite/geometry@1.3.0

## 1.2.1

### Patch Changes

- bd6dccd: Fix section plane activation and clipping behavior.
  - Section plane now only active when Section tool is selected
  - Fixed section plane bounds to use model geometry bounds
  - Simplified section plane axis to x/y/z coordinates
  - Fixed visual section plane rendering with proper depth testing
- bd6dccd: Add magnetic edge snapping to measure tool.
  - New raycastSceneMagnetic API for edge-aware snapping
  - Edge lock state management for "stick and slide" behavior
  - Corner detection with valence tracking
  - Smooth snapping transitions along edges

## 1.2.0

### Minor Changes

- ed8f77b: ### New Features

  - **CPU Raycasting for Picking**: Added CPU raycasting support for picking large models, improving interaction performance for complex scenes

  ### Bug Fixes

  - **Fixed Ray Origin**: Fixed ray origin to use camera position for accurate CPU picking
  - **Fixed Raycasting Logic**: Improved raycasting logic to always use CPU raycasting when batched meshes exist and creation threshold is exceeded

- ed8f77b: ### New Features

  - **IFC5 (IFCX) Format Support**: Added full support for IFC5/IFCX file format parsing, enabling compatibility with the latest IFC standard
  - **IFCX Property/Quantity Display**: Enhanced viewer to properly display IFCX properties and quantities
  - **IFCX Coordinate System Handling**: Fixed coordinate system transformations for IFCX files

  ### Bug Fixes

  - **Fixed STEP Escaping**: Corrected STEP file escaping issues that affected IFCX parsing
  - **Fixed IFC Type Names**: Improved IFC type name handling for better compatibility

- f4fbf8c: ### New Features

  - **Type visibility controls**: Toggle visibility of spatial elements (IfcSpace, IfcOpeningElement, IfcSite) in the viewer toolbar
  - **Enhanced CSG operations**: Improved boolean geometry operations using the `csgrs` library for better performance and accuracy
  - **Full IFC4X3 schema support**: Migrated to generated schema with all 876 IFC4X3 types

  ### Bug Fixes

  - **Fixed unit conversion**: Files using millimeters (.MILLI. prefix) now render at correct scale instead of 1000x too large
  - **Fixed IFCPROJECT detection**: Now scans entire file to find IFCPROJECT instead of only first 100 entities, fixing issues with large IFC files

- ed8f77b: ### Performance Improvements

  - **Lite Parsing Mode**: Added optimized parsing mode for large files (>100MB) with 5-10x faster parsing performance
  - **On-Demand Property Extraction**: Implemented on-demand property extraction for instant property access, eliminating upfront table building overhead
  - **Fast Semicolon Scanner**: Added high-performance semicolon-based scanner for faster large file processing
  - **Single-Pass Data Extraction**: Optimized to single-pass data extraction for improved parsing speed
  - **Async Yields**: Added async yields during data parsing to prevent UI blocking
  - **Bulk Array Extraction**: Optimized data model decoding with bulk array extraction for better performance
  - **Dynamic Batch Sizing**: Implemented dynamic batch sizing for improved performance in IFC processing with adaptive batch sizes based on file size

  ### New Features

  - **On-Demand Parsing Mode**: Consolidated to single on-demand parsing mode for better memory efficiency
  - **Targeted Spatial Parsing**: Added targeted spatial parsing in lite mode for efficient hierarchy building

  ### Bug Fixes

  - **Fixed Relationship Graph**: Added DefinesByProperties to relationship graph in lite mode
  - **Fixed On-Demand Maps**: Improved forward relationship lookup for rebuilding on-demand maps
  - **Fixed Property Extraction**: Restored on-demand property extraction when loading from cache

- f7133a3: ### Performance Improvements

  - **Zero-copy WASM memory to WebGPU upload**: Implemented direct memory access from WASM linear memory to WebGPU buffers, eliminating intermediate JavaScript copies. This provides 60-70% reduction in peak RAM usage and 40-50% faster geometry-to-GPU pipeline.

  - **Optimized cache and spatial hierarchy**: Eliminated O(n²) lookups in cache and spatial hierarchy builder, implemented instant cache lookup with larger batches, and optimized batch streaming for better performance.

  - **Parallelized data model parsing**: Added parallel processing for data model parsing and streaming of cached geometry with deferred hash computation and yielding before heavy decode operations.

  ### New Features

  - **Zero-copy benchmark suite**: Added comprehensive benchmark suite to measure zero-copy performance improvements and identify bottlenecks.

  - **GPU geometry API**: Added new GPU-ready geometry API with pre-interleaved vertex data, pre-converted coordinates, and pointer-based direct WASM memory access.

  ### Bug Fixes

  - **Fixed O(n²) batch recreation**: Eliminated inefficient batch recreation in zero-copy streaming pipeline.

  - **Updated WASM and TypeScript definitions**: Updated WASM bindings and TypeScript definitions for geometry classes to support zero-copy operations.

### Patch Changes

- b9990c7: ### Bug Fixes

  - **Fixed visibility filtering for merged meshes**: Mesh pieces are now accumulated per expressId, ensuring visibility toggling works correctly when multiple geometry pieces belong to the same IFC element
  - **Fixed spatial structure filtering**: Spatial structure types (IfcSpace, IfcSite, etc.) are now properly filtered from contained elements lists
  - **Fixed spatial hierarchy cache**: Spatial hierarchy is now correctly rebuilt when loading models from cache

- ed8f77b: ### Bug Fixes

  - **Fixed Color Parsing**: Fixed TypedValue wrapper handling in color parsing
  - **Fixed Storey Visibility**: Fixed storey visibility toggle functionality
  - **Fixed Background Property Parsing**: Added background property parsing support
  - **Fixed Geometry Support**: Added IfcSpace/Opening/Site geometry support
  - **Fixed TypeScript Generation**: Fixed TypeScript generation from EXPRESS schema types
  - **Fixed Renderer Safeguards**: Added renderer safeguards for proper IFC type names

- Updated dependencies [ed8f77b]
- Updated dependencies [f4fbf8c]
- Updated dependencies
- Updated dependencies [ed8f77b]
- Updated dependencies [f4fbf8c]
- Updated dependencies [ed8f77b]
- Updated dependencies
- Updated dependencies [f7133a3]
  - @ifc-lite/wasm@1.2.0
  - @ifc-lite/geometry@1.2.0

## 1.2.0

### Minor Changes

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **CPU Raycasting for Picking**: Added CPU raycasting support for picking large models, improving interaction performance for complex scenes

  ### Bug Fixes

  - **Fixed Ray Origin**: Fixed ray origin to use camera position for accurate CPU picking
  - **Fixed Raycasting Logic**: Improved raycasting logic to always use CPU raycasting when batched meshes exist and creation threshold is exceeded

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **IFC5 (IFCX) Format Support**: Added full support for IFC5/IFCX file format parsing, enabling compatibility with the latest IFC standard
  - **IFCX Property/Quantity Display**: Enhanced viewer to properly display IFCX properties and quantities
  - **IFCX Coordinate System Handling**: Fixed coordinate system transformations for IFCX files

  ### Bug Fixes

  - **Fixed STEP Escaping**: Corrected STEP file escaping issues that affected IFCX parsing
  - **Fixed IFC Type Names**: Improved IFC type name handling for better compatibility

- [#39](https://github.com/louistrue/ifc-lite/pull/39) [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74) Thanks [@louistrue](https://github.com/louistrue)! - ### New Features

  - **Type visibility controls**: Toggle visibility of spatial elements (IfcSpace, IfcOpeningElement, IfcSite) in the viewer toolbar
  - **Enhanced CSG operations**: Improved boolean geometry operations using the `csgrs` library for better performance and accuracy
  - **Full IFC4X3 schema support**: Migrated to generated schema with all 876 IFC4X3 types

  ### Bug Fixes

  - **Fixed unit conversion**: Files using millimeters (.MILLI. prefix) now render at correct scale instead of 1000x too large
  - **Fixed IFCPROJECT detection**: Now scans entire file to find IFCPROJECT instead of only first 100 entities, fixing issues with large IFC files

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### Performance Improvements

  - **Lite Parsing Mode**: Added optimized parsing mode for large files (>100MB) with 5-10x faster parsing performance
  - **On-Demand Property Extraction**: Implemented on-demand property extraction for instant property access, eliminating upfront table building overhead
  - **Fast Semicolon Scanner**: Added high-performance semicolon-based scanner for faster large file processing
  - **Single-Pass Data Extraction**: Optimized to single-pass data extraction for improved parsing speed
  - **Async Yields**: Added async yields during data parsing to prevent UI blocking
  - **Bulk Array Extraction**: Optimized data model decoding with bulk array extraction for better performance
  - **Dynamic Batch Sizing**: Implemented dynamic batch sizing for improved performance in IFC processing with adaptive batch sizes based on file size

  ### New Features

  - **On-Demand Parsing Mode**: Consolidated to single on-demand parsing mode for better memory efficiency
  - **Targeted Spatial Parsing**: Added targeted spatial parsing in lite mode for efficient hierarchy building

  ### Bug Fixes

  - **Fixed Relationship Graph**: Added DefinesByProperties to relationship graph in lite mode
  - **Fixed On-Demand Maps**: Improved forward relationship lookup for rebuilding on-demand maps
  - **Fixed Property Extraction**: Restored on-demand property extraction when loading from cache

- [#52](https://github.com/louistrue/ifc-lite/pull/52) [`f7133a3`](https://github.com/louistrue/ifc-lite/commit/f7133a31320fdb8e8744313f46fbfe1718f179ff) Thanks [@louistrue](https://github.com/louistrue)! - ### Performance Improvements

  - **Zero-copy WASM memory to WebGPU upload**: Implemented direct memory access from WASM linear memory to WebGPU buffers, eliminating intermediate JavaScript copies. This provides 60-70% reduction in peak RAM usage and 40-50% faster geometry-to-GPU pipeline.

  - **Optimized cache and spatial hierarchy**: Eliminated O(n²) lookups in cache and spatial hierarchy builder, implemented instant cache lookup with larger batches, and optimized batch streaming for better performance.

  - **Parallelized data model parsing**: Added parallel processing for data model parsing and streaming of cached geometry with deferred hash computation and yielding before heavy decode operations.

  ### New Features

  - **Zero-copy benchmark suite**: Added comprehensive benchmark suite to measure zero-copy performance improvements and identify bottlenecks.

  - **GPU geometry API**: Added new GPU-ready geometry API with pre-interleaved vertex data, pre-converted coordinates, and pointer-based direct WASM memory access.

  ### Bug Fixes

  - **Fixed O(n²) batch recreation**: Eliminated inefficient batch recreation in zero-copy streaming pipeline.

  - **Updated WASM and TypeScript definitions**: Updated WASM bindings and TypeScript definitions for geometry classes to support zero-copy operations.

### Patch Changes

- [#46](https://github.com/louistrue/ifc-lite/pull/46) [`b9990c7`](https://github.com/louistrue/ifc-lite/commit/b9990c7913c1b8bf25366699dcfd8a1f924b0b45) Thanks [@louistrue](https://github.com/louistrue)! - ### Bug Fixes

  - **Fixed visibility filtering for merged meshes**: Mesh pieces are now accumulated per expressId, ensuring visibility toggling works correctly when multiple geometry pieces belong to the same IFC element
  - **Fixed spatial structure filtering**: Spatial structure types (IfcSpace, IfcSite, etc.) are now properly filtered from contained elements lists
  - **Fixed spatial hierarchy cache**: Spatial hierarchy is now correctly rebuilt when loading models from cache

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### Bug Fixes

  - **Fixed Color Parsing**: Fixed TypedValue wrapper handling in color parsing
  - **Fixed Storey Visibility**: Fixed storey visibility toggle functionality
  - **Fixed Background Property Parsing**: Added background property parsing support
  - **Fixed Geometry Support**: Added IfcSpace/Opening/Site geometry support
  - **Fixed TypeScript Generation**: Fixed TypeScript generation from EXPRESS schema types
  - **Fixed Renderer Safeguards**: Added renderer safeguards for proper IFC type names

- Updated dependencies [[`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5), [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74), [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5), [`f4fbf8c`](https://github.com/louistrue/ifc-lite/commit/f4fbf8cf0deef47a813585114c2bc829b3b15e74), [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5), [`f7133a3`](https://github.com/louistrue/ifc-lite/commit/f7133a31320fdb8e8744313f46fbfe1718f179ff)]:
  - @ifc-lite/wasm@1.2.0
  - @ifc-lite/geometry@1.2.0
