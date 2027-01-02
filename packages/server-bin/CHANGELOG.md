# @ifc-lite/server-bin

## 6.2.1

### Patch Changes

- [#16179](https://github.com/LTplus-AG/ifc-lite/pull/16179) [`355a83e`](https://github.com/LTplus-AG/ifc-lite/commit/355a83eb2a10e01f2dc309fc71aac06aab44556b) Thanks [@louistrue](https://github.com/louistrue)! - Planar cuts check their coordinates in one place before cutting. Invalid coordinates are refused instead of being processed. Shapes of valid input do not change.

- [#16181](https://github.com/LTplus-AG/ifc-lite/pull/16181) [`89f94ae`](https://github.com/LTplus-AG/ifc-lite/commit/89f94ae690079d1ba15df641fe71efe1abbaa8cb) Thanks [@louistrue](https://github.com/louistrue)! - The viewer rebuilds cached meshes, large-model tiles and 2D symbols when you reopen a model so it picks up the geometry fixes after 20.1.0. Clients that request models by hash must upload the original file once to rebuild the server cache.
  
  The new server keys end in `-json-v22`, `-parquet-v32` (flat), `-parquet-v33` (shared shapes), `-parquet-metadata-v19`, `-parquet-progress-v13`, `-parquet-optimized-v15`, `-parquet-optimized-metadata-v17`, `-datamodel-v26`, `-datamodel-rooted-v26` and `-symbolic-v17`.

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

## 6.2.0

### Minor Changes

- [#16093](https://github.com/LTplus-AG/ifc-lite/pull/16093) [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b) Thanks [@louistrue](https://github.com/louistrue)! - A save says so when a deleted `IfcProject` leaves its contents behind in another length unit ([#16082](https://github.com/LTplus-AG/ifc-lite/issues/16082)).
  
  - Deleting an `IfcProject` keeps its elements and its map conversion in the file. Readers then take their numbers in the length unit of a project that is left, so between metres and millimetres they are 1000 times too large or too small. Both STEP exporters now warn, with the deleted project, both units, the number of elements and the factor. The viewer shows the warning in every language, and the SDK, the CLI and the MCP server report it like the other warnings of a save.
  - The new warning codes of `@ifc-lite/export` are `deletedProjectElements` and `deletedProjectMap`, and `deletedProjectUnknownUnit` and `deletedProjectMapUnknownUnit` where a unit cannot be read.
  - The written file is the same as before. There is no warning if the units are equal or nothing of the project is left.
  - `@ifc-lite/parser` exports `projectLengthUnitScale` and `propertySetOwnerProject`.

- [#16087](https://github.com/LTplus-AG/ifc-lite/pull/16087) [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing a file with several projects after an edit deleted one of them.
  
  - `bim.georef.set` with `replace` works again when the session deleted the first project and the georeference belongs to a later one in another length unit. It was refused with `NO_ANCHOR`.
  - The values of a georeference are in the length unit of the project the opened file names. If the session deleted that project and no context or site that is left is known to be in the same unit, no new georeference is written, and the message says so: `bim.georef.set` refuses, and both STEP exporters warn with the new code `georefDeletedProject`. Before, the georeference was saved at a wrong size, 1000 times too large or too small between metres and millimetres, without a message. Projects in the same unit, and files with one project, are saved as before.
  - `bim.georef` no longer calls convention property sets "not attached to any object" when one relationship names them together in an `IfcPropertySetDefinitionSet`.

- [#16072](https://github.com/LTplus-AG/ifc-lite/pull/16072) [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a) Thanks [@louistrue](https://github.com/louistrue)! - In a file with several projects, the map conversion of a later project is read in that project's length unit, not the first project's. Before, a model in millimetres next to one in metres landed in the wrong place on the map and at the wrong size, and saving the IFC2X3 map properties (`ePSet_MapConversion`) wrote numbers in the wrong unit. This holds for the viewer, the globe, the location map, KMZ, DXF and IFCX export, merging, saving in TypeScript and in the Rust engine, the CLI site context, shared rooms and the server answer. A rigid operation of a later project is read in that project's plane-angle unit, or in the first project's when it declares none. Files with one project, or with several projects in the same units, are unchanged.
  
  Saving follows the same rule. When such a file has only property sets, or its map conversion is replaced, the new `IfcMapConversion` goes on a representation context of the project the georeference belongs to, so its numbers are read back in the unit they were written in. Map conversions and property sets of different projects are each written in the unit of their own project, which is the one the saved file puts them in when this session moved their object. A new georeference that belongs to no later project is in the first project's unit, so it goes on a context of a project in that unit. Which project a context belongs to is taken from the file as it is saved. If no such context exists, no map conversion is written, and the save says why (`georefOtherUnitContext` where only projects in another unit have one, else `georefNoContext`). Property sets named in an `IfcPropertySetDefinitionSet` are found like those named alone.
  
  `GeoreferenceInfo` gains an optional `projectLengthUnitScale`, set only when the georeference belongs to a later project in another length unit; `georeferenceLengthUnitScale(info, fileScale)` returns the unit to read a map conversion with. `contextOwnerProject` and `laterGeoreferenceProject` name the project, `hasFileLengthUnit(store, projectId)` tells whether a project is in the unit of the first one, and `hasUnreadableLengthUnit(store, projectId)` whether a later project declares a length unit that cannot be read. The Rust `ProjectOwners` gains `placed_in`, and `GeoreferencingUnits` gains `project`. The metadata of the server answer, and `ModelMetadata` of `@ifc-lite/server-client`, gain `georeferencing_length_unit_scale` and `georeferencing_units_refused`.
  
  For files whose georeference belongs to a later project only, these now return less or say they cannot judge:
  
  - `@ifc-lite/parser`: when the units of that project cannot be read, `extractGeoreferencingOnDemand` returns no map conversion, no matrix and no source, only the CRS, where it returned a placement read in the first project's units; the property sets and the site are not taken instead. A unit reference that names no record counts as a unit that cannot be read, also for the plane-angle unit of a rigid operation, in the Rust engine too. The site fallback keeps latitude and longitude and marks the elevation as not stated.
  - `@ifc-lite/parser`, `@ifc-lite/wasm` and `@ifc-lite/server-bin`: an `ePSet_MapConversionScaled` no longer completes an `ePSet_MapConversion` of a project in another length unit, or of one whose own or inherited unit cannot be read.
  - `@ifc-lite/viewer`: position edits are refused, with the reason, for a model whose georeference belongs to a project with unreadable units, and its KMZ export is not offered.
  - `@ifc-lite/wasm` and `@ifc-lite/server-bin`: the engine's georeference drops the coordinate operation the same way, or the site elevation, and names the project in `georeferencing_units_refused`.
  - `@ifc-lite/export`: the IFCX export writes no map conversion for such a file, and saving edited IFC2X3 map properties leaves them unchanged (`georefSetsNoUnit`) when the unit of the project the map conversion belongs to cannot be read.
  - `@ifc-lite/export` and `@ifc-lite/wasm`: a STEP export refuses `georefMutations` for an `IfcMapConversion` of a later project whose length unit cannot be read (`isGeorefRefusal`, new warning code `georefUnreadableUnit`), where it changed the record in an unknown unit. The same holds where only the property sets of such a project place the file: a caller that names no `sourceCrs` no longer gets their edit as a new `IfcMapConversion` on the first project. A new one is not put on a context of such a project.
  - `@ifc-lite/georef-check`: the report carries `notJudged` with the reason, and no findings, when the georeference is in another length unit than the file or its project's units cannot be read.
  - `@ifc-lite/sdk`: `bim.georef` writes the map conversion, or the IFC2X3 property sets, of such a file on the project it belongs to, and refuses with nothing written when that project has no context or site, also when the session moved its site to a project in another unit. A new georeference is refused when only projects in another unit than the first one have a context or site. `update` refuses a map conversion or property set of a later project whose length unit cannot be read, and `setSite` refuses `RefElevation` for a site of such a project; `set` with `replace` writes a new georeference, never on such a project, and its `notes` say so. The georeference doctor derives no site position for such a report (`blockedBy` `unavailable`).
  - `@ifc-lite/cli`: `georef doctor` prints the reason under "Not judged". `site-context` now ends with an error when the units of that project cannot be read, where it gave a place read in the wrong unit.
  
  Stored models are read again once, because older entries lack the unit of the later project: the viewer's output revision is 17, and the server raises its cache keys to `-json-v21`, `-parquet-v30` (flat), `-parquet-v31` (`shared-shapes`), `-parquet-metadata-v18`, `-parquet-progress-v12`, `-parquet-optimized-v14`, `-parquet-optimized-metadata-v16`, `-datamodel-v25`, `-datamodel-rooted-v25` and `-symbolic-v16`.

### Patch Changes

- [#16067](https://github.com/LTplus-AG/ifc-lite/pull/16067) [`3705139`](https://github.com/LTplus-AG/ifc-lite/commit/3705139f2165e9c16b9ee1fc78e623692d6afd12) Thanks [@louistrue](https://github.com/louistrue)! - Models with many solid parts, such as steel structures, load with less work. The check that turns every solid's faces outward now stops early once it has shown that a closed solid is already wound consistently. The geometry is unchanged.

- [#15963](https://github.com/LTplus-AG/ifc-lite/pull/15963) [`ff3329e`](https://github.com/LTplus-AG/ifc-lite/commit/ff3329e0d91341e6779e94ba6caa89d029b65d5f) Thanks [@louistrue](https://github.com/louistrue)! - Close the N-ary union of two overlapping axis-aligned boxes that share four side planes by recovering the exact union of their intervals when the classified result leaves unpaired edges.

- [#15736](https://github.com/LTplus-AG/ifc-lite/pull/15736) [`c7af50b`](https://github.com/LTplus-AG/ifc-lite/commit/c7af50b1c7dd58a31ce6430bdbed80c37296da56) Thanks [@louistrue](https://github.com/louistrue)! - Keep wall and lining meshes closed when a sampled arc meets a straight profile edge or merging the faces of a Boolean cut would open a thin seam. Preserve the opening and the original wall thickness.

- [#16089](https://github.com/LTplus-AG/ifc-lite/pull/16089) [`2d66614`](https://github.com/LTplus-AG/ifc-lite/commit/2d6661483be51b586cbf62bc76450a07df09fe77) Thanks [@louistrue](https://github.com/louistrue)! - Less work when a face with many holes, or a surface left in many triangles, is matched against its neighbours after openings are cut. The points to match are now looked up by position instead of all being read for every vertex and every edge. The resulting geometry does not change.

- [#16044](https://github.com/LTplus-AG/ifc-lite/pull/16044) [`8b80bd9`](https://github.com/LTplus-AG/ifc-lite/commit/8b80bd9c7fae099985bac0ff79314e6ab1bf7b35) Thanks [@louistrue](https://github.com/louistrue)! - Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide geometry and per-project unit corrections (including [#15961](https://github.com/LTplus-AG/ifc-lite/issues/15961), [#15839](https://github.com/LTplus-AG/ifc-lite/issues/15839), [#15963](https://github.com/LTplus-AG/ifc-lite/issues/15963), [#15985](https://github.com/LTplus-AG/ifc-lite/issues/15985), [#16032](https://github.com/LTplus-AG/ifc-lite/issues/16032), [#15967](https://github.com/LTplus-AG/ifc-lite/issues/15967), [#15969](https://github.com/LTplus-AG/ifc-lite/issues/15969) and [#15918](https://github.com/LTplus-AG/ifc-lite/issues/15918)). The server raises all cache keys to `-json-v18`, `-parquet-v24` (flat), `-parquet-v25` (`shared-shapes`), `-parquet-metadata-v15`, `-parquet-progress-v9`, `-parquet-optimized-v11`, `-parquet-optimized-metadata-v13`, `-datamodel-v22`, `-datamodel-rooted-v22` and `-symbolic-v13`. Clients using hash-only requests must upload the original file once to populate the new cache.

- [#16056](https://github.com/LTplus-AG/ifc-lite/pull/16056) [`18483de`](https://github.com/LTplus-AG/ifc-lite/commit/18483de15c0acafd4c984738486db460e8ce8eb2) Thanks [@louistrue](https://github.com/louistrue)! - Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide the post-revision-14 geometry corrections (including [#16026](https://github.com/LTplus-AG/ifc-lite/issues/16026)). The server raises all cache keys to `-json-v19`, `-parquet-v26` (flat), `-parquet-v27` (`shared-shapes`), `-parquet-metadata-v16`, `-parquet-progress-v10`, `-parquet-optimized-v12`, `-parquet-optimized-metadata-v14`, `-datamodel-v23`, `-datamodel-rooted-v23` and `-symbolic-v14`. Clients using hash-only requests must upload the original file once to populate the new cache.

- [#16061](https://github.com/LTplus-AG/ifc-lite/pull/16061) [`b2faae2`](https://github.com/LTplus-AG/ifc-lite/commit/b2faae2a40d03759c7f8e7ee70dc7522b4bd30f1) Thanks [@louistrue](https://github.com/louistrue)! - Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide the post-revision-15 geometry corrections. The server raises all cache keys to `-json-v20`, `-parquet-v28` (flat), `-parquet-v29` (`shared-shapes`), `-parquet-metadata-v17`, `-parquet-progress-v11`, `-parquet-optimized-v13`, `-parquet-optimized-metadata-v15`, `-datamodel-v24`, `-datamodel-rooted-v24` and `-symbolic-v15`. Clients using hash-only requests must upload the original file once to populate the new cache.

- [#15652](https://github.com/LTplus-AG/ifc-lite/pull/15652) [`9a71542`](https://github.com/LTplus-AG/ifc-lite/commit/9a71542cbc2e358cbcce01bbf5e2bc6da83f35f4) Thanks [@louistrue](https://github.com/louistrue)! - A half-space exactly on a face of an element no longer leaves that face behind as a flat sheet without volume. This also holds for a cut along a lower step of the element. A thin layer that really rises above the plane stays.

- [#15991](https://github.com/LTplus-AG/ifc-lite/pull/15991) [`4d01c58`](https://github.com/LTplus-AG/ifc-lite/commit/4d01c58028e5e7fa7b3286f188b1cde244ffb8c4) Thanks [@louistrue](https://github.com/louistrue)! - The engine module is smaller. Several lists are now sorted by integer keys, so fewer copies of the sort are compiled in. The output is unchanged.

- [#16023](https://github.com/LTplus-AG/ifc-lite/pull/16023) [`dd822ac`](https://github.com/LTplus-AG/ifc-lite/commit/dd822ace61ecd65b0e8d8f108d8c075942d275aa) Thanks [@louistrue](https://github.com/louistrue)! - A JPEG texture inside an IFC file is now checked against its real data before memory is reserved for it, as PNG textures already are. If the two do not fit together, or there is not enough memory, the element is drawn without its texture.

- [#16091](https://github.com/LTplus-AG/ifc-lite/pull/16091) [`5015ecc`](https://github.com/LTplus-AG/ifc-lite/commit/5015ecc04499bf1bf5e34449221ef511c02d6bcc) Thanks [@louistrue](https://github.com/louistrue)! - Slabs and walls with many openings load with less work. While an opening is cut, positions already worked out for a point or a face are now reused instead of calculated again. The geometry is unchanged.

- [#15959](https://github.com/LTplus-AG/ifc-lite/pull/15959) [`dba7f5f`](https://github.com/LTplus-AG/ifc-lite/commit/dba7f5ffbb063258bb64cfb411b0c308b97352ee) Thanks [@louistrue](https://github.com/louistrue)! - A wall layer that already has its holes is no longer cut again when the wall also has an opening that does not touch that layer, such as a groove in the plaster on the other side. The second cut changed nothing on purpose, but it was reported as a failed cut and made the layer slightly thicker ([#15940](https://github.com/LTplus-AG/ifc-lite/issues/15940)).

- [#15967](https://github.com/LTplus-AG/ifc-lite/pull/15967) [`1c63484`](https://github.com/LTplus-AG/ifc-lite/commit/1c63484344f2651c5b6f1ecc6206e1634bc362a7) Thanks [@louistrue](https://github.com/louistrue)! - A wall cut by a single mitre could come out with a gap of a quarter of a millimetre along its top or bottom edge, and with slightly too much removed. It happened where the mitre ended at a corner that the face's internal diagonal also reaches. The wall now closes exactly and loses only the mitre.

- [#14475](https://github.com/LTplus-AG/ifc-lite/pull/14475) [`4a446d8`](https://github.com/LTplus-AG/ifc-lite/commit/4a446d8ed8cb28e8a8566e17a488338c0ab33d6d) Thanks [@louistrue](https://github.com/louistrue)! - Mitred steel no longer keeps a loose sheet of its flange when the cutting solid is a hair slimmer than the section, as ArchiCAD exports it. The change shows wherever every cut is made: in the viewer's exact geometry mode, and by default on the server, in command line exports and in engine calls. The viewer's default setting, `setSkipSmallCuts(true)` and the two lowest tessellation levels skip cuts smaller than a tenth of their element, so most of these joints look there as before.

- [#16039](https://github.com/LTplus-AG/ifc-lite/pull/16039) [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units, far from the origin, are drawn whole and beside their grid lines. The browser pre-pass and the grid, alignment and symbol overlays now read each project's coordinates, and those of its site, in that project's own units when they pick the local origin of the file, as the native pipeline does. A streamed file whose second project appears after the 50th element reports a corrected `meta` event before its first job. Files with one project are unchanged.

- [#16058](https://github.com/LTplus-AG/ifc-lite/pull/16058) [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units are read in each project's own units outside the 3D view too: section and floor plan lines, mapped plan symbols, door and window frames in drawings, grid lines and annotations of files opened out of core, alignment sampling, extrusion definitions, authored quantities, costs, structural glyphs and derivation, storey levels, walls and rooms read by the authoring tools, the site elevation used for sun position, section, LOD0, simplified-mesh, Honeybee, Dragonfly, Rhino and Radiance exports, the rebar schedule, and the placements, storey heights and material layer thicknesses in data rows. Before, a later project in millimetres after a first one in metres came out 1000 times too large. Drawing annotations are written in the unit of the project that has the storey. Merging another model into such a file no longer puts its elements on a storey of a project with other units. A material layer set or type is assigned only to elements whose project has the same length unit. Appearance editing leaves out elements of a later project with other units and says so, and the flood check refuses a file with different length units (`mixed-length-units`). Files with one project are unchanged.
  
  For files with projects in different length units only, these calls now refuse where they returned a value:
  
  - `@ifc-lite/sdk`: assigning a type or a material layer set, and adding a layer set usage, throws `ProjectUnitRefusalError` when the thicknesses are in another unit than the element.
  - `@ifc-lite/create`: fitting a wall or column to a storey throws when the length unit of that storey cannot be read, and window sizes and stair dimensions of an element in another unit are not returned.
  - `@ifc-lite/flood-check`: the check throws `mixed-length-units`.

- [#15820](https://github.com/LTplus-AG/ifc-lite/pull/15820) [`5e863a8`](https://github.com/LTplus-AG/ifc-lite/commit/5e863a857b83eee694bfe5718d007104a8105d71) Thanks [@louistrue](https://github.com/louistrue)! - Skip redundant whole-file, post-scan, and pre-pass work when scan discovery shows a model lacks the corresponding IFC features (styles, orphan material styles, sliceable material layers, voids, opening fills, space properties, georeferencing, or project declarations), reuse scanned file-order geometry and project spans for RTC detection and declared-unit metadata, and preserve exact strict-real refusal accounting on skipped spans. Output remains bit-identical across valid and malformed models with and without each feature, as long as all projects in the file share one usable length unit and one angle unit. In a file with mixed or unusable units, the native pass now takes the model offset only from elements whose own project has a usable length unit, each in that project's units.

- [#15961](https://github.com/LTplus-AG/ifc-lite/pull/15961) [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04) Thanks [@louistrue](https://github.com/louistrue)! - Resolve per-project length and plane-angle units in multi-project IFC files across WASM pre-pass, batch caches, and overlay extraction, and split `@ifc-lite/geometry` job batches by owning `IfcProject` unit class when the pre-pass reports mixed project units (`projectUnits`). Single-project files take the existing unsplit fast path.

- [#15968](https://github.com/LTplus-AG/ifc-lite/pull/15968) [`53cdabf`](https://github.com/LTplus-AG/ifc-lite/commit/53cdabf78f9a21e202144cfe8a3fe33c8c1f819c) Thanks [@louistrue](https://github.com/louistrue)! - Report an opening cut that makes a closed body larger or removes more material than the openings can cover. The element stays visible and the retained cut appears under `OpeningVolumeOutOfRange`.

- [#15965](https://github.com/LTplus-AG/ifc-lite/pull/15965) [`47a8f21`](https://github.com/LTplus-AG/ifc-lite/commit/47a8f216071fa422551aedca68606581c1e2e203) Thanks [@louistrue](https://github.com/louistrue)! - In a file in metres, an opening cut (`subtract_mesh`, `subtract_mesh_many`, and `IfcOpeningElement` voids) and a sub-15 µm strip left by a box or bounded half-space cut no longer lose or tear open the strip beside the cut when it ends up to 0.13 mm before the wall's end.

- [#16084](https://github.com/LTplus-AG/ifc-lite/pull/16084) [`2b4a0f4`](https://github.com/LTplus-AG/ifc-lite/commit/2b4a0f465ed2d9fda341c3c27d87a70a711e3aaa) Thanks [@louistrue](https://github.com/louistrue)! - Openings in an `IfcAdvancedBrep` that a file gives as a second filled face, instead of a hole in the first one, are now cut where the edge loops prove them. A solid without a cylindrical or revolved face is never cut. Bollards written that way close, and the recesses of wall sockets and window handles are no longer covered. Sockets and handles can still have open edges, or show a face from behind, where a round part ends at a slope.

- [#15918](https://github.com/LTplus-AG/ifc-lite/pull/15918) [`849fbe2`](https://github.com/LTplus-AG/ifc-lite/commit/849fbe292624097cf249c1fc46986bc80ad50999) Thanks [@louistrue](https://github.com/louistrue)! - Keep the modelled floor depth of rectangular wall recesses instead of extending interior opening ends by 0.1 mm, while still closing joints between stacked opening boxes.

- [#16052](https://github.com/LTplus-AG/ifc-lite/pull/16052) [`3609b4e`](https://github.com/LTplus-AG/ifc-lite/commit/3609b4e650a86af5a5cd375f2639f9d9d3c3ee25) Thanks [@louistrue](https://github.com/louistrue)! - A profile whose point list holds a row that does not start with two numbers is now left out and counted, instead of drawn with the wrong corners. A B-spline surface with no control points, or with an empty row of them, is also left out and counted, instead of drawn as triangles at or towards the origin.

- [#15975](https://github.com/LTplus-AG/ifc-lite/pull/15975) [`41e1202`](https://github.com/LTplus-AG/ifc-lite/commit/41e120227c4a8928f7ac9ea76f59c5cf36ed3829) Thanks [@louistrue](https://github.com/louistrue)! - Caps, flat sides and round faces of an `IfcAdvancedBrep` now meet without open slits: cylindrical and revolved faces step at the points of their own edges, and vertical edges keep the same points on both sides. The arcs of such a solid take the finer steps its round faces had, so it stays as round as before. A solid whose file puts two plane faces on top of each other keeps the even steps it had. A single cylindrical or revolved face above 262,144 vertices or 524,288 triangles is left out and reported.

- [#16057](https://github.com/LTplus-AG/ifc-lite/pull/16057) [`98155fe`](https://github.com/LTplus-AG/ifc-lite/commit/98155fea1143a407825c65c7127bb24573e70bf9) Thanks [@louistrue](https://github.com/louistrue)! - Cut round openings and other densely sampled outlines along the points in the file at tessellation quality `medium` and above. They were thinned by up to 10 mm at every level, so the 128-corner round windows of the FZK house were cut with 16 corners and the walls reached into the window frames. `lowest` and `low` still thin them for speed.
  
  Round openings that run straight across flat faces are now cut all in one step, so a wall with many of them loads faster than before although it keeps every corner.

- [#16037](https://github.com/LTplus-AG/ifc-lite/pull/16037) [`ee2668d`](https://github.com/LTplus-AG/ifc-lite/commit/ee2668db6dd4ac5d79256df9add6e1585e93bed3) Thanks [@louistrue](https://github.com/louistrue)! - Release the context cache writer lock explicitly on drop so concurrent child process spawns do not leave the lock held with a stale "cache writer busy" error, and log the failure reason when footprint cache publication fails.

- [#14540](https://github.com/LTplus-AG/ifc-lite/pull/14540) [`b8aeffb`](https://github.com/LTplus-AG/ifc-lite/commit/b8aeffba62f855d0def51d4f34913b1dbf8a32df) Thanks [@louistrue](https://github.com/louistrue)! - Slabs with many void formers cast into them load quickly and keep their voids. Openings that lie wholly inside a slab are now taken out before the boolean cuts and added to the result as closed cavities, at any rotation of the building in plan. Where the other openings leave the slab open, all of them are cut together as before ([#14136](https://github.com/LTplus-AG/ifc-lite/issues/14136)).
  
  Openings whose holes are already part of the element's own shape are no longer cut a second time where nothing else has to be cut, or where only void formers are cast in beside them. Such a second cut could leave a slab open and turn its cavities into solids ([#14136](https://github.com/LTplus-AG/ifc-lite/issues/14136)).
  
  **Visible change:** a slab opening that stops short of both faces and touches no other opening is now a closed cavity, as modelled. In axis-aligned slabs with an irregular outline, a BREP body or very many openings, such an opening used to be cut through as a visible hole if it was at least as wide as the slab is thick. Where the gap to a face is about 1 mm or less, the opening can still be cut through. Walls are unchanged: a window that stops short of the wall faces is still opened.

- [#16026](https://github.com/LTplus-AG/ifc-lite/pull/16026) [`d852a63`](https://github.com/LTplus-AG/ifc-lite/commit/d852a639e3e53cfd4328cc7d26b7c8bf4f87a279) Thanks [@louistrue](https://github.com/louistrue)! - Keep the corners of a four-sided opening that is not quite a rectangle. Up to 1 % of the side length, its slant was dropped and the averaged rectangle was cut instead, 3.8 mm off in one public model.

- [#15964](https://github.com/LTplus-AG/ifc-lite/pull/15964) [`9ba5663`](https://github.com/LTplus-AG/ifc-lite/commit/9ba5663ea54b3e36ddd15b89d19d6311099815e2) Thanks [@louistrue](https://github.com/louistrue)! - A small part of an element is now drawn even if each of its triangles is lower than 0.015 mm, such as a 1 mm disc drawn as 256 triangles. The cleanup of very thin triangles used to remove the whole part without a report.

- [#15969](https://github.com/LTplus-AG/ifc-lite/pull/15969) [`17b699c`](https://github.com/LTplus-AG/ifc-lite/commit/17b699cbd1312cc6d86edf3a1f9ca35fe92e967d) Thanks [@louistrue](https://github.com/louistrue)! - Preserve small connected parts of elements with openings when no opening reaches them ([#14427](https://github.com/LTplus-AG/ifc-lite/issues/14427)).

- [#15812](https://github.com/LTplus-AG/ifc-lite/pull/15812) [`f2cfeec`](https://github.com/LTplus-AG/ifc-lite/commit/f2cfeecac8b43be7319a810cde069a0aea332abc) Thanks [@louistrue](https://github.com/louistrue)! - Skip redundant opening merges and batches when a slab has exhausted its geometry budget. Remaining openings still follow the usual fallback and report failed cuts.

- [#15985](https://github.com/LTplus-AG/ifc-lite/pull/15985) [`e59763b`](https://github.com/LTplus-AG/ifc-lite/commit/e59763ba6838628d404c892c0112529e5ccdc345) Thanks [@louistrue](https://github.com/louistrue)! - Close sub-millimetre rounding gaps on mitred `IfcSweptDiskSolid` directrices so composite curves and polylines whose consecutive pieces miss by rounding stay watertight without collapsing their cross-section.

- [#16021](https://github.com/LTplus-AG/ifc-lite/pull/16021) [`af91365`](https://github.com/LTplus-AG/ifc-lite/commit/af913652f18c7f9cc35982d9956d0ff06b566e03) Thanks [@louistrue](https://github.com/louistrue)! - A very thin triangle beside a cut no longer covers itself a second time. Where such a triangle was thinner than 0.1 mm, its own corner could be put into its opposite edge, which left two sheets lying on top of each other and edges shared by four faces.

- [#15974](https://github.com/LTplus-AG/ifc-lite/pull/15974) [`3d82582`](https://github.com/LTplus-AG/ifc-lite/commit/3d825823c83f5f37e72de63f01e88202065472d2) Thanks [@louistrue](https://github.com/louistrue)! - Blind openings in rotated slabs now keep their authored depth when the opening’s bounding box overlaps a nearby hole. This fixes a 150 mm recess that was cut 210 mm deep.

- [#16032](https://github.com/LTplus-AG/ifc-lite/pull/16032) [`c75eb81`](https://github.com/LTplus-AG/ifc-lite/commit/c75eb815fb0e10334c5819d3bf12787e968d2d3b) Thanks [@louistrue](https://github.com/louistrue)! - Walls and other elements with openings now stay closed when a tiny part made only of very thin triangles touches them at a single point. Keeping that part used to stop the repair of the element before its openings are cut.

- [#15839](https://github.com/LTplus-AG/ifc-lite/pull/15839) [`7cab5a5`](https://github.com/LTplus-AG/ifc-lite/commit/7cab5a54fcc72268b211605704042ea22d22b633) Thanks [@louistrue](https://github.com/louistrue)! - Walls with openings now stay closed when their shape contains very thin triangles. Cleanup before and after cutting keeps the thin parts the wall needs, and drops a repair that would change its volume.

## 6.1.1

### Patch Changes

- [#15954](https://github.com/LTplus-AG/ifc-lite/pull/15954) [`4465a78`](https://github.com/LTplus-AG/ifc-lite/commit/4465a782a990900207e846e85e3e6fc0537034b4) Thanks [@louistrue](https://github.com/louistrue)! - Keep finish-layer recesses in turned walls 200 m or more from the origin from cutting through the wall core. World-scale single-precision rounding is now projected onto the opening penetration axis so flush recess mouths stay open without extending through the wall, while interior through-openings and perpendicular shifts preserve full cuts.

- [#15948](https://github.com/LTplus-AG/ifc-lite/pull/15948) [`5f329ff`](https://github.com/LTplus-AG/ifc-lite/commit/5f329ff03501563633cae95ba2b8d174260fa4aa) Thanks [@louistrue](https://github.com/louistrue)! - A cut can leave a thin flap sticking out past the edge of a surface. Mesh cleanup now drops a free tip when its two sides fold back over a shorter border. This keeps the tip from extending the reported bounds.

- [#15962](https://github.com/LTplus-AG/ifc-lite/pull/15962) [`8ca0070`](https://github.com/LTplus-AG/ifc-lite/commit/8ca007069c8b9976ce1b06e27bb0009d3995409f) Thanks [@louistrue](https://github.com/louistrue)! - Restore shared corners and split mismatched edges when merging faces opens a seam along a beam recess.

- [#15958](https://github.com/LTplus-AG/ifc-lite/pull/15958) [`afe1804`](https://github.com/LTplus-AG/ifc-lite/commit/afe180406a2ec804b0e760c721e2f2840253dc5a) Thanks [@louistrue](https://github.com/louistrue)! - Preserve a wall's thickness when the extrusion placement brings a distant profile back near the origin. This also covers tapered extrusions and walls with openings through their whole height, and keeps a failed bounded cut at the end face from leaving a thin skin.

- [#15956](https://github.com/LTplus-AG/ifc-lite/pull/15956) [`8248ba5`](https://github.com/LTplus-AG/ifc-lite/commit/8248ba51964bafb89c345433abae16a9fd343988) Thanks [@louistrue](https://github.com/louistrue)! - Cutting an opening through a stepped bar after trimming its end at an angle now keeps the narrow step and leaves the bar closed.

## 6.1.0

### Minor Changes

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The server now sends declared area, volume, time and mass unit scales, and each quantity or numeric property carries its unit scale, status and symbol. An undeclared unit is reported as undeclared rather than as the SI default. Cache keys for JSON, Parquet metadata and the data model move one version; geometry keys stay.

### Patch Changes

- [#15733](https://github.com/LTplus-AG/ifc-lite/pull/15733) [`0905a74`](https://github.com/LTplus-AG/ifc-lite/commit/0905a741e91fc8969b735627329519dd15413633) Thanks [@louistrue](https://github.com/louistrue)! - Follow bent grid axes and circular vertical curves as they are drawn.
  
  - A product placed on an `IfcGridAxis` that bends now stands on the axis itself. It was placed on the straight line between the ends of the axis. Without a `PlacementRefDirection` it is turned along the first axis where that axis bends. If a bent axis crosses the other one more than once, which IFC does not allow, the placement is refused and counted. Straight axes are read as before.
  - An IFC4X1 `IfcAlignment2DVerSegCircularArc` is evaluated on its circle instead of a parabola of the same radius. An arc longer than its circle reaches keeps the parabola, and the sampled alignment is reported as approximate.

- [#15102](https://github.com/LTplus-AG/ifc-lite/pull/15102) [`2676092`](https://github.com/LTplus-AG/ifc-lite/commit/26760924982b8ade68ebab1c2f9fa2b8165f716b) Thanks [@louistrue](https://github.com/louistrue)! - Far fewer solids that are closed in the file come out with fine cracks. The cleanup that removes triangles thinner than 0.015 mm also took the ones a finely divided round bar, a narrow step or a detailed mesh needs. It now keeps such a triangle when removing it would leave an open edge. Some parts where several faces meet at one edge can still open, as before.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - A thin wall that a box-shaped opening covers completely is now removed at more positions, as long as the opening lies parallel to the axes the cut works in. The wall or one of its end faces could stay when one of its sides lay exactly halfway between two points of the kernel's 15 µm grid. That is most frequent in world coordinates, the default of the server, the Python package and the C interface, from 32 to 128 m from the origin. In the viewer and the CLI it was rare. In the public test models one element disappears: wall [#5801642](https://github.com/LTplus-AG/ifc-lite/issues/5801642) in `O-S1-BWK-BIM architectural`.

- [#15791](https://github.com/LTplus-AG/ifc-lite/pull/15791) [`27c095b`](https://github.com/LTplus-AG/ifc-lite/commit/27c095b31f76f12fd940ebd7fc9b87fd943d6ffb) Thanks [@louistrue](https://github.com/louistrue)! - Geometry: a wall cut along an arc that is written as many short segments now comes back closed. Merging the flat faces after the cut could leave fine gaps, up to 5 µm wide. Such a cut now keeps its unmerged triangles, so it can have about twice as many.

- [#15892](https://github.com/LTplus-AG/ifc-lite/pull/15892) [`32bad37`](https://github.com/LTplus-AG/ifc-lite/commit/32bad37aead9b6bbc1996c69ef6a3b3d6b934b95) Thanks [@louistrue](https://github.com/louistrue)! - Rebuild cached meshes, large-model tiles and 2D symbols when a model reopens so earlier results cannot hide geometry corrections such as sloped openings ([#15828](https://github.com/LTplus-AG/ifc-lite/issues/15828)). The server also refreshes cached responses, metadata and progress. Clients using hash-only requests must upload the original file once to populate the new cache.

- [#15722](https://github.com/LTplus-AG/ifc-lite/pull/15722) [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c) Thanks [@louistrue](https://github.com/louistrue)! - Support inch, yard, mile, kilometre, and the EPSG survey length units (such as Clarke's link, Gold Coast foot, Indian yard, and German legal metre) across the TypeScript and Rust georeferencing readers, STEP exporters, SDK validation, and viewer authoring. Synchronize existing `ePSet_MapConversion` and `ePSet_ProjectedCRS` property sets beside written `IfcMapConversion` and `IfcProjectedCRS` records in both STEP exporters, preserving set identities, descriptions, and unrelated properties, and emitting explicit warnings when legacy sets cannot safely follow. A property that a written `IfcComplexProperty` still lists is now kept in the exported file.

- [#15795](https://github.com/LTplus-AG/ifc-lite/pull/15795) [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1) Thanks [@louistrue](https://github.com/louistrue)! - A length unit whose conversion chain cannot be followed to metres is now refused instead of being read as metres. This covers a chain that loops, names a missing unit or one that cannot be read as a length, or is too long. The parser reports the unit as unconfirmed, and geometry stops with the existing unusable-unit warning. The streamed viewer checks gaps in the initial unit records against the full file before rendering. Partial readers can pass an optional warning callback to `resolveLengthUnit`.

- [#15734](https://github.com/LTplus-AG/ifc-lite/pull/15734) [`1f93bf9`](https://github.com/LTplus-AG/ifc-lite/commit/1f93bf9c631ce4fbaa805566492b1df609c6a2a7) Thanks [@louistrue](https://github.com/louistrue)! - Bound work on large solid differences, including a case that previously took about nine seconds to refuse. Check overlapping triangle boxes against both planes. For flush faces, count a pair only when clipping produces a constraint in either direction. Collapsed faces still count. This lets diagonal cuts proceed even when their boxes span most of the host. Some cuts can still be slow. A refused cut keeps the host uncut and reports both triangle counts.

- [#15775](https://github.com/LTplus-AG/ifc-lite/pull/15775) [`b319422`](https://github.com/LTplus-AG/ifc-lite/commit/b319422ff9f25de390235bb93b48d84967859d70) Thanks [@louistrue](https://github.com/louistrue)! - Mirrored copies of a repeated type now face outward in the streamed tiles of very large models and in the engine's native instanced result. They shared one template with the ordinary copies, so their triangles faced against their normals once the placement was applied. Mirrored and ordinary copies now get a template each there.

- [#15730](https://github.com/LTplus-AG/ifc-lite/pull/15730) [`e01c396`](https://github.com/LTplus-AG/ifc-lite/commit/e01c396321e2d91d7264b782bfab9bb72dd04834) Thanks [@louistrue](https://github.com/louistrue)! - An opening that reaches past a wall on every side but has a notch now leaves the part of the wall inside the notch. Before, the whole wall disappeared, without a warning.

- [#15419](https://github.com/LTplus-AG/ifc-lite/pull/15419) [`16225c1`](https://github.com/LTplus-AG/ifc-lite/commit/16225c14df18464f44518bd71e29568f62bc586c) Thanks [@louistrue](https://github.com/louistrue)! - A window that reaches past the end of a face in a wall whose surface has gaps keeps its sill, head and side faces up to where the wall ends. About half of the sill and head was missing.

- [#15702](https://github.com/LTplus-AG/ifc-lite/pull/15702) [`f0f98ec`](https://github.com/LTplus-AG/ifc-lite/commit/f0f98ecc128e4a4ce39169180972a730f3520fa8) Thanks [@louistrue](https://github.com/louistrue)! - Flush-cap opening extension now checks each end independently before moving its ring of vertices, preserving hollow cutter inner walls and sloped opening faces instead of shifting or pivoting them.

- [#15828](https://github.com/LTplus-AG/ifc-lite/pull/15828) [`b2a9470`](https://github.com/LTplus-AG/ifc-lite/commit/b2a947060ba0460096c82993064d0e2b8fbd2cab) Thanks [@louistrue](https://github.com/louistrue)! - Keep the slope of an opening that overlaps another one. A wall trimmed at a slight angle, with a second opening running into the trim, could come out with a level top and lose a few millimetres to centimetres of wall.

- [#15690](https://github.com/LTplus-AG/ifc-lite/pull/15690) [`7f80870`](https://github.com/LTplus-AG/ifc-lite/commit/7f808705da01eda6de7e1c4509c49ecb14f62ee4) Thanks [@louistrue](https://github.com/louistrue)! - The viewer reports when a project’s length unit cannot be read. The server keeps properties and the hierarchy available and leaves affected elevations and layer thicknesses empty. Files without a length unit still use metres.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - A slab or wall whose openings leave its faces split at different points along a shared edge now comes out closed in more cases. A slab with a BREP body and three round shafts had 40 open edges at low quality; the missing points are now added to the other side of each edge.

- [#15651](https://github.com/LTplus-AG/ifc-lite/pull/15651) [`46faa0f`](https://github.com/LTplus-AG/ifc-lite/commit/46faa0f1953de029dc455269f90ad081bbfc1b57) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the slope of a slightly turned rectangular opening when aligning it with the wall would move a corner beyond the geometry grid. A shallow recess can now break through at one end while leaving material at the other.

- [#15735](https://github.com/LTplus-AG/ifc-lite/pull/15735) [`25480b4`](https://github.com/LTplus-AG/ifc-lite/commit/25480b43cb614a95cd06d1d0f633056942642ae8) Thanks [@louistrue](https://github.com/louistrue)! - Close sub-micrometre corner splits left by exact void cuts on non-level hosts so box cuts inside tilted slabs stay watertight.

- [#15732](https://github.com/LTplus-AG/ifc-lite/pull/15732) [`7006a15`](https://github.com/LTplus-AG/ifc-lite/commit/7006a15824369a211440fca5d998f13a6041aec4) Thanks [@louistrue](https://github.com/louistrue)! - IFC4x3 swept area solids (`IfcFixedReferenceSweptAreaSolid`, `IfcSurfaceCurveSweptAreaSolid`) read an `IfcLengthMeasure` in `StartParam` or `EndParam` as a length along the directrix. It was read as the curve's own parameter: on a 10 m polyline edge, 2 m to 8 m came out empty. Parameters keep their meaning, also beside a length.
  
  A whole `IfcEllipse` used as a directrix keeps its place in 3D and its last interval. It was drawn flat at z = 0 with a gap.

- [#15660](https://github.com/LTplus-AG/ifc-lite/pull/15660) [`0672451`](https://github.com/LTplus-AG/ifc-lite/commit/06724516d28d5282627a127b6eae535190e26019) Thanks [@louistrue](https://github.com/louistrue)! - In a file in metres, an element cut by a box or a bounded half-space no longer disappears when the cut ends up to 0.13 mm before the element's end. The thin strip beside the cut stays. This covers cuts that left nothing at all of the element. A thin strip beside an opening, or beside other material that stays, can still be lost, and so can a strip of a few micrometres.

- [#15554](https://github.com/LTplus-AG/ifc-lite/pull/15554) [`a822ce9`](https://github.com/LTplus-AG/ifc-lite/commit/a822ce95c71c37fcdc615dcb8e0cd326718a08de) Thanks [@louistrue](https://github.com/louistrue)! - Keep the authored angle of a recess in a two-layer wall so that its bounding box does not cut through the core or remove a thin strip of finish.

- [#15461](https://github.com/LTplus-AG/ifc-lite/pull/15461) [`b2b0d37`](https://github.com/LTplus-AG/ifc-lite/commit/b2b0d3789dcd577f9128ab99c7559c308173fc93) Thanks [@louistrue](https://github.com/louistrue)! - On large slabs rotated in plan, openings made of overlapping boxes could turn into oversized straight cuts after about 60 openings. The geometry engine now handles more of these openings within its work allowance. If checking shared corners and faces exhausts that allowance, the load report identifies the affected element and says whether a single cut or the whole element reached its limit ([#15111](https://github.com/LTplus-AG/ifc-lite/issues/15111)).

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Geometry now uses the declared length conversion for an IfcConversionBasedUnitWithOffset with zero offset, including when another unit refers to it. A one-yard cube measures 0.9144 metres on each side. A nonzero or unreadable offset or a context-dependent length unit now triggers the existing unusable-unit warning and stops geometry generation.

## 6.0.2

### Patch Changes

- [#15407](https://github.com/LTplus-AG/ifc-lite/pull/15407) [`b73e565`](https://github.com/LTplus-AG/ifc-lite/commit/b73e565dd15273311d7926b305fb1bff6511ce42) Thanks [@louistrue](https://github.com/louistrue)! - `IfcLinearPlacement` on a sloping IFC 4.3 `IfcGradientCurve` now evaluates `DistanceAlong` along the horizontal `BaseCurve` instead of the 3D sloping curve length, matching IfcOpenShell (documented in Richard Brice's IFC Alignment Geometry Implementation Guide, §8.2.1) and `IfcSectionedSolidHorizontal` ([#7584](https://github.com/LTplus-AG/ifc-lite/issues/7584)). Previously, products placed at 500 m on a constant grade were shifted back by 25.0 mm at 1 % slope and 624.6 mm at 5 % slope on both straight and circular base curves. Swept-solid `StartParam`/`EndParam` bounds and `IfcSegmentedReferenceCurve` (cant) are unchanged.

- [#15258](https://github.com/LTplus-AG/ifc-lite/pull/15258) [`400d96e`](https://github.com/LTplus-AG/ifc-lite/commit/400d96e029548655b45eefcc3436763e8a4f794f) Thanks [@louistrue](https://github.com/louistrue)! - A long steel member that is cut, for example square to its length, no longer loses a narrow triangle that both neighbouring faces still need, which used to leave a hole along the member. The triangle only comes back where the neighbouring faces store its corners exactly alike; where they differ by a rounding step, the hole stays as before ([#14824](https://github.com/LTplus-AG/ifc-lite/issues/14824)), and triangles lower than about 0.03 mm (twice the source cleanup grid) stay out. The final degenerate-triangle cleanup keeps any triangle whose every edge is paired, and drops a restored triangle if a later merge or placement duplicates or opens it.

- [#15345](https://github.com/LTplus-AG/ifc-lite/pull/15345) [`5d02111`](https://github.com/LTplus-AG/ifc-lite/commit/5d02111ed060c91dda248aaf4d408845c81c5283) Thanks [@louistrue](https://github.com/louistrue)! - Cut pockets as drawn in a slab with many openings. The floor of pockets made of overlapping boxes could end up 1 mm too high, and a slanted pocket could get the wrong shape.

- [#15310](https://github.com/LTplus-AG/ifc-lite/pull/15310) [`73ad887`](https://github.com/LTplus-AG/ifc-lite/commit/73ad88775dfc31422df79eabbbcd5a85ace5ed0f) Thanks [@louistrue](https://github.com/louistrue)! - Textures stored as pixels in the file (`IfcPixelTexture`) are no longer drawn upside down. IFC lists their rows from bottom to top, and they were read from top to bottom. PNG and JPEG textures were already right.

- [#15331](https://github.com/LTplus-AG/ifc-lite/pull/15331) [`3f08e9b`](https://github.com/LTplus-AG/ifc-lite/commit/3f08e9b26d475aeaa7474b22b94919337e90db95) Thanks [@louistrue](https://github.com/louistrue)! - Openings cut through the fast prism path no longer leave doubled coplanar faces or open edges when an opening side or interior step meets a rotated wall face, a sloped roof clip plane, or a lower-edge step riser ([#14573](https://github.com/LTplus-AG/ifc-lite/issues/14573), [#14671](https://github.com/LTplus-AG/ifc-lite/issues/14671)).

- [#15425](https://github.com/LTplus-AG/ifc-lite/pull/15425) [`9457f2c`](https://github.com/LTplus-AG/ifc-lite/commit/9457f2c8898921b1dffa955a15eb9b3cabafa740) Thanks [@louistrue](https://github.com/louistrue)! - The server reparses files cached before this release’s geometry fixes. Cache keys advance to `-json-v15`, `-parquet-v20` (default layout), `-parquet-v21` (shared shapes), `-parquet-optimized-v9`, `-datamodel-v19` and `-symbolic-v11`, along with their metadata and progress entries. If you open a model by hash alone, upload the original file again first.

- [#15370](https://github.com/LTplus-AG/ifc-lite/pull/15370) [`262c7d8`](https://github.com/LTplus-AG/ifc-lite/commit/262c7d8ec57288d7a2058e5d63c3b7822ad31b92) Thanks [@louistrue](https://github.com/louistrue)! - A recess that ends where two bodies of a wall touch is cut to its full depth. Its floor was 1 mm too high when the wall had three or more bodies.

## 6.0.1

### Patch Changes

- [#15187](https://github.com/LTplus-AG/ifc-lite/pull/15187) [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67) Thanks [@louistrue](https://github.com/louistrue)! - Elements a room, building or storey aggregates directly are listed under it ([#14614](https://github.com/LTplus-AG/ifc-lite/issues/14614)).
  
  - The spatial hierarchy read an element only from `IfcRelContainedInSpatialStructure`. One that a site, building, storey, room or facility part aggregates with `IfcRelAggregates`, and that nothing contains, was missing: after saving and reopening, an assembly changed to a room had lost its parts. It is now listed after the contained elements, once, and its storey is known.
  - In the viewer the container's row and eye include it, and so do Isolate and the basket, before and after edits and when the model is restored from the cache. For a room, Isolate and the basket take the room and the elements it aggregates directly, with their parts. What a room only contains, such as its furniture, still stays out of both. Parts that are chained or shared are walked once.
  - A Site, building or storey that has geometry of its own, such as terrain, now takes that along in its eye and Isolate too.
  - The viewer builds its saved copy of a model again the first time the model is opened.
  - An element that several relationships name belongs to one container or assembly: what contains it, else the first that aggregates it and is not its own part. Its storey, its rows and its Parquet row no longer change after an unrelated edit, and a part contained in another storey stays there when its assembly is changed to a room.
  - A part whose own whole is on no storey takes the storey of the first other whole, as declared, that is on one.
  - An element that a container only aggregates leaves the container's row when that aggregation is deleted.
  - An element that only the project aggregates belongs to the project, with and without edits, so isolating the project includes it.
  - The Parquet export gives it a spatial row, and so it does for an element that only a room on a storey holds. A storey outside the project gives no rows, with and without edits.
  - The server lists it in `element_ids` and no longer as a node of the spatial tree. An element a container nests is listed too. A part, nested ones included, is on the storey of the whole it belongs to, by the same rule as in the parser. The `has_geometry` of a site, building, storey or room now says whether the record has a Representation, as `@ifc-lite/parser` does; it used to be the same for every record of the class. The server parses a file again the next time a client uploads it.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A length unit defined through another conversion-based unit, such as a chain of 66 `FOOT`, now takes the size of that unit. Both readers used to treat the inner unit as metres, so the model came out 3.28 times too large. When the inner unit's own conversion factor is zero, negative, missing or too large to represent, the length unit is now reported as unusable instead of being read as metres: the 3D view refuses the geometry and says why, and `@ifc-lite/parser` reports the unit as unknown.
  
  In `@ifc-lite/parser`, project units also follow an inner derived or conversion-based unit, as the native reader does, also when the model has edits, and a length unit whose conversion factor cannot be read is reported as unknown instead of taking the scale of its component.

- [#15168](https://github.com/LTplus-AG/ifc-lite/pull/15168) [`57641a9`](https://github.com/LTplus-AG/ifc-lite/commit/57641a912261435ce9e38e528bc7479b8870b962) Thanks [@louistrue](https://github.com/louistrue)! - The round side of a cylinder, of a round hole or of a tube is drawn whole when the file gives it as one face that goes all the way round and meets itself at a seam. A strip of it, one step of its boundary wide (12 degrees at the default quality), was missing. The same goes for surfaces of revolution. A round face that leaves a narrower opening than such a step now has the opening in its right place.

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A length unit whose conversion factor overflows or rounds to zero once its component's prefix is applied is now reported as an unusable length unit; the 3D view used to stay empty with no reason. `@ifc-lite/parser` reports such a unit as unknown, and both readers show no unit for one in the project units. A length unit with a known name, such as `FOOT`, keeps its known size in the 3D view, even if the file states another factor.

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - A space inside another space now has a storey as soon as the file is opened ([#14643](https://github.com/LTplus-AG/ifc-lite/issues/14643)).
  
  `spatialHierarchy.elementToStorey` maps an `IfcSpace` or `IfcSpatialZone` nested in other spaces to the storey above them. Before, it mapped only the spaces a storey holds directly, so splitting a nested room was refused until some other edit was pending. A space that is part of the building and only contained in a storey is on that storey. The IFCX hierarchy does the same for nested spaces, and so does the server's data model, whose `element_to_storey` table now also lists spaces. There, too, a space held by an `IfcRelNests` counts like an aggregated one. The server still reads at most 100 levels of nesting.
  
  `effectiveStoreyId` and `effectiveStoreyResolver` now settle malformed files as the parsed model does. A space with several parents follows the first one declared. An element in spaces on several storeys goes to the lowest storey express id, and a storey that contains it directly still wins. A storey of the file that is not connected to the project never counts. `effectiveStoreyId` returns `undefined` for the elements on such a storey. A storey created in the session counts while it or the new building above it has no parent yet, also when its building was deleted in the session. For this, `EffectiveSpatialContext` has a new optional function `isCreated`. A caller that builds its own context and leaves it out gets no storey for a new storey until the storey is connected to the project.
  
  `resolveDuplicateSource` follows the same rule. A storey of the file that is not connected to the project counts once a relationship added in the session connects it.
  
  The server parses a file again the next time a client uploads it, so that its rooms get their storeys. A model opened only by its hash answers `404` until you upload the original file again.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - An angle unit defined through another unit, such as a minute of 1/60 `DEGREE` or a degree of 17.45 milliradians, now takes the size of that unit when geometry is built. The inner unit used to be read as the radian, so arcs, revolutions and every other angle of such a file came out about 57 times too large for a unit over the degree. Files whose degree is defined over the plain radian, as almost all are, read as before.

- [#15163](https://github.com/LTplus-AG/ifc-lite/pull/15163) [`9372206`](https://github.com/LTplus-AG/ifc-lite/commit/937220639ed15ddb47c5d13f6bcab53fb400ac80) Thanks [@louistrue](https://github.com/louistrue)! - A building, a storey or another spatial container whose STEP record is too large to read keeps its place in the hierarchy of the Rust data model, which the server and the cache use ([#14718](https://github.com/LTplus-AG/ifc-lite/issues/14718)). Before, the container and everything under it dropped out, although those records were valid. The container has its class, and its GlobalId and Name when they stand in the first 4,096 bytes of the record; its other attributes stay empty, also the elevation of a storey. The warning says so. Elements too large to read are still left out, and so is a container with a syntax error, with what is under it.
  
  The server parses a file again the next time a client uploads it. A model opened only by its hash answers `404` until you upload the original file again.

- [#14601](https://github.com/LTplus-AG/ifc-lite/pull/14601) [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7) Thanks [@louistrue](https://github.com/louistrue)! - A STEP record that is refused because it holds more than 256 attributes or 16,777,216 values is now reported when the file loads. Each load logs a refused element, relationship, property set or property (single or complex) once, though a few later readers, such as a repeated cost extraction, can log it again. It leaves elements out of the entity table, where a wall used to stay with its name but without attributes. A refused spatial container, such as a building, a storey or a spatial zone, is reported too but keeps its row, so what it contains stays in the spatial hierarchy. A refused property or quantity set stays linked to its elements but has no values, both after a fresh load and from the cache. A refused record stays in the id index, so an export still writes it back, and the drop census counts it as skipped unless the store still holds its row or its links. Geometry records are not checked at load; the geometry pass counts those it refuses. If the parser refused a record while loading, it says so on `onDiagnostic` (`refused: …`), and the viewer does not cache that load, so reopening the file reports the record again. The Rust data model, which the server and the cache use, counts the refused records and names up to ten of them in one warning.

- [#15030](https://github.com/LTplus-AG/ifc-lite/pull/15030) [`7e6f6fe`](https://github.com/LTplus-AG/ifc-lite/commit/7e6f6fe900c11930ea70101e3f8c121993fed510) Thanks [@louistrue](https://github.com/louistrue)! - The server parses files again that it cached before the geometry corrections in this release.

- [#15223](https://github.com/LTplus-AG/ifc-lite/pull/15223) [`0dc7104`](https://github.com/LTplus-AG/ifc-lite/commit/0dc71045f60c40368c2a85e757781c7eb25c3d53) Thanks [@louistrue](https://github.com/louistrue)! - The server parses files again that it cached before the geometry and 2D symbol corrections in this release. Its cache keys move to `-json-v14`, `-parquet-v18` (default layout), `-parquet-v19` (shared shapes), `-parquet-optimized-v8`, `-datamodel-v18` and `-symbolic-v10`, with the matching metadata and progress entries. Entries under older keys are no longer used.

- [#15154](https://github.com/LTplus-AG/ifc-lite/pull/15154) [`9815f5e`](https://github.com/LTplus-AG/ifc-lite/commit/9815f5ea70637884205e064a739dab7349719075) Thanks [@louistrue](https://github.com/louistrue)! - Repair a closed boolean body without openings, such as a beam cut by a rounded rectangle, that came out open because its cuts left points a few micrometres apart along a straight edge. The source cleanup dropped the thin triangles between those points and opened the closed mesh. Such points are now folded together first, but only where that closes the body and keeps its volume and area; any other body stays as it was. Not repaired, for example, are bodies placed through a mapped item, bodies whose cut faces were already merged into an open mesh, which can depend on where the body lies, bodies with another part that cannot be repaired, and very large bodies, because the repair stops after a set amount of work.

- [#15070](https://github.com/LTplus-AG/ifc-lite/pull/15070) [`ba321c7`](https://github.com/LTplus-AG/ifc-lite/commit/ba321c752743bec09856e2580ba3fbd64557a0e7) Thanks [@louistrue](https://github.com/louistrue)! - An opening in a wall or slab turned by less than 1° against the project axes is cut at its own size when it is turned with its host. It was cut as its bounds along the axes, which made a 1 m opening at 1° up to 17 mm too wide and could cut a recess through the core of a layered wall.
  
  Two cases keep the earlier cut: a recess turned against its own wall ([#14853](https://github.com/LTplus-AG/ifc-lite/issues/14853)), and an opening whose new cut fails or would leave the wall open while the earlier one is closed ([#14857](https://github.com/LTplus-AG/ifc-lite/issues/14857)). That cut can still remove too much.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - The native readers of the project length unit, the plane-angle unit and the displayed units now accept SI prefixes in any case, and the first two also unit types in any case, as `@ifc-lite/parser` does. A length unit written `.milli.` used to be read as metres, so the model meshed 1000 times too large, and `.centi.` areas were labelled cm² but scaled as m².

- [#15293](https://github.com/LTplus-AG/ifc-lite/pull/15293) [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5) Thanks [@louistrue](https://github.com/louistrue)! - A value in an SI unit with a prefix or a name IFC does not define, such as `.BANANA.`, is no longer labelled or converted as if the prefix were missing or the unit not declared. The property and quantity cards show the number from the file without a unit. The totals of a selection leave such a quantity out and report how many elements are affected. The same holds for a derived unit or a conversion factor built on such a unit. A readable unit for the same measure, and a unit without a prefix, work as before. Quantities in any other unit that cannot be read lose the wrong `m`, `m²` or `m³` label too. A map unit whose conversion factor is stated in such a unit no longer counts as resolved. The MCP tools `geometry_volume` and `geometry_area` return `unit: null` then.

- [#15063](https://github.com/LTplus-AG/ifc-lite/pull/15063) [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191) Thanks [@louistrue](https://github.com/louistrue)! - A length or angle unit with an SI prefix IFC does not define, such as `.BANANA.`, is now reported when geometry is built, on the browser console or the server's error output. It used to be read as plain metres or radians without a word. The file still loads at that scale. The native result cache no longer stores such a file, because a stored result would lose the report, so the server processes it again on every request. `@ifc-lite/parser` already reported such a length unit and now also reports one that a conversion factor is stated in; `lengthUnitSource` is then `'default'`. Read-only streaming takes such an angle unit as radians like the normal import, no longer as degrees.

- [#15145](https://github.com/LTplus-AG/ifc-lite/pull/15145) [`f6b417b`](https://github.com/LTplus-AG/ifc-lite/commit/f6b417b99f964b0f6591a092b5245ad38187667a) Thanks [@louistrue](https://github.com/louistrue)! - The Rust data model, which the server and the cache use, now says which records it left out because they have a syntax error. They join the one warning that names refused records, with their number and the reason. Records that are referenced but not in the file are counted in the same warning. Two refused records with the same number now count as two there, as in the TypeScript parser. The data itself does not change.

## 6.0.0

### Major Changes

- [#14474](https://github.com/LTplus-AG/ifc-lite/pull/14474) [`0d25913`](https://github.com/LTplus-AG/ifc-lite/commit/0d25913e29930a8403dae6febfbb195e8c14d41d) Thanks [@louistrue](https://github.com/louistrue)! - A thin wall or sheet far from the rest of the model is cut correctly on the server. A 20 mm wall with a window, 50 km from another wall, came back with 0.118 m³ instead of 0.220 m³, and a 5 mm one was wrong from about 10 km on.
  
  **If you read meshes from the server, check that you add `origin`.** A mesh whose bounding-box centre lies 1 km or more from the origin of the model's frame, on any axis, now carries its place in `origin`, with positions relative to it. Until now a server on default settings sent nearly all of them with absolute positions and a zero `origin`. Read every vertex as `origin + position`, added in f64: `origin` in JSON (left out when it is zero), `origin_x`, `origin_y` and `origin_z` in the Parquet mesh table. A reader that ignores it draws these meshes near the origin. Nothing changes for meshes nearer than 1 km, for the shared-shape and optimized layouts (`origin + R * position`, as before), or for the axes and units (Y-up metres). `@ifc-lite/server-client` hands `origin` on in `MeshData.origin`; it does not add it to `positions`.
  
  In the browser build, round, turned and other openings that are cut as a mesh are now also kept in a frame of their own from 1 km out. Their corners were rounded to the f32 grid there, 1 mm at 12 km, before the cut. Mesh `origin` values work as before.

### Patch Changes

- [#14715](https://github.com/LTplus-AG/ifc-lite/pull/14715) [`7bd80fd`](https://github.com/LTplus-AG/ifc-lite/commit/7bd80fd77046f9646145501b20abef462376419a) Thanks [@louistrue](https://github.com/louistrue)! - Replace an older fallback server automatically. Installing a new version before its server archives were published left the previous server in use until it was downloaded by hand. Later starts now try the exact release again, and keep the working server and print the reason if it cannot be fetched yet.

- [#14729](https://github.com/LTplus-AG/ifc-lite/pull/14729) [`bddadb9`](https://github.com/LTplus-AG/ifc-lite/commit/bddadb93f62fa7d618b2f1e068f53af290e5cfc9) Thanks [@louistrue](https://github.com/louistrue)! - The server no longer uses what it cached before the geometry corrections in this release. It parses a file again the next time a client uploads it. **A model opened only by its hash answers `404` until you upload the original file again.** If old and new servers run side by side during the update, open a model again afterwards if its properties are missing or outdated. Its cache keys move to `-json-v12`, `-parquet-v14` (default layout), `-parquet-v15` (shared shapes), `-parquet-optimized-v6`, `-datamodel-v13` and `-symbolic-v8`, with the matching metadata and progress entries.

## 5.0.2

### Patch Changes

- [#14492](https://github.com/LTplus-AG/ifc-lite/pull/14492) [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933) Thanks [@louistrue](https://github.com/louistrue)! - Equal elements with openings share one cut again when their records hold a `#` without a number. That `#` was read as entity 0, so each copy was cut on its own.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - A colour component outside the 0..1 that IFC allows is now drawn at the nearer end, for `IfcColourRgb` and `IfcColourRgbList`. Before, a value such as `7.` went into the mesh colour and every export unchanged. An `IfcColourRgb` component of a surface style beyond the f32 range (`1.E40`) is refused and counted, and the element takes its default colour, as for `1.E400`.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - A single `IfcCartesianPoint` beyond the f32 range (`1.E39`) no longer decides the model offset. When the offset came from the scan of all points, such a point pulled the centre so far away that every ordinary vertex left the f32 range too. The point is now skipped, as one beyond the f64 range already was.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - A placement whose coordinate does not fit the f32 of a mesh (beyond about 3.4e38, for example `1.E39`) now refuses its element and counts it in the refused-element diagnostics, exactly as `1.E400` already did. This covers an object placement, the Position of a geometry item, the LocalOrigin of a mapped item, and a linear or grid placement. Before, the element reached the mesh, instance and glTF output with infinite or meaningless positions. A 2D symbol placed at such a number is not drawn either, also when only the world coordinate system of its context is that far away. If a linear placement holds such a number, a STEP export that normalizes the map conversion writes the file without that normalization and gives a warning. Breaking: a section export (`planSectionExport`) of a file with such an element now always throws; some files with a coordinate such as `1.E39` used to return a plan. The check applies to each coordinate as written in the file; the sum of nested placements, a length unit above a metre and the Scale of a mapped item are not checked. Real coordinates are far inside the limit: earth-centred coordinates in millimetres stay below 1e10.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcSectionedSolidHorizontal` whose cross-section station or offset does not fit the f32 of a mesh (`1.E39`) is now refused and counted in the refused-element diagnostics, for both `IfcDistanceExpression` and `IfcPointByDistanceExpression`. Before, it was swept to infinite positions. A section export (`planSectionExport`) of a file with such an element still stops with an error.

- [#14492](https://github.com/LTplus-AG/ifc-lite/pull/14492) [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933) Thanks [@louistrue](https://github.com/louistrue)! - The offset of a model is chosen from its first 50 usable elements. Those placed too far out for a 32-bit float no longer count when others among the 50 are at real places. If at least half of the 50 were that far out, the whole model was moved to them.

- [#14534](https://github.com/LTplus-AG/ifc-lite/pull/14534) [`cfa5dc3`](https://github.com/LTplus-AG/ifc-lite/commit/cfa5dc398dd42c3e0bfef074a01d23a5645af4ac) Thanks [@louistrue](https://github.com/louistrue)! - The server parses files again that it cached before the corrections in this release. Its cache keys move to `-json-v11`, `-parquet-v12` (default layout), `-parquet-v13` (shared shapes), `-parquet-optimized-v5`, `-datamodel-v12` and `-symbolic-v7`, with the matching metadata and progress entries. Entries under older keys are no longer used.

- [#14492](https://github.com/LTplus-AG/ifc-lite/pull/14492) [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933) Thanks [@louistrue](https://github.com/louistrue)! - The server leaves out a mesh that is placed too far out for a 32-bit float and counts its element in `stats.refused_input_elements`. Before, the mesh went out with infinite coordinates, which the JSON routes wrote as `null`. The other elements are unchanged.

- [#14492](https://github.com/LTplus-AG/ifc-lite/pull/14492) [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933) Thanks [@louistrue](https://github.com/louistrue)! - The live-byte count behind a parse worker's memory limit wraps instead of overflowing.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - 2D symbols: a trimmed circle whose trims span a full turn against its sense (`0..360` with `SenseAgreement = .F.`) is drawn as the whole circle instead of a two-point chord, also in degree-unit files whose conversion factor is correctly rounded to six or more significant digits. IFC gives no exact reading of trims more than one turn apart, so they follow a recovery rule: whole turns are dropped and the remainder along the sense is drawn (`0..450` degrees with `.T.` is the quarter arc). Parameter trims that run a turn or more along the sense and end within 0.1 radians past a whole turn (0.2 from ten turns) are the whole circle. A trim whose Cartesian point is missing, refused or at the centre drops the arc instead of drawing a made-up one. Text in an `IfcDraughtingPreDefinedColour` is drawn in that colour instead of near-black, and the components of an `IfcColourRgb` on text are limited to 0..1; the symbol data the server returns carries the same colours. Text with a refused extent, or a glyph height that is negative or out of range, is not drawn; an out-of-range height made the cached symbols unreadable. A symbol whose representation context or world coordinate system is refused for an unrepresentable number is not drawn, like one with a refused placement. A fill on a type with several representation maps no longer claims a direct geometry item id.

- [#14498](https://github.com/LTplus-AG/ifc-lite/pull/14498) [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925) Thanks [@louistrue](https://github.com/louistrue)! - 2D symbols and fills now follow the `Segments` of an `IfcIndexedPolyCurve`. Arcs, such as door swings, are drawn as arcs instead of two straight lines, outlines that return to their first point are closed (the window frames in Bonsai's plan symbols lost one side), and points that no segment uses are left out. A curve whose segments use an unreadable point or index is not drawn, and neither is a fill with such a curve as its outer boundary.

## 5.0.1

### Patch Changes

- [#14106](https://github.com/LTplus-AG/ifc-lite/pull/14106) [`efd0705`](https://github.com/LTplus-AG/ifc-lite/commit/efd070554ff433743ae285cf58da1b148824a4bb) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity sets with one dangling member reference now keep their resolvable members in data exports instead of disappearing. Empty enumerated and list property values export as absent instead of an empty string, typed values such as `IFCLABEL($)` no longer render as internal debug text, and property references to classes removed in IFC4X3 (for example `IfcDoorStyle`) now show the target's name.
  
  The server's data model also resolves classification and document associations by target type: a classification association that points directly at an `IfcClassification` now reports its name, and a target of any other type no longer reads unrelated fields. Unnamed quantity sets are kept. The data-model cache moves to `v11`, so tables cached before this change are rebuilt on the next request.

- [#14181](https://github.com/LTplus-AG/ifc-lite/pull/14181) [`abdca64`](https://github.com/LTplus-AG/ifc-lite/commit/abdca64d890e3e2de2563733f7d65127246cccf0) Thanks [@louistrue](https://github.com/louistrue)! - On a malformed file that reuses an `IfcSpace` or `IfcZone` express id for another product, the `properties` map now lands only on the space or zone mesh. Before, the other product with the same id received the space's properties too ([#14048](https://github.com/LTplus-AG/ifc-lite/issues/14048)).

- [#14489](https://github.com/LTplus-AG/ifc-lite/pull/14489) [`cf53971`](https://github.com/LTplus-AG/ifc-lite/commit/cf53971c663a7e3b82afbe699bc3395d6b8fd90c) Thanks [@louistrue](https://github.com/louistrue)! - The server no longer answers from geometry, 2D symbols or data models it cached before the corrections in this release. Its cache keys move to `-json-v10`, `-parquet-v10` (default layout), `-parquet-v11` (shared shapes), `-parquet-optimized-v4`, `-datamodel-v11` and `-symbolic-v6`, with the matching metadata and progress entries, so each file is parsed once more on its next request.

## 5.0.0

### Major Changes

- [#13710](https://github.com/LTplus-AG/ifc-lite/pull/13710) [`ddffeb2`](https://github.com/LTplus-AG/ifc-lite/commit/ddffeb23f7d2277c53a68d9bccdf286ca44b3702) Thanks [@louistrue](https://github.com/louistrue)! - Run every parse in a memory-limited child process, so one upload whose parse outgrows memory fails alone (`413 PARSE_MEMORY_LIMIT`, or `503 PARSE_WORKER_DIED` if the kernel kills it) instead of taking the server down. The worker has no cap when there is no budget: `IFC_MEM_BUDGET_MB=0`, or no memory limit detected (the usual case on macOS), so set `IFC_MEM_BUDGET_MB` there. On macOS and Windows the cap counts the heap only; on Linux it also counts the worker's resident set. Admission now charges a parse for its model plus its parse limit and refuses a request larger than the whole budget with `413 MEMORY_BUDGET_EXCEEDED` rather than clamping it. Upload ceilings are unchanged. A stream's `error` event now carries the envelope `code`, a new optional field on `@ifc-lite/server-client`'s `StreamErrorEvent` and `ParquetStreamErrorEvent`. A stream's worker is killed when it writes nothing for `IFC_STREAM_IDLE_TIMEOUT_SECS`, and exits on its own when the server stops waiting for it or dies. New knobs: `IFC_PARSE_MEM_FACTOR` (default 128; `/parse/metadata` uses at most 4) and `IFC_PARSE_MEM_MIN_MB` (default 1024; `/parse/metadata` at most 256). A stream reads one frame from its worker at a time, so a client that stops reading parks the worker instead of the server buffering its output; a stream's charge keeps a reserve (30% of its limit, at least 64 MiB, at most half the limit) for the server's copies of the frame in flight and the parquet stream's cache fill. Geometry batches go out in frames of at most a sixteenth of the reserve or 8 MiB, whichever is smaller; a single mesh past a sixteenth of the reserve ends the stream in an `error` event with code `PARSE_MEMORY_LIMIT`. A parquet stream whose geometry cache would pass a quarter of the reserve is not cached.
  
  Breaking for callers:
  
  - A request the budget cannot hold beside its model is refused with `413 MEMORY_BUDGET_EXCEEDED`; before, it was clamped to the budget and ran.
  - `IFC_MEM_BUDGET_MB` now admits each parse at its model plus its worker's memory limit. Before, every parse was charged the whole upload ceiling (`MAX_FILE_SIZE_MB`, default 500). A geometry parse is now charged its model plus at least 1 GiB (`/parse/metadata`: 256 MiB) when the budget has that much room beside the model, else what is left, so fewer run at once (3 on a 4 GiB budget for models up to 8 MB); larger ones queue or answer `503 OVERLOADED`.
  - A full route's result larger than the whole budget is refused with `413 MEMORY_BUDGET_EXCEEDED` before it is read into the server.
  - A parse whose memory passes `IFC_PARSE_MEM_FACTOR` (default 128) times its model (at least `IFC_PARSE_MEM_MIN_MB`, at most the budget's room) fails with `413 PARSE_MEMORY_LIMIT` (on a stream, an `error` event with that `code`); before, there was no per-parse cap.
  - On a stream, a single mesh that encodes larger than the stream's frame cap (a sixteenth of its reserve: about 19 MiB on a 1 GiB limit, 4 MiB on 200 MiB) ends the stream in an `error` event with code `PARSE_MEMORY_LIMIT`; before, it went out in one frame. A stream's worker also gets its limit less the reserve (about 70% of it, less on small limits), so a model a full route parses can fail on a stream.

## 4.2.4

### Patch Changes

- [#13749](https://github.com/LTplus-AG/ifc-lite/pull/13749) [`4086c14`](https://github.com/LTplus-AG/ifc-lite/commit/4086c1463c4cc787a5cfdfaf87849f4a56c4b7b7) Thanks [@louistrue](https://github.com/louistrue)! - The `properties` map on IfcSpace/IfcZone meshes now writes an `IfcPropertyBoundedValue` range lower bound first (`10..30`, where it wrote `30..10`) and an `IfcPropertyReferenceValue` as the referenced object's name (else its identification, else `#id`) instead of its usage name, as the data model and the TypeScript parser already do. A reference with no target is now left out. The server's JSON response cache moves to `-json-v9`, so each file is parsed once more on its next `POST /api/v1/parse`.

## 4.2.3

### Patch Changes

- [#13475](https://github.com/LTplus-AG/ifc-lite/pull/13475) [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete the few helpers with no callers. The public API surface is unchanged.

- [#12313](https://github.com/LTplus-AG/ifc-lite/pull/12313) [`3675878`](https://github.com/LTplus-AG/ifc-lite/commit/36758783765eabc6389c2a5c899c78ce2aa255d8) Thanks [@vulevukusej](https://github.com/vulevukusej)! - Voided elements that are exact copies of each other (the same body and the same openings, placed relative to the element) now have their openings cut once per group of three or more. A pair of copies is still cut twice. Each copy gets the first one's cut, moved by its own placement, instead of repeating the boolean. A model with 8,000 identical perforated plates meshes in 0.28 s instead of 8.7 s. Copies keep their own ids, colours and mapped items. Set `IFC_LITE_CUT_CACHE=off` to cut every element separately.
  
  This is native only. The wasm build (the viewer, and the CLI and exports that run on `@ifc-lite/wasm`) does not include it yet.

- [#12555](https://github.com/LTplus-AG/ifc-lite/pull/12555) [`9ce555c`](https://github.com/LTplus-AG/ifc-lite/commit/9ce555c823bff035e286d2e70847c715db5ba26a) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Plan symbols that accompany a selected 3D product body (on either the occurrence or its type representation maps) no longer apply the representation context's WorldCoordinateSystem, matching the 3D mesher so floor-plan symbols stay aligned with rotated or offset bodies. Standalone annotations without a selected product body continue to apply the resolved WCS, and a dangling, absent, or malformed context or WCS reference still marks the symbol unresolved.

## 4.2.2

### Patch Changes

- [#12669](https://github.com/LTplus-AG/ifc-lite/pull/12669) [`9d21199`](https://github.com/LTplus-AG/ifc-lite/commit/9d21199c1841fa72ccd2bd5ba7e0532045e8f8bd) Thanks [@louistrue](https://github.com/louistrue)! - The linux-x64 and linux-arm64 server binaries run on glibc 2.35 again, so
  Ubuntu 22.04 and Debian 12 (including `node:*-bookworm-slim` images) work. 4.2.0 needed
  glibc 2.38 and exited at startup on those systems ([#12658](https://github.com/LTplus-AG/ifc-lite/issues/12658)).

## 4.2.1

### Patch Changes

- [#12392](https://github.com/LTplus-AG/ifc-lite/pull/12392) [`5f884ea`](https://github.com/LTplus-AG/ifc-lite/commit/5f884eae013e08edce111f712896816a3024f9d0) Thanks [@louistrue](https://github.com/louistrue)! - The 400 for an upload that is not IFC-SPF now names every header the server
  accepts: `ISO-10303-21;`, `ISO 10303-21;` or `ISO10303-21;`, in any letter case.
  It used to name only `ISO-10303-21;`.

## 4.2.0

### Minor Changes

- [#12196](https://github.com/LTplus-AG/ifc-lite/pull/12196) [`224fdb2`](https://github.com/LTplus-AG/ifc-lite/commit/224fdb2d41b4795c4654c2479d98a0b987adf2f6) Thanks [@louistrue](https://github.com/louistrue)! - Every parse route now refuses an upload that is not IFC-SPF with a `400 BAD_REQUEST`. ifcXML (plain or gzipped), an empty file and arbitrary bytes used to return `200` with an empty model (0 entities, 0 meshes).
  
  Uploads must now start with the ISO 10303-21 signature, as the standard requires and as the CLI and viewer already enforce: after an optional UTF-8 BOM, whitespace and `/* */` comments, the identifier `ISO-10303-21`, `ISO 10303-21` or `ISO10303-21` (any letter case), then optional whitespace or comments and `;`. Files without it, including headerless `DATA` fragments, get `400` where the parser used to read them.

### Patch Changes

- [#12193](https://github.com/LTplus-AG/ifc-lite/pull/12193) [`676696a`](https://github.com/LTplus-AG/ifc-lite/commit/676696a3a42d52a1eb12b2c46602764622d27e56) Thanks [@louistrue](https://github.com/louistrue)! - The parse routes now refuse an `.ifcZIP` whose model entry is ifcXML with a `400` saying ifcXML is not supported. The server reads IFC-SPF only, so such an upload used to return `200` with an empty model (0 entities, 0 meshes).

## 4.1.0

### Minor Changes

- [#12087](https://github.com/LTplus-AG/ifc-lite/pull/12087) [`7ed3cef`](https://github.com/LTplus-AG/ifc-lite/commit/7ed3cef12e318236109543c00a69cd791cc4684e) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis members mesh from their own attributes. An
  `IfcStructuralCurveMember` is a 10 cm square tube along its edge (0.1 m at any
  length unit, was 0.2 file units wide and flat), its sides facing the member's
  local y and z with z from `Axis`. IFC2X3 members, which have no `Axis`, take
  their placement's Z (its X when vertical). An `IfcStructuralSurfaceMember` with a
  `Thickness` is a closed slab of that thickness centred on its face; without one
  it stays the bare face. Direct callers of the Rust `IfcEdgeProcessor` now get
  the capped tube instead of the flat ribbon.

## 4.0.1

### Patch Changes

- [#12015](https://github.com/LTplus-AG/ifc-lite/pull/12015) [`48e1e1c`](https://github.com/LTplus-AG/ifc-lite/commit/48e1e1c0332ea391127ef2690bdf16a6a0eaf5d9) Thanks [@louistrue](https://github.com/louistrue)! - A model processed by the one-shot route is cached as one Parquet row group, and a by-hash streamed replay used to send it as one batch: hundreds of MB of base64 in a single event, decoded in one block before the viewer could upload anything. The server now replays it to a cross-batch client (`stream_shapes=cross-batch`, what the viewer requests) in runs of 16,384 mesh rows, with the vertex and index slices each run needs, so the first batch decodes and draws early. A blob smaller than one run, and replays to batch-local clients, are unchanged. `parseParquetStream` also reads the event stream in time linear in a line's length: it used to re-split everything received so far on every read, which grows with the square of a long `Batch` line.

## 4.0.0

### Major Changes

- [#11933](https://github.com/LTplus-AG/ifc-lite/pull/11933) [`82ec67a`](https://github.com/LTplus-AG/ifc-lite/commit/82ec67a330192ed20395dedfbf3496a7e4d00fab) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking:**
  
  - `ifc-lite-server` now exits with code 2 on an unknown flag, a stray positional argument, a flag with no value, or an unknown command. These used to be ignored and the server started anyway, so a start script that passes such arguments now fails. Remove the argument, or replace it with a flag the server reads (see below).
  - Cache expiry is now on by default. `CACHE_MAX_AGE_DAYS` defaults to 7, and that default is now applied: on upgrade, entries written more than 7 days ago become misses and are deleted by the first sweep at startup. Set `CACHE_MAX_AGE_DAYS=0` to keep the old keep-forever behaviour. Expiry needs a server binary from 4.0.0 or later: the older fallback binary used when a version has no release binaries ignores `CACHE_MAX_AGE_DAYS` and never expires entries.
  
  `CACHE_MAX_AGE_DAYS` now does what it says. The server used to parse it and never apply it, so its disk cache grew without bound. A cache entry written more than that many days ago (default 7) is now a miss on every read path, so the parse that needs it writes a fresh entry, and a sweep at startup and then hourly deletes expired entries and reclaims their content, keeping any blob a younger entry still shares. `CACHE_MAX_AGE_DAYS=0` keeps entries until they are deleted.
  
  `ifc-lite-server start` now honours its flags. The server binary reads only environment variables, so flags such as `--port 3001` used to be passed to it and silently ignored. Each server variable is now accepted as a flag named after it in kebab case (`--port` sets `PORT`, `--cache-max-age-days` sets `CACHE_MAX_AGE_DAYS`, `--ifc-mem-budget-mb` sets `IFC_MEM_BUDGET_MB`); a flag overrides the same variable in the environment. An unknown flag or stray argument is now an error (exit code 2) instead of being dropped, and the bearer token stays environment-only. `runBinary(args, { env })` takes the server's environment; `args` still go to the binary verbatim. The `create-ifc-lite` native-server template documents both forms.

## 3.0.1

### Patch Changes

- [#8357](https://github.com/LTplus-AG/ifc-lite/pull/8357) [`70c91e8`](https://github.com/LTplus-AG/ifc-lite/commit/70c91e8e617402ea2ca8949117fa2acbe61d97b7) Thanks [@louistrue](https://github.com/louistrue)! - The native pass can now report each mesh's IFC-authored finish itself ([#8341](https://github.com/LTplus-AG/ifc-lite/issues/8341)). `ifc-lite-processing` adds `Features::finishes` (off by default) and `ProcessingSink::on_finishes`, which has a no-op default. With the feature on, `on_finishes` fires immediately before every `on_batch` with one entry per mesh, joined by the same rule `ModelFinishes` uses, from the pass's own scan and index. With the feature off, sinks and output are unchanged.
  
  The server's JSON, Parquet, optimized-Parquet and streaming routes use the event, so they no longer scan each upload a second time to find finishes. Response bodies are unchanged.

- [#8348](https://github.com/LTplus-AG/ifc-lite/pull/8348) [`3457dc5`](https://github.com/LTplus-AG/ifc-lite/commit/3457dc595fd3404086d7b22b9eca24fdeb46f840) Thanks [@louistrue](https://github.com/louistrue)! - `POST /api/v1/parse/metadata` now reports `geometry_count` as the number of geometry jobs a default parse of the same file schedules, equal to that parse's `metadata.geometry_entity_count` ([#8341](https://github.com/LTplus-AG/ifc-lite/issues/8341)). It used to count every record whose class name can carry geometry, so on some files the value goes up:
  
  - A spatial container that is otherwise not geometric (`IfcBuildingStorey`, `IfcFacility`, `IfcFacilityPart` and their subtypes) now counts when it carries a Representation ([#1910](https://github.com/LTplus-AG/ifc-lite/issues/1910)). Without one it still does not count.
  - A type (`IfcWallType`, `IfcDoorType`, …) with no occurrence now counts once per `IfcRepresentationMap` that no `IfcMappedItem` draws ([#957](https://github.com/LTplus-AG/ifc-lite/issues/957)). A type with an occurrence, or a map an `IfcMappedItem` draws, does not count.
  
  Ordinary products, including `IfcSite`, `IfcBuilding`, `IfcSpace` and `IfcOpeningElement`, count as before. On a file with neither case the value is unchanged. `entity_count`, `oversized_id_count` and `malformed_record_found` are unchanged. `@ifc-lite/server-client` updates the `MetadataResponse.geometry_count` documentation to match.

- [#8358](https://github.com/LTplus-AG/ifc-lite/pull/8358) [`f140f2f`](https://github.com/LTplus-AG/ifc-lite/commit/f140f2f0d3bd969d2433abc09312ac04c59ea399) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite-processing` adds `ParseResponse::from_result`, the single mapping from a `ProcessingResult` to the serialised parse response ([#8341](https://github.com/LTplus-AG/ifc-lite/issues/8341)). The FFI DLL and the server's `POST /api/v1/parse` now both build on it. The server still adds Y-up meshes, IFC-authored finishes and symbolic data with provenance on top. The FFI buffer is unchanged byte for byte: it still carries no finishes, and a pinned test now checks that.

## 3.0.0

### Major Changes

- [#7709](https://github.com/LTplus-AG/ifc-lite/pull/7709) [`3a27672`](https://github.com/LTplus-AG/ifc-lite/commit/3a2767267206de951bc1279e3c31c0e24198012b) Thanks [@louistrue](https://github.com/louistrue)! - **Migration: the `complete` event of `POST /api/v1/parse/stream` no longer carries `cache_key`. That route caches nothing, and the value it sent (the bare file SHA-256) named no cache entry: `GET /api/v1/cache/{key}` refused it with a `400`. Use `POST /api/v1/parse` or a Parquet route when you need a key to fetch by later. `GET /api/v1/parse/symbolic/{key}` now answers `404` for a key nothing is writing (it answered `202` forever); poll on `202` and stop on `404`, as for the data model.**
  
  Cache reads and cache-entry policy for a multi-tenant server ([#7676](https://github.com/LTplus-AG/ifc-lite/issues/7676)):
  
  - Every route that hands back a stored model (`/cache/{key}`, `/cache/geometry/{hash}`, `/parse/data-model/{key}`, `/parse/symbolic/{key}`, the `?sha256=` probes) is admitted for the stored entry's size rather than `MAX_FILE_SIZE_MB`, and every response that holds a model in memory keeps its bytes reserved until the client has read it, while giving its parse slot back at once. A hit can answer `503 OVERLOADED` with `Retry-After` under memory pressure. `GET /cache/check/{hash}` and the probes' miss path no longer read any stored content.
  - A damaged cache entry (a torn write, a partial GC) is a miss on every route: an upload re-parses and rewrites it, a read-only route answers `404`, and the entry is dropped so `cache/check` stops reporting it. Three routes answered `500` for such a file on every request.

### Minor Changes

- [#7708](https://github.com/LTplus-AG/ifc-lite/pull/7708) [`20c169a`](https://github.com/LTplus-AG/ifc-lite/commit/20c169a948fda88ae85b486131e6ddb0ae244669) Thanks [@louistrue](https://github.com/louistrue)! - Upload admission and blocking work ([#7676](https://github.com/LTplus-AG/ifc-lite/issues/7676)):
  
  - The `parquet-stream` data-model fill runs under its stream's admission instead of waiting for a second slot, so it no longer times out on a one-slot host (where `GET /parse/data-model` then answered `404` and properties never loaded).
  - gzip / `.ifcZIP` decompression and the upload's SHA-256 run on the blocking pool, not on the async workers that also serve `/health` and open streams. The admission guard moves into those blocking tasks, so a cancelled request cannot free its slot while the decode or hash still runs. The data-model extraction no longer copies the whole upload.
  - A compressed upload that does not decompress is `400 BAD_REQUEST`, not `500`. An upload that goes 30 s without a byte, or averages under 8 KiB/s after its first 15 s, is refused with `408 REQUEST_TIMEOUT` instead of holding its admission slot for the whole request timeout.

### Patch Changes

- [#7727](https://github.com/LTplus-AG/ifc-lite/pull/7727) [`406957e`](https://github.com/LTplus-AG/ifc-lite/commit/406957e683b7d27234565f4ec16194a7147fe3e2) Thanks [@louistrue](https://github.com/louistrue)! - `schema_version` is read from the file's `FILE_SCHEMA` header declaration on every route, with the same rule as the browser parser: the first recognised identifier wins, and an undeclared file falls back to a scan of the file's first bytes, then IFC4. `/parse/metadata` used to miss lower-case declarations, and the geometry routes searched the whole file, so `ifc4` inside a GUID reported many IFC2X3 models as IFC4. Cached JSON responses and Parquet metadata headers move to new keys (`-json-v7`, `-parquet-metadata-v6`, `-parquet-optimized-metadata-v4`), so each affected file is parsed once more on its next request.

## 2.0.1

### Patch Changes

- [#6908](https://github.com/LTplus-AG/ifc-lite/pull/6908) [`12aa45a`](https://github.com/LTplus-AG/ifc-lite/commit/12aa45ad2fda759a3904ed5ae681c5dbb498d1f3) Thanks [@louistrue](https://github.com/louistrue)! - Download the server binary from its own `server-v<version>` release, never from a root `v*` release, and never fall back to a release of a different major version. server-bin 2.0.0 shared the `v2.0.0` tag with an older, asset-less root release, so it silently installed the 1.22.1 binary ([#6900](https://github.com/LTplus-AG/ifc-lite/issues/6900)).

## 2.0.0

### Major Changes

- [#5791](https://github.com/LTplus-AG/ifc-lite/pull/5791) [`013b43c`](https://github.com/LTplus-AG/ifc-lite/commit/013b43cea4d7bff58c803b7774666d8b0d122026) Thanks [@louistrue](https://github.com/louistrue)! - **Migration: `DELETE /api/v1/cache/{key}` no longer accepts the bare SHA-256 file hash. Pass the `cache_key` a parse returned (`result.cache_key`, e.g. `{sha256}-default`), the same key `GET /api/v1/cache/{key}` takes. A bare hash now answers `400 BAD_REQUEST`. Error bodies that were `text/plain` or empty are now JSON (`{"error","code"}`); status codes are unchanged.**
  
  `GET` and `DELETE /api/v1/cache/{key}` now take the same key, the `cache_key` a parse returned, resolved through one function: a key one accepts the other accepts, and anything else is a `400` from both. Before, passing `result.cache_key` to both got a hit from `GET` and a `400` from `DELETE`. `DELETE` still removes every cached variant of that source file, and its response `key` field is now the `cache_key` it was given rather than the bare hash. A malformed key on `GET` is now a `400` rather than a `404`. A cache `GET` hit now holds a parse admission slot while it decodes the stored model, so concurrent reads of a large model are bounded like parses and can answer `503 OVERLOADED` with `Retry-After`; a miss needs no slot.
  
  Every error response now uses the same `{"error", "code"}` JSON body. Extractor rejections (a bad query value, a non-multipart upload), `/api/v1/metrics` while disabled, the bearer-token `401` (now with `WWW-Authenticate: Bearer`), the `/api/v1/cache/check/{hash}` miss, unknown routes, wrong methods, the request timeout and caught panics used to answer with `text/plain` or an empty body.

### Minor Changes

- [#6198](https://github.com/LTplus-AG/ifc-lite/pull/6198) [`f05d031`](https://github.com/LTplus-AG/ifc-lite/commit/f05d0319c271fb7f73958695199274f5543206c3) Thanks [@louistrue](https://github.com/louistrue)! - The data model can now leave out the STEP instances no client looks up ([#6034](https://github.com/LTplus-AG/ifc-lite/issues/6034)). With `?data_model_entities=rooted` on `POST /api/v1/parse/parquet`, `/parse/parquet/optimized` or `/parse/parquet-stream`, the data model's entities table carries only the rooted entities (the ones with a GlobalId), plus every non-rooted instance another data-model table references by id, such as the materials and material sets the materials table names. Every id in the relationship, property, quantity, material, classification, document and spatial tables still resolves, those tables are byte-identical to the default payload, and `entity_id`s are unchanged. Fetch it with `GET /api/v1/parse/data-model/{key}?data_model_entities=rooted`, and pass the same parameter to `/api/v1/cache/check/{hash}`.
  
  The rooted table is cached under its own key (`-datamodel-rooted-v8`), so a warm cache never serves one variant to a request for the other. Without the parameter, output and cache keys are unchanged.

## 1.22.1

### Patch Changes

- [#5949](https://github.com/LTplus-AG/ifc-lite/pull/5949) [`68bf0f5`](https://github.com/LTplus-AG/ifc-lite/commit/68bf0f5a35c32b28574a95c184637206420d9bda) Thanks [@louistrue](https://github.com/louistrue)! - The release fallback no longer picks a release whose shared `SHA256SUMS` doesn't list this platform's archive. That release would download and then fail checksum verification, which aborted the install even when an older release could have worked. A SHA256SUMS-only release now counts only after its body is seen to list the archive; otherwise the lookup moves on to the next older release.

## 1.22.0

### Minor Changes

- [#5734](https://github.com/LTplus-AG/ifc-lite/pull/5734) [`6c98f57`](https://github.com/LTplus-AG/ifc-lite/commit/6c98f579bdbd255573961732d49da1fddf87a831) Thanks [@louistrue](https://github.com/louistrue)! - Fall back to the newest older GitHub release that carries this platform's binary when the package version's own `v<version>` release is missing ([#5525](https://github.com/LTplus-AG/ifc-lite/issues/5525)). `npx @ifc-lite/server-bin` 404'd on every platform for 1.20.0 and 1.21.0 because those versions reached npm without a matching release. The fallback is found through the GitHub releases API, only considers releases that also publish a checksum, is SHA-256 verified like the primary download, and prints a warning naming both the requested and the used version. It only triggers on a 404, never on a network or server error. When no fallback is available, the error now says how to pin a version that has binaries instead of recommending the Docker template.

### Patch Changes

- [#5741](https://github.com/LTplus-AG/ifc-lite/pull/5741) [`f0e92a0`](https://github.com/LTplus-AG/ifc-lite/commit/f0e92a0e2f5acd0214d3d373facc286f2f8eef9d) Thanks [@louistrue](https://github.com/louistrue)! - Fix `GET /api/v1/cache/{key}` never hitting for the `cache_key` a `POST /api/v1/parse` returned, so `getCached(result.cache_key)` from `@ifc-lite/server-client` now returns the cached response instead of `null`: the route looks up the entry under the key the JSON parse route actually writes. Every Parquet replay (`POST /api/v1/parse/parquet` and `/parquet/optimized` hits, `GET /api/v1/cache/geometry/{hash}`, and the `parquet-stream` replay's `complete` event) now reports `stats.from_cache: true`, so `parseParquet()` no longer says `from_cache: false` on a warm cache.

## 1.21.0

### Minor Changes

- [#5581](https://github.com/LTplus-AG/ifc-lite/pull/5581) [`4044f73`](https://github.com/LTplus-AG/ifc-lite/commit/4044f736ace389d7eaf043bba76dce691122985e) Thanks [@louistrue](https://github.com/louistrue)! - The streaming Parquet route can now share geometry across batches ([#5407](https://github.com/LTplus-AG/ifc-lite/issues/5407)). With `?parquet_layout=shared-shapes&stream_shapes=cross-batch`, `POST /api/v1/parse/parquet-stream` sends each distinct shape once for the whole stream, as `POST /api/v1/parse/parquet` already did for the whole model, instead of once per batch. You no longer have to pick between the small shared payload and the bounded memory of a streamed parse. A batch carries only the shapes no earlier batch sent. Its mesh rows can point back into earlier batches, and every `batch` event states `vertex_base` / `index_base`. Server memory stays bounded: across batches it keeps where each distinct shape landed, plus at most 256 MiB of template meshes for rotated repeats. On five fixtures, the streamed payload is 2.2x to 6.8x smaller than the batch-local shared stream, with the same vertex rows as the buffered route.
  
  It is a separate opt-in because a client that decodes each batch on its own would misread rows that point back. Without it, and on every other route, output is byte-identical to before. `stream_shapes=cross-batch` on the default flat layout answers `400`.

## 1.20.0

### Minor Changes

- [#5134](https://github.com/LTplus-AG/ifc-lite/pull/5134) [`1293438`](https://github.com/LTplus-AG/ifc-lite/commit/12934388254845925044b5130fcf8552eaf3ba2f) Thanks [@louistrue](https://github.com/louistrue)! - `POST /api/v1/parse/parquet/optimized` now extracts and caches the data model the same way `/parse/parquet` does, written before the response goes out, and reports `data_model_stats` in its `X-IFC-Metadata` header. Previously only `/parse/parquet` and `/parse/parquet-stream` produced a data model, so a client using only the optimized route never got one.
  
  `GET /api/v1/parse/data-model/{key}` now answers 404 when nothing is cached and no fill is in flight for that key, instead of an unconditional 202. 202 is now reserved for the one case where a background fill is genuinely running (the streaming route's post-`complete` data-model task).

### Patch Changes

- [#5135](https://github.com/LTplus-AG/ifc-lite/pull/5135) [`fa0929d`](https://github.com/LTplus-AG/ifc-lite/commit/fa0929d77be11c74040f423a01e2898555c75c87) Thanks [@louistrue](https://github.com/louistrue)! - Fix `POST /api/v1/parse/parquet/optimized` being unreachable by hash: it now accepts a `?sha256=` hash-only replay probe (same contract as `parquet-stream`), and `GET /api/v1/cache/:key` answers 404 instead of 500 for a cached entry that is not a JSON `ParseResponse` (e.g. a binary Parquet body).

- [#5136](https://github.com/LTplus-AG/ifc-lite/pull/5136) [`e520a36`](https://github.com/LTplus-AG/ifc-lite/commit/e520a3654788ffc0bf2ff8d91e698184f679e669) Thanks [@louistrue](https://github.com/louistrue)! - Fix `?parquet_layout=shared-shapes` collating far less than `/optimized` on models with no `IfcMappedItem`/`IfcRepresentationMap` instancing metadata: `ShapePlan::shared_shapes` now runs the same content-hash fallback `/optimized` has always used for occurrences the rotation-aware collator did not place, so bit-identical repeats collapse onto one shape on both routes. Bumps the shared-shapes cache namespace from `-parquet-v6` to `-parquet-v7` so a warm cache cannot keep serving the pre-fix, uncollated bytes.

## 1.19.0

### Minor Changes

- [#5020](https://github.com/LTplus-AG/ifc-lite/pull/5020) [`3a47a0c`](https://github.com/LTplus-AG/ifc-lite/commit/3a47a0c2bb70966741882f8a0bae996823b9881f) Thanks [@louistrue](https://github.com/louistrue)! - Render `IfcEdgeCurve` and `IfcOrientedEdge` geometry on `IfcStructuralCurveMember` representations. Curved members now reuse the bounded canonical edge samplers and honor both `SameSense` and `Orientation`, while cyclic file-authored edge references fail deterministically instead of recursing.

- [#5026](https://github.com/LTplus-AG/ifc-lite/pull/5026) [`50c23d4`](https://github.com/LTplus-AG/ifc-lite/commit/50c23d4321252a2fafff41e085e64e351c2cdb31) Thanks [@louistrue](https://github.com/louistrue)! - Render schema-prescribed `IfcFaceSurface` reference geometry for
  `IfcStructuralSurfaceMember`, including face holes, winding, product placement,
  and project length units ([#4206](https://github.com/LTplus-AG/ifc-lite/issues/4206)).

### Patch Changes

- [#5014](https://github.com/LTplus-AG/ifc-lite/pull/5014) [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f) Thanks [@louistrue](https://github.com/louistrue)! - Generate the Rust `IfcType` discriminant universe from IFC4X3, the IFC4 family including IFC4X1, and IFC2X3 so supported legacy entity keywords retain their exact IFC names. Keep schema-version-specific attribute metadata separate and preserve the existing geometry classification mappings.

## 1.18.1

### Patch Changes

- [#4773](https://github.com/LTplus-AG/ifc-lite/pull/4773) [`8ee7fd3`](https://github.com/LTplus-AG/ifc-lite/commit/8ee7fd375da0ab9ae9f8853a431ff68f55b4f5da) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed the parse server silently dropping an `IfcRelDefinesByProperties` relationship whose `RelatingPropertyDefinition` is a grouped `IfcPropertySetDefinitionSet` (schema-legal, written in STEP as `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#21](https://github.com/LTplus-AG/ifc-lite/issues/21))` rather than a single `#id`) — every related object lost every property/quantity set in that group. The generated relationship-slot table (`scripts/generate-server-relationship-slots.mjs`) now also derives a `relating_is_list` flag from the same schema source the in-browser/WASM columnar parser resolves against, so the extractor reads the grouped form instead of unconditionally treating "relating" as a single reference.

- [#4763](https://github.com/LTplus-AG/ifc-lite/pull/4763) [`dd92639`](https://github.com/LTplus-AG/ifc-lite/commit/dd92639e1f0cfc30279dc919005b3e7dcedf69e8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The parse server's relationship extraction now covers every schema-derived concrete `IfcRelationship` subtype (54 of 55, `IFCRELASSOCIATES` excluded as a non-instantiable abstract supertype) instead of a hand-written 13-entry list with a `(4,5)` default fallback that silently dropped every other type and mis-read the `IfcRelAssigns` family's attribute order. The attribute positions are generated (`scripts/generate-server-relationship-slots.mjs`) from the same schema-derived source `@ifc-lite/parser`'s in-browser/WASM columnar parser resolves relationship slots against.

- [#4749](https://github.com/LTplus-AG/ifc-lite/pull/4749) [`481bb8d`](https://github.com/LTplus-AG/ifc-lite/commit/481bb8d0298bd5744c2c39ddd5696c59ba71c560) Thanks [@louistrue](https://github.com/louistrue)! - The server's 2D symbol stream now comes back in the same frame as the meshes beside it. For a model whose `IfcSite` placement is translated, the parse re-expresses its meshes in the site's own frame (`mesh_coordinate_space: site_local`: the site translation subtracted, the site rotation removed), but the symbolic extractor resolved a frame of its own that has no site tier, so grid axes, annotation curves and text sat the whole site translation away from the geometry they annotate, rotated by the site's yaw. Every parse route now hands the extractor the frame its own meshes were baked in. Two cache namespaces retire the entries written in the old frame, so each affected file is parsed once more on its next request instead of being replayed: the symbolic sidecar moves to `-symbolic-v4`, and the stored `POST /api/v1/parse` response to `-json-v5`. The JSON one is needed on its own because that entry is the whole response with the symbols inside it, and it is returned before any extraction runs.
  
  The browser path is unchanged: `parseSymbolicRepresentations` in the wasm bindings still resolves the overlay frame, which is the frame the browser's own meshes are in.

## 1.18.0

### Minor Changes

- [#4737](https://github.com/LTplus-AG/ifc-lite/pull/4737) [`56cc096`](https://github.com/LTplus-AG/ifc-lite/commit/56cc09672219d33e094b81d419d360ca3ec6e26e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `IfcStructuralCurveMember` now renders. A structural analysis model's curve members carry their geometry as an `IfcTopologyRepresentation` typed `'Edge'` holding an `IfcEdge`, and both halves of that were unreachable: the representation filter selected only `IfcShapeRepresentation`s whose type named a body, and no processor was registered for `IfcEdge`. Every structural curve member therefore meshed to zero triangles and never reached the viewer at all. Each member's edge is now tessellated as a thin two-triangle ribbon between its `EdgeStart` and `EdgeEnd` vertex points, so an analysis model shows its members instead of loading empty.
  
  Scoped deliberately: only plain `IfcEdge` on an `IfcStructuralCurveMember` (including `IfcStructuralCurveMemberVarying`). `IfcOrientedEdge`, `IfcEdgeCurve`, `IfcStructuralSurfaceMember` and the `'Vertex'`-typed representations on `IfcStructuralPointConnection` are still unhandled and still mesh empty.

### Patch Changes

- [#4730](https://github.com/LTplus-AG/ifc-lite/pull/4730) [`b1a22d7`](https://github.com/LTplus-AG/ifc-lite/commit/b1a22d721e4873883badbdb637630ea0ff88ea82) Thanks [@louistrue](https://github.com/louistrue)! - The batched opening cut's volume check now reads the host and the cut result about the host's one reference point. It used to read each about its own bounding-box centre, so on a host with an open crack, a batch whose cut moved the bounding box carried the crack's reading into the removed volume, and a correct batch could be rejected for the slower per-opening fallback.

- [#4744](https://github.com/LTplus-AG/ifc-lite/pull/4744) [`5f3a915`](https://github.com/LTplus-AG/ifc-lite/commit/5f3a915bc061d4155fb80a6f195b845f4a147a6b) Thanks [@louistrue](https://github.com/louistrue)! - Coplanar face consolidation after an opening cut no longer fills small real openings on large faces. It used to drop any hole or face region smaller than 1e-4 of its plane's total area, which on a 200 m² slab or wall face removed a 10 x 10 cm penetration. That size test now applies only to rings whose mean width is under the existing 2⁻¹² metre noise limit, so real openings are kept regardless of face size. The width comparison is converted from file units to metres, giving metre- and millimetre-authored IFC the same physical cutoff.

- [#4671](https://github.com/LTplus-AG/ifc-lite/pull/4671) [`8d6df23`](https://github.com/LTplus-AG/ifc-lite/commit/8d6df23e670fbdd771643631d8960db6af99c6da) Thanks [@louistrue](https://github.com/louistrue)! - The void router's "did this cut change the host" check now reads the host and the cut result about the host's one reference point. It used to read each about its own bounding-box centre, so on a host with an open crack, an end cut that kept the triangle count and moved the bounding box could shift the crack's reading by as much as the volume it removed, and a real cut was judged unchanged and thrown away for a fallback.

- [#4745](https://github.com/LTplus-AG/ifc-lite/pull/4745) [`b5920f3`](https://github.com/LTplus-AG/ifc-lite/commit/b5920f316c6dd27030f8b2390deb803a0b9deef8) Thanks [@louistrue](https://github.com/louistrue)! - The near-coplanar facet weld that runs before an opening cut now writes back only the vertices it welds; every other vertex keeps its input position. It used to rewrite every vertex of the host once anything welded, so two distinct corners within 0.1 mm of each other, on faces it never welded, were merged onto one position.

- [#4717](https://github.com/LTplus-AG/ifc-lite/pull/4717) [`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0) Thanks [@louistrue](https://github.com/louistrue)! - The browser and the server now report the same georeferencing for a file whose only georeference is an `IfcProjectedCRS`. A named CRS with no `IfcMapConversion`, or next to a refused one, is the georeference on both sides, with no `source`, and it takes precedence over the `ePSet_MapConversion` and `IfcSite` fallbacks. The server used to skip it and report no georeference or the site location, and it labelled the refused case `mapConversion`. An `IfcProjectedCRS` whose mandatory `Name` is unset or blank no longer counts as a georeference on its own, so the fallbacks run.

- [#4705](https://github.com/LTplus-AG/ifc-lite/pull/4705) [`376e039`](https://github.com/LTplus-AG/ifc-lite/commit/376e039723fb588f6e1bb9ee82e36faf9125e5a5) Thanks [@louistrue](https://github.com/louistrue)! - Retire parse responses cached before the `IfcMapConversionScaled` factors reached the server payload. Those entries have no `factor_x`, `factor_y` or `factor_z`, so a client reading a cache hit applied a scale of 1 to a scaled file. The JSON response key moves to `-json-v4`, the Parquet metadata header to `-parquet-metadata-v5`, and the optimized metadata header to `-parquet-optimized-metadata-v2`; each affected file is parsed once more on its next request. `GET /api/v1/cache/check/{hash}` now also requires the current metadata header. Without that, a file with geometry cached from before this change would report a hit, and the `GET /api/v1/cache/geometry/{hash}` fetch that follows would answer 404.

- [#4721](https://github.com/LTplus-AG/ifc-lite/pull/4721) [`bb47457`](https://github.com/LTplus-AG/ifc-lite/commit/bb4745721a5158973181732b513eb3accb679f59) Thanks [@louistrue](https://github.com/louistrue)! - `IgnoreOpaque` now suppresses an opaque door or window that also carries a representation the geometry router does not mesh. The filter walked every representation of the product, so an unstyled item in a `Box` or `Axis` representation, or in a `MappedRepresentation` that direct body geometry makes redundant, counted as a part that takes a transparent material colour, and the door was kept even though every part it renders is opaque. The filter now selects representations through the router's own rule, exposed from `ifc-lite-geometry` as `meshed_representations`.

- [#4674](https://github.com/LTplus-AG/ifc-lite/pull/4674) [`9f32c63`](https://github.com/LTplus-AG/ifc-lite/commit/9f32c63083c9341871adac1d645c533c7afcac87) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Generate `rooted_type::LEGACY_ROOTED_TYPES` (which entity names IFC4X3 dropped or renamed but that carry a GlobalId in IFC2X3/IFC4) instead of hand-keeping it.
  
  `rust/export/src/rooted_type.rs`'s own doc comment already said this 54-name list was "independently re-verified ... by walking each name's parent chain ... re-verify the same way (or regenerate from a diff of those three tables) rather than editing this list ad hoc." `scripts/generate-legacy-rooted-types.mjs` ([#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203)) now performs exactly that diff: it walks the same EXPRESS-derived `@ifc-lite/data` IFC2X3/IFC4 entity tables `scripts/generate-legacy-attribute-names.mjs` already reads, keeping a name whose parent chain reaches `IfcRoot` and that `rust/core/src/generated/schema.rs`'s `from_str` cannot resolve, and writes `rust/export/src/generated/legacy_rooted_types.rs`. The generated list is byte-identical to the hand-kept one it replaces (54 names, 0 conflicts between IFC2X3 and IFC4) — a pure provenance change, not a behavior change. `rooted_type::LEGACY_ROOTED_TYPES` keeps its path and shape (`&[&str]`), now re-exported from the generated module rather than defined inline; every existing caller (`is_rooted_type`, `rooted_type_parity.rs`'s cross-language fixture, `dump_rooted_type_sweep.rs`) is unaffected.
  
  This is one slice of [#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203) (generate the Rust type universe from EXPRESS, not by hand); `rust/core/src/legacy_entities.rs`'s base-type mapping and a per-schema-version `IfcType`/`from_str` are unchanged and not attempted here — see the PR description for what remains.

- [#4722](https://github.com/LTplus-AG/ifc-lite/pull/4722) [`ec446fd`](https://github.com/LTplus-AG/ifc-lite/commit/ec446fd10b5e09724d88be75400119c1456afe6a) Thanks [@louistrue](https://github.com/louistrue)! - A nested boolean or `IfcCsgSolid` operand that meshes empty because an operand inside it has no mesher is now recorded once. The level above used to add an `EmptyOperand` diagnostic on top of the inner `UnsupportedOperand`, so boolean failure counts were inflated and the reason breakdown named the consequence next to the cause.

- [#4711](https://github.com/LTplus-AG/ifc-lite/pull/4711) [`5ae670d`](https://github.com/LTplus-AG/ifc-lite/commit/5ae670d9701623b98414aafbedc3e8606db9bfa3) Thanks [@louistrue](https://github.com/louistrue)! - The grid lines, alignment lines and symbolic overlays now choose their RTC offset with the same fallback ladder and frame selector as the browser meshes ([#4665](https://github.com/LTplus-AG/ifc-lite/issues/4665)). They used their own detector, which had no placement-bounds fallback, and the symbolic overlay tested the offset against 10 km a second time. A model whose elements give the sampler no placement to read, with a bbox corner past 10 km, had its meshes shifted by the bbox centre while `parseGridLines`, `parseAlignmentLines` and `parseSymbolicRepresentations` (and the server's `symbolic_data`) were not shifted, so they drew up to the full offset away from the meshes. Models the sampler can read are unchanged. On native, `symbolic_data` still does not remove the site translation and rotation that site-local meshes drop ([#4706](https://github.com/LTplus-AG/ifc-lite/issues/4706)).

- [#4632](https://github.com/LTplus-AG/ifc-lite/pull/4632) [`1f0f2ad`](https://github.com/LTplus-AG/ifc-lite/commit/1f0f2ad8fd3476cb705b0d32e00d07f874705088) Thanks [@louistrue](https://github.com/louistrue)! - The void router's before/after volume gates and the reported clash intersection volume no longer depend on where the model sits. Both used to sum about the world origin. On native, where positions are absolute, a site 9 km out could shift a host's reading by 2 % when it carried a 1 mm crack, and the clash volume by 2e-5 relative. Both now sum about the operand's bounding-box centre, and a before/after difference reads both meshes about the host's centre so an untouched crack cancels. The analytic prism cutter's partition check still sums about the host-local origin ([#4627](https://github.com/LTplus-AG/ifc-lite/issues/4627)).

- [#4739](https://github.com/LTplus-AG/ifc-lite/pull/4739) [`c3492d1`](https://github.com/LTplus-AG/ifc-lite/commit/c3492d188d9353778dcb62e491cc8b1987d93767) Thanks [@louistrue](https://github.com/louistrue)! - A single opening cut now takes "did it cut the host" from the geometry kernel, instead of the void router guessing from the triangle count and a 0.1 % volume change. A small real cut that kept the triangle count, such as a thin mitre at a wall end, was read as no cut and thrown away, and the wall rendered un-cut. A cutter that never reaches the host is handled as before.

- [#4720](https://github.com/LTplus-AG/ifc-lite/pull/4720) [`9df0f93`](https://github.com/LTplus-AG/ifc-lite/commit/9df0f936e291c509c5914a8418535b1dae505517) Thanks [@louistrue](https://github.com/louistrue)! - A STEP comment (`/* ... */`) inside a coordinate or index list, or between attributes, is now skipped by the fast readers instead of read as data. A digit in a comment inside an `IfcCartesianPointList3D` no longer becomes an extra coordinate that shifts every vertex after it, a comma or apostrophe in a comment no longer shifts the attributes the quick spatial tree reads from `IfcRelAggregates` and the containment relationships, and a comment beside a `-0` in `IfcSite.RefLatitude` or `RefLongitude` no longer loses the southern or western sign.

## 1.17.2

### Patch Changes

- [#4647](https://github.com/LTplus-AG/ifc-lite/pull/4647) [`bb63753`](https://github.com/LTplus-AG/ifc-lite/commit/bb63753052f4cea9440f0b532886ebbf942f8f59) Thanks [@louistrue](https://github.com/louistrue)! - Ship fresh native server binaries containing the Rust fixes merged after the 1.17.1 version commit, including outward-wound swept-disk walls, hollow-pipe bores, consistent void bookkeeping, and strict georeference component handling. This bump ensures the `v1.17.2` binary release is built from the same source generation as the 8.0.1 WASM and 13.0.1 Rust releases instead of reusing the earlier `v1.17.1` source commit.

## 1.17.1

### Patch Changes

- [#4628](https://github.com/LTplus-AG/ifc-lite/pull/4628) [`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798) Thanks [@louistrue](https://github.com/louistrue)! - Keep the public geometry bridge and downloadable server binary aligned with the implementations they expose.
  
  - `@ifc-lite/geometry`: `GeometryProcessor.getApi()` and `IfcLiteBridge.getApi()` expose the concrete `@ifc-lite/wasm` `IfcAPI`, so the breaking PDF-fidelity and scan-transfer JSON migrations in WASM 8 are also breaking for callers that obtain the API through Geometry. Geometry therefore advances to 6.0.0 instead of accepting only a dependency patch.
  - `@ifc-lite/server-bin`: publish fresh binaries containing the server-release unwinding profile, the bounded stalled-stream permit timeout, and bounded cache-invalidation walks. The previous 1.17.0 package resolves the older September 4 binary release and cannot contain those fixes.

## 1.17.0

### Minor Changes

- [#3894](https://github.com/LTplus-AG/ifc-lite/pull/3894) [`55fab2c`](https://github.com/LTplus-AG/ifc-lite/commit/55fab2c87ea263d50d1b1239971aecafb6e6ed2e) Thanks [@louistrue](https://github.com/louistrue)! - `POST /api/v1/parse/parquet/optimized` is now cached, so a repeat request is a disk read instead of a full re-parse ([#3889](https://github.com/LTplus-AG/ifc-lite/issues/3889)). The route was added without a cache key of its own, which left the two Parquet endpoints with opposite properties: the flat route stored its large payload and replayed it, while the optimized route rebuilt its small payload on every request, and got no benefit from a flat response cached seconds earlier either. On a 57.9 MB file the flat route roughly halved on its second call and the optimized route did not improve at all.
  
  The optimized response now has its own key pair, `{sha256}-{filter}-parquet-optimized-v1` for the body and `{sha256}-{filter}-parquet-optimized-metadata-v1` for the `X-IFC-Metadata` header, `optimization_stats` included, so a replay reports what the live parse reported. They are a separate namespace from the flat route's `-parquet-v5` / `-parquet-metadata-v4` on purpose: the optimized payload is quantized and deduplicated, so a cached flat response must never satisfy the optimized route or the other way round. Bump the suffix on any change to the optimized payload's columns.
  
  Two details of the write. It happens before the response goes out rather than in a background task, because this payload is the small one and a background write races the very next request, which is the request the cache exists to serve. And a hit requires the symbolic sidecar to still be present alongside the body and metadata: the optimized parse is what writes that sidecar, so replaying past a missing one would leave `GET /api/v1/parse/symbolic/{cache_key}` polling a key nobody writes.

- [#3904](https://github.com/LTplus-AG/ifc-lite/pull/3904) [`34aacc6`](https://github.com/LTplus-AG/ifc-lite/commit/34aacc689d26cbaa15c3bdd4c06d5c710f5676c6) Thanks [@louistrue](https://github.com/louistrue)! - `POST /api/v1/parse/parquet` can now share geometry between occurrences of one shape, behind the opt-in `?parquet_layout=shared-shapes` ([#3888](https://github.com/LTplus-AG/ifc-lite/issues/3888)). The flat writer emitted one full copy of the vertices per occurrence, so a model built from repeated furniture, pipe runs or structural members paid for every repeat. `/optimized` has deduplicated those since [#3595](https://github.com/LTplus-AG/ifc-lite/issues/3595); the flat route, which is the one a viewer replays from cache on every open after the first, was scoped out of that work.
  
  Under the new layout the mesh table gains `rot0..rot8` (row-major 3x3, Float32) and its `vertex_start`/`vertex_count`/`index_start`/`index_count` stop being one-to-one with the blocks they name: several rows can point at one block, each placed by `world = origin + R * p` in the same Y-up metres frame the positions are already in. The grouping is `collate_rotation_aware_placements` reused verbatim, so the flat route can never share a shape the optimized route would have refused to: same representation-identity grouping, same per-vertex residual check against the occurrence's own baked geometry, same all-or-nothing per group. On `S_Office_Integrated Design Archi.ifc` the blob goes from 23,577,415 to 4,923,656 bytes, 20.9% of the previous size.
  
  **It is opt-in, and a request that does not ask for it gets byte-identical output to before.** The layout renders incorrectly on a client that does not apply the rotation — every occurrence of a shared shape lands at the template's placement — and the flat Parquet wire carries no version marker such a client could fail loud on, unlike `/optimized`. A server cannot tell those clients apart, so producing the new layout by default would silently draw the wrong building for anyone pinned to an older `@ifc-lite/server-client`. A cache-key bump would not have helped: a key namespaces server-side entries and has no bearing on which client is asking.
  
  The two layouts are cached under separate keys, `-parquet-v5` (unchanged, so entries already on disk still hit) and `-parquet-v6`, and never cross-serve. `GET /api/v1/cache/check/{hash}` and `GET /api/v1/cache/geometry/{hash}` take the same `parquet_layout` parameter and answer for the layout the caller asked about, so a default client cannot be told "cached" about an entry it would draw wrong.
  
  `POST /api/v1/parse/parquet-stream` honours the parameter too, but shares nothing under either value: it serializes one batch at a time, where sharing could only be batch-local. There the parameter decides only whether the mesh table carries identity rotation columns, which keeps everything under the v6 key a v6 payload.

- [#3595](https://github.com/LTplus-AG/ifc-lite/pull/3595) [`cfee55b`](https://github.com/LTplus-AG/ifc-lite/commit/cfee55b287075eddbe10cc37d4c0d70caaac7279) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `POST /api/v1/parse/parquet/optimized`'s documented "Mesh deduplication (instancing)" was inert whenever reuse was rotational: the dedup key hashed each occurrence's BAKED (world-space) vertices, and rotation is baked into those vertices, so two instances of one shape at different orientations always hashed distinct. Across models with heavy `IfcMappedItem` reuse (furniture, pipe runs, repeated structural members) `optimization_stats.mesh_reuse_ratio` sat at ~1.0 where 3.6x-72x reuse was available.
  
  The instance table now dedupes by representation identity too: occurrences that share one `IfcMappedItem` / `IfcRepresentationMap` at different orientations collapse to ONE template mesh, verified per occurrence (each occurrence's derived placement must reconstruct that occurrence's own baked vertices within 0.1mm before the group is trusted — if any single occurrence fails, the WHOLE representation group falls back to the previous content-hash behaviour, never a wrong placement). The instance table gains nine `rot0..rot8` columns (row-major 3x3, identity for every non-rotated instance) alongside the existing `origin_x/y/z`: `world = origin + R * template_position`. The optimized-format wire version is 3 for a payload that actually carries a non-identity rotation, and stays 2 otherwise — a response with no rotational reuse is byte-shaped exactly as before (no `rot0..rot8` columns) and keeps decoding on clients that predate this change. Only a genuinely rotation-bearing payload declares 3, where a v2-only decoder must reject it rather than silently ignore the rotation and misplace every rotated instance.
  
  `optimization_stats.unique_meshes`/`mesh_reuse_ratio` now reflect the real dedup, not a separate content-hash-only estimate.

- [#3907](https://github.com/LTplus-AG/ifc-lite/pull/3907) [`4bdab03`](https://github.com/LTplus-AG/ifc-lite/commit/4bdab03efb71f878f307ceb3767beb83d8c8b0f6) Thanks [@louistrue](https://github.com/louistrue)! - Streaming cache hits no longer pay for the upload.
  
  `POST /api/v1/parse/parquet-stream` keys on the SHA-256 of the bytes it
  receives, so the whole file had to arrive before the cache could be consulted.
  On a 40 MB model that upload was the entire cost of a hit. The route now also
  accepts `?sha256={hex}` with no request body: if everything the replay needs is
  already cached it streams it back, and otherwise answers 404 meaning "send the
  file". A hash that arrives alongside a body is ignored, so the received bytes
  still decide which entry is read and written.
  
  `parseParquetStream` in `@ifc-lite/server-client` hashes the file locally and
  probes before uploading. The probe degrades to the upload whenever it is not
  answered, so pointing an upgraded client at a server that predates this change
  still works. This also makes a hit progressive: it used to fetch the
  whole model through `/cache/geometry` and hand it over as one batch. Pass
  `{ skipCacheProbe: true }` to upload straight away.

### Patch Changes

- [#3897](https://github.com/LTplus-AG/ifc-lite/pull/3897) [`e08db2b`](https://github.com/LTplus-AG/ifc-lite/commit/e08db2be8976c1e16a92c6d86d25289547ec05fc) Thanks [@louistrue](https://github.com/louistrue)! - A cache hit on `POST /api/v1/parse/parquet-stream` replayed geometry as a single oversized `batch` event with zero `progress` events, instead of the `Start` / (`batch`, `progress`)* / `Complete` shape a live parse streams ([#3895](https://github.com/LTplus-AG/ifc-lite/issues/3895)). The cached geometry blob still carries its original stream-batch boundaries as Parquet row groups; the replay now recovers them and re-emits one `batch` plus one `progress` event per original batch, byte-identical to what the live path would have sent for that batch. The streaming cache writer now pins one row group per batch (arrow-rs otherwise splits the vertex table past 1,048,576 rows, which large models cross), so the boundaries survive on exactly the models this helps. A blob with no recoverable boundary — a single row group, or a corrupt one — replays as one batch, same as before.

- [#3897](https://github.com/LTplus-AG/ifc-lite/pull/3897) [`e08db2b`](https://github.com/LTplus-AG/ifc-lite/commit/e08db2be8976c1e16a92c6d86d25289547ec05fc) Thanks [@louistrue](https://github.com/louistrue)! - `progress` events on `POST /api/v1/parse/parquet-stream` reported different units on a cache hit than on a miss ([#3897](https://github.com/LTplus-AG/ifc-lite/issues/3897)). A live parse reports the pipeline's geometry JOB counts (`processed_jobs` / `total_jobs`); the cached replay counted the meshes it emitted, and a job can produce several meshes or none, so the same file streamed `0/3, 3/3` when parsed and `0/4, 4/4` when replayed. `start.total_estimate` had the same split. The live path now caches its per-batch job checkpoints beside the geometry and the replay emits those, so a hit and a miss report the same numbers. Entries cached before the sidecar existed have no job counts to replay and keep the old mesh-unit behaviour.

## 1.16.7

### Patch Changes

- [#2650](https://github.com/LTplus-AG/ifc-lite/pull/2650) [`d02fea3`](https://github.com/LTplus-AG/ifc-lite/commit/d02fea3deff6d98b8863adb36bd2aea5f9c9e25f) Thanks [@louistrue](https://github.com/louistrue)! - Fail closed when no SHA-256 checksum is available for a downloaded server binary. The release pipeline now publishes an `<archive>.sha256` sidecar next to every archive, so a missing or unfetchable checksum means the download cannot be verified and is refused instead of executed behind a warning (previously the fail-open branch was the only one that ever ran, because no sidecar was ever published). Releases without sidecars are only ever downloaded by older package versions, which keep their shipped behaviour.

## 1.16.6

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

## 1.16.5

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

## 1.16.4

### Patch Changes

- [#1404](https://github.com/LTplus-AG/ifc-lite/pull/1404) [`f746659`](https://github.com/LTplus-AG/ifc-lite/commit/f746659ada2c918d88ea8458240e5d91b3f348f4) Thanks [@louistrue](https://github.com/louistrue)! - Fix IFC2X3 `ePset_MapConversion` / `ePset_ProjectedCRS` georeferencing so the authored EPSG code is read (not a fallback `EPSG:4326`), and route those models into the Cesium / federation pipeline.

  IFC2X3 has no native `IfcMapConversion`/`IfcProjectedCRS`, so tools like `ifc-georeferencer` store georeferencing in property sets per the buildingSMART guide. Three bugs dropped these models to the legacy `IfcSite` lat/long (`EPSG:4326`), so two files differing only by CRS (`EPSG:7415` RD+NAP vs `EPSG:28992` RD) both displayed the same wrong CRS:

  - The pset-name match was case-sensitive (`ePSet_`/`EPset_`) and missed the real-world `ePset_` casing — now matched case-insensitively in both the TS (`extractGeoreferencing`) and Rust (`GeoRefExtractor`) extractors.
  - The ePSet path never read `ePset_ProjectedCRS.Name` (nor `MapConversion.TargetCRS`), so the EPSG code was discarded — now surfaced, with typed `IFCLABEL(...)`/`IFCLENGTHMEASURE(...)` values unwrapped.
  - The viewer's on-demand extractor never loaded the property sets at all — now pulls in the georef ePSets + their values (only when no `IfcMapConversion` exists, deferred-atom safe).

  The viewer's Cesium/federation gate accepts the `ePSetMapConversion` source, and ePSet offsets are scaled by the project length unit (millimetres for these files) so the model reprojects to the correct location instead of ~1000× out of range. The offline reproject fallback for the compound `EPSG:7415` (datum reported as `RD`) now carries the Kadaster `+towgs84` shift.

## 1.16.3

### Patch Changes

- [#1115](https://github.com/LTplus-AG/ifc-lite/pull/1115) [`65335ad`](https://github.com/LTplus-AG/ifc-lite/commit/65335ad86ec8c72954f49eba0f8feb7144e342fb) Thanks [@louistrue](https://github.com/louistrue)! - Rebuild the prebuilt native server binary to ship the latest Rust geometry/processing changes.

  `@ifc-lite/server-bin` downloads its per-platform native archive from a GitHub release tagged at its own version, and the release workflow skips rebuilding assets when that tag already exists. Bump the patch version so a fresh `v<server-bin>` release fires and the prebuilt binary carries the merged native-side geometry work — the per-element local frame, the deterministic CSG escalation budget (the [#1109](https://github.com/LTplus-AG/ifc-lite/issues/1109) 95% hang fix), the f64 interval-lambda / cmp_along predicate filters, and the curved-wall watertightness guard.

## 1.16.2

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.

## 1.16.1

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

## 1.16.0

### Minor Changes

- [#908](https://github.com/LTplus-AG/ifc-lite/pull/908) [`63a577f`](https://github.com/LTplus-AG/ifc-lite/commit/63a577f60941ea3dbfc2b75739bd322b41717f41) Thanks [@louistrue](https://github.com/louistrue)! - Expand the Server data model with **classifications**, **structured materials**,
  and **documents**, continuing the `@ifc-lite/parse` parity work (issue [#900](https://github.com/LTplus-AG/ifc-lite/issues/900)).

  The browser parser exposes these via `extractClassifications` / `extractMaterials`
  / `extractDocumentsOnDemand`, but the server's data model only recorded the bare
  `IfcRelAssociatesMaterial` relationship triple (and nothing for classifications or
  documents). Now each is resolved into a flat, element-keyed shape on the data
  model fetched from `GET /api/v1/parse/data-model/{cache_key}`.

  Server (shipped in the `@ifc-lite/server-bin` binary), in `extract_data_model`:

  - **Classifications** (`IfcRelAssociatesClassification` → `IfcClassificationReference`):
    element id, code (`Identification`), reference name, location, and the owning
    system name (resolved by walking `ReferencedSource` to `IfcClassification`).
  - **Materials** (`IfcRelAssociatesMaterial`): resolves `IfcMaterial`,
    `IfcMaterialLayerSet(Usage)`, `IfcMaterialList`, and `IfcMaterialConstituentSet`
    into per-layer rows — set name, layer index, material name, **thickness in
    metres** (unit-scaled), `IsVentilated`, and category.
  - **Documents** (`IfcRelAssociatesDocument` → `IfcDocumentReference` /
    `IfcDocumentInformation`): identification, name, location, description.

  Each becomes a new Parquet table appended to the data-model payload. The tables
  are appended **after** the existing five, so the format stays backward
  compatible — older clients ignore the trailing bytes, and the updated decoder
  reads them only when present (no data-model cache-version bump, so no stale-cache
  `202` trap; new data appears once a file is reprocessed).

  Client (`@ifc-lite/server-client`):

  - New `ClassificationAssociation`, `MaterialAssociation`, `DocumentAssociation`
    types; `DataModel` gains `classifications`, `materials`, `documents` (empty when
    served by an older server/cache).

  Regression coverage: `data_model.rs` unit tests assert a wall with a two-layer
  material set (mm → metre thickness scaling), a Uniclass classification reference
  (system name resolved through `ReferencedSource`), and a document reference are
  all extracted and element-keyed.

- [#907](https://github.com/LTplus-AG/ifc-lite/pull/907) [`ce477ed`](https://github.com/LTplus-AG/ifc-lite/commit/ce477ed8c5b8320b4e9eb40c2b89ca97290e1830) Thanks [@louistrue](https://github.com/louistrue)! - Surface georeferencing and the length-unit scale from the Server's geometry
  endpoints, continuing the `@ifc-lite/parse` parity work (issue [#900](https://github.com/LTplus-AG/ifc-lite/issues/900)).

  The browser parser exposes `IfcMapConversion` / `IfcProjectedCRS` georeferencing
  (`extractGeoreferencing`) and the length-unit scale (`extractLengthUnitScale`),
  but the server returned only a coarse `is_geo_referenced` boolean and kept the
  unit scale internal. Both are now carried inline on `ModelMetadata`, so they
  reach **every** geometry endpoint at once (JSON, SSE, Parquet, optimized Parquet,
  and the cached-geometry paths) — no new endpoint or fetch round-trip.

  Server (shipped in the `@ifc-lite/server-bin` binary):

  - `ModelMetadata` gains `length_unit_scale: Option<f64>` and
    `georeferencing: Option<Georeferencing>` (CRS name / geodetic + vertical datum
    / map projection, false eastings/northings, orthogonal height, X-axis
    direction, scale, derived grid-north `rotation_degrees`, and a column-major
    local→map `transform_matrix`).
  - Georeferencing reuses the existing shared `ifc_lite_core::GeoRefExtractor`
    (the same extraction the native/desktop paths use, including the IFC2x3
    `ePSet_MapConversion` fallback) via a new `ifc_lite_processing::extract_georeferencing`.
  - Populated in the shared geometry pipeline (`process_geometry_filtered`) and the
    server's streaming `Complete` event (extracted on a blocking thread).

  Client (`@ifc-lite/server-client`):

  - New `Georeferencing` type; `ModelMetadata` gains optional `length_unit_scale`
    and `georeferencing`.

  Regression coverage: `rust/processing/tests/issue_900_georeferencing_metadata.rs`
  asserts a georeferenced metre model surfaces the CRS + offsets + rotation and a
  millimetre model reports `length_unit_scale = 0.001` with no georeferencing, plus
  unit tests in `georeferencing.rs`.

- [#906](https://github.com/LTplus-AG/ifc-lite/pull/906) [`99003e0`](https://github.com/LTplus-AG/ifc-lite/commit/99003e09489e6fbc67b676f07749b1dfe745d5e9) Thanks [@louistrue](https://github.com/louistrue)! - Expose the 2D symbol stream (`IfcAnnotation` + `IfcGrid`) from **all** Server
  geometry/parsing endpoints, not just `POST /api/v1/parse` (issue [#900](https://github.com/LTplus-AG/ifc-lite/issues/900)).

  Issue [#843](https://github.com/LTplus-AG/ifc-lite/issues/843) added `symbolic_data` to the synchronous JSON parse response, but the
  streaming and binary-Parquet endpoints still dropped it, so consumers couldn't
  get IfcAnnotation/IfcGrid data unless they used that one endpoint. This brings
  the whole API to parity with `@ifc-lite/parse`.

  Server (shipped in the `@ifc-lite/server-bin` binary):

  - `POST /api/v1/parse/stream` and `POST /api/v1/parse/parquet-stream` now carry
    `symbolic_data` in their `complete` SSE event. It's extracted once at the end
    of the shared streaming pipeline (`process_streaming`), so both endpoints get
    it without re-parsing.
  - `POST /api/v1/parse/parquet` and `POST /api/v1/parse/parquet/optimized` extract
    the symbol stream alongside geometry (in parallel via `rayon::join`) and cache
    it under `{cache_key}-symbolic-v1`.
  - New `GET /api/v1/parse/symbolic/{cache_key}` returns the symbol stream as JSON
    for the binary transports whose payloads can't carry it inline — mirroring how
    the data model is cached and fetched (`/api/v1/parse/data-model/{cache_key}`).
    Returns `202` while a streaming upload is still caching in the background.
  - `POST /api/v1/parse` and the cached-geometry fast paths populate the same
    `{cache_key}-symbolic-v1` entry, so the fetch endpoint works regardless of
    which endpoint first processed the file.

  Symbol data can be large for annotation-heavy drawings, so it travels in the
  response body / SSE payload (JSON paths) or via the dedicated fetch endpoint
  (binary paths) — never an HTTP header.

  The parquet geometry cache version is bumped (`v2` → `v3`) so models cached
  before the symbolic sidecar existed are reprocessed once and get their
  `{cache_key}-symbolic-v1` companion written, instead of serving symbol-less
  geometry while the symbolic endpoint returns `202` forever.

  Client (`@ifc-lite/server-client`):

  - New `SymbolicData` type (plus `SymbolicGridAxis`, `SymbolicPolyline`,
    `SymbolicCircle`, `SymbolicText`, `SymbolicFillArea`).
  - `symbolic_data?` added to `ParseResponse`, `StreamCompleteEvent`,
    `ParquetStreamCompleteEvent`, and `ParquetStreamResult`.
  - New `client.fetchSymbolic(cacheKey)` method (parallel to `fetchDataModel`) for
    the binary Parquet transports; `parseParquetStream` now returns `symbolic_data`
    on its result (inline from the stream, or fetched on the cache-hit fast path).

  Regression coverage: in-process HTTP integration tests
  (`apps/server/src/parity_tests.rs`) drive a grid + annotation + wall fixture
  through `/parse`, `/parse/parquet`, `/parse/parquet/optimized`, the new symbolic
  endpoint, and `process_streaming`, asserting each surfaces the grid axes and
  annotation circle.

## 1.15.0

### Minor Changes

- [#887](https://github.com/LTplus-AG/ifc-lite/pull/887) [`175f8e3`](https://github.com/LTplus-AG/ifc-lite/commit/175f8e3ed93acba35f2efcb57993dd137ff7a241) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC4x3 `IfcGridPlacement` so products laid out on a structural grid
  land on their grid-axis intersections instead of stacking at world origin
  (issue [#883](https://github.com/LTplus-AG/ifc-lite/issues/883)).

  The fix is in the shared `ifc-lite-geometry` Rust crate, so it ships on both
  surfaces that compile it: the WebAssembly build (`@ifc-lite/wasm`) and the
  native server binary downloaded by `@ifc-lite/server-bin` (pinned to its own
  package version, so it needs the bump to pull a rebuilt binary). The desktop
  app (Tauri) and the Docker server image compile the same crate and pick the
  fix up through their own build pipelines.

  The placement resolver dispatched only on `IfcLocalPlacement` and
  `IfcLinearPlacement` — every other placement type fell through to identity.
  The reporter's `ifcgrid.ifc` placed 25 `IfcColumn`s via
  `IfcGridPlacement → IfcVirtualGridIntersection`, so they all collapsed onto
  the same spot instead of spreading across the grid.

  This change:

  - Recognises `IfcGridPlacement` in the placement resolver. `PlacementRelTo`
    (the grid's own placement) composes exactly like `IfcLocalPlacement`;
    `PlacementLocation (IfcVirtualGridIntersection)` is resolved by reading the
    two referenced `IfcGridAxis` curves, intersecting them in the grid plane,
    applying the per-axis lateral `OffsetDistances` (each axis shifted along its
    left normal) and the optional elevation, then composing `parent * local`.
  - Implements full `IfcGridPlacementDirectionSelect` coverage for
    `PlacementRefDirection`: an `IfcDirection` sets local +X directly; an
    `IfcVirtualGridIntersection` points local +X from the placement location to
    that second intersection; null / unresolved inherits the grid orientation.

  Out of scope (documented in code):

  - Grid axes are treated as straight lines (chord of the first→last curve
    sample); curved axes would need arc-length sampling.

  Regression coverage:

  - `grid_placement_tests` in `rust/geometry/src/router/transforms.rs` — inline
    unit tests that assert the resolved transform directly: the axis-intersection
    origin, both `PlacementRefDirection` variants, the `OffsetDistances`
    perpendicular shift + elevation, and `PlacementRelTo` composition. No
    committed fixture (per AGENTS.md §9); the unit tests are self-contained.

## 1.14.4

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

## 1.14.3

### Patch Changes

- [#330](https://github.com/louistrue/ifc-lite/pull/330) [`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45) Thanks [@louistrue](https://github.com/louistrue)! - Remove the unused `@ifc-lite/parser` runtime dependency from `@ifc-lite/mutations`, switch `@ifc-lite/server-bin` postinstall to a safe ESM dynamic import, and refresh the published `@ifc-lite/wasm` bindings and binary so the npm package stays in sync with the current Rust sources.

## 1.14.2

## 1.14.1

## 1.14.0

## 1.13.0

## 1.12.0

## 1.11.3

## 1.11.1

## 1.11.0

## 1.10.0

## 1.9.0

## 1.8.0

## 1.7.0

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages
