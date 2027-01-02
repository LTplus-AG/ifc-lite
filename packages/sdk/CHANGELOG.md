# @ifc-lite/sdk

## 16.0.1

### Patch Changes

- [#16269](https://github.com/LTplus-AG/ifc-lite/pull/16269) [`b6fa3ea`](https://github.com/LTplus-AG/ifc-lite/commit/b6fa3eaf2e3902487a03db5d4676918f170a0538) Thanks [@louistrue](https://github.com/louistrue)! - `bim.drawing.exportToSVG()` now honours its own options. Before, a numeric `scale` such as `100` put every line of the SVG on one point, and `width` and `height` were ignored. A `lineWeightFactor` other than 1 still has no effect, and a warning now says so.

- [#16263](https://github.com/LTplus-AG/ifc-lite/pull/16263) [`f180c18`](https://github.com/LTplus-AG/ifc-lite/commit/f180c1882d596b499635b803302d13078e8a66ab) Thanks [@louistrue](https://github.com/louistrue)! - Authored text starting with `#` that is not a STEP entity reference (for example a wall named `#Nord`) was dropped when read back from the session overlay, and `model_anonymize` refused storeys whose name started with `#`. The overlay now treats only `#` followed by digits as an entity reference, matching STEP export; in `model_anonymize`, `#` plus digits still selects an express id only, and any other `#`-prefixed storey selector matches an exact storey name (never a name fragment).

- [#16255](https://github.com/LTplus-AG/ifc-lite/pull/16255) [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038) Thanks [@louistrue](https://github.com/louistrue)! - Headless `bim.store.removeEntity` (`openModel`, `HeadlessBackend`, CLI scripts, and MCP `script_run_mutate`) now logs one `console.warn` when deleting a product other than a spatial element (an assembly, or an alignment with its segments) leaves `IfcRelAggregates` or `IfcRelNests` parts in the model without a living parent, naming the deleted element, how many parts stay behind (up to 10 ids), and how to collect them with `bim.decomposes(ref)` before deleting the parent and remove each with `bim.store.removeEntity(part.ref)`. Only deletions, reparenting, or undo performed before the next timer turn or session close suppress the warning; the browser viewer, MCP `entity_delete`, and direct `StoreEditor` / `@ifc-lite/create` calls do not emit it. `@ifc-lite/parser`'s effective relationship overlay now also resolves bracketed STEP reference lists in named list attribute edits, matching the STEP exporter.

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

- [#16251](https://github.com/LTplus-AG/ifc-lite/pull/16251) [`5be7952`](https://github.com/LTplus-AG/ifc-lite/commit/5be7952e7bf8df7db4c2d25e6b153b2b3c1616fb) Thanks [@louistrue](https://github.com/louistrue)! - Browser pages that import `@ifc-lite/sdk` (including `@ifc-lite/sdk/headless`) without `@ifc-lite/sandbox` installed now start cleanly in Vite 7 and Vite 8 (dev and production builds), and calling `bim.sandbox` without it fails with a clear message naming `@ifc-lite/sandbox`. When `@ifc-lite/sandbox` is installed, `bim.sandbox` continues to work in Node and in pages built with Vite.

- [#16252](https://github.com/LTplus-AG/ifc-lite/pull/16252) [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2) Thanks [@louistrue](https://github.com/louistrue)! - Return a typed element's type name and id from `extractTypePropertiesOnDemand` and `bim.typeProperties` when the type owns no property sets, with empty lists. Return null when no type can be resolved.
- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`94a5907`](https://github.com/LTplus-AG/ifc-lite/commit/94a5907ee3348eecffb732b94d21baf8c9190959), [`a730f5c`](https://github.com/LTplus-AG/ifc-lite/commit/a730f5c909f7d04fee74762120486e73d1afe9f1), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`a5e59ff`](https://github.com/LTplus-AG/ifc-lite/commit/a5e59ffb452adb4c67e217b551853d6dc0cd27f0), [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`b6fa3ea`](https://github.com/LTplus-AG/ifc-lite/commit/b6fa3eaf2e3902487a03db5d4676918f170a0538), [`7e600c7`](https://github.com/LTplus-AG/ifc-lite/commit/7e600c7e4d67e57b628afa44131efac38f79e0e9), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`c2a17f4`](https://github.com/LTplus-AG/ifc-lite/commit/c2a17f4048db8e46c511d3e836a6dec72e4d8c9a), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`10de019`](https://github.com/LTplus-AG/ifc-lite/commit/10de019dbaa44b74035e31f4f02defeb8f821b8a), [`e0fa54c`](https://github.com/LTplus-AG/ifc-lite/commit/e0fa54cb8a3476b793a5324e897157e02ca49a6e), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`10e2113`](https://github.com/LTplus-AG/ifc-lite/commit/10e2113c512d6184c9a0e282568fa182b28ced54), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1
  - @ifc-lite/bcf@6.3.0
  - @ifc-lite/geometry@12.2.0
  - @ifc-lite/create@12.0.1
  - @ifc-lite/mutations@8.0.1
  - @ifc-lite/drawing-2d@6.3.3
  - @ifc-lite/export@13.0.1
  - @ifc-lite/ids@5.2.0
  - @ifc-lite/cache@3.9.6
  - @ifc-lite/georef-check@0.6.1
  - @ifc-lite/ids-authoring@0.4.11
  - @ifc-lite/query@3.1.3
  - @ifc-lite/rules@0.11.1
  - @ifc-lite/lists@3.6.5

## 16.0.0

### Major Changes

- [#16058](https://github.com/LTplus-AG/ifc-lite/pull/16058) [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units are read in each project's own units outside the 3D view too: section and floor plan lines, mapped plan symbols, door and window frames in drawings, grid lines and annotations of files opened out of core, alignment sampling, extrusion definitions, authored quantities, costs, structural glyphs and derivation, storey levels, walls and rooms read by the authoring tools, the site elevation used for sun position, section, LOD0, simplified-mesh, Honeybee, Dragonfly, Rhino and Radiance exports, the rebar schedule, and the placements, storey heights and material layer thicknesses in data rows. Before, a later project in millimetres after a first one in metres came out 1000 times too large. Drawing annotations are written in the unit of the project that has the storey. Merging another model into such a file no longer puts its elements on a storey of a project with other units. A material layer set or type is assigned only to elements whose project has the same length unit. Appearance editing leaves out elements of a later project with other units and says so, and the flood check refuses a file with different length units (`mixed-length-units`). Files with one project are unchanged.
  
  For files with projects in different length units only, these calls now refuse where they returned a value:
  
  - `@ifc-lite/sdk`: assigning a type or a material layer set, and adding a layer set usage, throws `ProjectUnitRefusalError` when the thicknesses are in another unit than the element.
  - `@ifc-lite/create`: fitting a wall or column to a storey throws when the length unit of that storey cannot be read, and window sizes and stair dimensions of an element in another unit are not returned.
  - `@ifc-lite/flood-check`: the check throws `mixed-length-units`.

### Minor Changes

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

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate`, with and without `--express`, now answers `NOT EVALUATED` with exit code `2` for a file that it cannot read completely: when the file contains characters that the checks do not support yet, or when records were skipped. The answer names the reason and the way out. Until now only `--express` and `--verified` used the code `2`. Scripts that accept only `0` stop on such a file. In JSON, `entityCount` can be `null` when the whole file stays open.
  
  In `ifc-lite delivery`, unsupported characters or skipped records give every declared check on that model an `error` with the reason. This includes IDS and rule sets even when the structural check is off. The overall verdict is `fail` and the exit code is `1`.
  
  `@ifc-lite/encoding` exports `ambiguityOf`, `sourceAmbiguity`, the type `Ambiguity`, and the messages `AMBIGUITY_REASONS` and `OPEN_FILE_REASONS`.

### Patch Changes

- [#16093](https://github.com/LTplus-AG/ifc-lite/pull/16093) [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b) Thanks [@louistrue](https://github.com/louistrue)! - A save says so when a deleted `IfcProject` leaves its contents behind in another length unit ([#16082](https://github.com/LTplus-AG/ifc-lite/issues/16082)).
  
  - Deleting an `IfcProject` keeps its elements and its map conversion in the file. Readers then take their numbers in the length unit of a project that is left, so between metres and millimetres they are 1000 times too large or too small. Both STEP exporters now warn, with the deleted project, both units, the number of elements and the factor. The viewer shows the warning in every language, and the SDK, the CLI and the MCP server report it like the other warnings of a save.
  - The new warning codes of `@ifc-lite/export` are `deletedProjectElements` and `deletedProjectMap`, and `deletedProjectUnknownUnit` and `deletedProjectMapUnknownUnit` where a unit cannot be read.
  - The written file is the same as before. There is no warning if the units are equal or nothing of the project is left.
  - `@ifc-lite/parser` exports `projectLengthUnitScale` and `propertySetOwnerProject`.
- Updated dependencies [[`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`61d92e4`](https://github.com/LTplus-AG/ifc-lite/commit/61d92e4192870b22de658c17cccfa8f0df4faa88), [`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5), [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87), [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`1d17720`](https://github.com/LTplus-AG/ifc-lite/commit/1d177203b38152686b12755a6eac945e03f31a7e), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323), [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`2c9236a`](https://github.com/LTplus-AG/ifc-lite/commit/2c9236a9a81a3866e8e0a0634fc73dc5d718544a), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/rules@0.11.0
  - @ifc-lite/bcf@6.2.4
  - @ifc-lite/geometry@12.1.4
  - @ifc-lite/parser@11.10.0
  - @ifc-lite/ids@5.1.4
  - @ifc-lite/export@13.0.0
  - @ifc-lite/create@12.0.0
  - @ifc-lite/georef-check@0.6.0
  - @ifc-lite/geo@0.4.3
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0
  - @ifc-lite/lens@2.2.6
  - @ifc-lite/lists@3.6.4
  - @ifc-lite/ids-authoring@0.4.10

## 15.0.0

### Major Changes

- [#15938](https://github.com/LTplus-AG/ifc-lite/pull/15938) [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f) Thanks [@louistrue](https://github.com/louistrue)! - Pending property and quantity edits now follow a set when its `Name` changes, including shared and type-owned sets. STEP export keeps edits with their original set when a sibling reuses the old name.
  
  **Breaking change in `@ifc-lite/mutations` and `@ifc-lite/sdk`**. Local calls to `MutablePropertyView.setAttribute`, `MutablePropertyView.setPositionalAttribute`, `bim.store.setPositionalAttribute` and `bim.mutate.setAttribute` now throw `SetRenameConflictError` before changing the name if a pending edit or deletion could land on another set. Catch this error and choose another name or undo the conflicting edit. Undo, redo, journal import and remote room changes still apply the rename and warn about conflicts.
  
  Migrating `@ifc-lite/sdk` scripts: a script that edits or deletes properties and then renames their set (`Name`, positional index 2) must catch the error. The call throws before it writes, so the set keeps its name and the pending edits stay as they were. Import `SetRenameConflictError` from `@ifc-lite/mutations` for `instanceof`; it names the element (`entityId`), the set (`setId`), `memberName`, `oldName`, `newName` and `kind`. A context connected through a transport receives a plain `Error` whose message begins with `Cannot rename property set` or `Cannot rename quantity set`. A rename with no pending edit to a member of the set, or to a name that no other set of the element uses, works as before.

### Patch Changes

- Updated dependencies [[`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186), [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f)]:
  - @ifc-lite/create@11.1.0
  - @ifc-lite/mutations@8.0.0
  - @ifc-lite/export@12.0.1
  - @ifc-lite/parser@11.9.1
  - @ifc-lite/clash@4.0.5
  - @ifc-lite/geometry@12.1.3
  - @ifc-lite/rules@0.10.2
  - @ifc-lite/ids@5.1.3
  - @ifc-lite/ids-authoring@0.4.9
  - @ifc-lite/lists@3.6.3

## 14.0.0

### Major Changes

- [#15561](https://github.com/LTplus-AG/ifc-lite/pull/15561) [`231419c`](https://github.com/LTplus-AG/ifc-lite/commit/231419c929e23abc12f7dcaa51d9ececb46e8e7e) Thanks [@louistrue](https://github.com/louistrue)! - Doors, windows and openings go to the right place in walls stored as meshes (`IfcTriangulatedFaceSet`, `IfcPolygonalFaceSet`). In an L-shaped, T-shaped, stepped or curved mesh wall, the door stands in the wall and the cut is as deep as the wall at that spot. Before, both came from the box around the whole wall.
  
  Breaking: `addOpeningToStore`, `addHostedDoorToStore`, `addHostedWindowToStore` and `addHostedElementInStore` now throw for such a wall where they already do for an extruded one: on a corner, leg or step, or where another part of the same wall lies in line with the opening. `editHostedElementInStore` refuses to move or widen an opening to such a place, or to one where it would no longer cut through.
  
  In `@ifc-lite/sdk`, `bim.store.addOpening`, `addHostedDoor`, `addHostedWindow` and `editHostedElement` can throw the same errors for placements in mesh walls that used to succeed. Catch them and choose a new position. The CLI passes them through to scripts using `ifc-lite eval` or `ifc-lite run`. The MCP tools `place_opening`, `place_door`, `place_window` and `edit_hosted_element` return `INVALID_INPUT` with the same message.
  
  `resolveHostAnchor` returns `hostOutlines` for these walls too. The box around the wall is used, as before, if a mesh of it is open, has slanted faces or a shaft through it, or if parts of a mesh overlap or share an edge. The same goes for a wall whose meshes together have more than 20,000 faces or points, or more than 2,000 points in their outlines.
  
  In the plan view of the Model workspace, the wall under the cursor is chosen where walls meet, also if its mesh has a point in the middle of its top or the wall is L-shaped or curved.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - A door, window or opening placed in an L-shaped, T-shaped, stepped or curved wall now goes into the wall at that spot. Before, the middle and the thickness of the box around the whole wall were used: the door stood beside the wall, and its opening was cut as deep as the box. The preview in the Model workspace follows the same rule. Plain, mitred and layered walls keep their results along their whole length, also with cavities of up to 0.5 m. Solids further apart than that count as two walls, and an opening through both is refused. A layer that starts or ends more than 0.5 m before the wall does, other than at a mitre, counts as a step.
  
  Breaking are these refusals of `addOpeningToStore`, `addHostedDoorToStore`, `addHostedWindowToStore` and `addHostedElementInStore`, which now throw:
  
  - The opening lies on a corner, a leg or a step of more than 1 cm in the wall, where the wall has no single thickness.
  - The entire opening lies in a gap between two solids of the wall.
  - Another part of the same wall lies in line with the opening, as in a C-shaped wall, so the cut would have to stop between the two.
  
  `editHostedElementInStore` refuses to move or widen an opening to such a place, if the opening cut its wall cleanly before. As an opening keeps its depth, it also refuses a place where the opening would no longer cut through, such as a thicker part or further along a curved wall. A move that would leave the centre of a door or window outside the wall is refused even when its opening is deep enough.
  
  What to change: if your code places, moves or widens openings by itself, catch these errors, and choose another `Offset`, on a straight stretch of the wall and clear of its other parts. They are plain `Error`s; the messages begin with "The wall has a corner, leg or step here", "Another part of this wall lies in line with the opening" and "The opening does not cut through the wall there". A gap gives "There is a gap in the wall here" and a misplaced filling gives "The door or window would stand outside the wall". For a change of wall thickness, place a new opening there instead of moving the old one. Increasing `CutDepth` cannot move a door or window across the wall.
  
  In `@ifc-lite/sdk`, `bim.store.addOpening`, `addHostedDoor`, `addHostedWindow` and `editHostedElement` can now throw for placements that used to succeed. Catch these errors and choose a new position as described above.
  
  The CLI passes these errors through to scripts using `ifc-lite eval` or `ifc-lite run`. With `eval --type`, each affected entity gets an `error` field.
  
  The MCP tools `place_opening`, `place_door`, `place_window` and `edit_hosted_element` return `INVALID_INPUT` with the same message.
  
  The refusals need the wall's outline in plan. `resolveHostAnchor` reads it from bodies that are extruded vertically and have no holes in their profile, and returns it as the new optional `hostOutlines`. For other walls, such as meshes, the box around the wall is used as before.

### Minor Changes

- [#15468](https://github.com/LTplus-AG/ifc-lite/pull/15468) [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf) Thanks [@louistrue](https://github.com/louistrue)! - Add Radiance daylight simulation export (`.rad` materials and geometry, CIE clear/overcast/uniform `sky.rad`, per-`IfcSpace` `.pts` workplane sensor grids, and `scene.rif` bundled as a ZIP or directory) across `@ifc-lite/export`, `@ifc-lite/sdk` (`bim.export.radiance`), `@ifc-lite/cli` (`--format radiance`), `@ifc-lite/mcp` (`export_radiance`), and the viewer Energy Model export dialog. Also log in-app edit-baking warnings for HBJSON and DFJSON exports on the CLI backend.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Expose project length, area and volume units via `bim.model.units(modelId?)` (returning `{ symbol, siScale }` or `{ unresolved: true }` per dimension). Resolve owning-project units in multi-project STEP files, mass and time units in single and federated models, and IFCX stated quantity units without a mutation view. Preserve `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` on quantities returned by `bim.query.quantities()`.
  
  When the project length unit changes during a session, CSV export recalculates the conversion for derived lengths using the new unit if it is readable. Derived areas and volumes become unresolved. Changing only the area or volume unit makes only the corresponding derived quantities unresolved.
  
  In a STEP file with multiple projects, a new element in the second project may use the first project's length unit. If the units differ, the exported length can be scaled incorrectly.
  
  Add optional host-side `targetUnits`, `quantityColumns` (`nameIncludes`, `maxColumns`, `includeOpeningDimensions`), and `onWarnings` on `ExportCsvOptions`, plus optional `QueryBackendMethods.entityUnits(ref)` for per-entity owning-project units (leaving existing `bim.export.csv()` callers byte-identical and falling back to `model.units(modelId)` when `entityUnits` is absent). Planned quantity columns scan all exported entities on the host without re-parsing header text, disambiguate colliding unit symbols by SI scale (such as `(ton, 907.18474 kg)`), keep readable zeros (`0`) and opening-only Door/Window `OverallWidth`/`OverallHeight` fallbacks, and report unreadable, mixed-unit, or `maxColumns`-truncated columns via `onWarnings` (and sandbox script logs).

### Patch Changes

- [#15720](https://github.com/LTplus-AG/ifc-lite/pull/15720) [`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1) Thanks [@louistrue](https://github.com/louistrue)! - Read each project of a merged IFC file in its own length and angle units in more places. An edited element that is meshed again now carries the project it belongs to, `ifc-lite diff --geometry` and the `ifc-lite view` page mesh each project in its own units when the engine reports them, and unsaved changes to openings, fillings and project declarations count when the owning project of an element is looked up. Files with one project are read as before.

- [#15722](https://github.com/LTplus-AG/ifc-lite/pull/15722) [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c) Thanks [@louistrue](https://github.com/louistrue)! - Support inch, yard, mile, kilometre, and the EPSG survey length units (such as Clarke's link, Gold Coast foot, Indian yard, and German legal metre) across the TypeScript and Rust georeferencing readers, STEP exporters, SDK validation, and viewer authoring. Synchronize existing `ePSet_MapConversion` and `ePSet_ProjectedCRS` property sets beside written `IfcMapConversion` and `IfcProjectedCRS` records in both STEP exporters, preserving set identities, descriptions, and unrelated properties, and emitting explicit warnings when legacy sets cannot safely follow. A property that a written `IfcComplexProperty` still lists is now kept in the exported file.

- [#15739](https://github.com/LTplus-AG/ifc-lite/pull/15739) [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928) Thanks [@louistrue](https://github.com/louistrue)! - Deleting the first project of a file with several projects no longer turns a later one into metres. A later project that declares no length unit is in the units of the first, so once that is deleted its sizes have no known unit in `bim.model.units()`, `bim.quantities()`, the CSV export and material volumes. Before, a file in millimetres then came out 1000 times too large. A project with a length unit of its own keeps it.

- [#15778](https://github.com/LTplus-AG/ifc-lite/pull/15778) [`957453a`](https://github.com/LTplus-AG/ifc-lite/commit/957453a1779d2bc1db82e68cc3f283a79943fd44) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts in georeferencing doctor planning and application, STEP text edit serialization, and modeling command registration without changing runtime behavior or public APIs.

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15557](https://github.com/LTplus-AG/ifc-lite/pull/15557) [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc) Thanks [@louistrue](https://github.com/louistrue)! - Document that `"$"` clears optional attributes in programmatic attribute-editing APIs (`setAttribute`, `SET_ATTRIBUTE`, `entity_set_attribute`, `attribute.set`), refuse a lone `"$"` in viewer name/attribute text inputs, and preserve a file's literal `"$"` across edit and undo.

- [#15744](https://github.com/LTplus-AG/ifc-lite/pull/15744) [`df24f99`](https://github.com/LTplus-AG/ifc-lite/commit/df24f997e1c722a090b1f3b6a4bb5b8bd2d10844) Thanks [@louistrue](https://github.com/louistrue)! - In a file with several projects, moving, turning, resizing, copying, splitting or cutting an element is refused when its project has another length unit than the first project, or one that cannot be read. The same goes for new elements and storeys in such a project, for attaching the top of an element, and for giving an element or a type a material layer set. A plain material can still be assigned. The lengths would otherwise be written in the wrong unit, for example 1 mm instead of 1 m. Files with one project, and projects with the same length unit, are edited as before. `assertElementUnit` is the check itself, for code that writes lengths of its own.
  
  `geometry_bbox` converts the sizes of such elements into the length unit of the file, names that unit in the new field `unit`, and lists the elements whose sizes it cannot convert.

- [#15826](https://github.com/LTplus-AG/ifc-lite/pull/15826) [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce) Thanks [@louistrue](https://github.com/louistrue)! - When a STEP file repeats an express ID, the last record wins. Columnar parsing reports discarded records through `onDiagnostic` and `console.warn`. IDS applicability checks, SDK queries and relationship lookups, and MCP GlobalId lookups now use only the surviving records.
  
  STEP export skips raw source passthrough for repeated IDs, writes each ID once and warns about dropped records. EXPRESS validation checks the last record and still reports `duplicate-id`.

- [#15505](https://github.com/LTplus-AG/ifc-lite/pull/15505) [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joined a shared room as an editor can now add walls, slabs, columns and other elements with the modelling tools, in the schema and units of the shared file and at the right place on their storey. Until now every tool refused with "no IfcGeometricRepresentationContext found". For older rooms or missing shared records, the tools explain when the owner needs to share the file in a new room.
  
  The owner’s IFC export keeps explicit property units sent with a new element, including millimetres in a metre project. The viewer reports properties it cannot apply because of their unit.
  
  `@ifc-lite/data`: a model rebuilt from a shared room says in `sharedFile` which STEP schema its file has and which records of it are at hand. The new `recordSchemaOf(store)` returns the schema that a model's records are written in.
  
  `@ifc-lite/rules`: filters and rules read a new element in the schema of the shared file, so `InteriorOrExteriorSpace` of a space is found in an IFC2X3 model.
  
  `@ifc-lite/create`: a flat roof in an IFC2X3 model gets its `ShapeType`, which IFC2X3 requires. Until now the attribute was missing and the exported file was not valid.

- [#15680](https://github.com/LTplus-AG/ifc-lite/pull/15680) [`1d445ec`](https://github.com/LTplus-AG/ifc-lite/commit/1d445ec839dde1f61bae67ffd69bd0c6d3e71069) Thanks [@louistrue](https://github.com/louistrue)! - Fold named and positional slot 0 `GlobalId` overrides into headless `entity()`, `query()`, CSV, and JSON reads so they stay consistent with `attributes()` and STEP export.

- [#15810](https://github.com/LTplus-AG/ifc-lite/pull/15810) [`ce8f7a2`](https://github.com/LTplus-AG/ifc-lite/commit/ce8f7a2bdd938d404e5b516935cd7eeeb3cdacfe) Thanks [@louistrue](https://github.com/louistrue)! - Index models, owners, and runs once per review call and accumulate shared-element card lists in place instead of copying arrays per card, preserving card grouping, ordering, and resolution semantics.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve query pagination after a failed first call.

- [#15723](https://github.com/LTplus-AG/ifc-lite/pull/15723) [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440) Thanks [@louistrue](https://github.com/louistrue)! - Read an element in the units of its own project. In a file with several projects, `resolveOwningIfcProjectId` now also finds the project of an opening, of a door or window in it, and of an object or type that is declared to a project, and answers with the earliest project in the file when several are reached. Rules on properties and quantities compare in the units of the element's project, and the MCP volume and area tools convert each element into the unit they report. A later project that declares no length unit is read in the units of the first one, now also in rules, material volumes, model statistics, `bim.model.units()`, `bim.quantities()` and the unit conversion of the CSV export; one whose length unit cannot be read stays unknown. The new `ProjectUnits.withFileUnits` holds that rule. A file with one project is read as before.
- Updated dependencies [[`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1), [`bc9125c`](https://github.com/LTplus-AG/ifc-lite/commit/bc9125cefcde552976d88dca51ba8fe281dacb43), [`3d08f7f`](https://github.com/LTplus-AG/ifc-lite/commit/3d08f7f3b390d331e30e8e74a827975491cbdf81), [`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`2e40d9c`](https://github.com/LTplus-AG/ifc-lite/commit/2e40d9c22c82815cccf9afb3a1df7dbc9d78e1cb), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`2b54c6c`](https://github.com/LTplus-AG/ifc-lite/commit/2b54c6cb5e3fcbeaf1eefae313691c6f9def0538), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e234f03`](https://github.com/LTplus-AG/ifc-lite/commit/e234f031957ae43bd3c67582c812069920262025), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`602015c`](https://github.com/LTplus-AG/ifc-lite/commit/602015cee8f2ee01d5065f5d5788fc534142e10a), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`1e2476c`](https://github.com/LTplus-AG/ifc-lite/commit/1e2476cbc44ca41971d0c0ea72745fe476b04dcc), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`cf28b5a`](https://github.com/LTplus-AG/ifc-lite/commit/cf28b5a34ac3d5d6600fdf30b50a5909d3d94931), [`1cb16fb`](https://github.com/LTplus-AG/ifc-lite/commit/1cb16fb12ab040773f9c1d1601eb71c8a3a6ba6d), [`999b933`](https://github.com/LTplus-AG/ifc-lite/commit/999b93375642e2c34c1004b8de0a90b2bcf43f7c), [`d737627`](https://github.com/LTplus-AG/ifc-lite/commit/d737627345944672298b7ebcf07a055da21cb824), [`5e3cc55`](https://github.com/LTplus-AG/ifc-lite/commit/5e3cc552c152b85e40989d5bdf13a523044adcda), [`0c5640e`](https://github.com/LTplus-AG/ifc-lite/commit/0c5640e3641873eebe9e8e18f28646b567a4386b), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`3a74eed`](https://github.com/LTplus-AG/ifc-lite/commit/3a74eedb44e682aa5f5d335bcae23379701eecc7), [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163), [`458fe95`](https://github.com/LTplus-AG/ifc-lite/commit/458fe95c42743ddaf71d7fcf8088d82fe3c1a374), [`6695389`](https://github.com/LTplus-AG/ifc-lite/commit/6695389e7baae81c10979dbb6303bf947c4ecefd), [`740dce5`](https://github.com/LTplus-AG/ifc-lite/commit/740dce51780374d24c180c9386a598a46f1fe9b6), [`94702e2`](https://github.com/LTplus-AG/ifc-lite/commit/94702e2e45b50a632e91a8cf81521d27f28adc7d), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`d3fd6cf`](https://github.com/LTplus-AG/ifc-lite/commit/d3fd6cf8a171b6e632011b9f9b8448aaa3128264), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`58ef165`](https://github.com/LTplus-AG/ifc-lite/commit/58ef16544f60e9087c0c0f8f6816e83a175c0176), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`7db3773`](https://github.com/LTplus-AG/ifc-lite/commit/7db3773cefdbdaebff76fedf9b7170742b4ae3bb), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`56a01ca`](https://github.com/LTplus-AG/ifc-lite/commit/56a01ca2281a9f838264e90c989c20a1ef0e759f), [`af03f23`](https://github.com/LTplus-AG/ifc-lite/commit/af03f239adcbb28ca86c7f7ad0122a0e76297b24), [`659f88e`](https://github.com/LTplus-AG/ifc-lite/commit/659f88edf4078a1004b96ba9b87a070efb24c5bd), [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6c4fe46`](https://github.com/LTplus-AG/ifc-lite/commit/6c4fe46f301ec2f471a2971c93c62f56c1f5b84d), [`c1e379c`](https://github.com/LTplus-AG/ifc-lite/commit/c1e379ca5e84d51922c95dcc382cfe2fb321c786), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`c9fe4ec`](https://github.com/LTplus-AG/ifc-lite/commit/c9fe4ec0d0d5634a9a9994cd8bfcc2a0cfd533b4), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`c20a82a`](https://github.com/LTplus-AG/ifc-lite/commit/c20a82a81b9596dc4535cc7270335ad579671e05), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`ff0f5c9`](https://github.com/LTplus-AG/ifc-lite/commit/ff0f5c9ad24674833ca060230cb32326d76b0f9c), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`ec70aef`](https://github.com/LTplus-AG/ifc-lite/commit/ec70aef9636596560556aaedd080d3356950f459), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`1d8f054`](https://github.com/LTplus-AG/ifc-lite/commit/1d8f054844d6eb59e4da9adbaa662cc58c2f91c6), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`7520fa2`](https://github.com/LTplus-AG/ifc-lite/commit/7520fa24bea0ed73a3b4fd7097dd2561f789fd53), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`e672bf7`](https://github.com/LTplus-AG/ifc-lite/commit/e672bf705a502b4d084696599599a33aba0a652b), [`f3244ee`](https://github.com/LTplus-AG/ifc-lite/commit/f3244eef1d3800999cfe5e9100f47f40bc48bb73), [`112aa12`](https://github.com/LTplus-AG/ifc-lite/commit/112aa12e48555b55c2a87f6ffd7a3569634ff7bb), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096), [`957453a`](https://github.com/LTplus-AG/ifc-lite/commit/957453a1779d2bc1db82e68cc3f283a79943fd44), [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`231419c`](https://github.com/LTplus-AG/ifc-lite/commit/231419c929e23abc12f7dcaa51d9ececb46e8e7e), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4c5d2f2`](https://github.com/LTplus-AG/ifc-lite/commit/4c5d2f2f3ed82b5bc31ac3962e24774eaf78ea37), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`d3a2665`](https://github.com/LTplus-AG/ifc-lite/commit/d3a2665aa25f49afc9be585d3c78bcd807401cd7), [`e09e13c`](https://github.com/LTplus-AG/ifc-lite/commit/e09e13cc410ed58fcf11538dc2c42e5ec1b0f552), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1), [`e8e2c7d`](https://github.com/LTplus-AG/ifc-lite/commit/e8e2c7d5c88d611740bddd389e6c308452022b71), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`df24f99`](https://github.com/LTplus-AG/ifc-lite/commit/df24f997e1c722a090b1f3b6a4bb5b8bd2d10844), [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`45c174c`](https://github.com/LTplus-AG/ifc-lite/commit/45c174cbaa8011887b2a068e1083bf55421914e0), [`1e42db6`](https://github.com/LTplus-AG/ifc-lite/commit/1e42db6eef35dc95a3188551244d4a05306c7ae7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`2b10da6`](https://github.com/LTplus-AG/ifc-lite/commit/2b10da6a206f1349ebd7b6cf93fabb71f39756cf), [`36ebc4b`](https://github.com/LTplus-AG/ifc-lite/commit/36ebc4be6102bf0d04b41fc1fbdf2488a8b65c78), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`47c2a04`](https://github.com/LTplus-AG/ifc-lite/commit/47c2a04d2b9a9abbcdca350e74abc392a1895ffe), [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`17acdf0`](https://github.com/LTplus-AG/ifc-lite/commit/17acdf0766431718ea3a2bf6011abfdd08397490), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0df3cc`](https://github.com/LTplus-AG/ifc-lite/commit/e0df3cc5f359b877100fc4d32dc06ac7d7325ce4), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`671d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/671d9a4b4d180321fdf04d5c2f0458580904102f), [`b1bb697`](https://github.com/LTplus-AG/ifc-lite/commit/b1bb697b12eb949869c508bc1a1b80942ec0d1b6), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`b90f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/b90f3d3448760e41691335a10a5c21aab4c3688a), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1e519b7`](https://github.com/LTplus-AG/ifc-lite/commit/1e519b73eb04006549e034437aab601a177d3be4), [`e1d7173`](https://github.com/LTplus-AG/ifc-lite/commit/e1d71734ab2f5475c0ce0406df3c90fecd466803), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/mutations@7.0.0
  - @ifc-lite/export@12.0.0
  - @ifc-lite/bcf@6.2.3
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/cache@3.9.5
  - @ifc-lite/clash@4.0.4
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/create@11.0.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/drawing-2d@6.3.2
  - @ifc-lite/lens@2.2.5
  - @ifc-lite/encoding@2.6.1
  - @ifc-lite/ids@5.1.2
  - @ifc-lite/ids-authoring@0.4.8
  - @ifc-lite/rules@0.10.1
  - @ifc-lite/lists@3.6.2
  - @ifc-lite/query@3.1.2
  - @ifc-lite/geo@0.4.2
  - @ifc-lite/georef-check@0.5.2

## 13.3.0

### Minor Changes

- [#15333](https://github.com/LTplus-AG/ifc-lite/pull/15333) [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07) Thanks [@louistrue](https://github.com/louistrue)! - Add phone-ready USDZ (`.usdz`) export across `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`, `@ifc-lite/mcp`, and the viewer's USD export dialog: uncompressed 64-byte-aligned OpenUSD archives with Y-up / centimetres or metres conversion, origin centering (including instanced prototypes while excluding guide meshes), and embedded PNG/JPEG surface textures.

### Patch Changes

- [#15338](https://github.com/LTplus-AG/ifc-lite/pull/15338) [`3cfe0c5`](https://github.com/LTplus-AG/ifc-lite/commit/3cfe0c5d96272b089541044d1886e7db72e19f72) Thanks [@louistrue](https://github.com/louistrue)! - Defer DuckDB integration, STEP map-unit schema lookup, and EPSG catalog loading so non-georeferenced cold model opens avoid unnecessary chunk downloads.

- [#15414](https://github.com/LTplus-AG/ifc-lite/pull/15414) [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff) Thanks [@louistrue](https://github.com/louistrue)! - **Note for existing files:** If a file declares a length unit (such as millimetres) without declaring an area or volume unit, any area or volume quantities written into it by an earlier version of ifc-lite were stored in `m²` and `m³` and will now appear far too small (for example, `38.7 m²` read as `38.7 mm²`). Write those quantities again so they are saved in the derived unit.
  
  When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare ([#14995](https://github.com/LTplus-AG/ifc-lite/issues/14995)).
  
  In copy, Duplicate, array, copy to storeys, and assistant preview, refusing an element in a file whose declared length unit cannot be read (or a shared model with unknown units) now reports the unit refusal instead of claiming the element has no placement to copy from.
- Updated dependencies [[`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39), [`614de15`](https://github.com/LTplus-AG/ifc-lite/commit/614de15fef6580f1504ecaf301e6be14433326ef), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6ef634e`](https://github.com/LTplus-AG/ifc-lite/commit/6ef634eae6d44c1caa7d9b2e8cef741e9223cad1), [`083c7b3`](https://github.com/LTplus-AG/ifc-lite/commit/083c7b353559a76c407b7fac9be86c0be4d8fa5c), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`3cfe0c5`](https://github.com/LTplus-AG/ifc-lite/commit/3cfe0c5d96272b089541044d1886e7db72e19f72), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528), [`5680b61`](https://github.com/LTplus-AG/ifc-lite/commit/5680b61237effa2792d59e8c5a05fa7e665b3f02), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`db36709`](https://github.com/LTplus-AG/ifc-lite/commit/db3670920185eef734be2366c3db340698a3f1f8), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d), [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07), [`084ad84`](https://github.com/LTplus-AG/ifc-lite/commit/084ad844fcf94142d7bd1db7fb1278f5df629553)]:
  - @ifc-lite/data@7.5.1
  - @ifc-lite/mutations@6.1.0
  - @ifc-lite/create@10.0.1
  - @ifc-lite/export@11.1.0
  - @ifc-lite/drawing-2d@6.3.1
  - @ifc-lite/parser@11.8.1
  - @ifc-lite/rules@0.10.0
  - @ifc-lite/query@3.1.1
  - @ifc-lite/geometry@12.1.1
  - @ifc-lite/ids@5.1.1
  - @ifc-lite/ids-authoring@0.4.7
  - @ifc-lite/lists@3.6.1
  - @ifc-lite/lens@2.2.4

## 13.2.0

### Minor Changes

- [#15270](https://github.com/LTplus-AG/ifc-lite/pull/15270) [`eb600ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb600ceb1e40fc90aaf8820c160ac1c99dc91066) Thanks [@louistrue](https://github.com/louistrue)! - Add AGS 4 ground investigation to IFC4X3 conversion (`parseAgs4`, `ags4ToIfc`, `IfcCreator.geotechnical()`, `bim.create.fromAgs4` / `bim.create.parseAgs4`, and `ifc-lite convert <file.ags>`). Reads AGS 4 boreholes (`LOCA`/`HDIA`), geological layers (`GEOL`), samples (`SAMP`), in-situ and lab tests (`ISPT`, `LNMC`, `LLPL`, `LDEN`, `TRIG`, `TRIT`, `GCHM`, `SCPT`, `IVAN`), water levels (`WSTG`, `WSTD`, `MONG`, `MOND`), and `UNIT`/`TYPE`/`ABBR` rows; writes IFC4X3 `IfcBorehole` and `IfcGeotechnicalStratum` entities with geometry, materials, property sets, base quantities, `IfcProjectedCRS` + `IfcMapConversion` georeferencing, spatial/aggregation links, explicit input limits, and complete unused-group reporting.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - An export to IFC2X3 or IFC4 leaves out `IfcQuantityNumber`, which exists from IFC4X3 on, and says so.
  
  Such a record made the file invalid. This covers quantities added or changed in the session and the conversion of an IFC4X3 file, for elements and types, alone and in a merge. The warning names the set, the quantity, the element and the value. A set that has nothing else in it is left out too. Export to IFC4X3 to keep these quantities.
  
  The warnings of an export now reach the person who runs it: `ifc-lite export` prints them, the viewer shows a notice for scripts that export, and the SDK passes them to the new option `onWarnings` of `bim.export.ifc`, or prints them if it is not set.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps the unit of a value it writes again ([#14672](https://github.com/LTplus-AG/ifc-lite/issues/14672)). In a metre project, 30 mm could be saved as `30.` without a unit and read as 30 m.
  
  - Editing one quantity no longer drops the units of the other quantities in its set. A copy or a split piece of an element with an edited set keeps its units too.
  - A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`), by name (`MILLIMETRE`) or by its record in the file (`#` and the record number). A unit of the file with that kind and size is reused, otherwise one is added.
  - Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. One case, in the export guide, still stops it.
  - A value still loses a unit that is unknown, ambiguous, deleted or of another kind, and a quantity its unit when it changes its kind, but the export now says so.
  
  The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file return them as `warnings`. The viewer shows them after an export.
  
  `@ifc-lite/parser` adds `standardUnit`, `readFileUnits`, `findFileUnit` and `unitNameStatesScale`. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.

- [#14637](https://github.com/LTplus-AG/ifc-lite/pull/14637) [`fac36fe`](https://github.com/LTplus-AG/ifc-lite/commit/fac36fe8cccce6c77f1dcddf477e197014d97996) Thanks [@louistrue](https://github.com/louistrue)! - `loadDeliveryRecipe` and `runDeliveryRecipe` take an optional last argument `readText`, for a host that opens the recipe, IDS and rules files itself. Without it they read the files as before.

- [#15324](https://github.com/LTplus-AG/ifc-lite/pull/15324) [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e) Thanks [@louistrue](https://github.com/louistrue)! - Add the `@ifc-lite/sdk/headless/read` entry point for read-only headless queries, model statistics, georeferencing reads, and asynchronous structural validation without loading authoring, export, or geometry modules, and defer IDS, rules, and cache loading in delivery checks until those checks run.

### Patch Changes

- [#15140](https://github.com/LTplus-AG/ifc-lite/pull/15140) [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a) Thanks [@louistrue](https://github.com/louistrue)! - Deleting only the relationship between an opening and its wall now also deletes the opening, as the Rust writer does.
  
  IFC requires each opening, projection and surface feature to belong to an element, so the file was not valid with the relationship alone gone. The feature now goes with its last `IfcRelVoidsElement`, `IfcRelProjectsElement` or `IfcRelAdheresToElement`, and stays while another element still has it. A door or window in the opening stays where it is. One undo brings everything back, and the viewer takes the feature out of the 3D view and the tree ([#14854](https://github.com/LTplus-AG/ifc-lite/issues/14854)).
  
  Deleting an element that has thousands of such features, such as the markings of a road, no longer takes time that grows with the square of their number. A malformed relationship that names another element, such as a wall, as the opening no longer deletes that element.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an element now also deletes the projections and surface features attached to it.
  
  An opening already went with its wall, but a projection (`IfcRelProjectsElement`) and a surface feature such as a road marking (`IfcRelAdheresToElement`) stayed in the model without the host that IFC requires. They now go with it, with their own shape and placement, and undo brings them all back. A feature that another element also has stays, which is new for openings too. In a file older than IFC4X3, whose schema has no `IfcRelAdheresToElement`, surface features stay. This covers `bim.store.removeEntity`, the MCP `entity_delete` tool, the CLI and the delete in the viewer, where they also leave the 3D view and the tree ([#14626](https://github.com/LTplus-AG/ifc-lite/issues/14626)).
  
  `@ifc-lite/export/step-records` exports `HOST_FEATURE_RELATIONS`, the relationships that tie such a feature to its host.

- [#15373](https://github.com/LTplus-AG/ifc-lite/pull/15373) [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067) Thanks [@louistrue](https://github.com/louistrue)! - Filters and rules by a property stay fast on a STEP model after an element was selected or edited. `MutablePropertyView.getForEntity` takes a test of set names as the option `asked` and returns only the sets it accepts, with all edits applied. An on-demand property reader registered with `setOnDemandExtractor(extractor, { readsByName: true })` gets the test and need not read the others; the type for it is `NamedPropertyExtractor`. Any other reader is called as before. `extractPropertiesOnDemand` in `@ifc-lite/parser` takes the same option after the occurrence and does not decode the members of sets it refuses. `ownPropertySetsFor` in `@ifc-lite/rules` takes it as well and hands it to the view, if there is one. Without the test both work as before. Sets inherited from a type are still decoded in full.

- [#15231](https://github.com/LTplus-AG/ifc-lite/pull/15231) [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b) Thanks [@louistrue](https://github.com/louistrue)! - A model whose map conversion states only one of `XAxisAbscissa` and `XAxisOrdinate` is now shown without rotation everywhere ([#14849](https://github.com/LTplus-AG/ifc-lite/issues/14849)).
  
  - IFC gives neither value a default, so one alone says nothing about the rotation. The parser already read it that way; the viewer's map, sun, DXF export, point cloud alignment and placement tools, and the IFCX export, filled in the missing value and turned the model, by up to 180°.
  - Moving a model without turning it no longer writes a rotation the file did not state.
  - `@ifc-lite/parser` exports `mapAxisPair`, the rule itself.
  - The georeferencing check also reports a lone `XAxisAbscissa` of -1, which other software may read as a half turn.

- [#15078](https://github.com/LTplus-AG/ifc-lite/pull/15078) [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. This also holds for the quantity sets a type names itself, and for a session that reads only the file.
  
  What cannot be written is named, and nothing else is lost with it. A quantity without a value is left out and named; before, the file said 0. An unreadable quantity set costs only its own quantities. After an edit of a project unit, only the quantities that depend on this unit can be left out. `readCurrentProjectUnits`, asked for some unit types only, no longer fails because a unit of another type was deleted.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.
  
  A quantity that the session measured again after an edit of the shape keeps its size, also where its number equals the one of the file or the user typed over it. `QuantityBaseRevision` therefore has two new optional fields, which `refreshedBaseQuantitySets` fills: `globalId` of the set, and `measured`, the names of the quantities measured from the shape. Where it stays open which values were measured, a quantity is named instead of written with a guessed size.
  
  SDK, CLI and MCP sessions read an edited quantity record too, for elements and types. `bim.quantities()` returned the value of the file before.

- [#15202](https://github.com/LTplus-AG/ifc-lite/pull/15202) [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6) Thanks [@louistrue](https://github.com/louistrue)! - A replayed detach that names a predefined property set, such as `IfcDoorLiningProperties`, is no longer counted as a change. Such a set stays on its element, but `getEffectiveChanges()` listed it as deleted on ordinary elements, and `hasPendingChanges()`, `hasChanges()` and `getPendingWriteGroupCount()` counted it everywhere. A detach of an ordinary set is still reported, also where no reader lists that set. What a set is now decides, also when the session changed its class.
  
  `extractPredefinedPropertySetRefs` in `@ifc-lite/parser` returns the GlobalId and record number of each predefined set beside its name. A lookup for `MutablePropertyView.setPredefinedSetNames` may now return these instead of names. With names only, a detach on an ordinary element is still counted, because a name does not say which set is meant.

- [#15283](https://github.com/LTplus-AG/ifc-lite/pull/15283) [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf) Thanks [@louistrue](https://github.com/louistrue)! - Filtering elements by a property or quantity in `bim.query().where()` and `EntityQuery.whereProperty()` is much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets it asks for. `@ifc-lite/parser` exports the reader for this as `createNamedSetReader`. A filter no longer warns about damaged or too deeply nested values in a set that it does not ask for.

- [#15148](https://github.com/LTplus-AG/ifc-lite/pull/15148) [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9) Thanks [@louistrue](https://github.com/louistrue)! - A created element that is renamed to text such as `*`, or `#` and a number, reads back with that name from `bim.entity()`. The name was empty until the model was saved and opened again ([#14669](https://github.com/LTplus-AG/ifc-lite/issues/14669)).

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - Lengths written to a model that was joined through a shared room are now in the unit of the shared file: 3 m is 3000 in a millimetre file, and no longer 3. If the file's length unit is not known or cannot be read, nothing that needs it is written, and the message says why.

- [#14752](https://github.com/LTplus-AG/ifc-lite/pull/14752) [`48ca409`](https://github.com/LTplus-AG/ifc-lite/commit/48ca4095f4708bd3c4e5c1417140e2b8a30c42fa) Thanks [@louistrue](https://github.com/louistrue)! - The documentation of `model:loaded` now says when it is sent: once per model, when its data can be read. Until then, calls that read or change model data can throw.

- [#15283](https://github.com/LTplus-AG/ifc-lite/pull/15283) [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf) Thanks [@louistrue](https://github.com/louistrue)! - Counting, paging and listing elements with `bim.query()` is much faster on large models, and finding the container or the storey of an element is faster too.

- [#15046](https://github.com/LTplus-AG/ifc-lite/pull/15046) [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf) Thanks [@louistrue](https://github.com/louistrue)! - Renaming an element to `*` saves the name as text; it was written as the STEP token for a derived value. A created element whose name is marked as text with `{ literal: ... }`, such as a name that looks like a record reference (`#` and a number), now reads back with that name before the export too.

- [#15169](https://github.com/LTplus-AG/ifc-lite/pull/15169) [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878) Thanks [@louistrue](https://github.com/louistrue)! - After an edit of a type object's own quantity, the properties card shows the unit that the export writes ([#14775](https://github.com/LTplus-AG/ifc-lite/issues/14775)). It used to say that all quantities of the type were unavailable if the edit named a unit outside the project's unit assignment (by its record number, or a unit only the file defines), an unknown unit, or a unit of another kind, and also if the quantity changed its kind.
  
  - A unit the export cannot write, such as `furlong`, or `mm` on an area, leaves only that quantity without a unit (`explicitUnitUnresolved`). The other quantities stay visible, and calculations leave out that one.
  - After a change of kind without a new unit, the quantity reads in the project's unit, as in the saved file.
  - `bim.typeProperties()` in `@ifc-lite/sdk` now returns the unit of a type's quantity (`explicitUnit`, `explicitUnitSiScale`, `explicitUnitUnresolved`), as `bim.quantities()` does. The JSON output of the CLI (`props`, `query --type-props`) and of the MCP server shows it too.
  
  The card and the saved file now also agree after edits of the unit records, the project's units or the whole set. This changes what the export writes in these cases:
  
  - The project's length unit was renamed or resized in the session, or the project got another unit assignment. An edit that names a unit now gets the unit that has this name at the time of export. Before, `35 SPAN` could be saved in a unit that is now called `HAND`.
  - A unit was turned into another class or added in the session, and two units of the file have the size an edit names. The one that comes first in the file is taken, on the card too. Files whose units were not edited give the same unit as before.
  - A type's set was deleted and made again under the same name. The export stopped with an error, now it writes the new set.
  
  On the card, a set written with `createQuantitySet` shows its new values and units, a set taken off by its `GlobalId` no longer shows, and a deleted unit does not hide the type's quantities once an edit has replaced it. If an edit names the unit the project had before and no record of it is left, the export stops as before, and the card shows that one quantity as unresolved.
  
  A type quantity whose unit has no size in the file itself (`IfcContextDependentUnit`) still makes all quantities of that type unavailable while a session is open.
  
  `@ifc-lite/parser` adds `unitChoices`, which finds the unit a name stands for in a file, with `quantityUnitNeed`, `editedQuantityUnit` and `editsInSets`. The export and the properties card both use them, so they cannot differ.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - Adding or copying an element is now refused when the file declares a length unit that cannot be read. When you add an element, the message names the length unit. When you copy one, the message says that the element has no placement to copy from. Until now the lengths were written as if the file were in metres. A file that declares no length unit is still in metres.
  
  **Breaking for `@ifc-lite/create`:** functions that need the length unit of an opened model now throw for such a file, for example `resolveSpatialAnchor` and `resolveDuplicateSource`. The result of `resolveAuthoringAnchor` throws when its `lengthUnitScale` is read. If your code opens files from others, catch the error and show its message. To edit such a file, correct its length unit first and open it again.
  
  In `@ifc-lite/sdk`, the `bim.store` methods that add or copy an element now refuse such a file in the same way, with the same messages.

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - A project unit that the file declares but that cannot be read is no longer taken for metres, square metres, cubic metres or kilograms. The same goes for an area or volume unit that the file leaves out next to a length unit that cannot be read. A list gives such numbers without a unit. Where its column has a known unit, or a quantity has an unreadable unit of its own, the list shows the number as `3000 ?` and leaves it out of sums, with a notice. A rule with a bound in SI on such a value, and a list condition on a number shown as `3000 ?`, stop with a message that names the value instead of passing or failing on the bare number. A list condition on a number in the project's unit still compares the numbers as the file has them. Comparing two models reports the same number in a known and in an unknown unit as a change, and shows the unit. Material volumes, zone volumes, densities and the totals of `stats` leave such values out and say so. Base quantities of drawn walls, slabs and beams are not written in a unit that is not known. A property that was copied with an element keeps the size of its unit in such rules. The parser adds `fileUnitByName`, `projectUnitSiScale`, `scaledQuantityValue` and `ProjectUnits.isOmitted`, and `quantitySiScale` answers `NaN` in this case.
- Updated dependencies [[`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1), [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`eb600ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb600ceb1e40fc90aaf8820c160ac1c99dc91066), [`a15b6cb`](https://github.com/LTplus-AG/ifc-lite/commit/a15b6cb4f1ada9a8650c9b21a0c6b12b7eb1ce62), [`fce2033`](https://github.com/LTplus-AG/ifc-lite/commit/fce20337a004e60845eca33eae3fae7aaeb73153), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`bf69a6c`](https://github.com/LTplus-AG/ifc-lite/commit/bf69a6c79b8318d965ac8abf3c2fbb9e0e0b52bb), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`536d9e2`](https://github.com/LTplus-AG/ifc-lite/commit/536d9e2b09d6ad5b509bf7a7edd290e674396cb4), [`7c36e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7c36e6b62b8364b529535c97a406f7e4b176a5fb), [`147b7b1`](https://github.com/LTplus-AG/ifc-lite/commit/147b7b1bc0a2dbf1b5bbc912f8e14bb78d4a583b), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`0847da9`](https://github.com/LTplus-AG/ifc-lite/commit/0847da9ac2c863aea6dc478c1e1a784b986daab7), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`d6a0144`](https://github.com/LTplus-AG/ifc-lite/commit/d6a01442799d73da299dafa02b6319a0c0690f11), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`b057848`](https://github.com/LTplus-AG/ifc-lite/commit/b05784870eef53ddbab4a827e88f6f35e98717c7), [`3203f2c`](https://github.com/LTplus-AG/ifc-lite/commit/3203f2c14a696aba24b4a766f2cd384c53b336d7), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be), [`3b4e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/3b4e7d92d4cd02eafd33e27eed855c889007fe7b), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`48ca409`](https://github.com/LTplus-AG/ifc-lite/commit/48ca4095f4708bd3c4e5c1417140e2b8a30c42fa), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`43dd4c7`](https://github.com/LTplus-AG/ifc-lite/commit/43dd4c70c4b735f1d8003a3031737a51a24acc29), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba91ba6`](https://github.com/LTplus-AG/ifc-lite/commit/ba91ba6033565a2fe85ba10b574324039de414b8), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`b2fbbb9`](https://github.com/LTplus-AG/ifc-lite/commit/b2fbbb91476b3cd629d129e29355133dc9045878), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`f0526e8`](https://github.com/LTplus-AG/ifc-lite/commit/f0526e86d4d225a5b19d576fae776b4fec234c8f), [`2c264ea`](https://github.com/LTplus-AG/ifc-lite/commit/2c264ea4ebc57f12c15b1fc6516b239c5767a10e), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`3b0854a`](https://github.com/LTplus-AG/ifc-lite/commit/3b0854aab0df4ef5e4962c0d5dea984428ec72ab), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`3b4e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/3b4e7d92d4cd02eafd33e27eed855c889007fe7b), [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3), [`335167a`](https://github.com/LTplus-AG/ifc-lite/commit/335167a3690fbf47868981fa30bd9fdc58f7a660), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`f088688`](https://github.com/LTplus-AG/ifc-lite/commit/f088688ca67967c17b632277ecb579c844c01c42), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`442f74c`](https://github.com/LTplus-AG/ifc-lite/commit/442f74cf0671a6285ba8a90ca183f2cf5382f350), [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`f661f4c`](https://github.com/LTplus-AG/ifc-lite/commit/f661f4c856a08bdde513de960e1bd40855b639c5), [`0f48367`](https://github.com/LTplus-AG/ifc-lite/commit/0f48367f2333bb0c291ef5da864375619fb00847), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/mutations@6.0.0
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/export@11.0.0
  - @ifc-lite/create@10.0.0
  - @ifc-lite/bcf@6.2.2
  - @ifc-lite/clash@4.0.3
  - @ifc-lite/geometry@12.1.0
  - @ifc-lite/drawing-2d@6.3.0
  - @ifc-lite/rules@0.9.0
  - @ifc-lite/geo@0.4.1
  - @ifc-lite/georef-check@0.5.1
  - @ifc-lite/cache@3.9.4
  - @ifc-lite/ids@5.1.0
  - @ifc-lite/ids-authoring@0.4.6
  - @ifc-lite/query@3.1.0
  - @ifc-lite/lists@3.6.0
  - @ifc-lite/lens@2.2.3

## 13.1.0

### Minor Changes

- [#14611](https://github.com/LTplus-AG/ifc-lite/pull/14611) [`848a551`](https://github.com/LTplus-AG/ifc-lite/commit/848a551853995e747e9df92df6fe4df7645acb65) Thanks [@louistrue](https://github.com/louistrue)! - The georeferencing check warns about an EPSG code that is not in the bundled copy of the EPSG register (`CRS_CODE_NOT_LISTED`) instead of saying "No problems found". `CrsCatalog` has an optional `isRegister` flag; without it, a missing code is not reported.

### Patch Changes

- [#14710](https://github.com/LTplus-AG/ifc-lite/pull/14710) [`baf8747`](https://github.com/LTplus-AG/ifc-lite/commit/baf8747b57b9ddd3bdc294f2fae25e9933adc929) Thanks [@louistrue](https://github.com/louistrue)! - Nothing changes for users: `@ifc-lite/sdk` exports the same names and types as before. Internally, the entry file is now split by topic.
- Updated dependencies [[`c60805f`](https://github.com/LTplus-AG/ifc-lite/commit/c60805f608389bcb040bac2029cb7afd0cc7fd6e), [`c3cd210`](https://github.com/LTplus-AG/ifc-lite/commit/c3cd210a18dff47eeaac6f8780b0cbaa08e19000), [`0709363`](https://github.com/LTplus-AG/ifc-lite/commit/0709363622ed58c60469de554cf2586c5e3680eb), [`b83225c`](https://github.com/LTplus-AG/ifc-lite/commit/b83225c82750bd37ad829754ae5c6ccdeefecd6d), [`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`848a551`](https://github.com/LTplus-AG/ifc-lite/commit/848a551853995e747e9df92df6fe4df7645acb65), [`b851dac`](https://github.com/LTplus-AG/ifc-lite/commit/b851dac810a39147b296e44e4494057799ebd0b1), [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff), [`72406e2`](https://github.com/LTplus-AG/ifc-lite/commit/72406e20ced15ef280a66a0f99b562ca656c6237), [`c7e8937`](https://github.com/LTplus-AG/ifc-lite/commit/c7e8937f3d954f5d0f9db2a9b6603bf7fb7e9eb0), [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950), [`050c929`](https://github.com/LTplus-AG/ifc-lite/commit/050c929e7366487f6e65f4e73194ffe37eab2b8f), [`a8a673c`](https://github.com/LTplus-AG/ifc-lite/commit/a8a673cb53dd0650ff84532d005e98ad7e90729b)]:
  - @ifc-lite/create@9.0.0
  - @ifc-lite/data@7.4.2
  - @ifc-lite/georef-check@0.5.0
  - @ifc-lite/geometry@12.0.1
  - @ifc-lite/mutations@5.4.0
  - @ifc-lite/parser@11.7.0
  - @ifc-lite/export@10.0.1
  - @ifc-lite/ids@5.0.3
  - @ifc-lite/ids-authoring@0.4.5
  - @ifc-lite/lists@3.5.2
  - @ifc-lite/rules@0.8.20

## 13.0.1

### Patch Changes

- [#14510](https://github.com/LTplus-AG/ifc-lite/pull/14510) [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts, most of them in favour of the checks that already run. No behaviour change.
- Updated dependencies [[`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e), [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c), [`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`39fd8b6`](https://github.com/LTplus-AG/ifc-lite/commit/39fd8b6056d4401af986fd943695449981954130), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`9034a2f`](https://github.com/LTplus-AG/ifc-lite/commit/9034a2f172ec5024d21ff11839d1eb26d0c29c4f), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29), [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/mutations@5.3.0
  - @ifc-lite/cache@3.9.3
  - @ifc-lite/ids-authoring@0.4.4
  - @ifc-lite/clash@4.0.2
  - @ifc-lite/create@8.0.0
  - @ifc-lite/export@10.0.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/geo@0.4.0
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/geometry@12.0.0
  - @ifc-lite/encoding@2.6.0
  - @ifc-lite/rules@0.8.19
  - @ifc-lite/ids@5.0.2
  - @ifc-lite/lists@3.5.1
  - @ifc-lite/drawing-2d@6.2.1
  - @ifc-lite/query@3.0.1

## 13.0.0

### Major Changes

- [#14477](https://github.com/LTplus-AG/ifc-lite/pull/14477) [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29) Thanks [@louistrue](https://github.com/louistrue)! - An edit can no longer give a room in a space plate more than 16,384 corners ([#14200](https://github.com/LTplus-AG/ifc-lite/issues/14200)). A call that would do so now throws an error whose `name` is `TooManyVertices`, and the plate stays as it was:
  
  - `@ifc-lite/wasm`: `SpacePlateHandle.addFace`, `splitEdge`, `mergeFaces` and `removeEdge`.
  - `@ifc-lite/create`: `applyLayoutOp`, for `split` and `remove`. `storeyFootprintFaceInStore`, when the storey's rooms, merged into one outline, have more corners than that; leftover inner walls count too.
  - `@ifc-lite/sdk`: `roomCommand`, for `footprint` and `edit`, now rejects in the same cases.
  
  These calls used to return for such a room, so handle the error: check `error.name === 'TooManyVertices'`, keep the plate, and tell the user to simplify the outline or to keep the wall between the two rooms. A room with up to 16,384 corners stays valid, but a `split` adds a corner for each end that lies on a wall between two corners. A room with 16,383 or 16,384 corners can therefore not be cut from one such point to another.
  
  In Rust, `SpacePlate::add_face`, `split_edge`, `merge_faces` and `remove_edge` return the new variant `EditError::TooManyVertices`. Add it to any exhaustive `match` on `EditError`.
  
  The viewer names the reason in the user's language when it refuses a layout edit or a footprint because of this limit.

- [#14370](https://github.com/LTplus-AG/ifc-lite/pull/14370) [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82) Thanks [@louistrue](https://github.com/louistrue)! - CLI users should pass a supported target to `convert --schema`. For `export --format ifc`, `export --format step`, and `merge`, omit `--schema` to use the default. All four commands exit with status 1 before writing output if the explicit schema is blank or unrecognized.
  
  For SDK and export package callers, omit `schema` when you do not need a specific target. Validate explicit targets with `validateStepTargetSchema` from `@ifc-lite/data` and handle errors before starting an export.
  
  For WASM callers, omit a target by passing the empty string to `exportStep` or `exportMerged`. Handle exceptions for unsupported nonempty targets, including whitespace-only strings.
  
  Accept revision identifiers in typed export options. Native IFCX conversion honors requested IFC4 revisions and supports a validated `nativeSchema` fallback for mixed inputs.
  
  Fail closed on unsupported explicit STEP export target schemas before producing any output across both Rust/WASM and TypeScript surfaces:
  
  - `@ifc-lite/data`: export `validateStepTargetSchema` (the TypeScript twin of Rust `file_schema::validate_target_schema` backed by `SchemaFamily::of_file_schema`) and make `fileSchemaIdentifier` ASCII-case-insensitive on `IFC4X3`.
  - `@ifc-lite/wasm` & Rust `ifc-lite-export`: validate explicit target schemas before allocating buffers or writing bytes across `exportStep` / `exportMerged` and all `export_step*`, `export_step_with_log*`, `export_step_json`, and `export_merged*` entry points.
  - `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`: enforce the same runtime validation on `StepExporter` (`export`, `exportAsync`, `exportPropertiesOnly`), `exportToStep`, `MergedExporter` (`export`, `exportAsync`, `exportBlobAsync`), `exportIfcxToStep`, `bim.export.ifc` (headless and viewer backends), and CLI `export --format ifc|step --schema`, `convert --schema`, and `merge --schema`.
  
  Passing an unrecognized or blank explicit target schema now throws before producing output instead of falling back to `IFC4` (or silently ignoring the target). Implicit re-exports (`undefined` / `None` / `""` on the WASM ABI) continue to preserve the exact source `FILE_SCHEMA`, and supported families, standard `_ADD`/`_TC`/`_RC` revisions (including `IFC4X3_ADD2`), `IFC5`, and IFC 4.4 draft round-trip contracts are preserved.

### Minor Changes

- [#14356](https://github.com/LTplus-AG/ifc-lite/pull/14356) [`a73b8d0`](https://github.com/LTplus-AG/ifc-lite/commit/a73b8d0dce4640692d8ec2751c86dd0461d766ab) Thanks [@louistrue](https://github.com/louistrue)! - Preserve prior property values, value types, IFC datatypes, and unit references when undoing type-changing single-property updates in live MCP sessions.
  
  MCP `entity_set_property`, `mutation_batch`, and `script_run_mutate` now record single-property updates through `recordCompoundMutation` (with an explicit `{ recordPropertyUndo: true }` opt-in on `createHeadlessMutateAdapter` so CLI, flow, and non-undoable bulk writes keep zero compound retention overhead). Live-session undo losslessly restores the prior overlay entry — removing it on return to an untouched base property so STEP export reuses the original source atom (including IFC unit references) verbatim. Breaking in `@ifc-lite/mcp` (`0.x` minor): unrecorded or serialized-overlay raw `UPDATE_PROPERTY` replay now fails closed with `INVALID_INPUT` on incompatible non-null value/type pairs instead of silently corrupting exports (absent `null` prior values remain revertible across all property types, and `Logical` preserves `IFCLOGICAL(.U.)`).

### Patch Changes

- [#14354](https://github.com/LTplus-AG/ifc-lite/pull/14354) [`0b69a20`](https://github.com/LTplus-AG/ifc-lite/commit/0b69a2023495981499b874a19c8129bfaf782108) Thanks [@louistrue](https://github.com/louistrue)! - Honor `{ includeMutations: false }` in headless `bim.export.ifc()` so pending properties, quantities, attributes, entity creations/deletions/retypes, styles, and georeferencing edits are excluded from the exported STEP without modifying or losing pending session state.

- [#14436](https://github.com/LTplus-AG/ifc-lite/pull/14436) [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373) Thanks [@louistrue](https://github.com/louistrue)! - Replace double type casts in the entity index, parser worker, structural geometry and georeferencing update code with checked types. Behaviour is unchanged.
- Updated dependencies [[`af7b38c`](https://github.com/LTplus-AG/ifc-lite/commit/af7b38cde93fc52de17ffcaabfb4bb1152c85e2b), [`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`52c495b`](https://github.com/LTplus-AG/ifc-lite/commit/52c495bdfd8b515f263b80722187e631b9780ed2), [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879), [`5337a03`](https://github.com/LTplus-AG/ifc-lite/commit/5337a031e5482b72424e042a1232401fca32f160), [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930), [`8118776`](https://github.com/LTplus-AG/ifc-lite/commit/81187764515bca89ab16a60282dc583a6fe0754b), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`53af6b4`](https://github.com/LTplus-AG/ifc-lite/commit/53af6b4f834af08ed6fb925fea7b6d879df75031), [`beb2f44`](https://github.com/LTplus-AG/ifc-lite/commit/beb2f4407885aa51ba53c0bb9af3f9b50f6966ff), [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a), [`1150105`](https://github.com/LTplus-AG/ifc-lite/commit/11501055d26501c9e135aeffa04f8d6c2bd9837b), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a), [`e4d7904`](https://github.com/LTplus-AG/ifc-lite/commit/e4d790488a9511dcc218608f64c2a40963a8a1f9), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`1df8c9d`](https://github.com/LTplus-AG/ifc-lite/commit/1df8c9d6c78aeaf483d122c4586518af4b7a965a), [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29), [`ddf580f`](https://github.com/LTplus-AG/ifc-lite/commit/ddf580f8b078e59756252315902bd0f9a4479b61), [`d125b19`](https://github.com/LTplus-AG/ifc-lite/commit/d125b1962eded60b0eb22f99de809d6a57c61ee0), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`099359d`](https://github.com/LTplus-AG/ifc-lite/commit/099359d4f316d93b56b61a7a5b45de5a141d4dd7), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4)]:
  - @ifc-lite/a2ui@0.4.0
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/query@3.0.0
  - @ifc-lite/export@9.0.0
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/ids-authoring@0.4.3
  - @ifc-lite/data@7.4.0
  - @ifc-lite/mutations@5.2.0
  - @ifc-lite/cache@3.9.2
  - @ifc-lite/create@7.0.0
  - @ifc-lite/lists@3.5.0
  - @ifc-lite/drawing-2d@6.2.0
  - @ifc-lite/geo@0.3.0
  - @ifc-lite/clash@4.0.1
  - @ifc-lite/ids@5.0.1
  - @ifc-lite/rules@0.8.18

## 12.0.1

### Patch Changes

- Updated dependencies [[`2b83102`](https://github.com/LTplus-AG/ifc-lite/commit/2b83102f4c0e3f4b962526581d5b7c33b083c8ff), [`f5a8117`](https://github.com/LTplus-AG/ifc-lite/commit/f5a8117160f591ac054bbfb74fd0ef85a31b92bc), [`2d56233`](https://github.com/LTplus-AG/ifc-lite/commit/2d5623321da7b4437befe49852b1bf760f8244e8), [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1), [`93970b8`](https://github.com/LTplus-AG/ifc-lite/commit/93970b8b55702b387bee30f41d8b62ab68a8f580), [`ecc7967`](https://github.com/LTplus-AG/ifc-lite/commit/ecc7967c39e8bc8336c742e607111994ac4cec40), [`01859c9`](https://github.com/LTplus-AG/ifc-lite/commit/01859c993d05d98973e7e6569d935eadcbe915b2)]:
  - @ifc-lite/ids@5.0.0
  - @ifc-lite/export@8.0.2
  - @ifc-lite/create@6.4.2
  - @ifc-lite/data@7.3.1
  - @ifc-lite/geometry@11.2.0
  - @ifc-lite/geo@0.2.2
  - @ifc-lite/ids-authoring@0.4.2
  - @ifc-lite/rules@0.8.17
  - @ifc-lite/lists@3.4.2

## 12.0.0

### Major Changes

- [#12518](https://github.com/LTplus-AG/ifc-lite/pull/12518) [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A door or window type's `IfcDoorLiningProperties`, `IfcDoorPanelProperties`,
  `IfcWindowLiningProperties` and `IfcWindowPanelProperties` now read as property
  sets in the property readers (`extractTypePropertiesOnDemand`,
  `extractTypeEntityOwnProperties`), named by their `Name`, as the IDS bridge
  already read them. The new `readPredefinedPropertySet` export is the one reader
  both use. Such a set carries `predefined: true` and is read-only: the viewer
  shows it without an editor, and `MutablePropertyView` (so the SDK's
  `mutate.setProperty` / `deleteProperty` too) refuses an edit, delete or
  re-creation of it with an error, because the export would otherwise write the
  edit as a second `IfcPropertySet` of the same name beside the unchanged record.
  Only sets on types are read; an occurrence's own lining set, assigned through
  `IfcRelDefinesByProperties`, is not.
  
  A named predefined record whose every attribute is unset reads as no set, like
  an empty `IfcPropertySet`, yet it is refused the same way: the new
  `extractPredefinedPropertySetNames` in `@ifc-lite/parser` names it for
  `MutablePropertyView.setPredefinedSetNames`, which the SDK and the viewer wire
  up.
  
  Breaking (`@ifc-lite/mutations`, `@ifc-lite/sdk`): `setProperty`,
  `deleteProperty`, `deletePropertySet` and `createPropertySet` (and the SDK's
  `mutate.setProperty` / `deleteProperty`) now throw on predefined lining and
  panel sets where they used to record an edit that exported as a second,
  same-named `IfcPropertySet`.

- [#12992](https://github.com/LTplus-AG/ifc-lite/pull/12992) [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa) Thanks [@louistrue](https://github.com/louistrue)! - Split non-cold-load WASM subsystems (exporters, LandXML, clash, scan, PDF vector, appearance, and on-demand 2D/topology/room tools) into a lazy secondary bundle (`@ifc-lite/wasm/extras` / `pkg-extras/ifc-lite-extras_bg.wasm`), remove `serde`/`serde-wasm-bindgen` from the core WASM bundle via exhaustive direct `js_sys::Object` diagnostics serializers, and stitch a transparent lazy bridge into `pkg/ifc-lite.{js,d.ts}` so cold IFC loads never fetch or compile `pkg-extras`.
  
  **Breaking change (browsers):** Browser callers invoking extras-backed exports (`export*`, `exportRustArtifact`, `diagnoseGeometry`, `doorTopology`, `ClashSession`, `SpacePlateHandle`, `meshOutline2d`, `splitMeshByZones`, `Contours2D`, LandXML/scan/PDF/appearance helpers) must call `await initExtras()` (or `await processor.ensureExtras()` / `await ensureWasmExtras()` from `@ifc-lite/geometry`) before first use. Calling them before `initExtras()` now throws an actionable error. Node.js 20.19+/22.12+ can initialize extras synchronously on first call when `require(esm)` is enabled and the package files are installed on disk. The `@ifc-lite/cli` / `@ifc-lite/mcp` / `@ifc-lite/sdk` / async `@ifc-lite/export` helpers / `GeometryProcessor.ensureExtras()` work on Node `>=20.0.0`.
  
  The default initializer's `InitOutput` now contains only the core WASM exports. Callers that consume raw extras exports must initialize `@ifc-lite/wasm/extras` directly and use its returned `InitOutput`.
  
  **Breaking change for `@ifc-lite/clash`**
  
  In browsers, `initClashWasm(coreBytes)` now loads the extras WASM from its default asset URL. If your app does not serve the extras asset there, call `await initClashWasm(coreBytes, extrasBytes)` to supply both binaries directly.
  
  **Breaking changes for SDK, CLI, and MCP**
  
  Keep the matching `pkg-extras` files alongside the core runtime when packaging or deploying these tools. The SDK's `analyzeDoorTopology`, `findDoorTopologyRoute`, `analyzeSpatialTopology`, and `findSpatialTopologyRoute` now reject if extras cannot load. CLI exports backed by Rust and MCP export and native room tools also require extras and report a failure if the runtime is unavailable.

### Minor Changes

- [#12514](https://github.com/LTplus-AG/ifc-lite/pull/12514) [`d436691`](https://github.com/LTplus-AG/ifc-lite/commit/d436691397c5dd86fcd8bf0d820da07ab6fdfea1) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `ifc-lite stats` and `model_stats` now convert every area and volume they sum to m2 and m3: by the quantity's own `Unit` when it declares one, else by its owning project's area, volume or length unit (including pending containment edits in live sessions). When a total converts non-SI quantities, `quantities.sourceUnits` (and `materials[].sourceUnits`) record the contributing source units, and the CLI and MCP text summaries state them; a project in square feet prints `9.29 m2 (converted from square foot)` instead of `100 m2`. Distinct quantity members read by the totals whose own `Unit` cannot be read have no known scale: they are left out of the totals and counted in `validation.unresolvedQuantityUnits` (shown in the text output too), rather than summed as written. Models already in SI are unchanged. `QuantityData` gains optional `explicitUnit`, `explicitUnitSiScale`, and `explicitUnitUnresolved`, so a quantity's own unit reaches `bim.quantities()`.

### Patch Changes

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13437](https://github.com/LTplus-AG/ifc-lite/pull/13437) [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#13625](https://github.com/LTplus-AG/ifc-lite/pull/13625) [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete drawing-2d helpers that became unreferenced. The public API surface is unchanged.

- [#13389](https://github.com/LTplus-AG/ifc-lite/pull/13389) [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969) Thanks [@louistrue](https://github.com/louistrue)! - Drop dependencies that nothing imports: `@ifc-lite/spatial` (and a duplicate `@ifc-lite/export` devDependency) from `@ifc-lite/sdk`, `@ifc-lite/cache` from `@ifc-lite/cli`, `@ifc-lite/create` from the viewer HTML package, and unused dev tooling from `@ifc-lite/encoding` and `@ifc-lite/ifcx`. No exports or runtime behaviour change.

- [#12949](https://github.com/LTplus-AG/ifc-lite/pull/12949) [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432) Thanks [@louistrue](https://github.com/louistrue)! - Use the same IFC2X3 georeferencing rules for edited sessions and reopened files. Preserve the site fallback for an unnamed zero conversion, read TargetCRS when the projected CRS name is absent, and refuse overflowing coordinates even when a later duplicate is finite.
  
  Preserve each untouched property record when exporting an edited set with repeated property names.
  
  An IFC2X3 update or replacement can preserve an existing unnamed CRS. Updating or replacing it with all offsets set to zero still requires a CRS name.

- [#12999](https://github.com/LTplus-AG/ifc-lite/pull/12999) [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7) Thanks [@louistrue](https://github.com/louistrue)! - Add an opt-in `lazyIndexes` parse option (default false; `WorkerParser` and `parseColumnar`). Without it every load keeps plain `Map`s exactly as before. With it, pre-pass column parses back `byType` with a lazy columnar `LazyByTypeMap`, borrow SharedArrayBuffer pre-pass columns instead of copying them, and `WorkerParser` requests the `columns-by-type-v1` worker transport, whose on-demand relationship maps arrive as CSR-packed `LazyPackedIdListMap`s. A `keys()` + `get(type)` walk over a `LazyByTypeMap` costs O(entities), not types x entities. Also forward optional pre-interned `typeIndices`/`typeStrings` on `WorkerParser.setEntityIndex`, and avoid eager `byType` bucket materialization in data, SDK, create, and viewer readers.

- [#13641](https://github.com/LTplus-AG/ifc-lite/pull/13641) [`9eb8a85`](https://github.com/LTplus-AG/ifc-lite/commit/9eb8a850a76cd4971ec2e207693941abaa61934d) Thanks [@louistrue](https://github.com/louistrue)! - Remove seven `as unknown as` casts from the georeferencing internals by typing them directly. No behaviour change.

- [#13540](https://github.com/LTplus-AG/ifc-lite/pull/13540) [`6c4592c`](https://github.com/LTplus-AG/ifc-lite/commit/6c4592c09228bb4832037577b2704905a53a2b33) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `types.ts` and `namespaces/bsdd.ts` into focused client, store element parameter, and backend contract modules below the 400-line module budget, and remove the `as unknown as` cast in `dispatchToBackend` with no public API or behavior change.

- [#13725](https://github.com/LTplus-AG/ifc-lite/pull/13725) [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50) Thanks [@louistrue](https://github.com/louistrue)! - Read past comments in a record head (`[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) /* ( */ = IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = /* c */ IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = IFCX /* ( */ (...)`) in six more readers that took the first `(` or the bytes after `=` ([#13707](https://github.com/LTplus-AG/ifc-lite/issues/13707)): the parser's pre-pass type reader (`buildEntityRefsFromIndex`), the SDK's dangling-reference check, the export's opening propagation for hidden walls, `findOuterArgs` (unit rescaling), `parseStepAttributeToken` (merge), and the Rust leading-GlobalId readers. Before, a comment in the head could type a record as `/*`, report a `#N` inside the comment as a dangling reference, drop the openings of a hidden wall, or read a GlobalId-shaped string in the comment as the record's GlobalId. `@ifc-lite/export` now exports `stepArgumentListOpenInBytes`.
- Updated dependencies [[`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62), [`ac6cded`](https://github.com/LTplus-AG/ifc-lite/commit/ac6cdedb24f4adfe88f5f7afaac56a6ee3eaed43), [`e35c982`](https://github.com/LTplus-AG/ifc-lite/commit/e35c982b7e6ccee56a78beec848b3cc0a6a26ab5), [`96c7527`](https://github.com/LTplus-AG/ifc-lite/commit/96c7527f7363b4653df8a796ffaf30ef15d5b2a5), [`5a2a460`](https://github.com/LTplus-AG/ifc-lite/commit/5a2a460b48e0880d212c94e27343fe38ebab4230), [`68de1db`](https://github.com/LTplus-AG/ifc-lite/commit/68de1db6a3ea4dd40cf5e9b06d2a9275eb52749c), [`c3a7141`](https://github.com/LTplus-AG/ifc-lite/commit/c3a7141436100f8f65964314bee2727ac4c6c5ad), [`22f29a5`](https://github.com/LTplus-AG/ifc-lite/commit/22f29a5990c5902ce99e149e397603dd41bb0d12), [`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28), [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035), [`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`3ed793f`](https://github.com/LTplus-AG/ifc-lite/commit/3ed793fe0dd76aa8c4177ce28f63a0e239aebe08), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`9fda95c`](https://github.com/LTplus-AG/ifc-lite/commit/9fda95c0c22e4c272ce9d495c6d41638d41a62e1), [`f962255`](https://github.com/LTplus-AG/ifc-lite/commit/f9622553a354954641a91a927d02a0074b5cf328), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`48ac658`](https://github.com/LTplus-AG/ifc-lite/commit/48ac6582324f151bf67f3c52edb210cb9f728de6), [`b56bd6d`](https://github.com/LTplus-AG/ifc-lite/commit/b56bd6dc142a0a50cfd9ea5a627482ef9722ea97), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`c6107c0`](https://github.com/LTplus-AG/ifc-lite/commit/c6107c0d564bb0e5834583072509ea729bbbbe0f), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`8934d5c`](https://github.com/LTplus-AG/ifc-lite/commit/8934d5c0cb84518e68749503e4ba9f7f1be9405f), [`8e1ba53`](https://github.com/LTplus-AG/ifc-lite/commit/8e1ba534594e07462cf8c13c378eb32bb06e2fcd), [`4a54557`](https://github.com/LTplus-AG/ifc-lite/commit/4a5455707ae9e26562aa84f7493783b9f011cf77), [`27a46bc`](https://github.com/LTplus-AG/ifc-lite/commit/27a46bce78f5d972b71ad176f518aa8d844d4e7c), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad), [`3476a41`](https://github.com/LTplus-AG/ifc-lite/commit/3476a414a16f8cd9c801f0b52d61f8e2404db254), [`4d80942`](https://github.com/LTplus-AG/ifc-lite/commit/4d80942c2cd40bb6654bb3ebe172caf6950827e7), [`dcfbd73`](https://github.com/LTplus-AG/ifc-lite/commit/dcfbd73ec94219d5a70cca12a064bfd80290aa9a), [`d9f0893`](https://github.com/LTplus-AG/ifc-lite/commit/d9f089396cfe4429172d852789546bc51b6203d1), [`c159e98`](https://github.com/LTplus-AG/ifc-lite/commit/c159e989eaea900f98b67dc88604f8f41b673c86), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`8563667`](https://github.com/LTplus-AG/ifc-lite/commit/85636670f55dfb5eabeb6dde66f2e24360895f6d), [`b4f72e4`](https://github.com/LTplus-AG/ifc-lite/commit/b4f72e4b479e0c8c8da2ebda336f3a12a86c483b), [`cee8634`](https://github.com/LTplus-AG/ifc-lite/commit/cee863416d42f7957f4c59a9b3dc64bb0f86acf2), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`c960f98`](https://github.com/LTplus-AG/ifc-lite/commit/c960f98cf3e3128a27531e72bbc513a56619659c), [`2e626dd`](https://github.com/LTplus-AG/ifc-lite/commit/2e626ddaf3c8eecf72e39943fa7da7fb41099927), [`98356b4`](https://github.com/LTplus-AG/ifc-lite/commit/98356b4e96b1dd8158b4113955a09dab1fc49613), [`3ddc22d`](https://github.com/LTplus-AG/ifc-lite/commit/3ddc22dddbe4b91d64ff2e57ca8b0d41d8d20c3b), [`62c18a6`](https://github.com/LTplus-AG/ifc-lite/commit/62c18a6d7e57a4c6fc6c6e7f4c99b8fb61efb6f6), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`ab84a86`](https://github.com/LTplus-AG/ifc-lite/commit/ab84a867f3dbdb1d57765ae40ee956bc9309e95b), [`003cc62`](https://github.com/LTplus-AG/ifc-lite/commit/003cc6221ad8c72d6bfaa9067f278b70a9cbf60b), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`fef7503`](https://github.com/LTplus-AG/ifc-lite/commit/fef7503b7144a995bbbfaf9fe3131fcdd05d9be6), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`40d6d7a`](https://github.com/LTplus-AG/ifc-lite/commit/40d6d7a9291243f26df6c872a881752ae8890420), [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e), [`c0778da`](https://github.com/LTplus-AG/ifc-lite/commit/c0778da4bb37fa54a3f001441a2d7bc3323fb223), [`41d3089`](https://github.com/LTplus-AG/ifc-lite/commit/41d30898e8fb35dbfc0cd88ca89afdf33f3e0afb), [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47), [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609), [`dead1c5`](https://github.com/LTplus-AG/ifc-lite/commit/dead1c51bec3382da8d0d4a8600645cb8dcfca6b), [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213), [`5b2721a`](https://github.com/LTplus-AG/ifc-lite/commit/5b2721a0287ebaff6e58e1c2680eefef8beefc83), [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49), [`b2594ff`](https://github.com/LTplus-AG/ifc-lite/commit/b2594ff02ad3771e351520deae5ce1286cb06f50), [`02822d2`](https://github.com/LTplus-AG/ifc-lite/commit/02822d2c18f347ea8e0a35e5541accf946402767), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`14150c8`](https://github.com/LTplus-AG/ifc-lite/commit/14150c8f7b84afa8919e1b4a1f9dfff537ec84e4), [`32efdc7`](https://github.com/LTplus-AG/ifc-lite/commit/32efdc7803538456a21e6a9cb8bd4877b14597e0), [`98e1e10`](https://github.com/LTplus-AG/ifc-lite/commit/98e1e10ca45a0322061d42e3981e0256ec117ccf), [`2c98575`](https://github.com/LTplus-AG/ifc-lite/commit/2c98575596a44ddeae61825518084a8fa7f35132), [`d49bf4e`](https://github.com/LTplus-AG/ifc-lite/commit/d49bf4ec6d77503961e41e29af20f78edb0922d0), [`ccc298a`](https://github.com/LTplus-AG/ifc-lite/commit/ccc298a212be9308c34ed8cb0ee5b3ed701f394d), [`4b7aeb6`](https://github.com/LTplus-AG/ifc-lite/commit/4b7aeb680b5a4ea8f145332aa59848f88fce8819), [`4247311`](https://github.com/LTplus-AG/ifc-lite/commit/42473116b50fd2b95b8883633c531be67c7d08cb), [`9bafc6a`](https://github.com/LTplus-AG/ifc-lite/commit/9bafc6a5c92a83263a0db367729b68cef2a3c824), [`af6a175`](https://github.com/LTplus-AG/ifc-lite/commit/af6a175c6b4b6032c7d69792b06aaa497f90a496), [`55a32fd`](https://github.com/LTplus-AG/ifc-lite/commit/55a32fd978730776b56fdc239ed2687f780dc6f0), [`6d996b2`](https://github.com/LTplus-AG/ifc-lite/commit/6d996b21d0a8ef60ad7e4cddd2f3e052301f7727), [`c202660`](https://github.com/LTplus-AG/ifc-lite/commit/c202660fc020021446771e7c6643ae6cf9680229), [`9f625fc`](https://github.com/LTplus-AG/ifc-lite/commit/9f625fc581c10e3f6e5e57edbf532562bf55422e), [`a6d0a5f`](https://github.com/LTplus-AG/ifc-lite/commit/a6d0a5ff2ecd0bf2a6cd287bc49a73a445fbfefb), [`21f7d87`](https://github.com/LTplus-AG/ifc-lite/commit/21f7d87473d10a91ada4df4fdf5ca5412c21dfca), [`ae6d0a4`](https://github.com/LTplus-AG/ifc-lite/commit/ae6d0a4bfbad243141ac6995c90a82ab90cfc6de), [`96b2db5`](https://github.com/LTplus-AG/ifc-lite/commit/96b2db5f61972f322d3064354de9a0db4c67f6c3), [`4e24376`](https://github.com/LTplus-AG/ifc-lite/commit/4e24376d3fc68d44bedb44c7487156467e2b6241), [`63c6987`](https://github.com/LTplus-AG/ifc-lite/commit/63c6987cd1465f3e4a54adb672a6d5084510bbeb), [`80dde27`](https://github.com/LTplus-AG/ifc-lite/commit/80dde2722663041473b7fa08deac023f8c575f33), [`c50783b`](https://github.com/LTplus-AG/ifc-lite/commit/c50783b32f84fe8d0747a4e07ef74f287033696a), [`627c213`](https://github.com/LTplus-AG/ifc-lite/commit/627c213d30d9b6b216499ef3dae9be1bbc9acd3b), [`b6fb54f`](https://github.com/LTplus-AG/ifc-lite/commit/b6fb54f4b368af9da1e9eb130ab889c2847a2309), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`87be167`](https://github.com/LTplus-AG/ifc-lite/commit/87be167b54badc92a0c3cc936ac6f10c8a9a6e6e), [`84f3825`](https://github.com/LTplus-AG/ifc-lite/commit/84f3825611681739cb11a851b3ee56541a6e833b), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`ebe76c2`](https://github.com/LTplus-AG/ifc-lite/commit/ebe76c291781b8a194642c0c01bcecc9edf13b50), [`33f57c0`](https://github.com/LTplus-AG/ifc-lite/commit/33f57c0f139f4e03473e979ecb78a29652f2ccb5), [`d9e1d84`](https://github.com/LTplus-AG/ifc-lite/commit/d9e1d84bf650e4637d96a87ddb4b11e7f3d88813), [`07a4ae0`](https://github.com/LTplus-AG/ifc-lite/commit/07a4ae010216a8692680e1864097926adabf87dd), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`796f915`](https://github.com/LTplus-AG/ifc-lite/commit/796f915bc6d85d78a190c6cc3c95a8ad76b36f4a), [`a2e0f9d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e0f9d1076cda1c6d1f4c19a7e040bee942a051), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`8623d61`](https://github.com/LTplus-AG/ifc-lite/commit/8623d6170592ccaaeac6175828318138b815f4b8), [`75789d1`](https://github.com/LTplus-AG/ifc-lite/commit/75789d10b6ecaa2b8029f8455874fadef9492535), [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858), [`556af23`](https://github.com/LTplus-AG/ifc-lite/commit/556af23f51f1182f0253fa1b45eb1b250eb6b0de), [`ced5aa8`](https://github.com/LTplus-AG/ifc-lite/commit/ced5aa8e690343194a68f43ced842bf352452813), [`36afc78`](https://github.com/LTplus-AG/ifc-lite/commit/36afc78adfb4d9a1101f9963e3e9b455eb82ec1b), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a), [`109a856`](https://github.com/LTplus-AG/ifc-lite/commit/109a85609c9d8d04f195f10d735c30e9594ffd3f), [`7406b3f`](https://github.com/LTplus-AG/ifc-lite/commit/7406b3fa6a29cb55f2a7842025690e14b0d33bdb), [`ca1572f`](https://github.com/LTplus-AG/ifc-lite/commit/ca1572ffbfa47a59b67b29e8d7f0385d6fa9639a), [`24135e8`](https://github.com/LTplus-AG/ifc-lite/commit/24135e882b7790c3a27b38027ddfa4cdbf722307), [`736d911`](https://github.com/LTplus-AG/ifc-lite/commit/736d9111e843775fe0406fe78e1378edceabc5c4), [`968ec71`](https://github.com/LTplus-AG/ifc-lite/commit/968ec71dd08c169e09b39039312d330dac0759a8), [`f4eea0a`](https://github.com/LTplus-AG/ifc-lite/commit/f4eea0a00d88f6936f7ce69c4c839280a463c360)]:
  - @ifc-lite/drawing-2d@6.1.0
  - @ifc-lite/create@6.4.0
  - @ifc-lite/export@8.0.0
  - @ifc-lite/mutations@5.0.0
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/query@2.5.9
  - @ifc-lite/bcf@6.2.1
  - @ifc-lite/cache@3.9.1
  - @ifc-lite/clash@4.0.0
  - @ifc-lite/ids@4.1.0
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/georef-check@0.4.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/geo@0.2.1
  - @ifc-lite/ids-authoring@0.4.0
  - @ifc-lite/lists@3.4.0
  - @ifc-lite/rules@0.8.15
  - @ifc-lite/encoding@2.5.1
  - @ifc-lite/lens@2.2.2

## 11.2.0

### Minor Changes

- [#12570](https://github.com/LTplus-AG/ifc-lite/pull/12570) [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in sampled room occupancy, shared-wall inference, and stair and ramp endpoints. Spatial routing can traverse eligible vertical connectors alongside hosted doors.

### Patch Changes

- [#12708](https://github.com/LTplus-AG/ifc-lite/pull/12708) [`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419) Thanks [@louistrue](https://github.com/louistrue)! - A file whose only georeference is an `ePSet_ProjectedCRS` property set, with no `ePSet_MapConversion`, `ePSet_MapConversionScaled` or `ePSet_RigidOperation`, now reads back as that CRS (name, datum and map unit) with no placement, as an `IfcProjectedCRS` without an `IfcMapConversion` does ([#12665](https://github.com/LTplus-AG/ifc-lite/issues/12665)). The TypeScript and Rust readers agree, and `bim.georef.get()` on an edited IFC2X3 model says the same. Such a file no longer falls back to the IfcSite location, as with a lone `IfcProjectedCRS`. A blank `ePSet_ProjectedCRS` Name now counts as no name in TypeScript, as it already did in Rust: alone it declares nothing, and beside an operation set the operation's `TargetCRS` names the CRS.

- [#12721](https://github.com/LTplus-AG/ifc-lite/pull/12721) [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3) Thanks [@louistrue](https://github.com/louistrue)! - Spatial topology pairs rooms locally along each wall, so a wall between several rooms reports each pair instead of none. Near-square ramps and stairs now connect their landings; the rising section picks the run axis.
- Updated dependencies [[`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded), [`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419), [`7907707`](https://github.com/LTplus-AG/ifc-lite/commit/7907707561836392277b05be4853c9fb63f1adbb), [`7907707`](https://github.com/LTplus-AG/ifc-lite/commit/7907707561836392277b05be4853c9fb63f1adbb), [`ef1d480`](https://github.com/LTplus-AG/ifc-lite/commit/ef1d4803cd54ab3fc7fb7d60aba66fb59a696cc9), [`ebf1d30`](https://github.com/LTplus-AG/ifc-lite/commit/ebf1d30c9d40ca8697c92623ca11713d8d2d867f), [`5fa3a12`](https://github.com/LTplus-AG/ifc-lite/commit/5fa3a12262f5d0ef15a6de5465d7bdce3ad1e7f0), [`14b59ed`](https://github.com/LTplus-AG/ifc-lite/commit/14b59ed48d274cf0bffa54f4e56fe3ef909d10ad), [`f061e3b`](https://github.com/LTplus-AG/ifc-lite/commit/f061e3b428c597c19e5f6a08ad5e59dc18700ca9), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a), [`ba0128f`](https://github.com/LTplus-AG/ifc-lite/commit/ba0128f6c577d73799f52b69349f8f1543c54f13), [`2ae7138`](https://github.com/LTplus-AG/ifc-lite/commit/2ae71385c834ecd399d72a5e1fad4ffc5b1618c6)]:
  - @ifc-lite/cache@3.9.0
  - @ifc-lite/geometry@10.1.0
  - @ifc-lite/parser@11.4.3
  - @ifc-lite/drawing-2d@6.0.0
  - @ifc-lite/export@7.2.0
  - @ifc-lite/mutations@4.2.3
  - @ifc-lite/ids@4.0.10
  - @ifc-lite/ids-authoring@0.3.18
  - @ifc-lite/rules@0.8.14
  - @ifc-lite/clash@3.2.4
  - @ifc-lite/lists@3.3.13

## 11.1.0

### Minor Changes

- [#12425](https://github.com/LTplus-AG/ifc-lite/pull/12425) [`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102) Thanks [@louistrue](https://github.com/louistrue)! - Let viewer extension commands with `model.read` validate IDS XML against the active IFC model. The sandbox returns the validation report with overall counts and failing entity details.

- [#12449](https://github.com/LTplus-AG/ifc-lite/pull/12449) [`2630abe`](https://github.com/LTplus-AG/ifc-lite/commit/2630abef38182a8589632956772926b6b84b8c5e) Thanks [@louistrue](https://github.com/louistrue)! - Expose read-only element bounds to viewer extension commands under the existing `model.read` grant. `bim.model.bounds` accepts a model-scoped entity reference and reports the placed world box in IFC Z-up metres.

- [#12569](https://github.com/LTplus-AG/ifc-lite/pull/12569) [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767) Thanks [@louistrue](https://github.com/louistrue)! - Expose hosted door topology and minimum-door routes from IFC STEP models. Door evidence includes inferred rooms and authored boundary references, and route queries exclude disputed pairs. Routing requires clear passage through the host, and found and missing routes report whether the door analysis reached its work limit.

- [#12519](https://github.com/LTplus-AG/ifc-lite/pull/12519) [`6a05149`](https://github.com/LTplus-AG/ifc-lite/commit/6a05149fb003b5aeafaef6817ac0cfb4ee2b07bb) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A property or quantity defined on an element's type (`IfcRelDefinesByType`, then the type's `HasPropertySets`, `IfcElementQuantity` included) now reaches `export` and `schedule` columns, `query --where`, `--sum` and the other aggregations, sorting and grouping, and `props`. Before, only what the element itself carried was read, so `export --type IfcSlab --columns Name,Pset_SlabCommon.SurfaceSpreadOfFlame` printed an empty cell where the slab's type held `A2 s1 d0`. The merge is per property and per quantity, and the element's own value wins over the type's.
  
  `TypePropertiesData` gains an optional `quantities` field: the type's quantity sets, filled by the headless backend (so `props` and `query --type-props` show them too). The headless backend's query filters (`.where()`, `.select()`, and so `export --where` and `query --select`) read the same merged sets, so they return the rows `query --where` does. `bim.properties()` and `bim.quantities()` are unchanged and still answer for the element alone.

### Patch Changes

- [#12528](https://github.com/LTplus-AG/ifc-lite/pull/12528) [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Deleting a wall, door or other product no longer leaves records that only it
  used, each invalid in the exported file. Its shape, its placement, an opening
  that voided it (with that opening's own shape and placement) and a material
  layer set usage that only it was associated with are removed with it. A door
  or window that filled the removed opening stays and only loses its fill
  relationship. Undo of the delete restores every one of those records and redo
  removes them again. `bim.store.removeEntity`, the MCP `entity_delete` tool, the
  CLI and the viewer delete all go through the new `removeProductInStore`.
- Updated dependencies [[`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102), [`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02), [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d), [`5944243`](https://github.com/LTplus-AG/ifc-lite/commit/5944243d8e416e524aa12a58d8502471824e8ed5), [`01dbe3e`](https://github.com/LTplus-AG/ifc-lite/commit/01dbe3ee74725692a129913ae30be62013ed31ea), [`676905f`](https://github.com/LTplus-AG/ifc-lite/commit/676905fd9a217a1490781674d21820ac946caca0), [`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`3872aa8`](https://github.com/LTplus-AG/ifc-lite/commit/3872aa824d54837cc19c20181ccbb5203aa67074), [`ca9ba3a`](https://github.com/LTplus-AG/ifc-lite/commit/ca9ba3ad41aeafb7b2e0a94e2de9f8b91d4d5ffc), [`0fd9dc4`](https://github.com/LTplus-AG/ifc-lite/commit/0fd9dc43e7be1bc0c9f1cbbf99d105b1e7bef543), [`dedf490`](https://github.com/LTplus-AG/ifc-lite/commit/dedf4905b4f52a63271c25e7f821363cd00e8f95), [`4af85d0`](https://github.com/LTplus-AG/ifc-lite/commit/4af85d056317dadf2b0195efc1a8423299b16747), [`be72065`](https://github.com/LTplus-AG/ifc-lite/commit/be72065182ad4e5845a0ab421a92a3ece0a89986), [`391fa4c`](https://github.com/LTplus-AG/ifc-lite/commit/391fa4ca0a835e069a31873c7895ce98a7a6279a), [`e6cc118`](https://github.com/LTplus-AG/ifc-lite/commit/e6cc11838c97d853929ff8ef6e2fd445efb03da7), [`a7c1c79`](https://github.com/LTplus-AG/ifc-lite/commit/a7c1c79ee59a957da38b45bc53e8269a6ee46f69), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632), [`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515), [`fa1fd8a`](https://github.com/LTplus-AG/ifc-lite/commit/fa1fd8ab4678ee426fecb15ee6ec151e810cebee)]:
  - @ifc-lite/ids@4.0.8
  - @ifc-lite/export@7.1.2
  - @ifc-lite/create@6.3.0
  - @ifc-lite/drawing-2d@5.4.0
  - @ifc-lite/parser@11.4.1
  - @ifc-lite/geometry@10.0.0
  - @ifc-lite/lists@3.3.11
  - @ifc-lite/query@2.5.8
  - @ifc-lite/mutations@4.2.2
  - @ifc-lite/ids-authoring@0.3.16
  - @ifc-lite/rules@0.8.12
  - @ifc-lite/clash@3.2.3
  - @ifc-lite/cache@3.8.4
  - @ifc-lite/spatial@1.16.2

## 11.0.2

### Patch Changes

- [#12295](https://github.com/LTplus-AG/ifc-lite/pull/12295) [`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing now reads the IFC4X3 coordinate operations carried as property sets in IFC2x3 and IFC4 files: `ePset_MapConversionScaled`, `ePset_RigidOperation` and `ePset_GeographicCRS` (any casing), with the entity attribute names as property names. They are read after the IFC4 entities, where `ePset_MapConversion` already was.
  
  - `ePset_MapConversionScaled` places the model like `IfcMapConversionScaled`, FactorX/Y/Z included. Beside an `ePset_MapConversion` it supplies the factors, and `ePset_MapConversion` wins where both name a property.
  - `ePset_RigidOperation` (FirstCoordinate, SecondCoordinate, Height) is a pure translation, like `IfcRigidOperation`. It is refused in the same cases: mixed or untyped coordinates, plane angles without a geographic CRS, lengths against one, or an angle unit that cannot be resolved. The viewer shows it read-only.
  - `ePset_GeographicCRS` declares a lon/lat CRS. Plane-angle coordinates use its `AngleUnit` label (DEGREE, RADIAN, GRAD), else the project's plane-angle unit.
  
  All three report the `ePSetMapConversion` source, so their offsets are read in the project length unit as before. FactorX/Y/Z are now also read from an `ePset_MapConversion` that carries them, and refuse the placement when out of range, like its other members.
  
  An `ePset_RigidOperation` is treated like an `IfcRigidOperation` downstream: the SDK's `bim.georef.get()` reports it as `RigidOperation` and `update` refuses it, georef-check labels it (and an `ePset_GeographicCRS`) as the rigid operation and geographic CRS it carries, and `ifc-lite site-context` refuses it as no map conversion. `bim.georef` counts the three new sets as convention sets when the reader uses them: `update` refuses while one is present (it does not edit them), and `remove` and `set` with `replace` delete every convention copy and list it. While one is present, a property edit makes `get()` report the file's own reading as `untrusted`, with a map unit no write carries. A set the reader ignores (an `ePset_GeographicCRS` beside an `ePset_ProjectedCRS`) neither georeferences the model nor blocks a write.
  
  A normalized merge (`unitReconciliation: 'normalize'`) keeps an `ePset_RigidOperation` model where it was: its coordinates stay as written when the CRS set names a MapUnit, and are rescaled as project lengths otherwise.
- Updated dependencies [[`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b)]:
  - @ifc-lite/parser@11.4.0
  - @ifc-lite/georef-check@0.3.1
  - @ifc-lite/export@7.1.1
  - @ifc-lite/ids@4.0.7
  - @ifc-lite/ids-authoring@0.3.15
  - @ifc-lite/rules@0.8.11
  - @ifc-lite/lists@3.3.10

## 11.0.1

### Patch Changes

- [#12230](https://github.com/LTplus-AG/ifc-lite/pull/12230) [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44) Thanks [@louistrue](https://github.com/louistrue)! - A STEP file whose DATA section has content but no record the parser can read is now refused instead of loading as an empty model. `parseModel` (and so the SDK's `openModel`) and `parseAuto`'s STEP branch throw `IfcInputError` with code `MISSING_DATA`, and the new `assertParsedEntities(store, bytes, label)` applies the same rule to a store from the tolerant `IfcParser.parseColumnar`. The CLI loader uses it, so every command that loads a model (`info`, `query`, `export`, …) now exits 1 with the reason on a file whose DATA section is only `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=garbage;` or a stray line, instead of printing `Entities: 0`; `check` and `delivery` report it as an error entry. A store with no entity from a file that has no `END-ISO-10303-21;` terminator is refused as `TRUNCATED_STEP`, the code `parseModel` gives it, so `parseAuto` and `delivery` no longer accept a file cut off inside DATA as empty. An empty DATA section (only whitespace or comments, as a delta export with no changes writes) still loads as an empty model. `oci push`, which checks the envelope without parsing, and the MCP recovery loader are unchanged.
- Updated dependencies [[`501e0b5`](https://github.com/LTplus-AG/ifc-lite/commit/501e0b5589a73a4959063da2fabc1fedbb0a44e8), [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314), [`587149c`](https://github.com/LTplus-AG/ifc-lite/commit/587149c4c155dfdad56a14fa4798e2a001bf0b41), [`1080897`](https://github.com/LTplus-AG/ifc-lite/commit/10808974b893aa570c5934b9fb445ac279a8eb0c), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1), [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44)]:
  - @ifc-lite/export@7.1.0
  - @ifc-lite/bcf@6.2.0
  - @ifc-lite/data@7.2.0
  - @ifc-lite/parser@11.3.0
  - @ifc-lite/rules@0.8.10
  - @ifc-lite/ids@4.0.6
  - @ifc-lite/clash@3.2.2
  - @ifc-lite/spatial@1.16.1
  - @ifc-lite/drawing-2d@5.3.1
  - @ifc-lite/cache@3.8.3
  - @ifc-lite/mutations@4.2.1
  - @ifc-lite/ids-authoring@0.3.14
  - @ifc-lite/lists@3.3.9

## 11.0.0

### Major Changes

- [#11775](https://github.com/LTplus-AG/ifc-lite/pull/11775) [`efcdab2`](https://github.com/LTplus-AG/ifc-lite/commit/efcdab2d8927c1e5804ee24fecc45356d66ef72e) Thanks [@louistrue](https://github.com/louistrue)! - Sandbox arguments, console values, and script results now have a maximum nesting depth of 64. This prevents guest values from exhausting the host stack during decoding. A script that previously transferred a deeper value now raises a script error at that boundary.
  
  When upgrading, flatten deep values or pass smaller subtrees in separate calls, log entries, or results. The root is depth zero. Use `limits.maxDumpDepth` to set a lower limit when creating a sandbox or calling `bim.sandbox.eval`.

### Minor Changes

- [#11622](https://github.com/LTplus-AG/ifc-lite/pull/11622) [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56) Thanks [@louistrue](https://github.com/louistrue)! - Expose model statistics, geometry diagnostics and delivery recipes through MCP. Share the calculation and recipe evaluation with the CLI.

- [#11587](https://github.com/LTplus-AG/ifc-lite/pull/11587) [`484fcab`](https://github.com/LTplus-AG/ifc-lite/commit/484fcab6ce70466ba0d1a5ddca38fb8485187785) Thanks [@louistrue](https://github.com/louistrue)! - `HeadlessBackendOptions.guidRandom` (also `openModel(bytes, { backend: { guidRandom } })`) seeds every GlobalId a headless session authors. Fresh sessions with the same model and seed produce the same IFC `DATA` section when edits and exports run in the same order. Each export that generates property sets advances the random source, so repeated exports in one session can produce different GlobalIds for those property sets. `@ifc-lite/create` already took a seeded `SpatialAnchor.guidRandom`, but the SDK never passed one: it now rides on the model resolution (`CostStoreModelResolution.guidRandom`) into every anchor the store backends resolve, into copy, duplicate, array, mirror, split (joins included), trim and extend, retype layer usages, classification, room create and edit, roof, storey add and storey delete, and structural derivation. The seed also reaches the property sets `export.ifc()` writes. The create operations that resolved their own anchor or wrote GlobalIds without one (`addHostedElementInStore`, `addStoreyInStore`, `applyStoreyDelete`, `reassignElementsToStoreyInStore`, `mirrorElementsInStore`, `copyToStoreysInStore`, `addClassificationInStore`, `assignClassificationInStore`, `createRoomsInStore`, `syncRoomLayoutInStore`, `editFootprintRoofInStore`, `trimExtendElementInStore`) take a trailing optional `AuthoringGuidOptions`, `EditTarget` takes `guidRandom` (so edits that re-create wall joins, such as move, resize and wall section, and layer-usage splits on retype are seeded), `resolveWallJoinAnchor` takes it as a third argument, `ElementSplitOptions` takes `guidRandom`, `CopyBatchOptions` takes `guidRandom` beside `duplicate`, so a seeded copy, array or storey copy keeps the source Name and only an explicit `duplicate` renames it, and `GroupStoreContext` takes `guidRandom`. Shared store backends that support structural relationship operations also use the seed for those operations. Omitting `guidRandom` uses the platform CSPRNG when Web Crypto is available and falls back to `Math.random` otherwise.

### Patch Changes

- Updated dependencies [[`e3432ad`](https://github.com/LTplus-AG/ifc-lite/commit/e3432ade5063fd9c3d7e5579890b14f64fd8540e), [`6e8b8a0`](https://github.com/LTplus-AG/ifc-lite/commit/6e8b8a0bc0213c76bbc0641862a80413f641039e), [`f9ad478`](https://github.com/LTplus-AG/ifc-lite/commit/f9ad4788b243aec5025e77288592692026261d5c), [`bf3bb2b`](https://github.com/LTplus-AG/ifc-lite/commit/bf3bb2b17a576b74195b6a01dda72f69dcfd7ece), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`2e18fe1`](https://github.com/LTplus-AG/ifc-lite/commit/2e18fe1a48ee4b8833aee757736f5f32f402314d), [`342ea0f`](https://github.com/LTplus-AG/ifc-lite/commit/342ea0f7314e6c193a34220e3b31f33fc2943224), [`b8a0d0f`](https://github.com/LTplus-AG/ifc-lite/commit/b8a0d0f47c152ed38d057d304afef94ddd43c24f), [`a141685`](https://github.com/LTplus-AG/ifc-lite/commit/a141685c39b2a21131d0fcb6a118dede637b64d5), [`744b12f`](https://github.com/LTplus-AG/ifc-lite/commit/744b12f65168be8052a9ecc7b7e988ddf3a8ed1b), [`cfd0ee6`](https://github.com/LTplus-AG/ifc-lite/commit/cfd0ee610409a57ac328cbc580364f2667148427), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`85303b7`](https://github.com/LTplus-AG/ifc-lite/commit/85303b7953440b66b43aaa5653aa8dcb0181121a), [`7899ace`](https://github.com/LTplus-AG/ifc-lite/commit/7899ace0390b09956df2c52086d71793d24b1bbe), [`da206d3`](https://github.com/LTplus-AG/ifc-lite/commit/da206d3c1269d00d476492ed4ed48b54c944ba2d), [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`52b0440`](https://github.com/LTplus-AG/ifc-lite/commit/52b0440a96cb8af6b0430456e4770d45e4737c8c), [`99ef479`](https://github.com/LTplus-AG/ifc-lite/commit/99ef479bfd922dd2257357a1b59def1c42c5057c), [`b0e48c5`](https://github.com/LTplus-AG/ifc-lite/commit/b0e48c55aecb80f7680ce78064cb4f01c77635e1), [`88a28fe`](https://github.com/LTplus-AG/ifc-lite/commit/88a28fee98fa5b78f127834e8eda952f70b841a3), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`8465f08`](https://github.com/LTplus-AG/ifc-lite/commit/8465f086e3510e903440dbbf6e17acacbfbacd60), [`96e3cbb`](https://github.com/LTplus-AG/ifc-lite/commit/96e3cbbdc96250426966346a278f75596fcce309), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`fe3af00`](https://github.com/LTplus-AG/ifc-lite/commit/fe3af00f03370c5e979ab68a7f0e256d46776eae), [`0f03408`](https://github.com/LTplus-AG/ifc-lite/commit/0f0340808f474c498d462889a4d5b8874622638b), [`2d8aea8`](https://github.com/LTplus-AG/ifc-lite/commit/2d8aea843a38cc7c9f6e3aeab7926c3e9f92725d), [`73eadc1`](https://github.com/LTplus-AG/ifc-lite/commit/73eadc197f89a65ddc5294ead467005eebc4dc19), [`44a4c34`](https://github.com/LTplus-AG/ifc-lite/commit/44a4c34bb16d90c54cfa4d2fb445e3e02abe9d24), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`19390b0`](https://github.com/LTplus-AG/ifc-lite/commit/19390b0bc5754707cf303bfbfbfe467c6933bcb6), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`650d7ab`](https://github.com/LTplus-AG/ifc-lite/commit/650d7abe64d9726670ecbf882332b69f7a02a01f), [`d5f0c37`](https://github.com/LTplus-AG/ifc-lite/commit/d5f0c3780bf12d2f85b6b8c561bd6d35cb73bd0c), [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`484fcab`](https://github.com/LTplus-AG/ifc-lite/commit/484fcab6ce70466ba0d1a5ddca38fb8485187785), [`907fdea`](https://github.com/LTplus-AG/ifc-lite/commit/907fdea1aac6bef209635d7dee2ba0cb8c283dad), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`119ddd5`](https://github.com/LTplus-AG/ifc-lite/commit/119ddd5031763af313c8e3823fbb3c1f949feded), [`b87ec15`](https://github.com/LTplus-AG/ifc-lite/commit/b87ec15fc30de65d3802e2f02ef94a4d21f75839), [`a0deb78`](https://github.com/LTplus-AG/ifc-lite/commit/a0deb780706db0b3bc9487ab93df2650a5b9d632), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90), [`b36e49c`](https://github.com/LTplus-AG/ifc-lite/commit/b36e49c3ec69dc6d5fda3be3624fc6e456eb0909), [`a3c9e30`](https://github.com/LTplus-AG/ifc-lite/commit/a3c9e30b544db1fb3958615077b3da550d56a9ce)]:
  - @ifc-lite/a2ui@0.3.0
  - @ifc-lite/bcf@6.0.0
  - @ifc-lite/clash@3.1.0
  - @ifc-lite/spatial@1.15.2
  - @ifc-lite/create@6.2.0
  - @ifc-lite/ids-authoring@0.3.8
  - @ifc-lite/mutations@4.2.0
  - @ifc-lite/drawing-2d@5.3.0
  - @ifc-lite/export@7.0.0
  - @ifc-lite/ids@4.0.0
  - @ifc-lite/lists@3.3.3
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0
  - @ifc-lite/rules@0.8.4
  - @ifc-lite/cache@3.8.2
  - @ifc-lite/query@2.5.7

## 10.2.0

### Minor Changes

- [#11344](https://github.com/LTplus-AG/ifc-lite/pull/11344) [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980) Thanks [@louistrue](https://github.com/louistrue)! - Add `bim.ui` to sandboxed scripts so they can present computed IFC data as A2UI v1.0 result surfaces. Sandbox and SDK callers receive the optional message batches in `ScriptResult.surfaces` and can disable the namespace with the `ui` permission.

### Patch Changes

- Updated dependencies [[`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`f048b75`](https://github.com/LTplus-AG/ifc-lite/commit/f048b753065778f6f6e304d0efcb945005e1bd57), [`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c), [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa), [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e), [`700ac23`](https://github.com/LTplus-AG/ifc-lite/commit/700ac231eff8d013de92136c6c10296f0d3acc5f), [`4d5c3c6`](https://github.com/LTplus-AG/ifc-lite/commit/4d5c3c652634dfb32ec4bd32bcf878a26fa6b119), [`d5f096a`](https://github.com/LTplus-AG/ifc-lite/commit/d5f096a1bb97139e68fd9a35a9cc2f8d92c8e165), [`b899ebb`](https://github.com/LTplus-AG/ifc-lite/commit/b899ebbcd2e5d8f4a048bcb129448ba1ecd06c7e), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b), [`f21465f`](https://github.com/LTplus-AG/ifc-lite/commit/f21465fa926def147ec1019be816d4620c9028bc), [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6), [`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6), [`7e86803`](https://github.com/LTplus-AG/ifc-lite/commit/7e86803e82b335f308e101e8d14151de3139fc57), [`36885cd`](https://github.com/LTplus-AG/ifc-lite/commit/36885cd9d173483553b88a1c5588b165eedc37f9), [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11), [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a), [`5b6ff10`](https://github.com/LTplus-AG/ifc-lite/commit/5b6ff10e17a202e3212a511f6a1285d010ab3b81), [`356ece7`](https://github.com/LTplus-AG/ifc-lite/commit/356ece76880b114fa7bc3a8f85779c927bea1885), [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708)]:
  - @ifc-lite/a2ui@0.2.0
  - @ifc-lite/bcf@5.2.3
  - @ifc-lite/export@6.0.0
  - @ifc-lite/drawing-2d@5.2.0
  - @ifc-lite/ids@3.5.2
  - @ifc-lite/parser@11.0.1
  - @ifc-lite/create@6.1.1
  - @ifc-lite/ids-authoring@0.3.7
  - @ifc-lite/lists@3.3.2

## 10.1.0

### Minor Changes

- [#10678](https://github.com/LTplus-AG/ifc-lite/pull/10678) [`d4c8cf4`](https://github.com/LTplus-AG/ifc-lite/commit/d4c8cf47a8734084f69e661ac1aa1c33f1908adb) Thanks [@louistrue](https://github.com/louistrue)! - The Georeference panel's georeferencing check now applies IfcSite RefLatitude / RefLongitude / RefElevation fixes, and the panel shows the site location as editable rows. The values are written as one undoable edit in the encoding `bim.georef.setSite` uses (IfcCompoundPlaneAngleMeasure to the millionth of a second), survive IFC export, and the check re-runs over them. The Properties panel's attributes show a numeric positional edit such as RefElevation. `@ifc-lite/sdk/georef-doctor` exports `planSiteWrite`, `readSiteValues`, `SITE_SLOTS`, `GeoreferencingError` and the `GeorefSiteInput` / `SiteWritePlan` types; `planSiteWrite` takes `'all'` as owned edits for a host whose undo history holds every edit.

- [#10537](https://github.com/LTplus-AG/ifc-lite/pull/10537) [`0ae24d5`](https://github.com/LTplus-AG/ifc-lite/commit/0ae24d5d962c5604ea957942a21b64a956aab4bf) Thanks [@louistrue](https://github.com/louistrue)! - The georeferencing doctor: check and fix a model's georeferencing from the CLI, MCP and SDK.
  
  - SDK: `bim.georef.check({ allowNetwork? })` diagnoses with `@ifc-lite/georef-check`, using `@ifc-lite/data`'s EPSG catalogue and `@ifc-lite/geo` transformers resolved for the CRSs the diagnosis needs (names through `@ifc-lite/geo` first, then the catalogue). Offline by default; checks a missing capability prevented are listed in `skipped` with what would enable them. `bim.georef.planFixes(report, { choose?, values?, acceptApproximateDatum? })` gives every suggested fix a status (`ready`, `needs-value`, `review`, `manual`, `alternative`, `conflict`); `bim.georef.fix(plan)` applies only the `ready` ones, never a fix the checker marks uncertain. `bim.georef.setSite({ RefLatitude, RefLongitude, RefElevation })` writes IfcSite's position (IfcCompoundPlaneAngleMeasure to the millionth of a second), as one undo step; the doctor derives it from the map conversion only when that is plausible and the datum shift is not an approximation the user has not accepted.
  - CLI: `ifc-lite georef check <file>` (human or `--json`; exit 1 on findings at or above `--fail-on`, default `error`; `--allow-network`) and `ifc-lite georef fix <file> --out F` (= `check --fix`; `--apply ID`, `--value PATH=V`, `--dry-run`, `--accept-approximate-datum`), which shows each change, writes a new file, verifies it reads back and checks it again.
  - MCP: `georeferencing_check` (report and plan as JSON) and `georeferencing_fix`; `georeferencing_write` gains action `site`.
  - georef-check: site latitude/longitude fixes are `apply.via: 'georef.site'`.
  
  The doctor refuses input/output aliases and verifies site fields before saving. Invalid user values stay unresolved; derived site values wait for a recheck if their conversion changes. Site writes retain ownership of their positional edits, and session reads match the exported first-valid-site selection.

- [#10382](https://github.com/LTplus-AG/ifc-lite/pull/10382) [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b) Thanks [@louistrue](https://github.com/louistrue)! - Read and write georeferencing from the SDK, the CLI and the MCP server.
  
  - SDK: `bim.georef.get/set/update/remove` on headless contexts, plus `readGeoreferencing(store)`. Each write is one undo step: `mutation_undo` takes a whole write back, never part of one, and `get()` reports what the export contains, or says it cannot: when a generic edit (a positional attribute, a re-pointed `MapUnit` or conversion reference, an edited unit record, a retyped or second conversion record created through the store API) changes something the state is read from that `get()` does not interpret, `get().untrusted` lists why, a same-name unit is not carried, `update` refuses with `UNSUPPORTED_RECORD`, and a record created through the generic API blocks `set`/`update`/`remove` until it is deleted. IFC4/IFC4X3 write `IfcProjectedCRS` + `IfcMapConversion` (IFC4X3 with FactorX/Y/Z: `IfcMapConversionScaled`) through the exporter's existing georeferencing writer; IFC2X3 writes the `ePSet_MapConversion` / `ePSet_ProjectedCRS` property sets. Writes fail closed with a `GeoreferencingError` naming the missing input: no CRS, map unit, scale or factor is guessed, a model without a representation context (IFC2X3: IfcSite) is refused, an existing georeferencing is replaced only with `replace: true`, contradicting values are refused, and unknown keys are refused by `set` and `update` alike. A map unit is carried from an existing same-named CRS only when the reader resolved it. FactorX/Y/Z are accepted only for FILE_SCHEMA `IFC4X3` / `IFC4X3_ADD2` (not the IFC4X3 release candidates). `bim.export.ifc` throws when the exporter could write the session's georeferencing only in part. On IFC2X3, `Description` is written as IfcText and a CRS rename carries `ePSet_MapConversion.TargetCRS` along.
  - CLI: `ifc-lite georef show|set|update|remove`; `info` reports the model's georeferencing.
  - MCP: `georeferencing_write`; `georeferencing` now also returns the SDK shape as `georef`, including unsaved session writes.
  - Export: `StepExporter` writes `IfcMapConversionScaled` when all three factors are requested and the output FILE_SCHEMA declares it (`IFC4X3` / `IFC4X3_ADD2`; otherwise a plain `IfcMapConversion` and a warning), and edits FactorX/Y/Z on an existing scaled conversion (Rust mutation-log writer in parity). New: `isExpressibleMapUnit`, `declaresMapConversionScaled`, and `stats.georeferencingWarnings` (the warnings of the georeferencing phase).
  - Parser: the on-demand georeferencing reader now resolves a conversion-based MapUnit through its IfcMeasureWithUnit, so `US SURVEY FOOT` (as ifc-lite itself writes it) no longer reads back as METRE. `ProjectedCRS.mapUnitResolved` (new, optional) says whether `mapUnit` was read or is the METRE default for a unit the reader could not resolve, and an `IfcConversionBasedUnitWithOffset` MapUnit with a zero offset now resolves like its supertype (the Rust reader too).
  - Export: a georeferencing request that carries no plan (the viewer's own edits) and is incomplete (a new `IfcProjectedCRS` with no position, or a position missing Eastings, Northings or OrthogonalHeight) is refused with an error, in the TypeScript and the Rust writer. The viewer shows it as an export failure. A planned request (SDK, CLI, MCP) keeps the warning.
  
  Compatibility: the export package takes a major bump because incomplete new map-conversion requests now fail instead of fabricating zero coordinates. Callers creating a conversion must provide Eastings, Northings and OrthogonalHeight. The parser takes a conservative major bump because resolving FOOT, US SURVEY FOOT, zero-offset conversion-based units and their declared measure scale corrects the existing IFC unit-reading contract but changes returned unit/scale values for previously misread files; no exported name or input shape is removed. Callers must use the returned unit and scale rather than rely on the former incorrect METRE fallback for resolvable units.
  
  WASM compatibility: the public `exportStep` binding now throws when an unplanned new georeferencing request lacks a complete position, matching the TypeScript exporter refusal instead of returning bytes with fabricated zero coordinates. The WASM package therefore also takes a major bump.

- [#10866](https://github.com/LTplus-AG/ifc-lite/pull/10866) [`ab86fcb`](https://github.com/LTplus-AG/ifc-lite/commit/ab86fcbcc5ec3bf9b6b86137684bc7dd1a3b89be) Thanks [@louistrue](https://github.com/louistrue)! - A prepared Room command has an optional `current()`: a cheap, non-throwing check of whether `validate()` would still pass, by the same checks ([#10792](https://github.com/LTplus-AG/ifc-lite/issues/10792)). A geometry provider may supply `NativeRoomGeometry.current` as the cheap form of its `validate`, and `current()` then compares geometry through it.

- [#10622](https://github.com/LTplus-AG/ifc-lite/pull/10622) [`4ae69dc`](https://github.com/LTplus-AG/ifc-lite/commit/4ae69dce625587b3b87826cb32247acd4408ebf8) Thanks [@louistrue](https://github.com/louistrue)! - Add the `@ifc-lite/sdk/georef-doctor` subpath: `collectGeorefFacts`, `checkGeorefFacts` (the `bim.georef.check()` diagnosis over facts the caller holds, so a host can lay its own unsaved georeference edits over the file's) and `planGeorefFixes` (the `bim.georef.planFixes()` safety rules), for hosts that load the checker lazily. The viewer's Georeference panel uses it ([#10608](https://github.com/LTplus-AG/ifc-lite/issues/10608)).

### Patch Changes

- [#10530](https://github.com/LTplus-AG/ifc-lite/pull/10530) [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44) Thanks [@louistrue](https://github.com/louistrue)! - Read standalone IFC4 and IFC4X3 surface reinforcement results and preserve their ordered reinforcement measures. Expose the collection and list fields in the SDK types. Show the stored values and units on the structural properties card, including results referenced by load configurations.
- Updated dependencies [[`3b2e398`](https://github.com/LTplus-AG/ifc-lite/commit/3b2e3985a97d3d21b44337a33cc8fe7aef477c91), [`cf65b36`](https://github.com/LTplus-AG/ifc-lite/commit/cf65b3686136786a72b3bfabf0f1222ab211e675), [`327a733`](https://github.com/LTplus-AG/ifc-lite/commit/327a733e8acd386c5b2252cc605117175f9c8c20), [`73a0edd`](https://github.com/LTplus-AG/ifc-lite/commit/73a0eddfae97a8376a7cb706010b43479c99be0e), [`eceb4ca`](https://github.com/LTplus-AG/ifc-lite/commit/eceb4ca09d73900802ca045dc695acbd133cd90e), [`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192), [`1a933af`](https://github.com/LTplus-AG/ifc-lite/commit/1a933af1c00a82b706a180f4b23e3e083e5b0514), [`ef4d13e`](https://github.com/LTplus-AG/ifc-lite/commit/ef4d13e83c98b0a19c0be44e96973705151099e1), [`1d6fccf`](https://github.com/LTplus-AG/ifc-lite/commit/1d6fccf36771a30dfee6d67ac04a320accc47b7e), [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c), [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7), [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756), [`0ae24d5`](https://github.com/LTplus-AG/ifc-lite/commit/0ae24d5d962c5604ea957942a21b64a956aab4bf), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3), [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97), [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2), [`f3e347e`](https://github.com/LTplus-AG/ifc-lite/commit/f3e347ead2176f7120d5a2e0ffc572c141bfa7ad), [`5669c62`](https://github.com/LTplus-AG/ifc-lite/commit/5669c625b64fb2b9c5f58f006e9197ff4e363c1d), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`073de01`](https://github.com/LTplus-AG/ifc-lite/commit/073de014d989c750e5930b205cc35d87d8570a0c), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`d17f7cc`](https://github.com/LTplus-AG/ifc-lite/commit/d17f7cc862444e00c5bd6e9e060a19e32200e57e), [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`25de928`](https://github.com/LTplus-AG/ifc-lite/commit/25de928d55302ac75b40d2d241a13e819b0aea51), [`57b3409`](https://github.com/LTplus-AG/ifc-lite/commit/57b34097c81a8819715065bfaef71078d3478806), [`0c71074`](https://github.com/LTplus-AG/ifc-lite/commit/0c71074c8a337aa164c0ff5618c1f407742b92b2), [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035), [`4e1436b`](https://github.com/LTplus-AG/ifc-lite/commit/4e1436bb25b66d68cd63916a4c6211f82b65c61b), [`c535b22`](https://github.com/LTplus-AG/ifc-lite/commit/c535b221a0c0ed237e7ec83637df5fb308c0138b), [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967), [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81), [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1), [`b888736`](https://github.com/LTplus-AG/ifc-lite/commit/b8887367aaa740c5e0584138d4273ce98ca5d9a5), [`60f75bf`](https://github.com/LTplus-AG/ifc-lite/commit/60f75bf1f8418cf4f1598c8cc570de55209ee268), [`70568d4`](https://github.com/LTplus-AG/ifc-lite/commit/70568d4e0ea03c785bc0ed7d3338f354a361b347), [`97de03a`](https://github.com/LTplus-AG/ifc-lite/commit/97de03ad7c9a2ed240e744aee19d9b911338466b), [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864), [`b0639bb`](https://github.com/LTplus-AG/ifc-lite/commit/b0639bba6b01401b222f70bbec54f006a732ab4e), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c), [`1264e71`](https://github.com/LTplus-AG/ifc-lite/commit/1264e71f714ef36e347b658b897e09a22294b3d2), [`79a3e8c`](https://github.com/LTplus-AG/ifc-lite/commit/79a3e8cd0a3998cbb674b7f25457f20f3b355fb8), [`d96b53a`](https://github.com/LTplus-AG/ifc-lite/commit/d96b53a32480683d51c6137f586385e123c93421), [`19a96f3`](https://github.com/LTplus-AG/ifc-lite/commit/19a96f3594fb3e16c47b6d49f93119e8974bf7ec), [`306b41c`](https://github.com/LTplus-AG/ifc-lite/commit/306b41cb17c43557c416b1d498a68de727fe125c), [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74), [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974), [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca), [`d706d3b`](https://github.com/LTplus-AG/ifc-lite/commit/d706d3b345155c06028a372bc27533fe7e492267), [`40dd89f`](https://github.com/LTplus-AG/ifc-lite/commit/40dd89f534f021f5ebfa6dca0ede28274adf168a)]:
  - @ifc-lite/export@5.0.0
  - @ifc-lite/bcf@5.2.2
  - @ifc-lite/clash@3.0.1
  - @ifc-lite/mutations@4.1.0
  - @ifc-lite/create@6.1.0
  - @ifc-lite/georef-check@0.3.0
  - @ifc-lite/parser@11.0.0
  - @ifc-lite/drawing-2d@5.1.1
  - @ifc-lite/geo@0.2.0
  - @ifc-lite/ids@3.5.1
  - @ifc-lite/ids-authoring@0.3.6
  - @ifc-lite/query@2.5.6
  - @ifc-lite/lists@3.3.1

## 10.0.0

### Major Changes

- [#9430](https://github.com/LTplus-AG/ifc-lite/pull/9430) [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec) Thanks [@louistrue](https://github.com/louistrue)! - Include model-qualified matched objects in rule coverage so object quality gates count federated models without conflating equal GlobalIds.
  
  Keep clash findings for distinct objects whose exporter repeated a GlobalId, while preserving self-pair suppression for geometry parts sharing the same source object reference.
  
  Breaking change: clash IDs involving repeated GlobalIds now include entity references to distinguish those objects. Comparisons against runs saved with the previous IDs may report resolved and added findings; establish a new baseline after upgrading. Ordinary identifiers retain their previous IDs; reserved-prefix and whitespace-containing keys, model IDs and rule IDs are escaped to prevent collisions.
  
  Tag and escape ambiguous identities so literal keys cannot collide with reference-qualified keys. Repeated-key endpoints carry `keyAmbiguous`; review decisions and element-pair exclusions distinguish their entity references, and portable analysis runs preserve and validate that marker. Decisions for ambiguous objects require renewal if their references are renumbered. `clashElementIdentity` exposes the same decision key to integrations.
  
  The SDK review adapter uses these keys for finding lineages and revision comparison. SDK consumers must also establish a new clash baseline after upgrading; the SDK release is major for this behavior change.
  
  CLI JSON, MCP clash rows, and sandbox `bim.clash` results also expose the changed IDs. Their releases carry the same compatibility migration (major for sandbox; minor for the pre-1.0 CLI and MCP packages). Re-establish baselines and stored ID-based references after upgrading these integrations.
  
  The viewer also declares a major release: saved element-pair exclusions whose keys require escaping (reserved prefix or whitespace) must be renewed using the new identity encoding. Existing repeated-key exclusions likewise require renewed review to avoid transferring decisions between distinct objects.

### Minor Changes

- [#9409](https://github.com/LTplus-AG/ifc-lite/pull/9409) [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236) Thanks [@louistrue](https://github.com/louistrue)! - Add planar mirror with hosted cuts and door handedness, classification creation and assignment, SDK store methods, and MCP tools.

- [#9406](https://github.com/LTplus-AG/ifc-lite/pull/9406) [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b) Thanks [@louistrue](https://github.com/louistrue)! - Join coincident wall-chain endpoints automatically, carry grid-bound products when their grid moves, and enable native edge alignment in the headless CLI.
  
  Keep implicit wall joins best-effort: refused joins leave the wall added and report notices on the returned SDK entity reference. Explicit joins still refuse atomically.
  
  Share finite schema-name snapshots while indexing wall endpoints and reading a wall, and reuse the creation anchor for implicit joins to reduce cold overhead when no walls join.
  
  Discover implicit wall joins through a session endpoint index rather than rereading every wall for each addition. Commit index additions with their owning SDK/viewer transaction and invalidate on other model edits.
  
  When sliding a joined wall, extend or trim neighbours on their existing axes instead of rotating them. Recompute end cuts against the moved face; refuse parallel, non-finite, collapsed or reversed intersections atomically with an explanatory error. Rotations retain their existing corner carry.
  
  Maintain wall endpoints during public raw creation so the first ordinary wall addition does not rescan a raw-authored session. Incomplete geometry and intervening edits invalidate the cache.

- [#9407](https://github.com/LTplus-AG/ifc-lite/pull/9407) [`63a0246`](https://github.com/LTplus-AG/ifc-lite/commit/63a0246ffaebf32c0a5f26a158f0214a87c3b5bc) Thanks [@louistrue](https://github.com/louistrue)! - Copies never drop or silently mis-attach an element ([#9352](https://github.com/LTplus-AG/ifc-lite/issues/9352)). `bim.store.copyElements`, `arrayElements` and `copyToStoreys` return one ref per selected element per transform: a door selected with its wall used to be copied with the wall but left out of the result, so a copied floor came back one element short. New `copiesOfSelection` maps a selection to its copies. A copy whose top cannot follow its new storey is listed in its ref's `unattachedTops` (also in `copyToStoreysInStore`'s per-storey result, the MCP copy tools and a viewer toast); a copy whose placement cannot be read is now cleared and listed instead of staying attached at the wrong height. `copyProductInStore` writes the copy and its attachment re-bind atomically. `auto` attaches a level beam whose top face meets the storey above. The viewer's `bim.store.addCurtainWall` and `addColumnOnGrid` apply `TopConstraint` as headless does.

- [#9774](https://github.com/LTplus-AG/ifc-lite/pull/9774) [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32) Thanks [@louistrue](https://github.com/louistrue)! - Derive a structural analysis model from the physical one ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Beams, columns and members become curve members on their axis; slabs and walls become surface members on their mid-plane; member ends within a tolerance (default 0.05 m) share a node; a free member end moves along its own axis to meet another member's axis within a reach (default half that member's section plus the tolerance), and a member met in its interior is split, so beam-column joints on centroid axes become shared nodes; the report lists every moved end and every free end; footings and piles carry supports, or the nodes at the lowest level of the whole load-bearing structure do when no footing exists, flagged as guessed. Every member and node is linked to its physical element with `IfcRelAssignsToProduct`, and elements that already have a structural counterpart are skipped, so a second run writes nothing. `@ifc-lite/create` exports the three steps (`readStructuralDerivationFacts`, `planStructuralDerivation`, `applyStructuralDerivation`); `bim.store.planStructuralDerivation` and `bim.store.deriveStructuralAnalysisModel` are wired in the headless backend (`ifc-lite eval` and `run` scripts); the CLI adds `ifc-lite derive-structural`. A model that already has an analysis model is refused unless `whenAnalysisModelExists: 'add'` (CLI `--analysis-model-exists add`) derives the missing members into a new one. The plan carries that refusal (`plan.refusal`), so a caller can report it before applying. Apply checks the whole plan before its first write and writes in one atomic edit, so a refused plan writes nothing. Works on IFC2X3, IFC4 and IFC4X3. `@ifc-lite/parser` exports `effectiveStructuralView(store, view)`, the one adapter from an editable overlay to the structural read model, now shared by the viewer and the derivation. It also exports `effectiveStoreyResolver(store, context)`, which resolves the storeys of many products under one set of session edits without rebuilding the edited parent maps per product.

- [#9819](https://github.com/LTplus-AG/ifc-lite/pull/9819) [`b085c65`](https://github.com/LTplus-AG/ifc-lite/commit/b085c65b50c4355e5d0db202f4f486f5703b48c9) Thanks [@louistrue](https://github.com/louistrue)! - Add schema-aware structural scalar edits and ownership-aware structural removal. Required direct dependents refuse removal; relationships detach or retain surviving members, and shared resources stay live. Generic entity editing and removal keep their existing behavior.
  
  IFC2X3 curve members stop emitting an unreferenced axis direction. `StructuralCurveMemberBuildResult.axisDirectionId` is now optional because IFC2X3 has no Axis attribute.

- [#9340](https://github.com/LTplus-AG/ifc-lite/pull/9340) [`22777ff`](https://github.com/LTplus-AG/ifc-lite/commit/22777ff1da1b15770b42f890d0e1abb587e5a62d) Thanks [@louistrue](https://github.com/louistrue)! - Storey levels drive the elements that depend on them ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). Columns (grid-bound ones included), beams, members and curtain walls now follow their top attachment through a storey edit, like walls: a column takes the new height, a level beam rises with the storey above, a brace keeps its foot and reaches the new level, and a curtain wall is laid out again at the new height with every part kept. A railing that runs up a refit stair is stretched with it. A wall's top can attach to a slab's underside and follows the slab's storey. `IfcLite_StoreyAttachment.TopBinding` records whether a storey attachment is relative ("home storey + 1": an inserted storey re-binds it, a copy to another storey attaches to the storey above its new one) or explicit (it stays on its storey); records written before it read as relative when they name the next storey above, explicit otherwise. New: `setTopConstraintInStore` (`bim.store.setTopConstraint`), `planStoreyAdd` (`bim.store.planAddStorey`), `copyToStoreysInStore` (`bim.store.copyToStoreys`, one undoable copy to several storeys, results per storey), and a `TopConstraint` option on `bim.store.addWall`, `addColumn`, `addColumnOnGrid`, `addBeam`, `addMember` and `addCurtainWall`, whose `auto` default attaches an element drawn up to the storey above. Elements with no attachment record keep their height.

- [#9737](https://github.com/LTplus-AG/ifc-lite/pull/9737) [`ee3786b`](https://github.com/LTplus-AG/ifc-lite/commit/ee3786b45a038e2ad727879eb47bb13aad1022b2) Thanks [@louistrue](https://github.com/louistrue)! - Add structural surface member, curve connection and surface connection builders with schema-aware boundary conditions and planar topology. On `bim.store` they are optional backend methods, so existing custom backends still type-check; calling one on a backend without it throws "not available on this backend".

- [#9860](https://github.com/LTplus-AG/ifc-lite/pull/9860) [`9a8ef4c`](https://github.com/LTplus-AG/ifc-lite/commit/9a8ef4c2412c926c16beaae7b2b8be387bd25cc6) Thanks [@louistrue](https://github.com/louistrue)! - Add missing schema-aware structural builder variants, reusable loads and eccentric connection conditions, with lazy SDK/viewer authoring.
  
  This is an additive API change. Existing valid IFC inputs remain supported; the new refusals reject malformed, non-finite, or schema-invalid inputs rather than removing supported exports or behavior. Distribution validation applies to the new curve-action API.

- [#9356](https://github.com/LTplus-AG/ifc-lite/pull/9356) [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5) Thanks [@louistrue](https://github.com/louistrue)! - Roofs by footprint ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). `addRoofToStore` and `bim.store.addRoof` take `EdgeSlopes` (radians, one per footprint edge; 0 is a gable end) and `Overhang` (metres) on the rectangle and polygon forms. A hip, gable, mono-pitch, L-, T- or U-shaped roof is built from a weighted straight skeleton of the footprint: one `IfcRoof` with a plumb-cut solid per plane and its `HIP_ROOF`, `GABLE_ROOF`, `SHED_ROOF` or `FREEFORM` type. Each sloped edge is a pivot line at the base height. Footprints that are neither convex nor rectilinear are refused with a reason, as are slopes over 85° and overhangs that cross the eaves. The definition is recorded as `IfcLite_RoofFootprint`, and the planes report `Qto_RoofBaseQuantities`. New: `editFootprintRoofInStore` (`bim.store.editRoof`) changes one edge's slope, all slopes, the overhang or the thickness and rebuilds the planes as one atomic, undoable edit. The flat rectangle and polygon forms are unchanged.
  
  Angles are radians. Values above π/2 receive a degree-conversion hint; smaller numbers intended as degrees cannot be distinguished from radians.

- [#9398](https://github.com/LTplus-AG/ifc-lite/pull/9398) [`d8fbc55`](https://github.com/LTplus-AG/ifc-lite/commit/d8fbc550f6d8030ba61663d058fe02063291801a) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/create` and `@ifc-lite/sdk` now declare `sideEffects` ([#9200](https://github.com/LTplus-AG/ifc-lite/issues/9200)), so bundlers can drop the modules an app imports through the package index but never uses. `@ifc-lite/create` declares `false`. `@ifc-lite/sdk` names only its index: loading it registers the parser's schema check with `@ifc-lite/mutations`, which must still run whenever the SDK loads.
  
  New in `@ifc-lite/sdk`: `createModellingStoreBackendWithoutStoreys(resolve)` builds every modelling method except the storey ones (type `ModellingStoreBackendMethodsWithoutStoreys`), for a host that supplies its own storey methods. A bundle that calls only this factory leaves the storey planners out. `createModellingStoreBackend` is unchanged: it is that factory plus `createStoreyStoreBackend`.
  
  The viewer builds its startup modelling methods with the new factory, because its `bim.store` storey methods already come from its own history-tracked storey adapter, which loads on first use. It also keeps the QuickJS runtime core out of its eager `sandbox` chunk; the runtime now loads with the first script run. Nothing changes at runtime.

- [#9035](https://github.com/LTplus-AG/ifc-lite/pull/9035) [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c) Thanks [@louistrue](https://github.com/louistrue)! - Storey authoring in a loaded model ([#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). `@ifc-lite/create` can now add, rename, re-level (by elevation or floor-to-floor height) and delete `IfcBuildingStorey` in a parsed model, with geometry following the storey. Contents move through real placement writes. Contents placed outside the storey's placement chain get their own lift, and other storeys' products are held in place. Every invalid outcome is refused before anything is written, including a duplicate `GlobalId` (relationships included) and a reviewed plan the model has moved on from (`editStorey` / `deleteStorey` take it as `expected`; refused with code `stale`). A storey beyond the 50,000-product planning limit is refused with code `tooLarge`, and deleted products no longer count as a storey's contents. `bim.store` exposes the same operations (`listStoreyLevels`, `addStorey`, `renameStorey`, `planStoreyEdit`, `editStorey`, `planStoreyDelete`, `deleteStorey`). `@ifc-lite/export` exports `effectiveReferencers`, the live reverse-reference lookup `editOwnershipRefusal` already used; it now also rescans edited deferred property atoms.

- [#9121](https://github.com/LTplus-AG/ifc-lite/pull/9121) [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f) Thanks [@louistrue](https://github.com/louistrue)! - Storey authoring from the CLI and scripts ([#9025](https://github.com/LTplus-AG/ifc-lite/issues/9025), follow-up to [#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). `ifc-lite storey <file> list|add|rename|edit|delete` lists storeys, adds them with the neighbours' naming and spacing, re-levels them (`--elevation` or `--floor-height`), and deletes them (`--move-to` or `--delete-contents`), with `--dry-run` and `--json`. It runs the same `bim.store` path as the viewer and MCP, so geometry follows storeys and every refusal is reported before anything is written. `bim.store.suggestStorey` exposes the neighbour-based defaults, and MCP `storey_add` now uses it. Scripts in the viewer's sandbox get the storey methods, typed in the generated `bim` globals, and the assistant's store method list includes them.

- [#10417](https://github.com/LTplus-AG/ifc-lite/pull/10417) [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986) Thanks [@louistrue](https://github.com/louistrue)! - Record explicitly restricted IDS candidate populations in validation reports and portable report snapshots, preserving their scope independently of whole-model results.

- [#9412](https://github.com/LTplus-AG/ifc-lite/pull/9412) [`a6654c0`](https://github.com/LTplus-AG/ifc-lite/commit/a6654c05850e2a46a12de659aa2b4c581b0d88f7) Thanks [@louistrue](https://github.com/louistrue)! - Types now drive geometry ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)):
  
  - **Layered types size their walls and slabs.** `bim.store.assignType` brings each typed wall or slab to the total thickness of its effective layer set. So does `bim.store.assignMaterial` when it gives a type a new layer set. Both resize in the same undo step. An occurrence's own layer set usage still wins over its type's, and a body that is not a plain extrusion keeps its shape. The helpers are `applyLayerThicknessInStore`, `effectiveLayerSetThickness` and `typeOccurrencesInStore`.
  - **Placed doors and windows are typed.** `addHostedDoor` and `addHostedWindow`, and every caller of `addHostedElementInStore`, type the new door or window with an `IfcDoorType` or `IfcWindowType` named for its size, such as `Door 900 × 2100`. A live type of that name is reused. A custom operation or partitioning becomes `USERDEFINED` plus its description, as on the door itself. Pass `TypeId` to use a type of your own; IFC2X3 fills stay untyped.
  - **Materials carry their colour.** `addMaterial({ Color })` takes a hex string or 0..1 channels and writes an `IfcMaterialDefinitionRepresentation` with a styled surface colour.
  - **Copies keep one type relationship.** Copying a typed element now extends the type's `IfcRelDefinesByType` instead of adding a second one, which IFC forbids.
  - **IFC2X3 surface styles are schema-valid.** `IfcSurfaceStyleShading` is written with its colour alone, and a transparent colour uses `IfcSurfaceStyleRendering`. This applies to `bim.style` as well as material colours. In the viewer, adding a coloured material fences undo the way a layer set does, so undo can't strand its appearance records.

- [#9575](https://github.com/LTplus-AG/ifc-lite/pull/9575) [`b64ba30`](https://github.com/LTplus-AG/ifc-lite/commit/b64ba30c3382bf91c8db11ab3883614f576b8fd0) Thanks [@louistrue](https://github.com/louistrue)! - Attach wall tops to roof undersides, including pitched roofs. Refit wall tops when a slab or roof moves, keeping the target move and dependent geometry in one undoable edit.
  
  Expose attachment refresh for custom hosts that write target placements directly.

- [#9764](https://github.com/LTplus-AG/ifc-lite/pull/9764) [`7b15e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7b15e6b08b4529e2ebf422748fb6ba36d47cd196) Thanks [@louistrue](https://github.com/louistrue)! - Add constant structural planar and surface actions, point, curve and surface reactions, and result groups with assigned reactions and a load-group reference.

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - The headless schema lookup reads the schema tables through their getters, so a bundle that loads it does not keep the table constants (decoded when their chunk loads) in another chunk. Same contents.

- [#9411](https://github.com/LTplus-AG/ifc-lite/pull/9411) [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4) Thanks [@louistrue](https://github.com/louistrue)! - Publish synchronous authoring transactions and compound undo from touched overlay entries instead of copying the entire session. Index authored references for copy source resolution, add entity-scoped effective changes, and reuse schema name snapshots in relationship reads.

- [#10127](https://github.com/LTplus-AG/ifc-lite/pull/10127) [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167) Thanks [@louistrue](https://github.com/louistrue)! - Read raw authored property sets and current members through the session view, including type-owned sets and atomic drafts. Preserve empty type names and replace raw sets when high-level property edits are exported.

- [#9355](https://github.com/LTplus-AG/ifc-lite/pull/9355) [`23c730d`](https://github.com/LTplus-AG/ifc-lite/commit/23c730d90bc545dc9c5bfe083bceaf63d56eafe7) Thanks [@louistrue](https://github.com/louistrue)! - Share authored base quantity extraction between the viewer and headless SDK. CLI and MCP sessions now read and export wall, slab, roof, column and beam base quantities from live authored geometry while preserving loaded quantity sets.

- [#9413](https://github.com/LTplus-AG/ifc-lite/pull/9413) [`5558939`](https://github.com/LTplus-AG/ifc-lite/commit/55589392fb1f67b89f79283996668eebcb867bb3) Thanks [@louistrue](https://github.com/louistrue)! - The headless session (SDK, CLI and MCP) now reads back what it authored before export ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). `bim.materials()`, `bim.classifications()`, `bim.documents()` and `bim.typeProperties()` used to read only the model as parsed, so a material, a layer set usage, an `IfcRelDefinesByType` or a type property set added in the session showed up only after export and reopen. The shared headless query adapter now passes the live mutation view to the parser's material, classification and document resolvers. Type data follows the session's effective type relationship and the type's property sets, edits included. A session that only reads keeps the store-only path.

- [#9935](https://github.com/LTplus-AG/ifc-lite/pull/9935) [`cd4af81`](https://github.com/LTplus-AG/ifc-lite/commit/cd4af8155f5b42ed8e4710d3c0846a2b7326c252) Thanks [@louistrue](https://github.com/louistrue)! - Retyping a wall or slab that was drawn with a layered type now gives it the new type's layers ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). Such an element places its type's `IfcMaterialLayerSet` through an `IfcMaterialLayerSetUsage` of its own, and `bim.store.assignType` left that usage on the OLD type's set, so the element kept the old build-up and thickness: a 230 mm wall retyped to a 150 + 50 mm type stayed 230 mm in the model and in the exported IFC. `assignType` now re-points the usage at the new type's layer set first (`followTypeLayersOnRetypeInStore`, exported from `@ifc-lite/create`), re-centring a wall on its axis and splitting a usage shared with an element that is not being retyped; the body then takes the new total. An element whose layers differ from its old type keeps them, and a new type without layers changes nothing. In the viewer, "New type…" on a selected element starts the new type with the layers the element inherits, so "Apply to Type" reaches it, and the layers of one cut element that share a colour now fill per material in 2D drawings.

- [#9423](https://github.com/LTplus-AG/ifc-lite/pull/9423) [`e885a5e`](https://github.com/LTplus-AG/ifc-lite/commit/e885a5e05e4f72048077c0f47245bd8b02627c26) Thanks [@louistrue](https://github.com/louistrue)! - Compute generated room areas inside joined wall faces and keep their outlines and quantities with moved boundaries in one undo operation. Derive door, window, grid column, stair and curtain wall base quantities; read opening schedule dimensions from OverallWidth and OverallHeight when quantities are absent.
  
  Retain custom room detection settings across reopen, pair gross and net perimeters with their respective areas, reject unsupported quantity derivations, and measure mesh wall thickness perpendicular to its live axis. Opening dimension fallback is shared by schedule and export columns.
  
  SDK CSV/JSON exports also fall back to native opening dimensions when quantities are absent, while keeping explicit quantities. Retain an explicitly zero room snap tolerance during boundary updates.
  
  Wall transforms own their atomic draft and return notices when generated rooms must be retained after topology changes. Opening schedules, SDK exports and quantity derivation include StandardCase subtypes.

- [#9463](https://github.com/LTplus-AG/ifc-lite/pull/9463) [`4877fa5`](https://github.com/LTplus-AG/ifc-lite/commit/4877fa5116e999450190c8bc6ac6b8d0514d17bd) Thanks [@louistrue](https://github.com/louistrue)! - Editing a shared wall type's layers now regenerates the whole building it describes, as one undo step (Part of [#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). When a layered type sizes its occurrences (`applyLayerThicknessInStore`, behind `assignType` and `assignMaterial`), the generated rooms those walls bound take their new outline and net area in the same edit. A loaded wall or slab whose body changes also has its file's base quantity set updated in the same edit: Width, the volumes and whatever else the new body changes, while a value the edit did not change keeps the file's own measure. That holds for an imported model and for one exported and reopened.
  
  New functions:
  
  - **`typeLayerScopeInStore(target, typeId)`** splits a type's occurrences into those that inherit its layers and those that differ. An occurrence inherits when it has no material of its own, or when its own IfcMaterialLayerSetUsage places the type's layer set. `typeLayerSetInStore` reads the type's set.
  - **`retargetInheritingLayerUsagesInStore(target, typeId, newLayerSetId)`** points the inheriting usages at a type's new layer set, keeping a centred wall centred. A type layer edit then reaches walls drawn with their own usage too. A usage shared with an element that does not inherit is split, so the inheriting walls move to the new set and the other element keeps the old one; what the impact preview plans is what the edit applies.
  - **`takeLayerThicknessOutcome(editor)`** names every element whose body changed: the resized occurrences, the walls joined to them, their openings and the rooms. It also lists each occurrence that could not follow, such as a third-party body that is not a plain extrusion, with the reason.
  - **`previewTypeLayerImpact(target, typeId, thickness)`** reports the same thing without applying it, so a host can show the impact before Apply. It covers which occurrences resize, which differ from the type, which joined walls, openings and rooms change, and each room's net area before and after.
  
  `addElementTypeToStore` now also writes IfcSpatialElementType subtypes, so an IFC4 or IFC4X3 space can be given an IfcSpaceType.
  
  Rewriting a joined wall loaded from a file (a resize, a reshape, a join) no longer leaves the file's replaced Axis representation behind unreferenced. That broke IfcShapeModel.WR11, so the export of an edited loaded model failed express validation. The replaced representation is removed once nothing references it, together with its curve and points.
  
  In the viewer:
  
  - A type-scope layer edit (the Layers section's Type target, and reviewed `material.layers` with scope type) redraws every occurrence of the type, the walls joined to them and the generated rooms. Undo and Redo redraw them again.
  - Walls drawn while a type and a layer default are both active now place the type's layer set. A type without layers adopts the default when nothing it types disagrees. A later type edit therefore reaches those walls.
  - Before Apply, the Layers section says how many elements of the type will change and how many differ from it.
  - Any occurrence that keeps its previous body is named on screen with the reason.
  - "New type…" works on a space.
- Updated dependencies [[`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7), [`977535b`](https://github.com/LTplus-AG/ifc-lite/commit/977535ba8f8607ce3cafc96a51bfccb059b02fee), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`53c9f6c`](https://github.com/LTplus-AG/ifc-lite/commit/53c9f6c7a7e2a163a4ba64278a2cb9701d3a33b2), [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236), [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b), [`3a8747b`](https://github.com/LTplus-AG/ifc-lite/commit/3a8747b6f6fa9eeef5941c27acae0024cc700b40), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`63a0246`](https://github.com/LTplus-AG/ifc-lite/commit/63a0246ffaebf32c0a5f26a158f0214a87c3b5bc), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`34ea288`](https://github.com/LTplus-AG/ifc-lite/commit/34ea288d47295a7f03dbbc7008a618c9826f73fc), [`6f123aa`](https://github.com/LTplus-AG/ifc-lite/commit/6f123aa059aaf1552f578f0ecabcf108e82a21e2), [`d1c04bb`](https://github.com/LTplus-AG/ifc-lite/commit/d1c04bb65dec24294dacf04f5dbd21dc10c6d64b), [`b792acf`](https://github.com/LTplus-AG/ifc-lite/commit/b792acf540770dad934bc7c96a205428d959f445), [`8873f74`](https://github.com/LTplus-AG/ifc-lite/commit/8873f74607966a9b6be451ac8c7bc7f711b092d4), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`036a655`](https://github.com/LTplus-AG/ifc-lite/commit/036a655955bfde75720b4fc23e6f667240162d9e), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`25d868a`](https://github.com/LTplus-AG/ifc-lite/commit/25d868a507f3d582fcfbdab2bf879a3025bbfd26), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`95eceb1`](https://github.com/LTplus-AG/ifc-lite/commit/95eceb1b1615681ef04a8358708a4369759d8f14), [`0d704c7`](https://github.com/LTplus-AG/ifc-lite/commit/0d704c7195ff5cc7b6e08f326abc795023200b32), [`975113c`](https://github.com/LTplus-AG/ifc-lite/commit/975113cecbcfd828f64632cbf0bdf4ab916e35c4), [`e33f11b`](https://github.com/LTplus-AG/ifc-lite/commit/e33f11b6dc49f869f016ee2fb31215772ae2eef9), [`679df97`](https://github.com/LTplus-AG/ifc-lite/commit/679df97a0e8fc21997eac93c065797a93bee6b62), [`f4eb6e2`](https://github.com/LTplus-AG/ifc-lite/commit/f4eb6e28a630f249aaedef0a94047f67f93a1beb), [`83ddb9f`](https://github.com/LTplus-AG/ifc-lite/commit/83ddb9f479057970ddd7c9759f029ed67387b202), [`c853606`](https://github.com/LTplus-AG/ifc-lite/commit/c853606353a910b8bce0e32eaa12462fc6e23c1b), [`b085c65`](https://github.com/LTplus-AG/ifc-lite/commit/b085c65b50c4355e5d0db202f4f486f5703b48c9), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`41a22de`](https://github.com/LTplus-AG/ifc-lite/commit/41a22de54b9e0a44340b7de08cfe878511bc7acd), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`74c9c09`](https://github.com/LTplus-AG/ifc-lite/commit/74c9c09a7f98abb8fdc87755d26e2c469d04781a), [`7a98150`](https://github.com/LTplus-AG/ifc-lite/commit/7a98150d8512c300595606bfaad2c71fe17cad56), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`dfe517f`](https://github.com/LTplus-AG/ifc-lite/commit/dfe517f05880005f4865f784c5b9b38feebf0705), [`fc03027`](https://github.com/LTplus-AG/ifc-lite/commit/fc0302759de14482ad4cfa1a4c6d68666d296b49), [`23c730d`](https://github.com/LTplus-AG/ifc-lite/commit/23c730d90bc545dc9c5bfe083bceaf63d56eafe7), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`23f2f05`](https://github.com/LTplus-AG/ifc-lite/commit/23f2f0562aa2c60d7114769b39431d73d5661f02), [`055ca50`](https://github.com/LTplus-AG/ifc-lite/commit/055ca50e382e00b6fdda6e82ad13b70b85692fc0), [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`22777ff`](https://github.com/LTplus-AG/ifc-lite/commit/22777ff1da1b15770b42f890d0e1abb587e5a62d), [`d3ae509`](https://github.com/LTplus-AG/ifc-lite/commit/d3ae509dee0051a686a6ec216c18c68d3e8659fa), [`ee3786b`](https://github.com/LTplus-AG/ifc-lite/commit/ee3786b45a038e2ad727879eb47bb13aad1022b2), [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`6b14db9`](https://github.com/LTplus-AG/ifc-lite/commit/6b14db99d3404cc12088f629bda6c4e6e1b5df6a), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`9a8ef4c`](https://github.com/LTplus-AG/ifc-lite/commit/9a8ef4c2412c926c16beaae7b2b8be387bd25cc6), [`d315fd3`](https://github.com/LTplus-AG/ifc-lite/commit/d315fd340c41a18090b68cc856234765a88b7cbd), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`165704a`](https://github.com/LTplus-AG/ifc-lite/commit/165704a9df87ab035dddc88b75b028da067c6308), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`5af1f4b`](https://github.com/LTplus-AG/ifc-lite/commit/5af1f4bd53d22d354bc5a01fcae14231c83b83a5), [`235d679`](https://github.com/LTplus-AG/ifc-lite/commit/235d67987352f8aeceea1fb4eefebca0aec2bca5), [`cd4af81`](https://github.com/LTplus-AG/ifc-lite/commit/cd4af8155f5b42ed8e4710d3c0846a2b7326c252), [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5), [`8011ae0`](https://github.com/LTplus-AG/ifc-lite/commit/8011ae0486553f9cda0e605d3354b620ff887237), [`a5504d1`](https://github.com/LTplus-AG/ifc-lite/commit/a5504d1647ae1799b302a2555e7051cb988689ea), [`d8fbc55`](https://github.com/LTplus-AG/ifc-lite/commit/d8fbc550f6d8030ba61663d058fe02063291801a), [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f), [`f549c19`](https://github.com/LTplus-AG/ifc-lite/commit/f549c1931835922b866b9a32f095f10af8376b9a), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`f31ebfe`](https://github.com/LTplus-AG/ifc-lite/commit/f31ebfed250944df593761201b6809d04ca43c8b), [`77e8dab`](https://github.com/LTplus-AG/ifc-lite/commit/77e8dabc11c8e001b6822d95a19ee4afefa33308), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c), [`94b6c80`](https://github.com/LTplus-AG/ifc-lite/commit/94b6c808d4e623af8ff1c16451f65d1ff0f0108b), [`91e8816`](https://github.com/LTplus-AG/ifc-lite/commit/91e88161834bebb81d71daef3c5d1b6d28862d8b), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`b8a6eb2`](https://github.com/LTplus-AG/ifc-lite/commit/b8a6eb271d723d30895d10b99715dc2b2dd50924), [`f7c35e3`](https://github.com/LTplus-AG/ifc-lite/commit/f7c35e31174a16d997fd5363e678b5859ff1926f), [`8eed486`](https://github.com/LTplus-AG/ifc-lite/commit/8eed4868e31bdb5f376373f405a94f20f4238229), [`02d151e`](https://github.com/LTplus-AG/ifc-lite/commit/02d151ec5117d5c484f7d4171284b720c4401e52), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`46c2836`](https://github.com/LTplus-AG/ifc-lite/commit/46c2836224d8bcbaec3080fd06cb34a1208b1d4a), [`8ac4b63`](https://github.com/LTplus-AG/ifc-lite/commit/8ac4b630e17e53b892c144d27f1da9a7c93f70e1), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`23dbe53`](https://github.com/LTplus-AG/ifc-lite/commit/23dbe53840ef02091a53afe2b2bd0e5a131a9770), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`99340ce`](https://github.com/LTplus-AG/ifc-lite/commit/99340cef8f61ef400c62437d51c7c78bd5507799), [`d45ace6`](https://github.com/LTplus-AG/ifc-lite/commit/d45ace6b65a63b2fce1acb6e650e9bc54d8a4bd3), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec), [`e885a5e`](https://github.com/LTplus-AG/ifc-lite/commit/e885a5e05e4f72048077c0f47245bd8b02627c26), [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986), [`4877fa5`](https://github.com/LTplus-AG/ifc-lite/commit/4877fa5116e999450190c8bc6ac6b8d0514d17bd), [`a6654c0`](https://github.com/LTplus-AG/ifc-lite/commit/a6654c05850e2a46a12de659aa2b4c581b0d88f7), [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`b64ba30`](https://github.com/LTplus-AG/ifc-lite/commit/b64ba30c3382bf91c8db11ab3883614f576b8fd0), [`7b15e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7b15e6b08b4529e2ebf422748fb6ba36d47cd196), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/create@6.0.0
  - @ifc-lite/export@4.14.0
  - @ifc-lite/mutations@4.0.0
  - @ifc-lite/drawing-2d@5.1.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/ids-authoring@0.3.5
  - @ifc-lite/ids@3.5.0
  - @ifc-lite/parser@10.0.0
  - @ifc-lite/lists@3.3.0
  - @ifc-lite/clash@3.0.0
  - @ifc-lite/query@2.5.5

## 9.6.1

### Patch Changes

- Updated dependencies [[`a75b717`](https://github.com/LTplus-AG/ifc-lite/commit/a75b71705172edb0cc1b04e595ad3d274bc257c5), [`2fa7dc6`](https://github.com/LTplus-AG/ifc-lite/commit/2fa7dc6d2640cd62dc212d40976ace7721e0f566), [`8eefa8e`](https://github.com/LTplus-AG/ifc-lite/commit/8eefa8ec68c25b595bf3bce92f406b767c3f9f1f)]:
  - @ifc-lite/drawing-2d@5.0.0
  - @ifc-lite/query@2.5.4

## 9.6.0

### Minor Changes

- [#8062](https://github.com/LTplus-AG/ifc-lite/pull/8062) [`2997d3d`](https://github.com/LTplus-AG/ifc-lite/commit/2997d3d328d15db123aaed25fab095bf6265f1dc) Thanks [@louistrue](https://github.com/louistrue)! - Preserve untouched type-owned property siblings when CLI mutate, gym, SDK, or MCP edits a type definition. Seed property and quantity overlays from HasPropertySets for schema-declared IfcTypeObject subtypes, including IFC2X3 style classes. Expose configureSourceMutationView from the SDK headless entry point for hosts that construct their own overlays.

- [#7646](https://github.com/LTplus-AG/ifc-lite/pull/7646) [`a3148f1`](https://github.com/LTplus-AG/ifc-lite/commit/a3148f11f644bf3d0237a34eadce0f665ff2d104) Thanks [@louistrue](https://github.com/louistrue)! - Compose the CLI from the shared SDK headless implementation, retaining its constructor, model-ID aliases, authoring adapters and error/scalar contracts. Pending attribute edits now appear consistently in CLI attributes, queries and exports. Raw host adapters can explicitly supply model aliases and query normalization policies.

- [#7586](https://github.com/LTplus-AG/ifc-lite/pull/7586) [`b0266d9`](https://github.com/LTplus-AG/ifc-lite/commit/b0266d9317d3b839082d2f5440fd7dd83a3f9fe0) Thanks [@louistrue](https://github.com/louistrue)! - Several cutting planes through BCF and the SDK ([#7545](https://github.com/LTplus-AG/ifc-lite/issues/7545)). `createViewpoint({ sectionPlanes })` writes one `ClippingPlanes` entry per enabled plane and `extractViewpointState` returns them all as `sectionPlanes` (the first still as `sectionPlane`). `bim.viewer` gains `getSections()`, `setSections()`, `addSection()` and `removeSection(id)`; a backend that clips with a single plane keeps working (the new methods are optional on `ViewerBackendMethods` and fall back to `getSection` / `setSection`). `bim.bcf.createViewpoint` and `extractViewpointState` take and return `sectionPlanes` too.

- [#7634](https://github.com/LTplus-AG/ifc-lite/pull/7634) [`7a0ee87`](https://github.com/LTplus-AG/ifc-lite/commit/7a0ee878b68fb572d8b617cd8d07456a02acbea8) Thanks [@louistrue](https://github.com/louistrue)! - Share the live-overlay headless query and record-folding implementation through the SDK headless subpath. MCP now consumes the SDK-owned reader without changing existing model or query entry points.

- [#7636](https://github.com/LTplus-AG/ifc-lite/pull/7636) [`711da91`](https://github.com/LTplus-AG/ifc-lite/commit/711da919ee815bfaaa71ec6173b572f6b1811c69) Thanks [@louistrue](https://github.com/louistrue)! - Add a supported headless open/query/edit/export/close model session with structured backend capability refusals and closed-session errors. Move the existing MCP backend composition into the SDK and preserve the MCP constructor and native geometry adapters.

### Patch Changes

- [#7597](https://github.com/LTplus-AG/ifc-lite/pull/7597) [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63) Thanks [@louistrue](https://github.com/louistrue)! - Keep a PAGE directive's apostrophe operand (`'Para \S\' 5'`) inside its STEP string in the CLI's extract, subset, validate and mutate scanners, the cost-removal reference guard, group-graph reference reads and list parsing. They closed the string at the operand, which dropped real references, shifted argument slots and read `#N` text as a reference.
  
  The geometry content hash (Rust, shipped in `@ifc-lite/wasm`) also walks STEP strings by the shared rule, so a record holding a PAGE-operand literal hashes the same as its equivalent text.
- Updated dependencies [[`d9cd4ce`](https://github.com/LTplus-AG/ifc-lite/commit/d9cd4ce76e4a571708f0c65fce8705c337309b12), [`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`2143db2`](https://github.com/LTplus-AG/ifc-lite/commit/2143db224f0ab1b79469af1515f7ec9d671c8429), [`b0b670f`](https://github.com/LTplus-AG/ifc-lite/commit/b0b670f0cfd704ceb7c78a622f5730d0cd9510de), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee), [`b2d6a29`](https://github.com/LTplus-AG/ifc-lite/commit/b2d6a29145d58f6fbc77dbdc2b0e1c2c5a3b6577), [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`2344a55`](https://github.com/LTplus-AG/ifc-lite/commit/2344a5577e5efad5fd1be92f8049dbbda563e298), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`3addab1`](https://github.com/LTplus-AG/ifc-lite/commit/3addab1d31256dc592845f028a11269a8cca39b4), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805), [`b9ca25d`](https://github.com/LTplus-AG/ifc-lite/commit/b9ca25d0fbab3f4e7e52905a48ddc2f2936df5ed), [`b0266d9`](https://github.com/LTplus-AG/ifc-lite/commit/b0266d9317d3b839082d2f5440fd7dd83a3f9fe0), [`2fa2916`](https://github.com/LTplus-AG/ifc-lite/commit/2fa291616f1b8f0f4194af3879f9640615926125), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e), [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f), [`2567025`](https://github.com/LTplus-AG/ifc-lite/commit/256702564c78b193bae2474de4adbe6e4db83775), [`4f31972`](https://github.com/LTplus-AG/ifc-lite/commit/4f3197201f5f89e332564a12b8d8fae02a671468), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`8bc1176`](https://github.com/LTplus-AG/ifc-lite/commit/8bc11763c0fe3e673a819b8345e207d7a5f8ba4f), [`c53cfaa`](https://github.com/LTplus-AG/ifc-lite/commit/c53cfaa3a2034638f4c4ab40f7674b29e0528fed), [`5fac092`](https://github.com/LTplus-AG/ifc-lite/commit/5fac092d7e3b7ddc05c074a54ba6ee3c78f198cc), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`61d2092`](https://github.com/LTplus-AG/ifc-lite/commit/61d209288c1b117d405628ead302d0ee700bd2a0), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419)]:
  - @ifc-lite/clash@2.4.5
  - @ifc-lite/parser@9.6.0
  - @ifc-lite/data@6.3.0
  - @ifc-lite/export@4.12.0
  - @ifc-lite/create@5.1.1
  - @ifc-lite/ids@3.4.0
  - @ifc-lite/ids-authoring@0.3.0
  - @ifc-lite/drawing-2d@4.3.0
  - @ifc-lite/bcf@5.1.0
  - @ifc-lite/encoding@2.4.0
  - @ifc-lite/lists@3.1.8

## 9.5.0

### Minor Changes

- [#7529](https://github.com/LTplus-AG/ifc-lite/pull/7529) [`b430679`](https://github.com/LTplus-AG/ifc-lite/commit/b430679857a4550153b7c1ac229ce8d135a8de3d) Thanks [@louistrue](https://github.com/louistrue)! - Read supplied SavedAnalysisRun and SavedValidationReport evidence as historical Review facts through the portable SDK reader, with full source and columnar identity binding, read-only model leases, explicit unbound evidence and no native execution attestation. Preserve native evidence and per-kind coverage without allocating editors or rerunning validation.
  
  Charge object-property names as well as string values against the existing native and portable Review text budget. Native captures exceeding that shared budget are refused as capture-bound, preserving the independent native analysis report and explicit unknown capture inventory.

### Patch Changes

- [#7558](https://github.com/LTplus-AG/ifc-lite/pull/7558) [`d02a6be`](https://github.com/LTplus-AG/ifc-lite/commit/d02a6bec46e9791075431853cb1b131e409d382e) Thanks [@louistrue](https://github.com/louistrue)! - Preserve supplied historical Review facts for eligible owners when an unrelated scoped model has no source, an edited overlay, or unavailable identity columns. Keep all catalog leases and source-hash collision checks, leaving unavailable-owner evidence explicitly unbound without weakening existing security or work bounds.
- Updated dependencies [[`4a5e545`](https://github.com/LTplus-AG/ifc-lite/commit/4a5e545761859432c7dcbfa31df7f499ed1673ec)]:
  - @ifc-lite/ids@3.3.4
  - @ifc-lite/ids-authoring@0.2.4
  - @ifc-lite/lists@3.1.5

## 9.4.0

### Minor Changes

- [#7528](https://github.com/LTplus-AG/ifc-lite/pull/7528) [`46d34e4`](https://github.com/LTplus-AG/ifc-lite/commit/46d34e457c2d6f02a17ef05f0b1572803c17d30e) Thanks [@louistrue](https://github.com/louistrue)! - Expose the viewer's canonical clash and saved-validation finding normalizers through the Review subpath. Preserve native statuses, historical evidence, incomplete coverage, and model-qualified occurrence identity.

## 9.3.0

### Minor Changes

- [#7510](https://github.com/LTplus-AG/ifc-lite/pull/7510) [`d3afa55`](https://github.com/LTplus-AG/ifc-lite/commit/d3afa5541ad6b97e8338a3a74927670b6faf9e26) Thanks [@louistrue](https://github.com/louistrue)! - Share the existing saved-analysis, IDS and manual report codecs through the Review SDK. Viewer save, import and source binding now consume the same wire validators, preserving legacy evidence and refusal semantics.

- [#7477](https://github.com/LTplus-AG/ifc-lite/pull/7477) [`b5e0626`](https://github.com/LTplus-AG/ifc-lite/commit/b5e0626725cb6233fef25c8ce69d354146dad310) Thanks [@louistrue](https://github.com/louistrue)! - Retain native IDS/information Review facts with full source/run provenance and expose bounded, read-only host-provided Flow reads with whole-target scope filtering and explicit unsupported/incomplete source states. Bound concurrent producer admission and known-credential enrollment, and preserve unknown counts when a read is refused.

### Patch Changes

- Updated dependencies [[`eb1a1ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb1a1ce20f80c0b5a71fc73f4e4d25043997db6d)]:
  - @ifc-lite/ids@3.3.3
  - @ifc-lite/ids-authoring@0.2.3
  - @ifc-lite/lists@3.1.3

## 9.2.0

### Minor Changes

- [#7470](https://github.com/LTplus-AG/ifc-lite/pull/7470) [`d656e9a`](https://github.com/LTplus-AG/ifc-lite/commit/d656e9ab00d4d89e04846aa4b44ef9ccaea6a44b) Thanks [@louistrue](https://github.com/louistrue)! - Share pure read-only native Review finding, card and identity normalization through the SDK review subpath, consumed by the existing viewer collector. Native evaluation caps remain explicitly incomplete rather than confirming absence; hiding passing detail rows from a fully evaluated run preserves complete coverage.

### Patch Changes

- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e), [`e8d3d6c`](https://github.com/LTplus-AG/ifc-lite/commit/e8d3d6cf23aee7ed529d884c7c4f4a21cf6b50d3), [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711), [`f221e64`](https://github.com/LTplus-AG/ifc-lite/commit/f221e64e0bc1829ccf5271b3fd1deb877d9cc2d3)]:
  - @ifc-lite/parser@9.5.0
  - @ifc-lite/bcf@5.0.1
  - @ifc-lite/ids@3.3.2
  - @ifc-lite/ids-authoring@0.2.2
  - @ifc-lite/lists@3.1.2

## 9.1.0

### Minor Changes

- [#6740](https://github.com/LTplus-AG/ifc-lite/pull/6740) [`3f681d9`](https://github.com/LTplus-AG/ifc-lite/commit/3f681d952dc2bae1dc715210354cf2705b1edac0) Thanks [@louistrue](https://github.com/louistrue)! - Expose the Model workspace's atomic physical hosted-element edit through loaded-store SDK and MCP methods, preserving identity and compound Undo.

- [#6738](https://github.com/LTplus-AG/ifc-lite/pull/6738) [`b4899b0`](https://github.com/LTplus-AG/ifc-lite/commit/b4899b017f037ad629ee2b8a5fa34cdf56e8af72) Thanks [@louistrue](https://github.com/louistrue)! - Expose loaded-model curtain wall, design grid and grid-bound column creation through the typed SDK and public MCP commands, using the Model workspace builders and compound Undo.

- [#7288](https://github.com/LTplus-AG/ifc-lite/pull/7288) [`06c45b2`](https://github.com/LTplus-AG/ifc-lite/commit/06c45b21a478f62c5ea8c89a0a8dd0c09fc43e69) Thanks [@louistrue](https://github.com/louistrue)! - Expose detached native Room preparation with explicit synchronous approval, freshness validation and disposal. Keep ordinary roomCommand calls executing the same native action and grouped Undo behavior.

- [#6761](https://github.com/LTplus-AG/ifc-lite/pull/6761) [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849) Thanks [@louistrue](https://github.com/louistrue)! - Expose native mesh alignment through one shared atomic planner for viewer, SDK, sandbox and MCP.

- [#6666](https://github.com/LTplus-AG/ifc-lite/pull/6666) [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic loaded-model creation for the existing eight ordinary builders across viewer, SDK and the MCP headless backend. Public MCP flows can create the four kinds exposed by existing element-spec nodes: wall, column, beam and slab, with complete recorded undo. Late creation refusals retain all prior records and leave no helper entities. Preserve existing placement and owner-history defaults, and include the IFC2X3 slab PredefinedType attribute in saved records.

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - New `bim.ids.authoring` namespace: `open(xml)` and `create(title)` return an `IDSAuthoringDocument` with `apply(ops)`, `undo()`, `redo()`, `lint()`, `pathOf(nodeId)` and `write()`. Edits go through the same typed operations and grounding gate as the IDS editor and the MCP `ids_apply_ops` tool. A batch that names an entity, property set or property the IFC schema does not have is refused as a whole, and `errors` lists each problem with ranked candidates. `write()` throws rather than return XML that would lose content.

- [#6645](https://github.com/LTplus-AG/ifc-lite/pull/6645) [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f) Thanks [@louistrue](https://github.com/louistrue)! - Add optional IFC datatype declarations to direct SDK property mutations, validated against the exporter's existing IfcValue schema and domain rules. Specific measures, including whole-number IfcThermalTransmittanceMeasure values, retain their declarations through headless/viewer overlays and STEP export. Existing four-argument calls retain their original primitive inference. Expose the shared declaration validator for the SDK and collaboration adapter consumers.

- [#6676](https://github.com/LTplus-AG/ifc-lite/pull/6676) [`29e1088`](https://github.com/LTplus-AG/ifc-lite/commit/29e1088dda6777f7086bd122208ce7bda8db1d89) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical parameterised column, beam and member sections and column RefDirection in SDK types; preserve rectangular interfaces and existing runtime validation.

- [#7325](https://github.com/LTplus-AG/ifc-lite/pull/7325) [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7) Thanks [@louistrue](https://github.com/louistrue)! - Add the explicit native Room `autoAll` action to canonical prepared Room commands. It enumerates complete current storeys in one model, reports per-storey coverage, prepares one detached graph and commits one native recorded operation; unavailable coverage refuses partial approval. Hosts may supply current geometry/frame lease validation.

- [#6758](https://github.com/LTplus-AG/ifc-lite/pull/6758) [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0) Thanks [@louistrue](https://github.com/louistrue)! - Expose shared native Room planning and atomic command operations to SDK hosts. Await asynchronous SDK channel results before structured cloning, and share the viewer's native layout cache and Undo history. Room Update rejects malformed wire ID lists, including sparse arrays, before model resolution or native preparation. Responses that cannot be structured-cloned now return the canonical error envelope instead of leaving channel requests to time out.

- [#6710](https://github.com/LTplus-AG/ifc-lite/pull/6710) [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb) Thanks [@louistrue](https://github.com/louistrue)! - Add optional SDK and loaded-model MCP stair and railing authoring, with atomic tracked replacement and unique stair assembly removal. Reuse canonical builders and retain prior model work when creation or ownership checks refuse a replacement.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Expose read-only native Room queries, reuse unchanged prepared storey geometry, and distinguish cancellation, retryable model conflicts and unavailable native runtime from invalid input. Unexpected native Room preparation failures report INTERNAL_ERROR rather than invalid input.

- [#7345](https://github.com/LTplus-AG/ifc-lite/pull/7345) [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2) Thanks [@louistrue](https://github.com/louistrue)! - Add source- and Root-pinned generic IfcGroup creation, complete membership
  replacement, and safe removal through one canonical native graph owner. SDK,
  CLI and sandbox hosts share the same lifecycle; the viewer records one Undo.

- [#6801](https://github.com/LTplus-AG/ifc-lite/pull/6801) [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9) Thanks [@louistrue](https://github.com/louistrue)! - Read tasks' output products from `IfcRelAssignsToProduct` ([#6749](https://github.com/LTplus-AG/ifc-lite/issues/6749)). buildingSMART's construction-scheduling examples link each `IfcTask` to the product it builds this way: the task goes in `RelatedObjects` and the product in `RelatingProduct`. Before this change only `IfcRelAssignsToProcess` inputs were read, so these schedules reached the Gantt with no products. Each task now has `outputProductExpressIds` / `outputProductGlobalIds`, kept separate from the input lists. `taskProductExpressIds` / `taskProductGlobalIds` return inputs and outputs together. The 4D animation, Gantt ↔ 3D selection, the Properties schedule card, charts and product unassign all use both lists. Edited exports write outputs back as `IfcRelAssignsToProduct` and remove the original relation. Cost items assigned to the same product are kept. In sandbox scripts, outputs appear as `OutputProductExpressIds` / `OutputProductGlobalIds`.

- [#6757](https://github.com/LTplus-AG/ifc-lite/pull/6757) [`525cfba`](https://github.com/LTplus-AG/ifc-lite/commit/525cfba75d3e124d3dae51134cb43a87c258a8d9) Thanks [@louistrue](https://github.com/louistrue)! - Expose atomic loaded-model Copy, Array, Move, Rotate, Size, Wall Endpoints, Split and Trim/Extend through the canonical viewer cores and public MCP tools.

### Patch Changes

- [#7325](https://github.com/LTplus-AG/ifc-lite/pull/7325) [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7) Thanks [@louistrue](https://github.com/louistrue)! - Share complete current native room populations between AutoAll preparation and review, including spaces without readable geometry. Keep unavailable coverage distinct from an empty plan.

- [#6759](https://github.com/LTplus-AG/ifc-lite/pull/6759) [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881) Thanks [@louistrue](https://github.com/louistrue)! - Expose a monotonic live-overlay invalidation token and use it for native Room preparation and geometry caching. History-free canonical edits and Undo/Redo now invalidate stale native preparation and cached geometry without changing the recorded Undo history.

- [#6758](https://github.com/LTplus-AG/ifc-lite/pull/6758) [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0) Thanks [@louistrue](https://github.com/louistrue)! - Record native Room layout edits in ordinary session history even when no IFC rooms exist. Session markers never fabricate IFC attribute changes or collaboration operations, and layout Undo/Redo revisits the exact retained native plate.
- Updated dependencies [[`036f227`](https://github.com/LTplus-AG/ifc-lite/commit/036f227605f10d686c8300b1fb5bd95db350df0a), [`9aa09ce`](https://github.com/LTplus-AG/ifc-lite/commit/9aa09cedcea3b146e7b91922bf07603d440e0f5c), [`982e622`](https://github.com/LTplus-AG/ifc-lite/commit/982e6223df02269a76582e6a4b81c665dad2532a), [`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`08b2a8e`](https://github.com/LTplus-AG/ifc-lite/commit/08b2a8e4874398884e6a1cf0cb2834c6b2cbc999), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`0974706`](https://github.com/LTplus-AG/ifc-lite/commit/097470699749b6ebe6494ec280a59eb5882874e2), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`5d3e14f`](https://github.com/LTplus-AG/ifc-lite/commit/5d3e14febefe47f9967efdbb130a6a236c64110f), [`c61932d`](https://github.com/LTplus-AG/ifc-lite/commit/c61932d4a9d85efe1b0f817a5274a115f0571ee3), [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad), [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7), [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9), [`155404e`](https://github.com/LTplus-AG/ifc-lite/commit/155404e8d9aff9be723f8e74612aded08018ab49), [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a), [`90163b6`](https://github.com/LTplus-AG/ifc-lite/commit/90163b66a472635d8ee314db4cd430fde0eb324a), [`0256886`](https://github.com/LTplus-AG/ifc-lite/commit/0256886c10ec0a1dd81eded6f8e6f57914727d68), [`8b7e292`](https://github.com/LTplus-AG/ifc-lite/commit/8b7e29257c2ab04d7831751c2d998ad73f52b1a7), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`42f66fb`](https://github.com/LTplus-AG/ifc-lite/commit/42f66fb3a0b10786445ab1714c0b2a2d9ea3f20a), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`f95a559`](https://github.com/LTplus-AG/ifc-lite/commit/f95a559719c9131cc6ae69ee880b46caf585538f), [`fd30c8f`](https://github.com/LTplus-AG/ifc-lite/commit/fd30c8fac106ad06bae5869169377165ebfc8216), [`885055e`](https://github.com/LTplus-AG/ifc-lite/commit/885055e09aebde8bf62a6c0cf98e9efb85b6980f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`59b0c5c`](https://github.com/LTplus-AG/ifc-lite/commit/59b0c5c82c66878caed7dde3330f2e274bbf1811), [`693f991`](https://github.com/LTplus-AG/ifc-lite/commit/693f99104df0e7237531f986e1a3c5b015fe49d9), [`62f3961`](https://github.com/LTplus-AG/ifc-lite/commit/62f3961f6680361bf948a00748ce21b2dbef9cb6), [`25a8f4c`](https://github.com/LTplus-AG/ifc-lite/commit/25a8f4c7f4dd7633cf5b082ab77525c054022dcd), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`7870162`](https://github.com/LTplus-AG/ifc-lite/commit/78701623e2f44677a6cb9e3b40072f90a75c74ab), [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f), [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f), [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`93b69a1`](https://github.com/LTplus-AG/ifc-lite/commit/93b69a18804887bd0f187847af1a39f612a96e4d), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`3eb0418`](https://github.com/LTplus-AG/ifc-lite/commit/3eb041838ce4a55e74dc50db212124be6458e421), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed), [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`f43d101`](https://github.com/LTplus-AG/ifc-lite/commit/f43d101f55d5312bc8ab3b0483899d18e19d3500), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a), [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf), [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7), [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762), [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb), [`85a7a14`](https://github.com/LTplus-AG/ifc-lite/commit/85a7a14f2d7dfba9373d57540bef570a3adac918), [`b3a9913`](https://github.com/LTplus-AG/ifc-lite/commit/b3a991363d5b5f79cec77901a1ff870635214a95), [`c1a4ede`](https://github.com/LTplus-AG/ifc-lite/commit/c1a4ede360aeab837709b9731940092e1c42d962), [`778bc74`](https://github.com/LTplus-AG/ifc-lite/commit/778bc74ce22572346ed54e3891bb2ad0689e7774), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`34c33ab`](https://github.com/LTplus-AG/ifc-lite/commit/34c33ab7a9cf539ad5878be89b7a8afd69aab514), [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7), [`faf3084`](https://github.com/LTplus-AG/ifc-lite/commit/faf3084dbd0f40a0dafa49bb06c55f8c1be40a7f), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`2ea1c5d`](https://github.com/LTplus-AG/ifc-lite/commit/2ea1c5d9c708b5fcbd065e938d72769df3e3483a), [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7), [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`c373aef`](https://github.com/LTplus-AG/ifc-lite/commit/c373aef5680a2fafc8b270c0040ed97aeeaa5838), [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a), [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890), [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`f445a8e`](https://github.com/LTplus-AG/ifc-lite/commit/f445a8eb625428e0fb25dac938f7453b5f74e333), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77), [`525cfba`](https://github.com/LTplus-AG/ifc-lite/commit/525cfba75d3e124d3dae51134cb43a87c258a8d9), [`3a6219b`](https://github.com/LTplus-AG/ifc-lite/commit/3a6219b5ce66df70f272e770b7cedf5041c91ad4)]:
  - @ifc-lite/create@5.0.0
  - @ifc-lite/mutations@3.2.0
  - @ifc-lite/parser@9.3.0
  - @ifc-lite/export@4.10.0
  - @ifc-lite/ids@3.3.0
  - @ifc-lite/ids-authoring@0.2.0
  - @ifc-lite/lists@3.1.0
  - @ifc-lite/data@6.2.0
  - @ifc-lite/lens@2.2.0
  - @ifc-lite/drawing-2d@4.2.0

## 9.0.0

### Major Changes

- [#6541](https://github.com/LTplus-AG/ifc-lite/pull/6541) [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb) Thanks [@louistrue](https://github.com/louistrue)! - Expose canonical atomic wall joins through SDK, sandbox and MCP. Protect hosted cuts at joined end faces and use shared compound recording to restore complete earlier overlay graphs in one undo.
  
  The SDK backend contract now requires `StoreBackendMethods.joinWalls`. Third-party backends must implement this method when upgrading.
  
  `joinWallsInStore` now refuses unreadable hosted opening geometry and cuts that would extend beyond either joined end face. These calls previously succeeded, so callers must handle the expanded runtime error contract when upgrading `@ifc-lite/create`.

### Minor Changes

- [#6539](https://github.com/LTplus-AG/ifc-lite/pull/6539) [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic hosted placement between viewer, SDK and MCP. Refuse wall cuts that do not fit, overlap source or overlay openings, or have unreadable geometry; measure mapped opening bounds and undo complete MCP placements in one operation. Explicit unreadable placement axes and incomplete body/profile references are refused rather than replaced by default or partial bounds.

### Patch Changes

- Updated dependencies [[`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f), [`495591f`](https://github.com/LTplus-AG/ifc-lite/commit/495591f97d5c6328bf122b1ed0940149f91d25f8), [`9eeefec`](https://github.com/LTplus-AG/ifc-lite/commit/9eeefec2d62444f6fbb61c7f5ea1a42713e76fe3), [`ff2d452`](https://github.com/LTplus-AG/ifc-lite/commit/ff2d452d8a85a1306fc984dc7b8283c48dd706fc), [`b0617b5`](https://github.com/LTplus-AG/ifc-lite/commit/b0617b5306f4562b2a635ae2f6325297e51d55d3), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb), [`c380322`](https://github.com/LTplus-AG/ifc-lite/commit/c3803226a6a6b11fd23e1472ae5f54d7c4ebc083), [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3), [`6acbc17`](https://github.com/LTplus-AG/ifc-lite/commit/6acbc17f88aa58baf5d8f258582b41fc4b6ca094), [`4a9e7ad`](https://github.com/LTplus-AG/ifc-lite/commit/4a9e7ad337bafc495aa02be9e46a6ef130b9a075), [`ba5b8c0`](https://github.com/LTplus-AG/ifc-lite/commit/ba5b8c0de4cf957001cae181b4e1201ce5c86136), [`20c9c90`](https://github.com/LTplus-AG/ifc-lite/commit/20c9c90a658d6d62a544c72ef39e28de2baeac34), [`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f), [`7dda95f`](https://github.com/LTplus-AG/ifc-lite/commit/7dda95f8b39222dc25479c0037b3b806fce24cbb), [`ea8af2c`](https://github.com/LTplus-AG/ifc-lite/commit/ea8af2cefcc4074b2ffd133eddb22f03e34a2a87), [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`d92c25d`](https://github.com/LTplus-AG/ifc-lite/commit/d92c25da46cc45ac65028ccb452dc3f1703f5615), [`9e2f15b`](https://github.com/LTplus-AG/ifc-lite/commit/9e2f15b9dd46403cc9b06bb882ee3f5c2b16f014), [`003f4ff`](https://github.com/LTplus-AG/ifc-lite/commit/003f4ff7fdc12ab92d601811792baa71b997a3ff), [`64c343b`](https://github.com/LTplus-AG/ifc-lite/commit/64c343bfea7de91b2a44a895f6302f3b1a7f70a7), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0), [`59b6549`](https://github.com/LTplus-AG/ifc-lite/commit/59b654992e99af341497c9af50f2478218f74300), [`2c6be4a`](https://github.com/LTplus-AG/ifc-lite/commit/2c6be4a52f513f174d8eae9bea4e77c7f00edea4), [`1b1ea38`](https://github.com/LTplus-AG/ifc-lite/commit/1b1ea389250d7f0437ae522f0bad893b2c362eed), [`89e5950`](https://github.com/LTplus-AG/ifc-lite/commit/89e5950673dda22483396628f6cf46041c15e979), [`a02add5`](https://github.com/LTplus-AG/ifc-lite/commit/a02add592587ce018ecbfbdda3a08245f7664ff1), [`e3b5f98`](https://github.com/LTplus-AG/ifc-lite/commit/e3b5f98fd6dadb605fea49521eb290b9b5abc704), [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4), [`9d09f9f`](https://github.com/LTplus-AG/ifc-lite/commit/9d09f9fafb8100f995574d2629c7d1f466125225)]:
  - @ifc-lite/create@4.0.0
  - @ifc-lite/mutations@3.1.0
  - @ifc-lite/export@4.9.0
  - @ifc-lite/parser@9.2.0
  - @ifc-lite/ids@3.2.0
  - @ifc-lite/clash@2.4.4
  - @ifc-lite/lens@2.1.0
  - @ifc-lite/drawing-2d@4.1.0
  - @ifc-lite/lists@3.0.1

## 8.0.0

### Major Changes

- [#6156](https://github.com/LTplus-AG/ifc-lite/pull/6156) [`b8b8c8f`](https://github.com/LTplus-AG/ifc-lite/commit/b8b8c8fd231df458c1a1af411c98c6d8ee316b77) Thanks [@louistrue](https://github.com/louistrue)! - Remove `ExportGltfOptions`. `bim.export` has never had a glTF or GLB method, so nothing read these options, and the type implied a capability the SDK doesn't have ([#5701](https://github.com/LTplus-AG/ifc-lite/issues/5701)). It was deprecated in 7.1.x. To migrate, drop any import of `ExportGltfOptions`; nothing else changes.

- [#6181](https://github.com/LTplus-AG/ifc-lite/pull/6181) [`c94feac`](https://github.com/LTplus-AG/ifc-lite/commit/c94feacf6684a27b99876cc48f1e569bc98d09d2) Thanks [@louistrue](https://github.com/louistrue)! - Remove the retired `LensCriteria`, `LensOperator`, and v1 operator/compound constants from the published Lens API, and remove the SDK's `LensCriteria` re-export. `LensRule` now carries shared `FilterGroup` rules instead of a `criteria` field. Consumers creating manual rules should supply `groups`; saved v1 viewer JSON is still migrated on import, with unreadable conditions shown for explicit replacement.

### Minor Changes

- [#6237](https://github.com/LTplus-AG/ifc-lite/pull/6237) [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653) Thanks [@louistrue](https://github.com/louistrue)! - Author openings and wall-hosted doors and windows into a loaded model. `@ifc-lite/create` adds `addOpeningToStore` (an `IfcOpeningElement` plus `IfcRelVoidsElement` cut into an existing `IfcWall` or `IfcSlab`, relative to the host's placement, with the cut depth taken from the host's Body thickness by default), `addHostedDoorToStore` and `addHostedWindowToStore` (the opening plus an `IfcDoor` or `IfcWindow` placed in it and linked by `IfcRelFillsElement`), and `resolveHostAnchor`, which reads the host's placement, storey and body bounds from the file and the mutation overlay. Scripts reach them as `bim.store.addOpening`, `bim.store.addHostedDoor` and `bim.store.addHostedWindow` in the SDK, the CLI, the viewer and the sandbox. MCP throws for these, as it does for the other builders. The exported file meshes with the void cut into the host wall.

- [#6243](https://github.com/LTplus-AG/ifc-lite/pull/6243) [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e) Thanks [@louistrue](https://github.com/louistrue)! - Author type objects and materials into a loaded model.
  
  `@ifc-lite/create` adds:
  - `addElementTypeToStore`: any `IfcElementType` subtype, with its attribute layout and enumeration values read from the model's schema, so IFC2X3, IFC4 and IFC4X3 each get a valid record.
  - `assignTypeInStore`: `IfcRelDefinesByType`. It extends the type's relationship and moves an occurrence off a previous type.
  - `addMaterialToStore`, `addMaterialLayerSetToStore` and `addMaterialLayerSetUsageToStore`: layer thicknesses and offsets are given in metres and converted to the model's length unit.
  - `assignMaterialInStore`: `IfcRelAssociatesMaterial`. It replaces an object's previous association.
  - `resolveAuthoringAnchor`, `readRelatedLists`, `liveEntityType` and `liveEntityConforms` (whether a live entity is of a schema class or SELECT).
  
  Scripts reach them as `bim.store.addElementType`, `assignType`, `addMaterial`, `addMaterialLayerSet`, `addMaterialLayerSetUsage` and `assignMaterial`. A wall given a layer set usage this way exports, parses back with its layers, and meshes as one slice per layer.

### Patch Changes

- [#6179](https://github.com/LTplus-AG/ifc-lite/pull/6179) [`bffa875`](https://github.com/LTplus-AG/ifc-lite/commit/bffa875a07ed2b4e3e61e12bc25966278f346d6a) Thanks [@louistrue](https://github.com/louistrue)! - Replace `ListDefinition.conditions` with required Rules `groups: FilterGroup[]`.
  Viewer lists now evaluate those groups through `@ifc-lite/rules`, including
  federated models and live property edits. Saved v1 lists and imported
  `.list.json` files migrate on read; predicates without an equivalent Rules
  form remain active and visible in `unreadableConditions`.
  
  Consumers constructing a definition should replace flat `conditions` with
  `groups`. The synchronous provider-only `executeList` accepts already-filtered
  snapshots through `expressIdsByModel`; it rejects nonempty groups so it cannot
  silently return extra rows. For a v1 predicate that has no Rules equivalent,
  pass it as `legacyConditions` to that provider-only path.
  
  The SDK's `bim.list.execute()` keeps its optional `conditions` contract by
  passing an empty Rules group set and translating supplied conditions into
  provider-only predicates for the updated Lists engine.
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`7020f24`](https://github.com/LTplus-AG/ifc-lite/commit/7020f24b86d9d06ef59791214ee2658b2d1721d0), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c), [`c30d387`](https://github.com/LTplus-AG/ifc-lite/commit/c30d387da6078434271f67cea3a39677a05321e3), [`46efab7`](https://github.com/LTplus-AG/ifc-lite/commit/46efab72317a6f9603f236f6f4784e1c7bdb6be4), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`e89d58b`](https://github.com/LTplus-AG/ifc-lite/commit/e89d58b3ba5ae6f8a94fff72c488904d334782ae), [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291), [`bffa875`](https://github.com/LTplus-AG/ifc-lite/commit/bffa875a07ed2b4e3e61e12bc25966278f346d6a), [`7b2f0f9`](https://github.com/LTplus-AG/ifc-lite/commit/7b2f0f9d8bf403bb5e7728498282e7565127b249), [`9dec151`](https://github.com/LTplus-AG/ifc-lite/commit/9dec1513c91a5db36f35fcbc77b2932103e1574e), [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19), [`438f9f8`](https://github.com/LTplus-AG/ifc-lite/commit/438f9f89c86ee8d36fc51aa6affa1c400d0657b4), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`333e3fe`](https://github.com/LTplus-AG/ifc-lite/commit/333e3fe665ab284c7bcd8219916156f3d57d16c5), [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653), [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e), [`96feb08`](https://github.com/LTplus-AG/ifc-lite/commit/96feb088320809beb4f4b8b572f67d9099050dd3), [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f), [`a478751`](https://github.com/LTplus-AG/ifc-lite/commit/a47875135016cc559a484e0d07df174aa9ee2253), [`e45167d`](https://github.com/LTplus-AG/ifc-lite/commit/e45167dc7c70e1f24c5386da8e7d51834e352db3), [`1ecb4a6`](https://github.com/LTplus-AG/ifc-lite/commit/1ecb4a6b010c4dd07d01f4df3a4ee0649bb3f9b0), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`c34a4b3`](https://github.com/LTplus-AG/ifc-lite/commit/c34a4b32795eaeaa76e35e5b26c6140b05c230c2), [`09c1970`](https://github.com/LTplus-AG/ifc-lite/commit/09c19701c4373bdda931b52d86fb4c910cfc6e2e), [`a52b5b6`](https://github.com/LTplus-AG/ifc-lite/commit/a52b5b6d7da9a4184e9d4a7d80cdebd16f457161), [`9d1ce44`](https://github.com/LTplus-AG/ifc-lite/commit/9d1ce44abc9e3fdf6a0998c4533e6ed3121a35c4), [`b2562e8`](https://github.com/LTplus-AG/ifc-lite/commit/b2562e85da9e0229fa0c2f24acf5f72c0e7adf41), [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb), [`71b74cf`](https://github.com/LTplus-AG/ifc-lite/commit/71b74cfdbe9f60a8df3ebb728b264dbac2416fd5), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`6ea079d`](https://github.com/LTplus-AG/ifc-lite/commit/6ea079d943f6bc95fb8316a100bef1f3eac7d472), [`1eb821b`](https://github.com/LTplus-AG/ifc-lite/commit/1eb821b9e6223fdf0243d3ad3dd7e0ca14e84e13), [`0f52c72`](https://github.com/LTplus-AG/ifc-lite/commit/0f52c72f1ff739ba9f8dc061e45223e9a1307761), [`5eff834`](https://github.com/LTplus-AG/ifc-lite/commit/5eff8349cc35129549327273d938bc49e405bf53), [`866cfe8`](https://github.com/LTplus-AG/ifc-lite/commit/866cfe878e2a8b94e36a5a3b352d1d93b4d17906), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709), [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199), [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3), [`c94feac`](https://github.com/LTplus-AG/ifc-lite/commit/c94feacf6684a27b99876cc48f1e569bc98d09d2), [`a8bc2c6`](https://github.com/LTplus-AG/ifc-lite/commit/a8bc2c664db43966f3b6698dc8afa089e65a7f3a), [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/create@3.2.0
  - @ifc-lite/export@4.8.0
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/mutations@3.0.0
  - @ifc-lite/lens@2.0.0
  - @ifc-lite/clash@2.4.3
  - @ifc-lite/lists@3.0.0
  - @ifc-lite/drawing-2d@4.0.4
  - @ifc-lite/query@2.5.2
  - @ifc-lite/ids@3.1.0
  - @ifc-lite/encoding@2.3.0

## 7.1.3

### Patch Changes

- Updated dependencies [[`f64353f`](https://github.com/LTplus-AG/ifc-lite/commit/f64353f10fb643a664a9f3f485ef009b1d2622f8), [`66f3d7e`](https://github.com/LTplus-AG/ifc-lite/commit/66f3d7eb085e77a27e4a0bae096daa70b43620c9), [`f34299c`](https://github.com/LTplus-AG/ifc-lite/commit/f34299ca63a368dbaa68ad911f628eabb49dbcde), [`96b0404`](https://github.com/LTplus-AG/ifc-lite/commit/96b04045f0f3708a453ed18f23c54a1a0745ed42), [`43f40a1`](https://github.com/LTplus-AG/ifc-lite/commit/43f40a12c9bad0cc3515819b204a9b41339367dc)]:
  - @ifc-lite/bcf@5.0.0
  - @ifc-lite/mutations@2.8.0
  - @ifc-lite/create@3.1.0
  - @ifc-lite/export@4.7.4
  - @ifc-lite/clash@2.4.2

## 7.1.2

### Patch Changes

- [#5735](https://github.com/LTplus-AG/ifc-lite/pull/5735) [`a3dfacb`](https://github.com/LTplus-AG/ifc-lite/commit/a3dfacb2862d1db09267ebe52707193630c35ff7) Thanks [@louistrue](https://github.com/louistrue)! - Deprecate `ExportGltfOptions`. `bim.export` has no glTF or GLB method, so nothing reads these options. The type will be removed in the next major ([#5701](https://github.com/LTplus-AG/ifc-lite/issues/5701)).
- Updated dependencies [[`7fae2b8`](https://github.com/LTplus-AG/ifc-lite/commit/7fae2b8b2d6264a90af3235d95e0a4f6c257b9d7), [`bf32c6a`](https://github.com/LTplus-AG/ifc-lite/commit/bf32c6a128d9ce1c8d9d2a0efcfe7f8754c3d01c), [`d376d2c`](https://github.com/LTplus-AG/ifc-lite/commit/d376d2c02ff35ea25efca5983626fa0b8073bc90), [`f947f8e`](https://github.com/LTplus-AG/ifc-lite/commit/f947f8e92e23535fe4e6ba21c2ebd2a854540ce5), [`e095908`](https://github.com/LTplus-AG/ifc-lite/commit/e0959083fa58854ce536c0a68d7b0c52f824f5ef), [`d83d9fe`](https://github.com/LTplus-AG/ifc-lite/commit/d83d9fe4138e0d6ae64a3ed439c8a5c9a280878a), [`91b1340`](https://github.com/LTplus-AG/ifc-lite/commit/91b1340bbba42abc42d9842169e422b540aa96eb), [`dcdc8df`](https://github.com/LTplus-AG/ifc-lite/commit/dcdc8dff3ea9e0588ffcce802b0f3ec781082f2e), [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`e6ebbef`](https://github.com/LTplus-AG/ifc-lite/commit/e6ebbefde52670adbdb0c35bc19baed0453ca42f), [`a2e5d2d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e5d2d9aa578efeb6d3becdc94335650b89f67d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9), [`42b3f21`](https://github.com/LTplus-AG/ifc-lite/commit/42b3f214290d6c7d5fb27f697ec8451b323aabd4), [`a0e1bfe`](https://github.com/LTplus-AG/ifc-lite/commit/a0e1bfe567e3a892287faa8ee3e1b3610b59511d), [`11478f7`](https://github.com/LTplus-AG/ifc-lite/commit/11478f7b7e3b530a6111874bb233fada1a36d785), [`ddebcd9`](https://github.com/LTplus-AG/ifc-lite/commit/ddebcd91b999d6304e19358f90d142cd439a420a), [`cddb321`](https://github.com/LTplus-AG/ifc-lite/commit/cddb32122c9d628b635910158a06fa5a94c0071a)]:
  - @ifc-lite/bcf@4.2.1
  - @ifc-lite/clash@2.4.1
  - @ifc-lite/create@3.0.0
  - @ifc-lite/data@6.0.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/export@4.7.3
  - @ifc-lite/ids@3.0.3
  - @ifc-lite/mutations@2.7.1
  - @ifc-lite/lists@2.3.3
  - @ifc-lite/query@2.5.1

## 7.1.1

### Patch Changes

- [#5702](https://github.com/LTplus-AG/ifc-lite/pull/5702) [`0d25941`](https://github.com/LTplus-AG/ifc-lite/commit/0d25941ceadd2d5842bcd8a3d15fc21793ecfc63) Thanks [@louistrue](https://github.com/louistrue)! - `bim.export` is documented as what it is. The README and the scripting guide advertised "CSV, glTF, STEP, HBJSON": there is no glTF or GLB method at all, and STEP is spelled `ifc()`. The real set is `csv`, `json`, `ifc` (STEP), `hbjson`, `dfjson`, `download`, and `json`/`dfjson` were not mentioned at all.
  
  The README's only usage snippet was also unrunnable: `createBimContext({ backend: myLocalBackend })` never said where `myLocalBackend` comes from, and `BimBackend` is a 16-namespace interface nobody writes by hand. It now names `HeadlessLikeBackend` from `@ifc-lite/mcp`, the one exported headless backend, with its real arity.
- Updated dependencies [[`90221d2`](https://github.com/LTplus-AG/ifc-lite/commit/90221d2f2928e8580050ddf9c26b5165f26af183), [`e682e6d`](https://github.com/LTplus-AG/ifc-lite/commit/e682e6da5f939aeca5940a65dd1cd338955e9c0f), [`e48f59b`](https://github.com/LTplus-AG/ifc-lite/commit/e48f59b0cadf092335a84ce85b4d970e653b7d2c), [`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398)]:
  - @ifc-lite/export@4.7.2
  - @ifc-lite/clash@2.4.0
  - @ifc-lite/create@2.9.2
  - @ifc-lite/data@5.3.0
  - @ifc-lite/ids@3.0.2
  - @ifc-lite/lists@2.3.2

## 7.1.0

### Minor Changes

- [#5554](https://github.com/LTplus-AG/ifc-lite/pull/5554) [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456) Thanks [@louistrue](https://github.com/louistrue)! - Schedule reads pending entity edits, creations, deletions and retypes through export-equivalent records; the viewer refreshes cached schedule data when mutations change.

- [#5301](https://github.com/LTplus-AG/ifc-lite/pull/5301) [`316c0bf`](https://github.com/LTplus-AG/ifc-lite/commit/316c0bf248ca2573cc63acf421e4ccba4c7638c7) Thanks [@louistrue](https://github.com/louistrue)! - Resolve cost authoring's `IfcOwnerHistory` from the effective entity set, including overlay creations and type changes in the viewer and CLI hosts ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). SDK callers may pass the mutation view as a third argument; the two-argument source-only call remains available.

### Patch Changes

- Updated dependencies [[`77f5e16`](https://github.com/LTplus-AG/ifc-lite/commit/77f5e16e939aac5d28301c56a29c04472aa90792), [`610c3a1`](https://github.com/LTplus-AG/ifc-lite/commit/610c3a1d60c76850c2d2cc839e176f97ec0e2ca6), [`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88), [`5e79d7e`](https://github.com/LTplus-AG/ifc-lite/commit/5e79d7eb6837e238060dde19fa0b4933b832c1a7), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e), [`bc22259`](https://github.com/LTplus-AG/ifc-lite/commit/bc222597e04bfa46d8fc331913615ec72d25bc64), [`32ac1f9`](https://github.com/LTplus-AG/ifc-lite/commit/32ac1f9846a5703c63ea859e5aeaf224f164db0c), [`0ddc31a`](https://github.com/LTplus-AG/ifc-lite/commit/0ddc31a0d4f321e4f4f43dd3e95572972c7937bb), [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f), [`7bab13a`](https://github.com/LTplus-AG/ifc-lite/commit/7bab13af06b8d8778f6cdb513ad299e760e55074), [`809e2ba`](https://github.com/LTplus-AG/ifc-lite/commit/809e2baa4b796a91ea2a2dbd52ae29e7dd4ef5ff), [`d8f7c64`](https://github.com/LTplus-AG/ifc-lite/commit/d8f7c643703012c55a41a1e8224db6e21a0c66b3), [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1), [`51cb84d`](https://github.com/LTplus-AG/ifc-lite/commit/51cb84d29c5d6add21d94ffd9947f7c6884f5b39), [`eb8c3d6`](https://github.com/LTplus-AG/ifc-lite/commit/eb8c3d66a8a9091aecb947ceeb2b2dcae189d533), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9), [`b8a9cde`](https://github.com/LTplus-AG/ifc-lite/commit/b8a9cde0a7dfe40137632bf083875961efb57c1a), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`73c0c5d`](https://github.com/LTplus-AG/ifc-lite/commit/73c0c5de3981987d6672de19cef2c64d61259277), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c), [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9), [`7e5eb9e`](https://github.com/LTplus-AG/ifc-lite/commit/7e5eb9eb9631bceeefd5f03e6c18ac4cc7e35876), [`d6f65a0`](https://github.com/LTplus-AG/ifc-lite/commit/d6f65a009b72bef2f11c65e2b577b4d621abd0eb), [`4041f2f`](https://github.com/LTplus-AG/ifc-lite/commit/4041f2f75ae136a400e11de5c546bb136e97e8ef), [`a341dc9`](https://github.com/LTplus-AG/ifc-lite/commit/a341dc9512531a353c12d264b806a527d8de63f6), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`1c12066`](https://github.com/LTplus-AG/ifc-lite/commit/1c12066f096f52389277b5fce738fc7e03a5334d), [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d), [`79716f9`](https://github.com/LTplus-AG/ifc-lite/commit/79716f9828e4f57bedeaef66292233806b15edf7), [`d05f542`](https://github.com/LTplus-AG/ifc-lite/commit/d05f5423a7caf761f0a2e12d064d85e84355d031), [`9132f7a`](https://github.com/LTplus-AG/ifc-lite/commit/9132f7ab81939eb145e8fe1b26eb1e9048321638), [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`becc9dc`](https://github.com/LTplus-AG/ifc-lite/commit/becc9dc4bd33267dbe8522f788fb8936dd349b70), [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1), [`7e8d225`](https://github.com/LTplus-AG/ifc-lite/commit/7e8d225273d3f20d727dac879e31ac4e6ce165bb), [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97), [`f66adb5`](https://github.com/LTplus-AG/ifc-lite/commit/f66adb5fa9a35bf4ae4a9a9e9f36e477f815ad35), [`decff6b`](https://github.com/LTplus-AG/ifc-lite/commit/decff6bc31589df65bdd8dd20e72a0b840a4be7a), [`affda87`](https://github.com/LTplus-AG/ifc-lite/commit/affda87e1b892b608d5790387a3ab3315d47ae8c), [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7), [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7), [`b0f3b80`](https://github.com/LTplus-AG/ifc-lite/commit/b0f3b803d70442307b6741b78b85adef976e6f63), [`1d71f36`](https://github.com/LTplus-AG/ifc-lite/commit/1d71f366e11043a80fa81055323b5118d84d213e), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`9f48e65`](https://github.com/LTplus-AG/ifc-lite/commit/9f48e653f8264d303f70f47370be727ebca6049a), [`621de01`](https://github.com/LTplus-AG/ifc-lite/commit/621de015a52e65493fcda331ccaf9ffcfb626a47), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`18b082f`](https://github.com/LTplus-AG/ifc-lite/commit/18b082ff95eedf847d29108726d4fee63c93057e), [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610), [`18650b0`](https://github.com/LTplus-AG/ifc-lite/commit/18650b0c67973833f675c6b8128ab55250a47efd)]:
  - @ifc-lite/bcf@4.2.0
  - @ifc-lite/mutations@2.7.0
  - @ifc-lite/spatial@1.15.0
  - @ifc-lite/data@5.1.0
  - @ifc-lite/clash@2.3.2
  - @ifc-lite/parser@8.1.0
  - @ifc-lite/ids@3.0.0
  - @ifc-lite/export@4.7.0
  - @ifc-lite/create@2.9.0
  - @ifc-lite/lists@2.3.0

## 7.0.0

### Major Changes

- [#5231](https://github.com/LTplus-AG/ifc-lite/pull/5231) [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis authoring ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167)).
  
  `@ifc-lite/create` gains in-store builders for `IfcStructuralAnalysisModel`, `IfcStructuralCurveMember`, `IfcStructuralPointConnection`, `IfcStructuralLoadGroup`/`IfcStructuralLoadCase`, `IfcStructuralPointAction` and `IfcStructuralLinearAction`, plus `IfcRelConnectsStructuralMember`, `IfcRelConnectsStructuralActivity` and `IfcRelAssignsToGroup`. Each entity owns its representation outright — nothing is shared between entities — and every build result exposes the express ids it owns.
  
  **Breaking for SDK backend implementers:** `StoreBackendMethods` now extends `StructuralStoreBackendMethods`, adding nine required members. Any external implementation of that interface stops compiling until it supplies them (the in-repo CLI, viewer and MCP backends are updated here). Nothing else in the SDK surface changed shape.
  
  `bim.store.addStructural*` reaches them through a shared `createStructuralStoreBackend` factory, wired into the CLI backend and the viewer store adapter from the same per-call resolution the cost surface uses, so an entity authored through either is visible to the next call on the other. MCP v0.1 authors through `entity_create` and refuses these explicitly.

### Minor Changes

- [#5170](https://github.com/LTplus-AG/ifc-lite/pull/5170) [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8) Thanks [@louistrue](https://github.com/louistrue)! - In-store element builders (`addWallToStore`, `addColumnToStore`, … and the matching `bim.store.add*` params) accept an explicit `GlobalId`. A re-runnable author such as a flow graph derives it from a stable key so a re-run updates the element instead of duplicating it; relationships keep their own generated GUIDs, and a malformed GlobalId is refused. The naming quartet every in-store element shares is now one exported `AddElementCommonParams` the params extend.

- [#5170](https://github.com/LTplus-AG/ifc-lite/pull/5170) [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8) Thanks [@louistrue](https://github.com/louistrue)! - `bim.mutate.batchAsync(label, fn)`: the asynchronous form of `batch` — the undo batch stays open across awaits and closes when the promise settles, so a flow run or a fetch-then-write reverts as one undo step. A `batchAsync` started while another is in flight (nested or overlapping) joins it: one marker, closed when the last settles.

### Patch Changes

- Updated dependencies [[`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8), [`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621), [`bef4149`](https://github.com/LTplus-AG/ifc-lite/commit/bef41495ccdcf1dbc8e5024f633c74b44ccef137), [`04ef10f`](https://github.com/LTplus-AG/ifc-lite/commit/04ef10fef50f8e53e96430741afc27a69ebff906), [`8356b8e`](https://github.com/LTplus-AG/ifc-lite/commit/8356b8ea43968a291cb8117736bf8cb4e9c4cdfa), [`3a2b62f`](https://github.com/LTplus-AG/ifc-lite/commit/3a2b62f2d36bfb740c3551e86e8641d7e8f596b5), [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6)]:
  - @ifc-lite/create@2.8.0
  - @ifc-lite/mutations@2.6.0
  - @ifc-lite/ids@2.0.0
  - @ifc-lite/export@4.6.0

## 6.4.0

### Minor Changes

- [#5009](https://github.com/LTplus-AG/ifc-lite/pull/5009) [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43) Thanks [@louistrue](https://github.com/louistrue)! - Index every schema-resolvable `IfcRelationship` subtype as an exact typed edge, expose exact inbound/outbound relationship rows through the SDK, MCP, and viewer, and allow `related()` queries for every indexed `IfcRel*` name. Bump the cache format so graphs cached before the expanded indexing are reparsed instead of silently omitting the new edge buckets. `@ifc-lite/parser` also exports `resolveEffectiveEntityRecord`, the one place a read model folds a queued retype (name-based re-layout), named and positional edits into an entity record exactly as export writes it; the CLI, MCP and viewer read surfaces use it.

- [#5016](https://github.com/LTplus-AG/ifc-lite/pull/5016) [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837) Thanks [@louistrue](https://github.com/louistrue)! - Add the loaded-model cost-authoring foundation: mutation-aware cost reads, effective created-record export, schema-consistent cost builders, relationship assignment, reference-safe removal, and StoreEditor entity-type/schema lookup.

- [#5017](https://github.com/LTplus-AG/ifc-lite/pull/5017) [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f) Thanks [@louistrue](https://github.com/louistrue)! - Expose loaded-model cost authoring through `bim.store`, wire it into the CLI headless backend, and make headless cost reads observe the active mutation overlay.

### Patch Changes

- Updated dependencies [[`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`9c41278`](https://github.com/LTplus-AG/ifc-lite/commit/9c412786c4fa21f4ace497e7408bad7d742bdf24), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`6a5f3f2`](https://github.com/LTplus-AG/ifc-lite/commit/6a5f3f2ae703ce170b890f85535af846251d3ab7), [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca), [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/query@2.5.0
  - @ifc-lite/data@5.0.0
  - @ifc-lite/parser@8.0.0
  - @ifc-lite/export@4.5.0
  - @ifc-lite/create@2.7.0
  - @ifc-lite/mutations@2.5.0
  - @ifc-lite/ids@1.17.4
  - @ifc-lite/lists@2.2.5
  - @ifc-lite/clash@2.3.1

## 6.3.0

### Minor Changes

- [#4916](https://github.com/LTplus-AG/ifc-lite/pull/4916) [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.cost` now reports the cost graph the session would export, not the one on disk. Cost extraction read straight from a loaded model's source bytes, so an edit or a deletion staged in the model's edit overlay was invisible to `bim.cost.data()` / `items()` / `values()` / `evaluateItem()` while `bim.export.ifc()` applied it — the read model and the exported file disagreed about the same model. `extractCostOnDemand` takes an optional `CostMutationOverlay`, applied at `CostEntityReader`, the one funnel every cost extractor reads an entity through: a tombstoned entity is gone from the graph, a retyped entity is listed under its pending class, and an edited record is read from the text the exporter will write for it. Nesting, assignments, controlling schedules, unit resolution and every diagnostic recompute from that one read rather than from a second projection.
  
  What an edit becomes in the file is decided once, by the exporter. The new `effectiveSourceRecord` in `@ifc-lite/export` runs the exporter's own retype / named / positional mutation pipeline for one source record, and the SDK builds the cost overlay from it, so enum edits read as the enum the exporter writes, positional edits (`AppliedValue`, `UnitBasis`, `CostValues`, …) are visible, and an edit past the end of a truncated record is skipped exactly as export skips it. `ResolvedCostModel` carries the model's `mutationView`. An edit the exporter declines to write (a non-number in a REAL-typed slot, a record whose arguments do not scan) is reported as a `PENDING_EDIT_NOT_APPLIED` warning instead of the source value being passed off as current.
  
  A cost value deleted while an `IfcCostItem` still lists it in `CostValues` reads back as a `MISSING_REFERENCE` error against that item — the same answer the reader already gives for a file with a genuinely dangling reference — rather than being dropped from the canonical list, which would report a coherent graph the file does not contain.
  
  The cost reads accept `{ includeMutations: false }` for the graph as the file on disk states it. That is the file's own cost data, not an empty graph. It mirrors `bim.export.ifc`'s option of the same name, and `true` (the default) is what makes the two describe one file.

### Patch Changes

- Updated dependencies [[`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`9f34896`](https://github.com/LTplus-AG/ifc-lite/commit/9f34896cc7c8e19ce9a75367aa8b4cfa23877944), [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936), [`39153d1`](https://github.com/LTplus-AG/ifc-lite/commit/39153d155e8c0a5620cdc1802837d6e0f9e7619b), [`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`84941dd`](https://github.com/LTplus-AG/ifc-lite/commit/84941dd8413a153040714968dcd684a610334c9a), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/parser@7.1.0
  - @ifc-lite/export@4.4.0
  - @ifc-lite/data@4.5.0
  - @ifc-lite/mutations@2.4.0
  - @ifc-lite/query@2.4.2
  - @ifc-lite/ids@1.17.3
  - @ifc-lite/lists@2.2.4

## 6.2.0

### Minor Changes

- [#4880](https://github.com/LTplus-AG/ifc-lite/pull/4880) [`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744) Thanks [@louistrue](https://github.com/louistrue)! - BCF viewpoints are written in IFC world coordinates outside the viewer too ([#4879](https://github.com/LTplus-AG/ifc-lite/issues/4879)). `ifc-lite clash --bcf`, the MCP playground's `clash_bcf_export` and `bim.bcf.createViewpoint({ camera: bim.viewer.getCamera() })` wrote render-frame (origin-shifted, RTC-local) cameras, so other BCF tools put the camera hundreds of kilometres from a georeferenced building. A new `@ifc-lite/geometry/world-frame` entry point holds the one render frame <-> world conversion (`renderFrameWorldOffset`, `totalYupOffset`, `ifcToViewerAxes`, `viewerToIfcAxes`, `federationFrameInfo`), which the viewer, CLI, playground and SDK all use. `@ifc-lite/bcf` adds `viewpointFromWorld`, the inverse of `translateViewpoint` that keeps viewpoints written by ifc-lite before [#4806](https://github.com/LTplus-AG/ifc-lite/issues/4806) in place. In the SDK, `ViewerBackendMethods` gains an optional `getRenderFrameOffset()`; when a backend provides it (the viewer does), `bim.bcf.createViewpoint()` adds it and `bim.bcf.extractViewpointState()` subtracts it, so viewpoints are world coordinates and extracted cameras are ready for `bim.viewer.setCamera()`. Backends without it, and `new BCFNamespace()` with no backend, behave as before.

- [#4867](https://github.com/LTplus-AG/ifc-lite/pull/4867) [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053) Thanks [@louistrue](https://github.com/louistrue)! - Expose the canonical IFC 5D cost read model and decimal evaluation through
  `bim.cost`, CLI/headless and MCP backends, MCP tools, viewer-local SDK calls,
  remote capability reporting, and the sandbox bridge.
  
  Bound public cost-evaluation precision to 1 through 10,000 significant digits
  so caller-controlled division cannot request impractical decimal output.

### Patch Changes

- Updated dependencies [[`1cc533f`](https://github.com/LTplus-AG/ifc-lite/commit/1cc533f5ca326a8d574ca5e870dfdafec7df32d0), [`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744), [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053), [`8733dc9`](https://github.com/LTplus-AG/ifc-lite/commit/8733dc9cb391344606b9bc59beb00a6f9d1de135), [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753)]:
  - @ifc-lite/bcf@4.1.0
  - @ifc-lite/clash@2.3.0
  - @ifc-lite/parser@7.0.0
  - @ifc-lite/create@2.6.0
  - @ifc-lite/export@4.3.5
  - @ifc-lite/ids@1.17.2
  - @ifc-lite/query@2.4.1

## 6.1.0

### Minor Changes

- [#4835](https://github.com/LTplus-AG/ifc-lite/pull/4835) [`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add IfcWorkCalendar / IfcWorkTime / IfcRecurrencePattern support to the 4D scheduling pipeline: calendars and their working / exception times are now extracted, round-tripped losslessly on export, and readable from `bim.schedule.data()`. `IfcCreator.addIfcWorkCalendar` (plus the `assignCalendarToTasks` alias) authors them, exposed through `bim.create.*`. Calendars are surfaced read-only — deriving working-day-aware task dates from a recurrence pattern is not implemented.

### Patch Changes

- [#4822](https://github.com/LTplus-AG/ifc-lite/pull/4822) [`a46657b`](https://github.com/LTplus-AG/ifc-lite/commit/a46657b63fc2848c3fc2b26359fdf511662b6368) Thanks [@louistrue](https://github.com/louistrue)! - Keep an explicit empty entity list distinct from an omitted list when resetting viewer colors, so a zero-match reset is a no-op instead of clearing every override.
- Updated dependencies [[`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c)]:
  - @ifc-lite/parser@6.5.0
  - @ifc-lite/create@2.5.0
  - @ifc-lite/ids@1.17.1

## 6.0.0

### Major Changes

- [#4748](https://github.com/LTplus-AG/ifc-lite/pull/4748) [`36fa88e`](https://github.com/LTplus-AG/ifc-lite/commit/36fa88e8862416ac6a9f493135c6fdfca793d0eb) Thanks [@louistrue](https://github.com/louistrue)! - `bim.export.ifc()` no longer exports the whole model when an isolation filter matched nothing. The ref list carried two meanings on one argument: a non-empty array isolated to those entities, and an empty array meant "no filter, export everything". A caller whose filter matched zero entities passed the empty array and got every entity back, reported as success. That is the same null-vs-empty collapse [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364)/[#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) removed from the GLB and OBJ bindings and [#4659](https://github.com/LTplus-AG/ifc-lite/issues/4659) from the JSON-LD and STEP ones, and it is why every in-repo caller had to carry its own zero-match guard to stay safe. The viewer's MCP playground `export_ifc` had none, so `global_ids` that matched nothing staged the entire model as a download and described it as the requested subset.
  
  `refs` is now optional: omit it (or pass `undefined`/`null`) for "no isolation filter", and pass an array for an active one. An active filter that matched nothing is refused with an error instead of widened back to a whole-model export. The check lives in `ExportNamespace.ifc`, the one point every surface (CLI, MCP, playground, sandboxed scripts, viewer) reaches a STEP export through, and the absence travels down with the call: a backend now receives `undefined` for "no filter" and never an empty array. The viewer's export adapter, which needs a model id and so refuses an empty ref list, uses that to export the active model whole; the sandbox bridge keeps an omitted `entities` argument omitted rather than turning it into `[]` (`bim.export.csv()` still answers an empty list, unchanged).
  
  **Migration:** replace `bim.export.ifc([], options)` with `bim.export.ifc(undefined, options)` (or `bim.export.ifc()`), which is the same whole-model export. A call site that builds `refs` from a query keeps passing the array and now gets an error rather than the whole model when the query matched nothing. A custom `BimBackend` sees `undefined` where it used to see `[]` for an unfiltered export.

### Minor Changes

- [#4774](https://github.com/LTplus-AG/ifc-lite/pull/4774) [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `QueryBuilder.select(text)`: filter by IfcOpenShell-style selector text, e.g. `bim.query().select('IfcWall, Pset_WallCommon.FireRating=2HR')`. Parses via `@ifc-lite/query`'s shared `selectorToQueryDescriptor` and appends into the same `types`/`filters` lists `.byType()`/`.where()` already append to (types OR, filters AND), so it composes with either in any order. Class expansion is deferred to query execution so each model in a mixed-schema federation uses its own subtype table. Throws the re-exported `SelectorUnsupportedError` for a construct with no lossless target in `QueryDescriptor`, rather than running an empty or partial query.

### Patch Changes

- Updated dependencies [[`e8e319f`](https://github.com/LTplus-AG/ifc-lite/commit/e8e319ff76e4dac5e0d0de3cc0a00b4d9f3c8e76), [`b1f9519`](https://github.com/LTplus-AG/ifc-lite/commit/b1f95194150893d56b6955273cd540fccf2b16be), [`d342909`](https://github.com/LTplus-AG/ifc-lite/commit/d3429093f06cb8f5405ac9792ec2aadbcf69f140), [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544)]:
  - @ifc-lite/export@4.3.3
  - @ifc-lite/query@2.4.0
  - @ifc-lite/ids@1.17.0

## 5.1.0

### Minor Changes

- [#4677](https://github.com/LTplus-AG/ifc-lite/pull/4677) [`4db9471`](https://github.com/LTplus-AG/ifc-lite/commit/4db9471098a42ed948c4920cce1cb71a99d60d6a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `bim.structural` — a read-only query surface over the structural analysis data `extractStructuralOnDemand` already parses (analysis models, members, connections, actions/reactions, load groups, result groups). `bim.structural.data()` returns the full extraction plus `loadsTruncated`; `analysisModels()`, `members()`, `connections()`, `activities()`, `loadGroups()` and `resultGroups()` are convenience accessors over the same collections. Every consumer of `data()` — the SDK namespace, the sandbox script bridge, and both headless backends (CLI, MCP) plus the viewer's local backend — forwards `loadsTruncated` unchanged rather than defaulting it away, so a caller reading an applied load's configuration can tell a genuinely small load tree from one a reader bound (nesting depth, node budget, or a cycle guard) cut short.
  
  This is layer 3 of [#4206](https://github.com/LTplus-AG/ifc-lite/issues/4206)'s six-layer structural analysis stack (semantic extraction, the read model, this query surface). A properties-card / panel UI, geometry, and a write/round-trip serializer remain out of scope for this change.

### Patch Changes

- Updated dependencies [[`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0), [`a1b2b77`](https://github.com/LTplus-AG/ifc-lite/commit/a1b2b77d7d3de6878d14e73d888e04b50295a5e2), [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`2ecf0f0`](https://github.com/LTplus-AG/ifc-lite/commit/2ecf0f096d0f2d6079963040d3293e5964785486), [`4986957`](https://github.com/LTplus-AG/ifc-lite/commit/4986957c383b88616f3807ee5fe27d41fb0380f4)]:
  - @ifc-lite/parser@6.4.0
  - @ifc-lite/export@4.3.2
  - @ifc-lite/data@4.4.0
  - @ifc-lite/query@2.3.4
  - @ifc-lite/clash@2.2.1
  - @ifc-lite/ids@1.16.6
  - @ifc-lite/drawing-2d@4.0.3
  - @ifc-lite/spatial@1.14.19
  - @ifc-lite/lists@2.2.3

## 5.0.0

### Major Changes

- [#4509](https://github.com/LTplus-AG/ifc-lite/pull/4509) [`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `createViewpoint`/`extractViewpointState` reading an active-but-empty isolation (the viewer isolated to a set that currently matches nothing — an empty viewport) the same as no isolation at all.
  
  - `createViewpoint({ visibleGuids: [] })` (isolation active, zero entities) previously wrote no `components.visibility` at all, so the resulting BCF viewpoint claimed the whole model was visible. It now correctly writes `defaultVisibility: false` with no exceptions. This was reachable via `@ifc-lite/sdk`'s `bim.bcf.createViewpoint()`, which already produced `visibleGuids: []` for `{ defaultVisibility: false, exceptions: [] }` input — a real caller shape, not a hypothetical.
  - `extractViewpointState()`'s `visibleGuids` field is now `string[] | null` (was `string[]`): `null` means the read viewpoint carried no isolation channel, while a non-null array — empty included — means isolation was active in the captured viewpoint, down to "matched nothing". A BCF viewpoint from any conformant tool with `<Visibility DefaultVisibility="false"/>` and no `<Exceptions>` is spec-valid and previously round-tripped back as "no isolation" instead of "isolated to nothing". `@ifc-lite/sdk`'s `ExtractedViewpointState.visibleGuids` carries the same type change.
  
  - `bim.bcf.createViewpoint()`'s `components.visibility.defaultVisibility` is now **optional**, and an absent value is read as `true`, per BCF's schema default ("everything is visible, the exceptions are HIDDEN"). It was previously truthy-tested, which mapped an absent value onto the isolation arm — inverting the spec's default, and, with no exceptions to isolate, turning a caller who said nothing about visibility into a viewpoint asserting a blank viewport. Pass `defaultVisibility: false` explicitly to isolate.
  
  `hiddenGuids` is unaffected: it is a blocklist, where an absent and an empty set both correctly mean "hide nothing" (matching `packages/renderer/src/entity-visibility.ts`'s `isEntityVisible` convention), so it keeps its `.length > 0` check.
  
  When both `visibleGuids` and `hiddenGuids` are supplied, the isolation allowlist wins and the blocklist is not written. That is deliberate and lossless rather than a dropped input: BCF's `<Visibility>` carries a single `DefaultVisibility` flag, so only one of the two modes is expressible at all, and an allowlist already hides everything outside itself.

### Minor Changes

- [#4293](https://github.com/LTplus-AG/ifc-lite/pull/4293) [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.bcf.sectionPlaneToClippingPlane()` and `bim.bcf.clippingPlaneToSectionPlane()` each accepted only their first argument and silently dropped the `bounds` argument `@ifc-lite/bcf`'s underlying functions require to place an absolute location or compute a percentage position. A documented call — passing a section plane or clipping plane plus the model's bounds, exactly as `createViewpoint()`'s own error message recommends — threw a raw, unhandled `TypeError` reading `bounds.min`/`bounds.max` from inside the library instead of forwarding it or returning a usable result.
  
  Both wrappers now accept and forward `bounds`, matching their `@ifc-lite/bcf` signatures.

- [#4293](https://github.com/LTplus-AG/ifc-lite/pull/4293) [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.bcf.cameraToOrthogonal()` accepted only the `camera` argument and silently dropped `viewToWorldScale`, the second, required argument `@ifc-lite/bcf`'s underlying `cameraToOrthogonal()` needs to compute the camera's view extent. Unlike the `sectionPlaneToClippingPlane`/`clippingPlaneToSectionPlane` converters fixed for the same reason, the underlying function does not dereference the dropped argument, so the call did not throw: it returned a well-formed-looking `BCFOrthogonalCamera` with `viewToWorldScale: undefined`. `ViewToWorldScale` is a required element when the camera is written to a BCF archive, so a viewpoint built this way failed later, at `bim.bcf.write()`, far from the call that dropped the argument.
  
  `cameraToOrthogonal()` now accepts and forwards `viewToWorldScale`, matching its `@ifc-lite/bcf` signature.

### Patch Changes

- Updated dependencies [[`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b), [`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c), [`39d5158`](https://github.com/LTplus-AG/ifc-lite/commit/39d5158fd5192a14fc2552d73a531b1334831e5a), [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f), [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a), [`dee75d8`](https://github.com/LTplus-AG/ifc-lite/commit/dee75d86d404e5a5ae15e71910704d970d2426a2), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e), [`5e94b1a`](https://github.com/LTplus-AG/ifc-lite/commit/5e94b1a646d7e02c909b8835f3adf8e0bf4feb5f), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7), [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e)]:
  - @ifc-lite/bcf@4.0.0
  - @ifc-lite/parser@6.1.0
  - @ifc-lite/export@4.2.0
  - @ifc-lite/clash@2.1.2
  - @ifc-lite/create@2.4.0
  - @ifc-lite/data@4.2.0
  - @ifc-lite/query@2.3.1
  - @ifc-lite/ids@1.16.2
  - @ifc-lite/drawing-2d@4.0.1
  - @ifc-lite/spatial@1.14.17
  - @ifc-lite/lists@2.1.2

## 4.1.0

### Minor Changes

- [#4250](https://github.com/LTplus-AG/ifc-lite/pull/4250) [`cabfd37`](https://github.com/LTplus-AG/ifc-lite/commit/cabfd3752d8dc221042990187669a5670be88df8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `matches` (regex) to the shared property/quantity comparison operator ([#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094), follow-up to [#4091](https://github.com/LTplus-AG/ifc-lite/issues/4091)). This is one of the three prerequisites [#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094) names for honouring `/regex/` selector text end to end (GlobalId and `+` group support remain open); it now works everywhere `compareFilterValue` already backs `bim.query().where(...)` -- the CLI `HeadlessBackend`, the MCP backend, and the viewer's SDK adapter -- with no further plumbing, since all three already delegated to it.
  
  `expected` is a bare regex source with no `/.../ ` delimiters (the same shape `parseSelector`'s regex literal already carries), tested against `String(actual)`. It is case-sensitive and does not boolean-normalize its operands (unlike every other operator here).
  
  `expected` is caller-supplied and, via the MCP `query_entities` tool, can be agent/LLM-influenced -- `new RegExp(source).test(actual)` is not safe to run on untrusted input: a pattern like `^(a+)+$` is exponential in subject length in V8's backtracking engine (measured: a 35-character non-matching subject already exceeded 30s on a single synchronous call, which on the MCP server blocks every connected client, not just the offending query). Before compiling, a pattern is now rejected -- loudly, by throwing, not by silently returning `false` -- if it is over 200 characters, or if it contains a quantified group with another quantifier inside it (e.g. `(a+)+`), the shape this was measured against. This is a heuristic input constraint, not a proof of linear-time execution: it will reject some patterns that would in fact run fine, and it will not catch every ReDoS-capable shape (e.g. overlapping alternation like `(a|a)*`). A linear-time engine (e.g. RE2) was ruled out -- this environment cannot add a new dependency; a true wall-clock timeout was ruled out too -- `.test()` cannot be interrupted synchronously, and moving the match off the main thread is a much larger, separate change. Residual ReDoS risk from a pattern shape the heuristic does not recognise remains.
  
  A rejected or syntactically-invalid pattern now throws rather than returning `false` -- fixing an inconsistency with this repo's existing fail-loud precedent for caller-supplied input (`--limit`/`--offset` validate up front with `fatal()`). A pattern is also now compiled once and cached by its source string, rather than recompiled for every candidate entity a `where`/`--where` query evaluates.
  
  Reachable from:
  - `bim.query().where(pset, prop, 'matches', pattern)` (SDK, and every backend built on it).
  - The MCP `query_entities` tool's `property.op`.
  - `ifc-lite query --where "Pset.Prop~=pattern"` and `ifc-lite export --where "Pset.Prop~=pattern"` (new `~=` token; plain `~` still means `contains`).
  
  Not included here: `ifc-lite mutate --where` has its own separate, non-delegating comparator (`matchesFilter` in `mutate.ts`) and was left untouched; the CLI `--select`/selector flag, the MCP `selector` parameter, `bim.query().select()`, and the viewer's remaining unsupported selector constructs (`parent=`, `query:`, `+` group unions, material `Category`, GlobalId as a comparison, quantity rows through a property term) are all still open, tracked on [#4094](https://github.com/LTplus-AG/ifc-lite/issues/4094).

### Patch Changes

- [#4286](https://github.com/LTplus-AG/ifc-lite/pull/4286) [`637048a`](https://github.com/LTplus-AG/ifc-lite/commit/637048ad9a36c634670210bdf222c1764a2a2386) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.bcf.createViewpoint()` forwarded `camera`/`sectionPlane` to `@ifc-lite/bcf` unchanged, but the two packages use incompatible shapes: a tuple-based, mode/fov-less `camera` versus `@ifc-lite/bcf`'s `{x,y,z}` `ViewerCameraState`, and an `'x'|'y'|'z'` section-plane axis versus its `'down'|'front'|'side'` vocabulary. Following the documented `createViewpoint({ camera: bim.viewer.getCamera(), sectionPlane: bim.viewer.getSection() })` pattern silently produced a camera with `null`/`NaN` coordinates and dropped an enabled section plane's clipping plane entirely, with no error.
  
  `createViewpoint()` now converts both shapes correctly (reusing the same x/y/z ⟷ down/front/side axis convention `apps/viewer/src/sdk/adapters/viewer-adapter.ts` already applies to `getSection()`/`setSection()`), and throws `IncompleteCameraStateError` for a camera missing position/target/up or `MissingSectionBoundsError` for an enabled section plane with no `bounds` (a new, required-when-enabled `ViewpointOptions.bounds: AABB` field — nothing in the SDK's public surface can compute a model's overall bounds, so callers must supply it) instead of silently building a corrupted viewpoint. `extractViewpointState()` gets the equivalent read-side fix, converting `@ifc-lite/bcf`'s object/down-front-side shapes back into the SDK's tuple/x-y-z shapes so a captured viewpoint round-trips straight into `bim.viewer.setCamera()`/`setSection()`.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999), [`098e241`](https://github.com/LTplus-AG/ifc-lite/commit/098e2419cac5bd72f5524c7cddfa1b4da7971696), [`f794750`](https://github.com/LTplus-AG/ifc-lite/commit/f79475055e9cfe0c7ee19a7732ded546c5a7796a), [`4c58993`](https://github.com/LTplus-AG/ifc-lite/commit/4c5899307dc1e9da62f7a827298d2eb8bb8ada47), [`e119819`](https://github.com/LTplus-AG/ifc-lite/commit/e1198197556375019c5a7820cc7c99da55e5c639), [`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec), [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9), [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb), [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`92e5903`](https://github.com/LTplus-AG/ifc-lite/commit/92e59033708882e9d40eaad0cddc7aab1468d2b4), [`0581b28`](https://github.com/LTplus-AG/ifc-lite/commit/0581b28ff4cebf20de2d973b7a9b2f81dcf47275), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b), [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724), [`997ba26`](https://github.com/LTplus-AG/ifc-lite/commit/997ba26adcbc170666fc086289fd21edb78813b1), [`fc4b6ab`](https://github.com/LTplus-AG/ifc-lite/commit/fc4b6ab4a80a3bcd1a30027b45f30e25ebf2434f), [`8fbd804`](https://github.com/LTplus-AG/ifc-lite/commit/8fbd8045272e5cfdfa86518d8eeb92e8be1b1220), [`ed2a067`](https://github.com/LTplus-AG/ifc-lite/commit/ed2a067ca713b14cf0d9b658789d22f4c78c7731), [`aa73bb7`](https://github.com/LTplus-AG/ifc-lite/commit/aa73bb777ada7cec655621496401e4f8cf693a2f), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`1e09d1c`](https://github.com/LTplus-AG/ifc-lite/commit/1e09d1cec57a5c26e82b721a6451185c83c34eb2), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`f3efce7`](https://github.com/LTplus-AG/ifc-lite/commit/f3efce7382d9018a70740909a18ee87b043e5901), [`cabfd37`](https://github.com/LTplus-AG/ifc-lite/commit/cabfd3752d8dc221042990187669a5670be88df8), [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3), [`49763b4`](https://github.com/LTplus-AG/ifc-lite/commit/49763b48cbc9a18d7bc8f090a3dcc1ca0dc718a2), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`b9c3aa1`](https://github.com/LTplus-AG/ifc-lite/commit/b9c3aa1b7da9b0c26742bacb6eb3c7c4b44ca80b), [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02), [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f), [`591c593`](https://github.com/LTplus-AG/ifc-lite/commit/591c5938bdc4e8210c3b3158f22ecd78552bcdc2)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/parser@6.0.0
  - @ifc-lite/query@2.3.0
  - @ifc-lite/export@4.1.0
  - @ifc-lite/ids@1.16.1
  - @ifc-lite/create@2.3.0
  - @ifc-lite/mutations@2.2.0
  - @ifc-lite/clash@2.1.1
  - @ifc-lite/lists@2.1.1

## 4.0.2

### Patch Changes

- [#4097](https://github.com/LTplus-AG/ifc-lite/pull/4097) [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Finish renaming the BCF "issues" language to "topics" across the app, docs, and package-facing text. Per the BCF-XML specification, `Topic` is the container element and `Issue` is only one `TopicType` value among several (Request, Comment, Error, Warning, Info); the previous patch fixed the BCF panel's own title, heading, empty-state copy, and topic-title placeholder, and left the rest of the product inconsistent.
  
  Remaining app-visible surfaces now fixed: the Analyze ribbon's "BCF issues" toggle button (a fourth site, alongside the command palette, main toolbar, and workspace-panel controls fixed previously), the compare panel's "Create BCF issue" affordance and "Issue for" header, the auto-created BCF project's default name (`<model>_Issues` → `<model>_Topics`, matching the BCF panel's own default), the landing-page hero animation's "Issue" step label, the MCP playground's BCF category blurb and example export path, and BCF-related copy across three in-app tours (`bcf`, `compare`, `clash`) — tour titles/descriptions plus five step titles/bodies.
  
  Docs updated to match: `docs/index.md`, `README.md`, `docs/guide/quickstart.md`, `docs/guide/bcf.md`, `docs/api/typescript.md`, and the CLI guide/reference's `bcf` examples (`--out topic.bcf`, `bcf list topics.bcf`), which also renamed the example filenames for consistency — they are illustrative only; the CLI has no default BCF filename.
  
  Also reworded now-inconsistent internal comments and JSDoc in the touched files, `@ifc-lite/bcf`'s package README and `createTopic` doc comment, `@ifc-lite/bcf-api`'s README, `@ifc-lite/sdk`'s `bim.bcf` namespace docs, `@ifc-lite/mcp`'s `bcf` tool docblock and fire-rating prompt template, and `@ifc-lite/sandbox`'s clash-to-BCF tool description — all comment/doc-only, no behavior change beyond the CLI's `bcf create` usage-message example (`--title "Issue"` → `--title "Missing door"`, matching the `--help` listing).
  
  Left deliberately unchanged: `bcfHelpers.tsx`'s `TOPIC_TYPES` list and every other real `TopicType` spec value (including the MCP `bcf` tool's `type` default and the sandbox playground's `topicType` default, both `'Issue'`), `ClashPanel`'s unrelated clash-detection "issues", GitHub issue-number references, and `registry.ts`'s `id: 'bcf'` panel key.
- Updated dependencies [[`8eb1c25`](https://github.com/LTplus-AG/ifc-lite/commit/8eb1c258fafc73bd9c83c7af95ba2feebf00fb34), [`49edb1e`](https://github.com/LTplus-AG/ifc-lite/commit/49edb1e62451fe48f799652b2ef95d0c980298d1), [`ad193bd`](https://github.com/LTplus-AG/ifc-lite/commit/ad193bd23fc97b2e7167d740c447ca87680c7c07), [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101), [`c6e4713`](https://github.com/LTplus-AG/ifc-lite/commit/c6e471329c1685e52277a8927da06c452756a4fd), [`a24b8cf`](https://github.com/LTplus-AG/ifc-lite/commit/a24b8cff9598e48c75c5f9fbebd036e72c09063e), [`90f4859`](https://github.com/LTplus-AG/ifc-lite/commit/90f4859b73f694114baec821721be498757b9c48), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`c7f59ce`](https://github.com/LTplus-AG/ifc-lite/commit/c7f59ce33c94d71a40db223d834cf236256a94f5), [`68c322f`](https://github.com/LTplus-AG/ifc-lite/commit/68c322f91195adcf5b206d020025e11824b80d08), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b), [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b), [`202e291`](https://github.com/LTplus-AG/ifc-lite/commit/202e291a030f1b40b120a69cb221afd8eab90e0f), [`5cbe8aa`](https://github.com/LTplus-AG/ifc-lite/commit/5cbe8aac32ee1b8871357c7dcd9c1154161322d5)]:
  - @ifc-lite/bcf@3.0.1
  - @ifc-lite/parser@5.2.0
  - @ifc-lite/export@4.0.1
  - @ifc-lite/ids@1.16.0
  - @ifc-lite/mutations@2.1.0
  - @ifc-lite/query@2.2.0

## 4.0.1

### Patch Changes

- [#3951](https://github.com/LTplus-AG/ifc-lite/pull/3951) [`af067e5`](https://github.com/LTplus-AG/ifc-lite/commit/af067e598e64cbc8265fdcd462ac9cb9727711a2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ClassificationData` (the SDK's public classification shape) gained an `unresolved?: boolean` field mirroring `@ifc-lite/parser`'s `ClassificationInfo.unresolved` ([#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948)/[#3951](https://github.com/LTplus-AG/ifc-lite/issues/3951)), so a classified-but-unreadable entity (server-parsed store) can be told apart from a genuinely unclassified one through the SDK too.
  
  The MCP playground's own `IFCDataAccessor` implementation (`apps/viewer/src/components/mcp/playground-dispatcher.ts`) built its `getClassifications` result from `m.bim.classifications(...)` (this same SDK shape) but dropped the `unresolved` marker — a second, independent reimplementation of the canonical bridge (`packages/ids/src/bridge/data-accessor.ts`) that the viewer's own IDS panel already uses correctly. Without the field, a classified-but-unresolved entity looked to `checkClassificationFacet` like a real classification with an empty system/value, so the agent's `ids_validate` tool reported a fabricated `CLASSIFICATION_SYSTEM_MISMATCH`/`CLASSIFICATION_VALUE_MISMATCH` instead of the honest `CLASSIFICATION_UNRESOLVED` the same fixture produces through the canonical bridge. Fixed by forwarding `unresolved` through the mapping.
- Updated dependencies [[`5d4140b`](https://github.com/LTplus-AG/ifc-lite/commit/5d4140b305aa3ef2c1d82e1def85095c8832bbed), [`af067e5`](https://github.com/LTplus-AG/ifc-lite/commit/af067e598e64cbc8265fdcd462ac9cb9727711a2), [`e1d807c`](https://github.com/LTplus-AG/ifc-lite/commit/e1d807cf4bf4f3bf25122fed4d7e3fde8296bf6d), [`6094e2f`](https://github.com/LTplus-AG/ifc-lite/commit/6094e2f16f27c80bc227f73bbdf634a770f17abc)]:
  - @ifc-lite/clash@2.1.0
  - @ifc-lite/parser@5.1.0
  - @ifc-lite/ids@1.15.54

## 4.0.0

### Major Changes

- [#3783](https://github.com/LTplus-AG/ifc-lite/pull/3783) [`c1390f3`](https://github.com/LTplus-AG/ifc-lite/commit/c1390f38e32f7a345a4f2651b8a3b6d849e56af6) Thanks [@louistrue](https://github.com/louistrue)! - Fix `bim.mutate.setProperty`/`setAttribute`/`deleteProperty` silently accepting a write to an entity that is not in the model.
  
  In the headless backends (`ifc-lite run`/`eval` and the MCP session), the write methods took the express id on faith. `MutablePropertyView` created the overlay entry for it, `bim.properties()`/`bim.property()` read that overlay back and reported the edit as made, and the STEP exporter — which only ever visits entities the effective model holds — dropped it with no diagnostic. A script with a stale or mistyped express id had no point in the round trip where the mistake showed up: the obvious defensive check, reading the property back, returned a confident "it worked".
  
  `createHeadlessMutateAdapter` now takes an `EntityRefCheck` and every write method throws when the reference does not name an entity. The check runs against the **effective** model (the source store plus this session's overlay), so an id handed back by `bim.store.addEntity` is accepted and a removed one is refused, and against the **model id** as well, because the write methods forward only the express id to the backend's single overlay and a foreign model id would otherwise land as an edit to the active model. The two are reported as different failures: a missing entity names the express id and the model, an unknown model id says so and lists the ids the backend does answer for, because in that case the entity usually exists and calling it missing sends the caller after the wrong problem.
  
  The MCP mutation tools (`entity_set_property`, `entity_delete_property`, `entity_set_attribute`, and `mutation_batch` through them) do not go through `bim.mutate.*` (they write into the backend's mutation view directly), so they took `express_id` on faith and answered "Queued" for an id the export then dropped. `entity_delete` had the same hole from the other end: deleting an id nothing holds answered success with `deleted: false`, which `mutation_batch` counted as a succeeded step. All four now run the same check first and return an `ENTITY_NOT_FOUND` result naming the express id and the model. `entity_create` is the one write tool not routed through it, since it has no id to check yet.
  
  `bim.store.addEntity` and the `bim.store.add*` element helpers now refuse an unknown model id too, instead of echoing it back on the ref they mint. A ref accepted by the creator and refused by the very next write is worse than either rule alone, since the entity is already created by the time the caller finds out.
  
  **Breaking (`@ifc-lite/sdk`):** `createHeadlessMutateAdapter` takes a second, required argument, `checkRef: EntityRefCheck` (a function returning `null` for a writable reference, or the reason it is not). The parameter is required rather than optional on purpose: a backend that forgot to pass it would otherwise go back to accepting phantom writes with nothing to say it had. A new export, `createEffectiveEntityCheck({ acceptedModelIds, hasSourceEntity, overlay })`, builds the check both headless backends use, so a host adapter does not have to rediscover that the base entity index is the wrong thing to ask.

### Patch Changes

- [#3467](https://github.com/LTplus-AG/ifc-lite/pull/3467) [`f98e601`](https://github.com/LTplus-AG/ifc-lite/commit/f98e601e5efc749088949665e41efd44f1b889c4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.bsdd.fetchClassInfo` and `bim.bsdd.fetchClassByUri` serving each
  other's cached result for the same URI.
  
  Both methods shared one `Map<string, ...>` cache keyed only by URI, but they
  disagree on what a URI's entry means: `fetchClassInfo` (IFC dictionary
  classes) always marks its `classProperties` `isIfcStandard: true` and
  requests class relations; `fetchClassByUri` (any dictionary, including
  non-IFC ones like Uniclass/OmniClass) always marks them `false` and does not
  request relations. Nothing in the cache key recorded which method wrote an
  entry, so whichever method ran first for a given URI silently answered every
  later call to the *other* method for that same URI — wrong `isIfcStandard`
  flags and missing `relatedIfcEntityNames`, with no network request to catch
  it.
  
  The cache key is now namespaced per method (`std:` / `any:`), so an entry
  written by one method can never be read by the other.

- [#3468](https://github.com/LTplus-AG/ifc-lite/pull/3468) [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix queries, filters, and CSV/JSON exports that silently dropped or omitted data when an entity carried two property (or quantity) sets with the same name -- e.g. one from the type definition and one from the occurrence, which is valid IFC.
  
  Affected symptoms, now fixed:
  - MCP and CLI entity queries with a property filter (`query_entities`, `ifc-lite query --where`) could wrongly exclude a matching entity from the results, with no indication anything was omitted, when the filtered property lived ONLY on the entity's second same-named property set. (When both sets carry it, the filter still reads the first one's value -- see the closing paragraph.)
  - CSV/JSON export with a `Pset.Property` or `Qto.Quantity` column could emit an empty cell instead of the real value, for the same reason.
  - The viewer's advanced-filter query could likewise drop a matching entity from the result count/highlight.
  - `ifc-lite query`'s `--sort`, `--group-by` and `--unique` on a `Pset.Property` path, and `ifc-lite export`'s dotted columns, read only the first same-named set and so sorted, grouped, or exported a blank where a value existed.
  - Editing a quantity whose base value lived on a second same-named quantity set recorded the wrong "old value" and the wrong create-vs-update classification, which undo relied on.
  - Deleting a property or quantity set that the entity carried twice under the same name removed only the first one's members: the panel showed the whole set gone while the exported file still carried the second one's properties.
  
  All of these now scan every same-named set, not just the first, before deciding a property or quantity is absent.
  
  Which member they then use is still first-match, and that is the remaining gap: when two same-named sets both carry the property, only the first one's value is read. Emitting one cell wants exactly that, but a filter does not -- `ifc-lite query --where Pset_WallCommon.FireRating=REI60` still drops a wall whose first `Pset_WallCommon` says `REI30` and whose second says `REI60`. That behaviour predates this change and is tracked in [#3490](https://github.com/LTplus-AG/ifc-lite/issues/3490).
- Updated dependencies [[`1f657d5`](https://github.com/LTplus-AG/ifc-lite/commit/1f657d5e7f82de890b27b10bc1b7c40d8d31203e), [`44a3c95`](https://github.com/LTplus-AG/ifc-lite/commit/44a3c95ac99c46d5eb800c3ff067477329d7bca9), [`8bdb7fe`](https://github.com/LTplus-AG/ifc-lite/commit/8bdb7fef31b8fafd9341bdc59725cacb8983195e), [`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`3284390`](https://github.com/LTplus-AG/ifc-lite/commit/328439014322dafaecb1bc930cd66ce5192c3c74), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`1d51937`](https://github.com/LTplus-AG/ifc-lite/commit/1d519376392e405645166761cc537bfbed9083cf), [`18e4de8`](https://github.com/LTplus-AG/ifc-lite/commit/18e4de865884d3126f478a9081cf56178fefcd00), [`80398a9`](https://github.com/LTplus-AG/ifc-lite/commit/80398a944093e3607944c70803b82d64fc372cba), [`9e45546`](https://github.com/LTplus-AG/ifc-lite/commit/9e455460f81f4bd463ef65116cbd89000e5539f7), [`06f81fe`](https://github.com/LTplus-AG/ifc-lite/commit/06f81fe10ba35a5b8edc7848017017f1f4d045ea), [`3e117c2`](https://github.com/LTplus-AG/ifc-lite/commit/3e117c249e792362ee5ec7eb722cf400ee18940a), [`56a0e01`](https://github.com/LTplus-AG/ifc-lite/commit/56a0e0112a22f58ac779534427781500c2256826), [`c5da727`](https://github.com/LTplus-AG/ifc-lite/commit/c5da72799a1832d7040942fa621c50973896b7fd), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`82343f7`](https://github.com/LTplus-AG/ifc-lite/commit/82343f75dd2e6029946cbcd0990d3f8fd38a26ad), [`36719c2`](https://github.com/LTplus-AG/ifc-lite/commit/36719c22f2cbd6027d8afc73c660cda5c994fdf4), [`b9c8fdf`](https://github.com/LTplus-AG/ifc-lite/commit/b9c8fdfbc5e224003fa2094f7b9703aa71600dbf), [`793fce2`](https://github.com/LTplus-AG/ifc-lite/commit/793fce217039f11d6b74f898daed03f48c33809d), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9), [`fb72ba8`](https://github.com/LTplus-AG/ifc-lite/commit/fb72ba8cfdb2622e2354015151937ea5f7766dcd), [`49f607e`](https://github.com/LTplus-AG/ifc-lite/commit/49f607e8e27c42e0aacc0fb7a82c8915fe17e23c), [`10b45b5`](https://github.com/LTplus-AG/ifc-lite/commit/10b45b571e2c2832bd938bb2a89e6d85d80aed5d), [`e8682d5`](https://github.com/LTplus-AG/ifc-lite/commit/e8682d5add8bf0fb08c6cafcfbdf3b6784e3b47e), [`0b9cf1f`](https://github.com/LTplus-AG/ifc-lite/commit/0b9cf1fd12a9cc046c442fb45bae0a94a3378dc5), [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc), [`05193c9`](https://github.com/LTplus-AG/ifc-lite/commit/05193c9a9fd878f70bd9d9007199166fee05872b), [`b264887`](https://github.com/LTplus-AG/ifc-lite/commit/b26488758f481c489e7f596568adfe237dd444da), [`62399a4`](https://github.com/LTplus-AG/ifc-lite/commit/62399a456661d3db7dd3f86f01a26f4fe8ca594c), [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d), [`5f44fec`](https://github.com/LTplus-AG/ifc-lite/commit/5f44fec2630bff04fde00dac0eeeb520854dcde1), [`49581d6`](https://github.com/LTplus-AG/ifc-lite/commit/49581d6f3a622d34f677661651c778a36a01e88b), [`e09b5c3`](https://github.com/LTplus-AG/ifc-lite/commit/e09b5c364138d56816e45452622078e951e051ee), [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df), [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3), [`9ffdb35`](https://github.com/LTplus-AG/ifc-lite/commit/9ffdb35a9282adf3334a8df26f4a3c80f7f41582), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`b7db4d2`](https://github.com/LTplus-AG/ifc-lite/commit/b7db4d2e51aaf551d3681f07a28921536362bdd7), [`c6b3e1c`](https://github.com/LTplus-AG/ifc-lite/commit/c6b3e1c1e699108f7ece83315b16b780fc4d8a33), [`5dbc51d`](https://github.com/LTplus-AG/ifc-lite/commit/5dbc51d053b3a5d7ffa833374215c336c60548cc), [`abae27b`](https://github.com/LTplus-AG/ifc-lite/commit/abae27b5a08c3c5c8a706d144f3f5a08de096d93), [`2329b20`](https://github.com/LTplus-AG/ifc-lite/commit/2329b20506160171da97af7d4dd0cd76ab85f13f), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e), [`32104cb`](https://github.com/LTplus-AG/ifc-lite/commit/32104cbb5c59ea7af0b7b69d27fce15d17627723), [`f7a17ca`](https://github.com/LTplus-AG/ifc-lite/commit/f7a17ca6bedff238ac22315278657801ac41ede0), [`233da61`](https://github.com/LTplus-AG/ifc-lite/commit/233da6172abd3f79cbcde6e827e503fe8eb3ac3e), [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`d46732e`](https://github.com/LTplus-AG/ifc-lite/commit/d46732ec22638a5391aa2c04f473795a12c4ab55), [`7f670f9`](https://github.com/LTplus-AG/ifc-lite/commit/7f670f934d52f789ef7800badb3bb74bad56681c), [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2), [`de9d10a`](https://github.com/LTplus-AG/ifc-lite/commit/de9d10af48cc8051456ec368394ab0daffaf1c9e), [`fc68d01`](https://github.com/LTplus-AG/ifc-lite/commit/fc68d01be55aa630a3817a28943d88ff33386b25), [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7), [`020932a`](https://github.com/LTplus-AG/ifc-lite/commit/020932aade4a506b5e6e6e27ddb706884660f995), [`a8c48ee`](https://github.com/LTplus-AG/ifc-lite/commit/a8c48eed679a31ef0c44782ee19c0889cef5a665), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`4246aaa`](https://github.com/LTplus-AG/ifc-lite/commit/4246aaa2035124dbe827827155dbbac2851fda4e), [`eb3000a`](https://github.com/LTplus-AG/ifc-lite/commit/eb3000aa21f13528bb75861f0f810bfc93c91fcc), [`b45180b`](https://github.com/LTplus-AG/ifc-lite/commit/b45180b7821014c1be6835201fa7a45b528c6377), [`a3d5a3a`](https://github.com/LTplus-AG/ifc-lite/commit/a3d5a3a23b6638a4cc68d9bb0da55035d4176bd0), [`19f1312`](https://github.com/LTplus-AG/ifc-lite/commit/19f13120a05cd3a3b729eeaf5550cff71b7506d9), [`82c77c1`](https://github.com/LTplus-AG/ifc-lite/commit/82c77c118d5a4be8e5ee5b7f7e0648514e9fb74e), [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`4c00738`](https://github.com/LTplus-AG/ifc-lite/commit/4c007381bf14b3a4885adfea9b921beb105a8cc3), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`a21f271`](https://github.com/LTplus-AG/ifc-lite/commit/a21f2718e93cd6bb432591ab006a9ecbb0cb648d), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`9368b2d`](https://github.com/LTplus-AG/ifc-lite/commit/9368b2dcdc8df61afe790e671de95317e0418c21), [`2c84b15`](https://github.com/LTplus-AG/ifc-lite/commit/2c84b15526456ad57ba93a77f669208174efbed3), [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`dc8198c`](https://github.com/LTplus-AG/ifc-lite/commit/dc8198ce3f9b9be4b2420dce90343822e0079465), [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8), [`de3c82d`](https://github.com/LTplus-AG/ifc-lite/commit/de3c82d03047737fc4b870477b2cc0b61ffc56dc), [`c65ec91`](https://github.com/LTplus-AG/ifc-lite/commit/c65ec91b411754b73c6317455873f771a15ba9f7), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646), [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b), [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`ececb25`](https://github.com/LTplus-AG/ifc-lite/commit/ececb25f4e70e1086a274c7651512ccc60b23205), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df), [`cfee9b2`](https://github.com/LTplus-AG/ifc-lite/commit/cfee9b28f5e6bec2040a29cbf7917be4696f407e), [`1b54404`](https://github.com/LTplus-AG/ifc-lite/commit/1b54404039bf2973732795cb219dcfd6a631b9e6), [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a), [`2b87396`](https://github.com/LTplus-AG/ifc-lite/commit/2b87396553df0f3c11a930e3dae8b8600d70a23f)]:
  - @ifc-lite/export@4.0.0
  - @ifc-lite/parser@5.0.0
  - @ifc-lite/bcf@3.0.0
  - @ifc-lite/encoding@2.2.0
  - @ifc-lite/clash@2.0.0
  - @ifc-lite/data@4.0.0
  - @ifc-lite/create@2.2.1
  - @ifc-lite/mutations@2.0.0
  - @ifc-lite/query@2.1.0
  - @ifc-lite/drawing-2d@4.0.0
  - @ifc-lite/spatial@1.14.16
  - @ifc-lite/ids@1.15.53
  - @ifc-lite/lens@1.19.1
  - @ifc-lite/lists@2.1.0

## 3.0.0

### Major Changes

- [#3115](https://github.com/LTplus-AG/ifc-lite/pull/3115) [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330) Thanks [@louistrue](https://github.com/louistrue)! - CSV: numeric cells export as numbers. **The formula guard's default changed.**
  Pass `exemptNumbers: false` to `escapeCsvCell` / `guardSpreadsheetFormula` to
  keep the old behaviour.
  
  **Read this first if you consume `@ifc-lite/export`.** The CWE-1236 guard
  prefixes a leading `=`, `+`, `-`, `@`, TAB or CR with `'` so a spreadsheet reads
  the cell as text. It now makes one exception by default: a cell that is *wholly*
  a signed number is left alone. Nothing in your code has to change for the
  behaviour to change, which is why this is called out here rather than in a
  footnote.
  
  The exception cannot weaken the guard. The exempted language contains only
  `+ - . e E` and the digits `0-9`, which cannot spell a function name, a cell
  reference or a `(`. `=`, `@`, TAB and CR are never exempted, `-0.35=cmd` is not
  wholly a number and stays guarded, and a leading invisible character defeats the
  exemption rather than the guard, so `<ZWSP>-1` is still prefixed.
  
  **What it costs.** The default has to guess from the text, because most callers
  hand it a bare string, and guessing gets identifiers wrong: a `+`-prefixed phone
  number is wholly numeric as text, so it is written bare and Excel renders
  `4.1791E+10` with the `+` gone. `-007` becomes `-7`. Both were previously kept
  exactly, as `'`-prefixed text.
  
  The viewer's Lists CSV does not guess, because it has the value itself: it
  exempts a cell when the value really is a number and guards it otherwise, so a
  phone number stays text there and a measure stays summable even in a column that
  also holds text. So this cost applies to the writers that only ever see strings,
  which is the CLI, the SDK, MCP, the compare report, search results, zone tables
  and `@ifc-lite/lists`' own CSV. Pass `exemptNumbers: false` to opt any of them
  out.
  
  **Why the exception exists.** `@ifc-lite/lists` had exempted numbers since [#1772](https://github.com/LTplus-AG/ifc-lite/issues/1772)
  ("`-0.35` exported as `'-0.35` and broke Excel SUM()") while every other writer
  guarded them, so the same list exported two ways did not match. The policy is
  now one default rather than eleven call-site decisions that drift.
  
  **The viewer's Lists CSV stopped formatting numbers before writing them.** It
  ran every value through the display formatter, which calls `toLocaleString()` on
  integers. Under en-US that wrote `"-1,000"`, quoted because of the comma, so the
  column stopped summing. Under a locale that groups with `.` it wrote a bare
  `-3.000`, which a spreadsheet in a `,`-grouping locale reads back as **-3**, a
  silent 1000x error in a quantity column. Exempting numbers fixes neither, since
  neither string is wholly numeric in the locale that produced it. CSV is
  machine-readable output, so it now writes the number, matching what the XLSX
  writer always did. PDF, which a human reads, is unchanged.
  
  Two consequences of that, both deliberate. Unit-converted values now show their
  full double precision (3 ft in metres is `0.9144000000000001`, not `0.9144`),
  which is the same value the XLSX export already carried, so the two agree. And grouping a
  list by a numeric column used to hard-code that column as non-numeric in the
  schedule/pivot export, where the grouping value is the *only* place the value
  appears; it wrote `"'-3,000"` and nothing else for -3000. Schedule grouping
  columns now inherit `numeric` and carry the raw value, falling back to the group
  label where a bucket holds values that merely format alike.
  
  **The numeric test no longer backtracks.** It was
  `/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/`, quadratic on a failing match and
  reached only after a trigger matched, so `-` plus 60k digits took ~1.8s. IFC
  property text is attacker-controllable, which made that a denial of service on
  an export. It is a linear scan now, and lives in `@ifc-lite/encoding` (no
  dependencies, already depended on by both callers) as the new `isWhollyNumeric`
  export, so there is one copy per language rather than one per package. The
  accepted language is unchanged, checked by sweeping every string up to four
  characters over the alphabet it is built from against the old regex.

- [#3072](https://github.com/LTplus-AG/ifc-lite/pull/3072) [`945c4d7`](https://github.com/LTplus-AG/ifc-lite/commit/945c4d7a773614dd664feb9490e13372782a543b) Thanks [@louistrue](https://github.com/louistrue)! - Fix `getRecommendedScale`, which returned a wrong scale on every call.
  
  Two independent defects, producing opposite wrong answers:
  
  - The bounds are metres and the paper is millimetres, and nothing converted
    between them. Every model smaller than 378 m fitted at 1:1.
  - The SDK wrapper passed one argument to a function taking two, so the height
    arrived `undefined`. Every `<=` against NaN is false, so the loop fell
    through the whole table and returned the coarsest entry: 1:1000 for every
    drawing, whatever its size.
  
  `bim.drawing.getRecommendedScale` now accepts the height and an optional paper
  size, all optional, so existing single-argument calls keep working. Passing
  only a width squares the extent and costs one to two steps of coarseness on an
  elongated plan, so pass the height when you have it. Paper size was previously
  unreachable through the SDK, which meant A1 and A4 could not be asked for.
  
  A non-finite or non-positive input now throws instead of silently returning
  the coarsest scale. That narrows the accepted input domain of a published
  API, which is why this is major: a caller passing 0 from a degenerate
  bounding box used to get 1:1000 back and now gets an exception, and the SDK
  wrapper forwards the throw with no catch. Adding the optional height and
  paper-size arguments is additive on its own, but the narrowed domain is the
  biggest change here and sets the level.
  
  Not changed, and worth knowing: the scale table stops at 1:1000, so a model
  larger than roughly 378 x 267 m still gets 1:1000 even though it does not fit.

### Minor Changes

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Make `bim.mutate.*` persist in the headless CLI and MCP backends instead of silently discarding every edit.
  
  `HeadlessBackend.createMutateAdapter` answered `setProperty`, `setAttribute` and `deleteProperty` with no-ops in both `packages/cli` and `packages/mcp`. Nothing threw and nothing returned a failure, so an `ifc-lite run` script could call `bim.mutate.setProperty` six thousand times, report six thousand edits, and get an export back byte-for-byte identical to its input. The write path that does persist was already present — `MutablePropertyView`, which `StepExporter` reads when `applyMutations` is on, and which `bim.store.*` and `bim.spaces.*` already routed into — nothing connected `bim.mutate` to it.
  
  Both backends now share `createHeadlessMutateAdapter` from `@ifc-lite/sdk`, which owns `MutateBackendMethods` and already depends on `@ifc-lite/mutations`. The adapter takes a thunk rather than a view so the overlay is still built on first write and a read-only session pays nothing.
  
  Values are classified before they are stored. `MutablePropertyView.setProperty` defaults to `PropertyValueType.String`, so forwarding a raw JavaScript value wrote `IFCLABEL('true')` where the caller passed `true`; `propertyValueTypeOf` maps boolean to `IFCBOOLEAN`, whole numbers to `IFCINTEGER` and the rest to `IFCREAL`.
  
  `undo` and `redo` still answer `false` and `batchBegin`/`batchEnd` are still accepted and ignored: the mutation history they would walk belongs to the viewer's store, and a headless session has none. That is now documented at the adapter rather than implied by a bare stub.
  
  The browser viewer's adapter had the same defect from the other direction: it forwarded the raw value to `mutationSlice.setProperty`, whose `valueType` also defaults to `String`, so `bim.mutate.setProperty(ref, pset, prop, true)` wrote `IFCLABEL('true')` there too. It now passes `propertyValueTypeOf`, which is also why that helper is exported. The two other character-identical copies of the classifier — `detectValueType` in the MCP mutation tool and `inferValueType` in the CLI gym ops — now alias it, so the paths cannot diverge on a future correction.
  
  Verified on the export, not on the overlay — reading the view back passes against the broken adapter too. With the original no-ops restored, 5 of the 6 new CLI tests fail; the sixth is the control that asserts an unmutated re-export still contains the original name.

- [#2982](https://github.com/LTplus-AG/ifc-lite/pull/2982) [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.ids.summarize()` counting a `not_applicable` specification as passed. A specification whose applicability matches zero entities and whose cardinality does not require a match (no `minOccurs`) is neither a pass nor a fail — `@ifc-lite/ids`'s own `validateIDS` report already treats it that way — but `summarize()` had no `not_applicable` bucket, so its unconditional `else` folded every such specification into `passedSpecifications`. That inflated the spec-level pass rate returned by the CLI's `ids --json` output relative to the CLI's own text-mode output (both should read from the same validation, but text mode reads `report.summary` directly while `--json` goes through `summarize()`).
  
  `IDSValidationSummary` gains a `notApplicableSpecifications` field so `passedSpecifications + failedSpecifications + notApplicableSpecifications === totalSpecifications` always holds, matching the validator's own accounting.

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Add `bim.style`, colour that ends up in the exported IFC.
  
  `bim.viewer.colorize` paints the current view. The colour is an overlay and is gone the moment the model is written out, so a script that wanted a coloured file had to hand-build the `IfcColourRgb → IfcSurfaceStyleShading → IfcSurfaceStyle → IfcStyledItem` chain itself and walk `IfcProductDefinitionShape → IfcShapeRepresentation → Items` to find something to attach it to. `StepExporter` already builds that chain internally for demeshed output; nothing exposed it.
  
  `bim.style.apply(refs, color)` and `bim.style.applyAll(batches)` take any hex form `bim.viewer.colorize` takes — they share its `hexToRgba` — or channels in 0..1. The one deliberate difference is the failure mode: `hexToRgba` degrades an unparseable string to black, which is right for a transient overlay and wrong for something written into the file, so a non-hex string throws instead of being baked in as black.
  
  The work lives in `applyStylesInStore` in `@ifc-lite/create`, beside the other in-store builders, and writes through the same `StoreEditor` overlay as `bim.spaces.generate`. Both headless backends implement it; a backend without direct store access, including the browser viewer's, throws.
  
  Four things the call site no longer has to get right:
  
  **Mapped geometry.** An `IfcMappedItem` is followed through to the `IfcRepresentationMap` and the mapped representation's items are styled, so one style covers every occurrence of a type. On a real MEP model, 139 air terminals share 63 geometry items; styling per occurrence would write a second `IfcStyledItem` on geometry that already had one, which IFC does not allow.
  
  **Geometry that already has a style, including geometry this session styled.** IFC permits at most one `IfcStyledItem` per representation item. The index of existing styles covers both the source file and the overlay: `StoreEditor.addEntity` does not insert into `store.entityIndex`, so a source-only check could not see the session's own writes and a second `apply` over the same products emitted two styled items on one solid — a schema-invalid file, from the very machinery meant to prevent it. That index is also built once per pass rather than per batch, which was 87 ms per batch on a 92k-styled-item model, about two thirds of a colour-by-class run.
  
  **Entities created in the same session.** Reads fall back to the overlay, so `bim.store.addWall(...)` followed by `bim.style.apply` colours the new wall instead of reporting it as geometry-less and leaving an orphan `IfcSurfaceStyle` in the file.
  
  **Schema differences.** `Representation` is resolved by attribute name rather than by a hardcoded index 6, because that slot is `RepresentationMaps` on `IfcTypeProduct` — a list, so a constant index turned a type object into a silent no-op. IFC2X3 gets the `IfcPresentationStyleAssignment` wrapper that IFC4 deprecated. Transparency is rounded, since `1 - 0.9` otherwise reaches the STEP text as `0.09999999999999998`.
  
  A style chain is only left in the file while something references it. Colour a wall red and recolour it green — in a later batch or a later call — and the red chain goes with the styled item it belonged to. What gets swept is tracked as it is authored, per editor, rather than inferred from the overlay: inference could not see `setPositionalAttribute` edits (`getNewEntities` reports attributes as created, while the exporter applies positional mutations on top), so it removed live styles and left the real garbage; it took a chain's shading and colour without checking whether anything else used them; and it collected any overlay `IfcSurfaceStyle` at all, including one a caller had authored with `bim.store.addEntity` and not yet attached. Only chains `bim.style` created are its to remove, and a chain whose styled items were repointed elsewhere is kept rather than risked. A batch that styles nothing writes nothing at all: `surfaceStyleId` is `null`. A caller colouring by IFC class hands in one batch per class, and most classes in a real model — types, ports, spatial structure — reach no geometry, so emitting the style up front left an orphan `IfcColourRgb` / `IfcSurfaceStyleShading` / `IfcSurfaceStyle` per such batch. Found by using the API for a colour-by-class pass: 16 styles in the file where 5 were referenced.
  
  `productsWithoutGeometry` counts a product only when its own walk reached nothing. Deciding it from the growth of the shared item set instead would report every occurrence after the first as geometry-less whenever a type's occurrences share one mapped representation — which is most of them, and was wrong in the first cut of this.
  
  `followMappedItems: false` styles the `IfcMappedItem` per occurrence instead. Following the representation map is right for colouring by IFC class and wrong for any other grouping — by system, storey or property value, shared geometry takes whichever colour ran last and drags unrelated occurrences with it.
  
  `schema` names the schema the chain is built for, defaulting to the store's. The style shape is decided when the style is authored and the export schema is chosen later, so an IFC4 model exported as IFC2X3 otherwise emits `IfcStyledItem.Styles` pointing straight at an `IfcSurfaceStyle`, which that schema does not allow. Converting existing style records during a schema change is a separate job for `StepExporter` and is not attempted here.
  
  An `#rrggbbaa` string's alpha pair is honoured. `hexToRgba` discards those digits and takes alpha from its own argument, which is right for the viewer; here they are the only way the string form can ask for transparency, and dropping them silently wrote an opaque style.
  
  Verified on the export rather than on the overlay, against a fixture carrying direct geometry, two occurrences behind one representation map, a product with no representation, and geometry that already carries a style.

### Patch Changes

- [#3102](https://github.com/LTplus-AG/ifc-lite/pull/3102) [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - CSV cell escaping now has one implementation per language
  
  `@ifc-lite/export` gains `escapeCsvCell` and `guardSpreadsheetFormula`. Every
  CSV writer in the SDK, CLI and MCP now calls them instead of carrying its own
  copy of the RFC 4180 quoting and the CWE-1236 spreadsheet formula-injection
  guard.
  
  Two behaviour changes come with that, in the copies that were behind:
  
  - The formula trigger is looked for **past** any leading invisible characters
    (Unicode `Cf` + `Z`: BOM, zero-width space, LTR mark, non-breaking space,
    U+2028/U+2029, ordinary spaces). The copies in the CLI, MCP and the SDK's
    CSV export tested it anchored at offset 0, so a crafted IFC value such as
    `﻿=HYPERLINK(...)` was exported unguarded.
  - Those invisibles are looked past, not deleted. The one hardened copy removed
    them, and its character class included U+0020, so leading spaces were stripped
    from exported cells — RFC 4180 §2.4 says spaces are part of the field.
  
  Cells with no leading invisible and no formula trigger are unchanged.
  
  The Rust exporter (`ifc_lite_export::csv_cell`) carries the matching
  implementation, and both are pinned to one shared table of test vectors so the
  two languages cannot drift apart.
- Updated dependencies [[`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4), [`ddf9f1d`](https://github.com/LTplus-AG/ifc-lite/commit/ddf9f1da830cef5f941ea09e8aee19624e9def3a), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`e19aa0e`](https://github.com/LTplus-AG/ifc-lite/commit/e19aa0ef271eccc7f2f6862b8580e9f98dbd1a66), [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330), [`65d19dd`](https://github.com/LTplus-AG/ifc-lite/commit/65d19ddd305b00dd6cdd8a815e3e9749dee5949b), [`b1d7a4d`](https://github.com/LTplus-AG/ifc-lite/commit/b1d7a4d832557e6961aef82102f423b07742c385), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`bc2e5e5`](https://github.com/LTplus-AG/ifc-lite/commit/bc2e5e56d7324f605b15b6e6f939849859a5d0ad), [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7), [`ffcc9e6`](https://github.com/LTplus-AG/ifc-lite/commit/ffcc9e6f048cd263a5b70946417c9b6aceec1bec), [`0146f0a`](https://github.com/LTplus-AG/ifc-lite/commit/0146f0a3b2ed36313f7f91236bcc95587cdcc8d3), [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f), [`40cd43c`](https://github.com/LTplus-AG/ifc-lite/commit/40cd43ce29cce6c71671e07abde00b41c8886e37), [`56ad58c`](https://github.com/LTplus-AG/ifc-lite/commit/56ad58cc8d1d8d54fdb996606f667c0c170d74aa), [`5ea5f99`](https://github.com/LTplus-AG/ifc-lite/commit/5ea5f9969f3a4a3f8b21eb2a90a1df2be48eb7b0), [`412f78c`](https://github.com/LTplus-AG/ifc-lite/commit/412f78c1bf4907f8c230fc149bbb00e0711b6689), [`487866d`](https://github.com/LTplus-AG/ifc-lite/commit/487866dac131bf50a0b3008ddce5db933768dca2), [`131e3dc`](https://github.com/LTplus-AG/ifc-lite/commit/131e3dc84244d9dd24859a5923ef0aef4d6119c4), [`a8587cc`](https://github.com/LTplus-AG/ifc-lite/commit/a8587cc21c309ebd6c87119cb0d1cd6d1005c281), [`945c4d7`](https://github.com/LTplus-AG/ifc-lite/commit/945c4d7a773614dd664feb9490e13372782a543b), [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1), [`6095fe0`](https://github.com/LTplus-AG/ifc-lite/commit/6095fe0c19072e9a97edefb2be95dde66f514f6b), [`be74930`](https://github.com/LTplus-AG/ifc-lite/commit/be74930b383a189ac61c5f8ef5bc8b5f4579dda3), [`be74930`](https://github.com/LTplus-AG/ifc-lite/commit/be74930b383a189ac61c5f8ef5bc8b5f4579dda3), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`af48854`](https://github.com/LTplus-AG/ifc-lite/commit/af488542a19a8559065cfd450d0eaad5ba2f7489), [`3969c52`](https://github.com/LTplus-AG/ifc-lite/commit/3969c523063d02e501f421e6b42d1a9a516dc2e4), [`bb734da`](https://github.com/LTplus-AG/ifc-lite/commit/bb734da27afbea4b6e595714950cdb195cddeb1f), [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3)]:
  - @ifc-lite/bcf@2.0.0
  - @ifc-lite/parser@4.3.0
  - @ifc-lite/export@3.0.0
  - @ifc-lite/encoding@2.1.0
  - @ifc-lite/lists@2.0.0
  - @ifc-lite/data@3.4.1
  - @ifc-lite/drawing-2d@3.0.0
  - @ifc-lite/query@2.0.0
  - @ifc-lite/ids@1.15.49
  - @ifc-lite/lens@1.19.0
  - @ifc-lite/clash@1.9.1
  - @ifc-lite/mutations@1.27.0
  - @ifc-lite/create@2.2.0
  - @ifc-lite/spatial@1.14.15

## 2.1.3

### Patch Changes

- [#2841](https://github.com/LTplus-AG/ifc-lite/pull/2841) [`679c7cb`](https://github.com/LTplus-AG/ifc-lite/commit/679c7cb680ab0d8f17e8f5c267fdb424049ec0d0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.list.execute()` returning `null` for every column, every row, always.
  
  The SDK's `ListColumn` is documented as `{ header, source }` where `source`
  is a free-form string — `'name'`, `'type'`, `'globalId'`, or a
  `'PsetName.PropName'` path (`packages/sdk/src/namespaces/list.ts`). `@ifc-lite/lists`'
  `executeList` (`packages/lists/src/engine.ts:566`) switches on `col.source`
  against its own structured enum instead — `'attribute' | 'property' |
  'quantity' | 'material' | 'classification' | 'spatial' | 'model' | 'zone'` —
  and falls through to `default: values[i] = null` for anything else
  (`packages/lists/src/engine.ts:608`). `execute()` forwarded SDK columns
  straight through unchanged, so every SDK-shaped column matched none of the
  library's cases: every cell in every `bim.list.execute()` result came back
  `null`, for every caller, on every call.
  
  Separately, the library's `ListDefinition.conditions` is a required array —
  `resolveSourceSet` reads `conditions.length` unconditionally
  (`packages/lists/src/engine.ts:270`) — while the SDK documents its own
  `conditions` as optional. Omitting it (a documented-valid call) threw
  `Cannot read properties of undefined (reading 'length')` instead of running
  unfiltered. And a *supplied* condition fared no better: the SDK's
  `ListCondition` (`{ psetName, propName, operator: '=' | '!=' | ... }`) has no
  `source` discriminator and spells its operators differently from the
  library's `PropertyCondition` (`'equals' | 'notEquals' | ...`), so it matched
  none of `getConditionValue`'s cases (`engine.ts:382`) and — because a `null`
  actual value makes `matchesCondition` return `false` unconditionally
  (`engine.ts:308`) — every entity failed every condition: a filtered call
  silently came back with an **empty** table rather than an error.
  
  `ListNamespace.execute()` now translates each SDK column into the library's
  `ColumnDefinition` shape (`'name'`/`'type'`/`'globalId'` map to the
  `'attribute'` source; a `'Pset.Prop'` path maps to `'property'`, or
  `'quantity'` when the set name has the `Qto_` prefix `bim.bsdd` already uses
  to distinguish the two), translates each supplied condition into the
  library's `PropertyCondition` shape the same way (plus mapping the operator
  spelling), and defaults `conditions` to `[]` when omitted.
  
  Downstream-visible: `bim.list.execute()` now returns the actual property/
  attribute/quantity values it always claimed to, instead of an all-`null`
  table; a `ListDefinition` without `conditions` no longer throws; and a
  supplied `conditions` filter now actually filters instead of silently
  returning zero rows.

- [#2755](https://github.com/LTplus-AG/ifc-lite/pull/2755) [`c49c7f6`](https://github.com/LTplus-AG/ifc-lite/commit/c49c7f644cd7930bd3937ed850f3864aa516934b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.ids.validate({ locale })` being silently ignored. The SDK forwarded a `locale` key into `@ifc-lite/ids`'s `validateIDS` options, but `ValidatorOptions` has no such field — only a `translator` object it destructures directly — so every call produced English-only messages regardless of the requested locale (this also made the CLI's `ids --locale` flag inert).
  
  `validate()` now builds a `translator` from the requested locale via `createTranslationService` before calling into the validator, the same pattern the viewer's IDS worker already used. `de` and `fr` locales now actually change the human-readable requirement and failure text in the validation report.
- Updated dependencies [[`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8), [`8f89331`](https://github.com/LTplus-AG/ifc-lite/commit/8f893311b170a983e160737bd9479c3caf961911), [`bc179f6`](https://github.com/LTplus-AG/ifc-lite/commit/bc179f6a1091c8c307a07b31d8c30fbba140e4a9), [`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8), [`48b204b`](https://github.com/LTplus-AG/ifc-lite/commit/48b204b868016aad29b694b53ac8ace5e76a0542), [`05592f8`](https://github.com/LTplus-AG/ifc-lite/commit/05592f8c1ef5b34a00c2ea077542dc68107a7ae5), [`432fdb8`](https://github.com/LTplus-AG/ifc-lite/commit/432fdb8dd12dd90af17d1ca3ce24a2fd5b7168b0), [`6a43522`](https://github.com/LTplus-AG/ifc-lite/commit/6a43522cdf3b0a9b0f7ce303b59f479dca2a2aca), [`b699875`](https://github.com/LTplus-AG/ifc-lite/commit/b6998754039676def950735335147556afcb2977), [`b3a4d30`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4d307c50c9b0a8b8bb0e29952c4a98e417c16), [`0a10389`](https://github.com/LTplus-AG/ifc-lite/commit/0a1038972a72b27bda99c8793055efe39d623f10), [`5334bd1`](https://github.com/LTplus-AG/ifc-lite/commit/5334bd1589acb1c4b81a1f255d1a9171530b1467), [`b1ac6be`](https://github.com/LTplus-AG/ifc-lite/commit/b1ac6be425cd89ff90eaab02636211f0d928b3e6), [`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e), [`3329521`](https://github.com/LTplus-AG/ifc-lite/commit/33295218a3a2ecd35671483bc92bbf018807ae1e), [`2156528`](https://github.com/LTplus-AG/ifc-lite/commit/2156528c926114233c79ba74925c0c8656f1ea65), [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8), [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`b4740a1`](https://github.com/LTplus-AG/ifc-lite/commit/b4740a1fb18050c065e8fbd58714626bdf852f00), [`5a9ecfb`](https://github.com/LTplus-AG/ifc-lite/commit/5a9ecfb6bcd3190eae4463bd8926cf38a2143496), [`9fb50eb`](https://github.com/LTplus-AG/ifc-lite/commit/9fb50ebcfaaf2926b2badd4d4d8dfc6ca55b762f), [`969cff9`](https://github.com/LTplus-AG/ifc-lite/commit/969cff95a77ce4c17a949a93632c8a0378fd3ede), [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e), [`ccc38b0`](https://github.com/LTplus-AG/ifc-lite/commit/ccc38b0de9925a3de1106893a5785117e0e7551d), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`4f01d5c`](https://github.com/LTplus-AG/ifc-lite/commit/4f01d5caf469c380c5e1a15d807a5ebb7f6de86e), [`ae14cd3`](https://github.com/LTplus-AG/ifc-lite/commit/ae14cd3036f11c039d9b7cd786acf51a68b884dc), [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7), [`c233d48`](https://github.com/LTplus-AG/ifc-lite/commit/c233d48a935a70851271b61a305f43dd9261dcca), [`b28a629`](https://github.com/LTplus-AG/ifc-lite/commit/b28a629d49f279ce01537cb06ae4c28f32beb2bb), [`1900a1a`](https://github.com/LTplus-AG/ifc-lite/commit/1900a1a9f8174ef874dddbd1541ccadd9a89415e), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2), [`b7d2a11`](https://github.com/LTplus-AG/ifc-lite/commit/b7d2a11345add8acdf0926ade5d4c1ca19ccecf7), [`c849b13`](https://github.com/LTplus-AG/ifc-lite/commit/c849b1395511e48ed6c8b6bd01bc0b1a66d60bfa), [`ae5a5ca`](https://github.com/LTplus-AG/ifc-lite/commit/ae5a5caa3e20304085ba14c0708cd026c1d4bf16), [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451), [`2affb53`](https://github.com/LTplus-AG/ifc-lite/commit/2affb534e8ed7b339dc52984789638d4ea4774bc), [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451), [`f19206b`](https://github.com/LTplus-AG/ifc-lite/commit/f19206b8912ba418627373e147c1699019450ebf)]:
  - @ifc-lite/bcf@1.18.2
  - @ifc-lite/mutations@1.26.1
  - @ifc-lite/clash@1.9.0
  - @ifc-lite/parser@4.2.0
  - @ifc-lite/drawing-2d@2.1.1
  - @ifc-lite/query@1.14.17
  - @ifc-lite/data@3.4.0
  - @ifc-lite/ids@1.15.48
  - @ifc-lite/create@2.1.2
  - @ifc-lite/lens@1.18.1
  - @ifc-lite/export@2.9.4
  - @ifc-lite/spatial@1.14.14
  - @ifc-lite/lists@1.23.2

## 2.1.2

### Patch Changes

- Updated dependencies [[`7f2d9cf`](https://github.com/LTplus-AG/ifc-lite/commit/7f2d9cf1fdcf8facd9bf3f1445ddf3c665206b76), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`8324512`](https://github.com/LTplus-AG/ifc-lite/commit/8324512daee39a018056aa88a148f72791db89c4), [`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f), [`a351839`](https://github.com/LTplus-AG/ifc-lite/commit/a35183910da35bd44dd38c5ed50d49d5f73b9f4a), [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599), [`7cb7394`](https://github.com/LTplus-AG/ifc-lite/commit/7cb73940e0c23cd6b93c4483bfddb7b45cbb363a), [`004b2ff`](https://github.com/LTplus-AG/ifc-lite/commit/004b2ff636fc0299ff669d14e6fbe1ed97881e21), [`004b2ff`](https://github.com/LTplus-AG/ifc-lite/commit/004b2ff636fc0299ff669d14e6fbe1ed97881e21), [`fffc0ee`](https://github.com/LTplus-AG/ifc-lite/commit/fffc0ee91c0c7c63955993faf470fa0581303005), [`2d87b39`](https://github.com/LTplus-AG/ifc-lite/commit/2d87b3919c0ca5afff03e205c5f598142bbc980d), [`7cd8193`](https://github.com/LTplus-AG/ifc-lite/commit/7cd81939ed4acf9e93686d1d96dddcf7606fb59a)]:
  - @ifc-lite/clash@1.7.0
  - @ifc-lite/parser@4.1.0
  - @ifc-lite/drawing-2d@2.0.0
  - @ifc-lite/lens@1.18.0
  - @ifc-lite/export@2.9.2
  - @ifc-lite/ids@1.15.47

## 2.1.1

### Patch Changes

- Updated dependencies [[`7ee619f`](https://github.com/LTplus-AG/ifc-lite/commit/7ee619f8c6a7490982136d5677674f4f6355a568), [`b4b3e0c`](https://github.com/LTplus-AG/ifc-lite/commit/b4b3e0cfa8ffa9185e96dc266dd6fdc3fef34797), [`1de1696`](https://github.com/LTplus-AG/ifc-lite/commit/1de16969db1c56f4901e4af49da74085bae3b3fe), [`ed9acf0`](https://github.com/LTplus-AG/ifc-lite/commit/ed9acf0d5a11c291caa70165e9d673812c75c7fa)]:
  - @ifc-lite/parser@4.0.2
  - @ifc-lite/encoding@2.0.0
  - @ifc-lite/lists@1.23.0
  - @ifc-lite/ids@1.15.44
  - @ifc-lite/bcf@1.18.1
  - @ifc-lite/create@2.0.3
  - @ifc-lite/data@3.2.4
  - @ifc-lite/export@2.8.5

## 2.1.0

### Minor Changes

- [#1344](https://github.com/LTplus-AG/ifc-lite/pull/1344) [`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831) Thanks [@louistrue](https://github.com/louistrue)! - Add DFJSON (Dragonfly) energy-model export alongside HBJSON. Each `IfcSpace` becomes an extruded `Room2D` (floor polygon + floor-to-ceiling height) grouped into stories — the simpler Ladybug Tools target for mostly-vertical-wall models. Surfaces:

  - `GeometryProcessor.exportDfjson(buffer, name)` (`@ifc-lite/geometry`)
  - `bim.export.dfjson({ name, filename })` + `ExportDfjsonOptions` (`@ifc-lite/sdk`)
  - `ifc-lite export <file> --format dfjson` (`@ifc-lite/cli`)

  The Rust source of truth is `ifc-lite-export::export_dfjson`, reusing the same analytic floor-footprint extraction as HBJSON, so the two exports agree on where a footprint lands.

  They do not cover the same set of spaces, by design: each builder applies its own admissibility rules downstream of that shared extraction. A `Room2D` is a floor polygon swept straight up, so DFJSON reports a space as `skipped` when it cannot be represented that way — a zero-height extrusion, an extrusion that leans more than ~2° off vertical, or a sloped floor ring — where HBJSON still emits a solid. Emitting those as vertical plates anyway would land the floor correctly and every wall wrongly, with nothing in the stats to say so. Conversely DFJSON keeps a space that HBJSON's watertightness gate rejects, since a 2D plate has nothing to fail. On real models that runs in both directions — 19 HBJSON rooms vs 17 DFJSON on one file, 46 vs 47 on another.

  A model carrying duplicated `IfcSpace` geometry (Revit does this) runs the same `dedupe_colliding` pass HBJSON uses, so overlapping plates drop the same copies rather than double-counting floor area.

  The `Building` → `Story` → `Room2D` nesting comes from the file's own `IfcBuilding` / `IfcBuildingStorey` / `IfcSpace` containment, and both carry their IFC `Name` into `display_name` — the point of the format for an IFC-shaped model, and the thing HBJSON's flat `rooms` array drops. Grouping by floor elevation instead would only approximate the partition the file already states: on `Office_A_20110811.ifc` a 1 m elevation band splits the model's two populated storeys into three stories. That heuristic survives as the fallback for spaces the file places nowhere, and for models that declare no spatial structure at all.

  Known v1 limitation: `Room2D.display_name` is still `R{expressId}` rather than the `IfcSpace` `Name` — the same as HBJSON's rooms today, so the two stay in step.

  Both energy exports apply the mutation view, so entities authored in-session (drawn spaces, in particular) are visible to the analytic exporter rather than silently missing — the DFJSON half of [#1908](https://github.com/LTplus-AG/ifc-lite/issues/1908). Regeneration through `StepExporter` happens only when the overlay actually carries edits (`hasPendingChanges()`), so an unedited model still hands its retained source bytes straight to the exporter. The gate, the byte resolution and the WASM handle lifecycle are shared between the two formats rather than written twice.

### Patch Changes

- Updated dependencies [[`d38e71f`](https://github.com/LTplus-AG/ifc-lite/commit/d38e71feb2778cc2e9a5ee333b4f01339600dc9e), [`7f7255a`](https://github.com/LTplus-AG/ifc-lite/commit/7f7255acb6ab5a6d34b2e0782215ab0dbb9462a9), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171), [`97ed6ef`](https://github.com/LTplus-AG/ifc-lite/commit/97ed6ef3addb81de2bba175882be35760eb25bc9), [`9311e3f`](https://github.com/LTplus-AG/ifc-lite/commit/9311e3f045754931035cbc8cdba50a1412163006), [`eb39b27`](https://github.com/LTplus-AG/ifc-lite/commit/eb39b27f5eba186b23b3a683c25fff2c60084d9c), [`1e3595e`](https://github.com/LTplus-AG/ifc-lite/commit/1e3595ec0b5599d892407065357b9f6284d62b17), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/bcf@1.18.0
  - @ifc-lite/export@2.8.4
  - @ifc-lite/mutations@1.25.0
  - @ifc-lite/encoding@1.16.0
  - @ifc-lite/data@3.2.3
  - @ifc-lite/parser@4.0.1
  - @ifc-lite/lists@1.22.5
  - @ifc-lite/ids@1.15.43

## 2.0.3

### Patch Changes

- [#2185](https://github.com/LTplus-AG/ifc-lite/pull/2185) [`8d1972d`](https://github.com/LTplus-AG/ifc-lite/commit/8d1972d059fe5e8725fffbf661cc56bb6a23767b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two decoding bugs in the `EntityRef` string codec.

  `stringToEntityRef` accepted a truncated reference: because `Number('')` is `0` — finite and non-negative — `'arch:'` decoded to `{ modelId: 'arch', expressId: 0 }` instead of throwing. A truncated or corrupted persisted reference silently resolved to entity 0 rather than failing where the corruption happened.

  It also split on the _first_ colon, so a `modelId` containing one did not survive a round trip: `entityRefToString({ modelId: 'proj:arch', expressId: 5 })` emits `'proj:arch:5'` (the encoder does not escape), and decoding that threw, because the id part came out as `'arch:5'`. Encoder and decoder disagreed about their own format.

  Decoding now splits on the last colon — `expressId` is always numeric, so it can never contain one, while `modelId` may — and requires the id part to match `/^\d+$/` rather than relying on `Number()` coercion.

  No in-repo caller passes a colon-bearing `modelId` today, so this is a latent correctness fix rather than an observed failure. Note that `apps/viewer` carries a second, independent implementation of the same codec with different semantics (it returns a `{ modelId: '', expressId: -1 }` sentinel instead of throwing, and deliberately treats the first colon as the separator); this change does not touch it.

- [#2449](https://github.com/LTplus-AG/ifc-lite/pull/2449) [`5d763d6`](https://github.com/LTplus-AG/ifc-lite/commit/5d763d6bde10c0232cbf28e7d8e4e956ebaf4ff1) Thanks [@louistrue](https://github.com/louistrue)! - Record why `EntityRelationshipsData`'s field names and the sandbox's dual-cased entity fields are not IFC-fidelity violations, so they stop being re-litigated.

  `voids` / `fills` / `groups` / `connections` hold the related **objects**, never the `IfcRel*` entities: `voids` is the `IfcOpeningElement`s that void a host, `fills` the `IfcOpeningElement` a filler sits in. Renaming them to `IfcRelVoidsElement` / `IfcRelFillsElement` would name each field after a type none of its members has, and IFC's own names for these traversals (`HasOpenings`, `FillsVoids`, `HasAssignments`, `ConnectedTo`) are inverse attributes holding the `IfcRel*` entity — so "use the exact EXPRESS name" has no name to offer. `openings` fails too, because `voids` **and** `fills` both hold `IfcOpeningElement`s and only the voids/fills pair distinguishes the two directions. `EntityRelationshipsData` now carries that reasoning, pinned by a parser test.

  `withAliases` keeps emitting every entity attribute under both spellings; its doc now names PascalCase as the canonical form (it is the EXPRESS spelling of `GlobalId`, `Name`, `Description` and `ObjectType`) and states why the camelCase half is kept rather than deprecated: sandbox scripts are user-authored with no version channel, and the script editor is CodeMirror with no TypeScript service, so a `@deprecated` tag would reach no one while a removal would break saved scripts silently at runtime. A new test pins the two spellings as symmetric — every attribute present under both, carrying one value — which an exact-shape assertion alone does not guarantee once a seventh attribute is added.

  **Scope for these two packages: documentation and tests only** — no runtime, signature or shape change in `@ifc-lite/sdk` or `@ifc-lite/sandbox`.

  The PR does migrate runtime code, but not in a published package. `apps/viewer`'s built-in template `construction-schedule.ts` moves from `e.type` / `e.globalId` to the canonical `e.Type` / `e.GlobalId` (identical values; it was the only shipped template still reading a `BimEntity` under the camelCase spelling). `@ifc-lite/viewer` is `"private": true` and carries no changeset for the same reason `apps/viewer/.../bim-globals.d.ts`, regenerated here, carries none: nothing in it is published to a registry.

- Updated dependencies [[`1843d9f`](https://github.com/LTplus-AG/ifc-lite/commit/1843d9f13a7a10183f780ae0a1df9dd225938e73), [`8b09cfd`](https://github.com/LTplus-AG/ifc-lite/commit/8b09cfdadafaea9806e79b73deb9119ea66b5aa4), [`5dd1d18`](https://github.com/LTplus-AG/ifc-lite/commit/5dd1d181437bf0d1d357f3c5505049f802beb2cf), [`6f5566f`](https://github.com/LTplus-AG/ifc-lite/commit/6f5566fa761f25a02818a750351b0b0db785ef9b), [`3029cb2`](https://github.com/LTplus-AG/ifc-lite/commit/3029cb2813940438dd43de3cca9e6b25546dad80), [`70c431d`](https://github.com/LTplus-AG/ifc-lite/commit/70c431d3d9a12a5217ac0c1912da18bce7548e4e), [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d), [`d260a35`](https://github.com/LTplus-AG/ifc-lite/commit/d260a35669e379e5f465861294391c95ee48cb3d), [`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`51cd3ab`](https://github.com/LTplus-AG/ifc-lite/commit/51cd3ab46c7f9d40588e319e7b2c24ce66e99c29), [`273b068`](https://github.com/LTplus-AG/ifc-lite/commit/273b06827ef1469f63c396d204474a9f2400c642), [`79781f5`](https://github.com/LTplus-AG/ifc-lite/commit/79781f57c50bbc9641516a42d0de53e5b9d89932), [`403f448`](https://github.com/LTplus-AG/ifc-lite/commit/403f4485c21b9928f16566fa482c170f230852b0), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`d954df3`](https://github.com/LTplus-AG/ifc-lite/commit/d954df35ef9e01f30e0a26333381b4dd50f9e59e), [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5), [`710fd83`](https://github.com/LTplus-AG/ifc-lite/commit/710fd83638b51b2e4744a1ac364827a27dc0fc73), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d), [`f67c622`](https://github.com/LTplus-AG/ifc-lite/commit/f67c622147ea51f2b04b93a7b7a9b485160b3e9c), [`33f11a8`](https://github.com/LTplus-AG/ifc-lite/commit/33f11a82d34b622c9d6d2c417e9fb38a7ace816e), [`8751ba4`](https://github.com/LTplus-AG/ifc-lite/commit/8751ba41dc4d1893530b0f1db6ad0f8fa0d5d3fd), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6), [`51ec81b`](https://github.com/LTplus-AG/ifc-lite/commit/51ec81b125532cd0efe4f004c7ab01f4efe55cb8), [`35e37ac`](https://github.com/LTplus-AG/ifc-lite/commit/35e37ac99ab444773bfec669cfc5cf3937443942), [`dae94e2`](https://github.com/LTplus-AG/ifc-lite/commit/dae94e23f7514945ca60f7074f50f196a90dfc5d), [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32), [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8), [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da), [`72bf949`](https://github.com/LTplus-AG/ifc-lite/commit/72bf949bd3a58dfb460c2c445e546d930a248e02)]:
  - @ifc-lite/bcf@1.17.0
  - @ifc-lite/create@2.0.2
  - @ifc-lite/drawing-2d@1.21.1
  - @ifc-lite/export@2.8.3
  - @ifc-lite/query@1.14.16
  - @ifc-lite/data@3.2.2
  - @ifc-lite/encoding@1.15.1
  - @ifc-lite/ids@1.15.42
  - @ifc-lite/lists@1.22.4
  - @ifc-lite/parser@4.0.0
  - @ifc-lite/mutations@1.24.2
  - @ifc-lite/clash@1.6.5

## 2.0.2

### Patch Changes

- [#2083](https://github.com/LTplus-AG/ifc-lite/pull/2083) [`6cbf69a`](https://github.com/LTplus-AG/ifc-lite/commit/6cbf69acb2163ab671c41df36878f4d4e490e244) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `IfcServerClient.parseStream()` reporting a truncated stream as a successful parse, and log four failures that were previously invisible.

  **Behaviour change (`@ifc-lite/server-client`):** `parseStream()` now throws `Stream ended without a complete event` when the SSE stream finishes without a `complete` or `error` event. Previously, a connection that dropped mid-parse — or a final frame truncated mid-JSON, whose `JSON.parse` failure was swallowed by a bare `catch {}` — ended the async generator normally, so `for await (const event of client.parseStream(file))` simply exited and the caller saw a successful parse that had produced only part of the model. The sibling `parseStreamToParquet()` already enforced this contract (`Stream ended without complete event`); the two paths now agree. Consumers that `break` out of the loop early are unaffected: an early return does not run the check.

  Two further `parseStream()` fixes: a malformed SSE frame is now reported via `console.warn` instead of being dropped silently, and `yield` has been moved out of the `try` that wraps `JSON.parse`, so an error thrown into the generator by the consumer propagates instead of being swallowed as if it were a bad frame.

  New warnings elsewhere, no behaviour change:

  - `@ifc-lite/extensions` — an `AuditLog` subscriber that throws now warns once per listener (latched, so a persistently broken subscriber cannot log once per audited action). Delivery to the other listeners is unchanged.
  - `@ifc-lite/collab-server` — the layer-registry auto-merge path warns when it skips because the pushed layer cannot be read, when a ref layer cannot be read during the idempotency probe, and when a merge attempt throws. Auto-merge failures are still contained and still never fail the push that triggered them; they are just no longer invisible to the operator.
  - `@ifc-lite/sdk` — `bsdd` warns when the paginated `classProperties` fallback fails. The partial result is still returned, but it is also cached, so one transient failure otherwise answered every later call for that URI until the entry expired.

- Updated dependencies [[`bdeb80d`](https://github.com/LTplus-AG/ifc-lite/commit/bdeb80d79443d89027a4d96879116e99dcc989a4), [`b3742d9`](https://github.com/LTplus-AG/ifc-lite/commit/b3742d9d29c3adfcbf67f573c62194547d7d172d), [`803005f`](https://github.com/LTplus-AG/ifc-lite/commit/803005f1c8d976350111c2f52a6b41b584393ca6), [`4c739be`](https://github.com/LTplus-AG/ifc-lite/commit/4c739be2aba74ad6868b6dca51dad441c6fa9903), [`f493930`](https://github.com/LTplus-AG/ifc-lite/commit/f4939309aed136979bd5cc1f95a25c2a0ebe779f), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47), [`6722e08`](https://github.com/LTplus-AG/ifc-lite/commit/6722e08b76c4cd89d8e7e1bbd06c768a36ae93ac), [`f566a3a`](https://github.com/LTplus-AG/ifc-lite/commit/f566a3af5d92728d682a150282e37de3ece3a613), [`f566a3a`](https://github.com/LTplus-AG/ifc-lite/commit/f566a3af5d92728d682a150282e37de3ece3a613), [`a77fbd1`](https://github.com/LTplus-AG/ifc-lite/commit/a77fbd1f4c52a5d13bd51fe37a70d306315df7fa), [`ae2debf`](https://github.com/LTplus-AG/ifc-lite/commit/ae2debf665fdbe25afd9e16411bd2347dcd4f39d), [`3c2ffa6`](https://github.com/LTplus-AG/ifc-lite/commit/3c2ffa6a1bd0a04d3d73e2ea7c0fb1a2233599a9)]:
  - @ifc-lite/export@2.8.2
  - @ifc-lite/mutations@1.24.1
  - @ifc-lite/data@3.2.1
  - @ifc-lite/create@2.0.1
  - @ifc-lite/drawing-2d@1.21.0
  - @ifc-lite/spatial@1.14.13
  - @ifc-lite/parser@3.15.1
  - @ifc-lite/ids@1.15.41
  - @ifc-lite/lists@1.22.3

## 2.0.1

### Patch Changes

- [#2041](https://github.com/LTplus-AG/ifc-lite/pull/2041) [`c65bdbe`](https://github.com/LTplus-AG/ifc-lite/commit/c65bdbe033494e71e35e0222895fa1d017f0fd76) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.store.addEntity` and the MCP `entity_create` tool now reject abstract IFC classes ([#2035](https://github.com/LTplus-AG/ifc-lite/issues/2035)).

  `IfcProduct`, `IfcRoot`, `IfcRelationship` and the other ~123 EXPRESS `ABSTRACT SUPERTYPE`s are real classes, so the existing `isKnownType` guard accepted them — `addEntity('IfcProduct', …)` wrote `#N=IFCPRODUCT(...)` into the overlay and out to the exported file, which is not valid IFC.

  `@ifc-lite/parser` now exports `isInstantiable(type)`, answering `known && !abstract` from the same cross-schema union (2X3 + 4 + 4X3) `isKnownType` already resolves against. `@ifc-lite/sdk` wires it into both the `bim.store.addEntity` guard and the shared entity-type normalizer that `@ifc-lite/mutations`' `StoreEditor.addEntity` consumes — the same choke point the MCP `entity_create` tool goes through via `ensureEditor()`. Passing an abstract type now throws instead of silently authoring an invalid STEP record.

- Updated dependencies [[`c65bdbe`](https://github.com/LTplus-AG/ifc-lite/commit/c65bdbe033494e71e35e0222895fa1d017f0fd76), [`818990b`](https://github.com/LTplus-AG/ifc-lite/commit/818990b772e3cda41a0aa5feda1263c5fe6d518c), [`d9abe5b`](https://github.com/LTplus-AG/ifc-lite/commit/d9abe5b48eee9066ff1b21d7408350f152c9f4f1)]:
  - @ifc-lite/parser@3.14.0
  - @ifc-lite/export@2.8.1
  - @ifc-lite/mutations@1.23.1
  - @ifc-lite/ids@1.15.39

## 2.0.0

### Major Changes

- [#1979](https://github.com/LTplus-AG/ifc-lite/pull/1979) [`8f139a8`](https://github.com/LTplus-AG/ifc-lite/commit/8f139a8ef44235b68c2f97c032419fa586111b62) Thanks [@louistrue](https://github.com/louistrue)! - **BREAKING:** every `IfcCreator` element constructor now places its product relative to the storey it is added to. Element coordinates are storey-relative across the whole API.

  ## What was wrong

  `IfcCreator` chained the product's `IfcLocalPlacement` to a different parent depending on which method you called. Seven methods — `addIfcWall`, `addIfcSlab`, `addIfcColumn`, `addIfcBeam`, `addIfcStair`, `addIfcRoof`, `addIfcGableRoof` — chained to the storey placement, which carries `[0, 0, Elevation]`. The other 21 — `addIfcDoor`, `addIfcWindow`, `addIfcRamp`, `addIfcRailing`, `addIfcPlate`, `addIfcMember`, `addIfcFooting`, `addIfcPile`, `addIfcSpace`, `addIfcCurtainWall`, `addIfcFurnishingElement`, `addIfcBuildingElementProxy`, `addIfcCircularColumn`, `addIfcIShapeBeam`, `addIfcLShapeMember`, `addIfcTShapeMember`, `addIfcUShapeMember`, `addIfcHollowCircularColumn`, `addIfcRectangleHollowBeam`, `addElement`, `addAxisElement` — chained to the world.

  On a storey with a non-zero `Elevation`, a caller mixing the two families got two datums in one model, with no error and nothing downstream to notice. Measured on a real scan-to-IFC run: the storey and its spaces at −1.368653 m, the walls at −2.737307 m — exactly 2 × the elevation, standing 1.37 m below the spaces they bounded.

  Every one of these methods already took the storey as its first argument and already emitted an `IfcRelContainedInSpatialStructure` into it. Only the placement disagreed.

  ## Why storey-relative, and not world-relative

  The placement hierarchy has to agree with the containment hierarchy. A product contained in a storey whose placement chains past that storey to the world is not a coherent IFC product: moving the storey leaves its own contents behind, and `IfcBuildingStorey.Elevation` and the storey's `ObjectPlacement` become decoration that no geometry honours. The world-relative alternative would have meant deleting the storey's `[0, 0, Elevation]` placement or leaving it as a transform nothing chains to — the wrong half of the schema to surrender.

  It is also what the rest of this package already did: the `*ToStore` builders (`addWallToStore`, `addSpaceToStore`, `addDoorToStore`, …) have always chained from `anchor.storeyPlacementId`. Choosing world would have split `@ifc-lite/create` against itself.

  ## Migrating

  If your storeys all have `Elevation: 0`, nothing moves — the storey placement is the identity and the two parents were already the same point.

  Otherwise, for the 21 methods listed above: **stop adding the storey elevation to element coordinates.** Pass the height above that storey's floor.

  ```ts
  const storey = creator.addIfcBuildingStorey({
    Name: "Level 1",
    Elevation: 3.2,
  });

  // before — absolute Z, because addIfcSpace ignored the storey
  creator.addIfcSpace(storey, {
    Position: [0, 0, 3.2],
    Width: 4,
    Depth: 4,
    Height: 2.6,
  });

  // after — storey-relative Z, like addIfcWall always was
  creator.addIfcSpace(storey, {
    Position: [0, 0, 0],
    Width: 4,
    Depth: 4,
    Height: 2.6,
  });
  ```

  If you compensated for the asymmetry — passing absolute Z to the world-parented methods and storey-relative Z to the storey-parented ones, so the two families lined up — remove the compensation from the world-parented calls only. The storey-parented calls were already correct and must not change. A caller that had settled on `Z = 0` for walls and `Z = elevation` for spaces now passes `Z = 0` to both.

  `addIfcWallDoor` and `addIfcWallWindow` are unaffected: they were and remain wall-local, and inherit the storey datum through their host.

  Also in this release: `getStoreyPlacement` throws `Unknown storeyId #N` instead of silently falling back to the world placement. This is a strictly earlier version of the error `trackElement` already threw a few lines later, so no working call changes — it just means a bogus storey id no longer emits orphan placement entities before failing.

  ## `@ifc-lite/sandbox`

  The `llmSemantics.placement` metadata in `NAMESPACE_SCHEMAS` is corrected to match: the seven methods previously tagged `'world'` (`addIfcMember`, `addIfcPlate`, `addIfcCurtainWall`, `addIfcRailing`, `addIfcDoor`, `addIfcWindow`, `addAxisElement`) are now `'storey-relative'`, and the `useWhen`/`cautions` prose that described them as world-placement is rewritten. The `MethodPlacementKind` union is unchanged and no export was added or removed. Consumers that read `placement` to generate guidance will see different values for those seven methods — which is the point: the old values now describe behaviour that no longer exists.

  Thirteen constructors that carried no `llmSemantics` at all — `addIfcRamp`, `addIfcFooting`, `addIfcPile`, `addIfcSpace`, `addIfcFurnishingElement`, `addIfcBuildingElementProxy`, `addIfcCircularColumn`, `addIfcHollowCircularColumn`, `addIfcIShapeBeam`, `addIfcLShapeMember`, `addIfcTShapeMember`, `addIfcUShapeMember`, `addIfcRectangleHollowBeam` — now declare `placement: 'storey-relative'` with their coordinate keys. They were invisible to every consumer that groups methods by placement frame, so nothing generated from this schema said which datum their coordinates were in. `NAMESPACE_SCHEMAS.create` now tags all 30 coordinate-taking constructors (27 storey-relative, `addElement` explicit-placement, and the two wall-local hosted inserts).

  ## Downstream packages carrying the break

  The behaviour change is not confined to `@ifc-lite/create`: four packages re-expose `IfcCreator` and therefore ship it to their own consumers. Each is versioned to say so, rather than letting a caller pick the change up through a range they believed was compatible.

  - **`@ifc-lite/sdk` (major)** — re-exports the class directly (`packages/sdk/src/index.ts`: `export { IfcCreator } from '@ifc-lite/create'`). Without a major, a consumer on `^1.21` accepts the release and gets storey-relative placement with no signal.
  - **`@ifc-lite/sandbox` (major, was minor)** — `buildCreateMethods()` auto-discovers `IfcCreator.prototype` and dispatches to it, so every affected constructor is reachable from sandbox scripts. A script passing absolute coordinates against a non-zero-elevation storey now emits geometry one elevation off. That is breaking for the script author even though the sandbox's own surface is unchanged.
  - **`@ifc-lite/cli` (minor)** — `create` constructs `IfcCreator` and passes `--elevation` straight through, so the same shift reaches CLI users following the previous absolute-coordinate convention. Minor rather than major because the package is pre-1.0, where the house rule maps a breaking change to a minor bump.
  - **`@ifc-lite/mcp` (minor)** — exposure is indirect but real: `loadIfcModel()` (`src/index.ts`) returns a `LoadedModel` carrying `bim: BimContext` (`src/loader.ts`), whose `create` namespace constructs the class (`@ifc-lite/sdk` `namespaces/create.ts`: `project()` returns `new IfcCreator(params)`, `building()` takes a `StoreyElevation`). A library consumer calling `model.bim.create.building({ StoreyElevation })` gets the new datum. Minor for the same pre-1.0 reason as the CLI.

  `@ifc-lite/wasm` is unaffected — it neither constructs nor re-exports `IfcCreator`, directly or through a namespace. The viewer apps are private and unpublished.

### Minor Changes

- [#2031](https://github.com/LTplus-AG/ifc-lite/pull/2031) [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275) Thanks [@louistrue](https://github.com/louistrue)! - **store**: `bim.store.addEntity` can author IFC2X3-only and IFC4X3-only classes (issue [#2003](https://github.com/LTplus-AG/ifc-lite/issues/2003)).

  The SDK gates `addEntity` on the parser's `isKnownType` and registers the same check as `@ifc-lite/mutations`' entity-type normalizer, so while that check answered from the IFC4 codegen pin alone the guard did not degrade — it refused outright. `bim.store.addEntity('arch', { type: 'IfcRoad', … })` threw `unknown IFC type 'IfcRoad'` for roughly 251 perfectly valid classes, and the SDK could not author them at all.

  Nothing changes for the IFC4 classes the pin carries, and the guard still rejects what it was written to reject: `IfcWal` still throws.

### Patch Changes

- Updated dependencies [[`e651699`](https://github.com/LTplus-AG/ifc-lite/commit/e651699180b791b95cbd721ad66d5f38e03eca2b), [`63905dc`](https://github.com/LTplus-AG/ifc-lite/commit/63905dc3993ad227500a0f68c406276c909eb6f5), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841), [`8f139a8`](https://github.com/LTplus-AG/ifc-lite/commit/8f139a8ef44235b68c2f97c032419fa586111b62)]:
  - @ifc-lite/export@2.8.0
  - @ifc-lite/parser@3.13.0
  - @ifc-lite/data@3.2.0
  - @ifc-lite/mutations@1.23.0
  - @ifc-lite/create@2.0.0
  - @ifc-lite/ids@1.15.38
  - @ifc-lite/lists@1.22.2

## 1.21.4

### Patch Changes

- [#1944](https://github.com/LTplus-AG/ifc-lite/pull/1944) [`41ea677`](https://github.com/LTplus-AG/ifc-lite/commit/41ea6776448adf32a18c810239c84f5da0d93fb8) Thanks [@louistrue](https://github.com/louistrue)! - Guard spreadsheet formula triggers hidden behind an invisible character in `bim.export.csv()`.

  The CWE-1236 escape tested for a leading `=`, `+`, `-`, `@`, tab or carriage return with an anchored regex, so a trigger sitting behind a byte-order mark, zero-width space, left-to-right mark, right-to-left override or non-breaking space did not match. A spreadsheet still evaluates such a cell, so a value like `\uFEFF=HYPERLINK(...)` (a literal byte-order mark before the `=`) was exported unguarded. IFC text properties are author-controlled and survive round-trips, so a model can carry any of them.

  The trigger is now looked for past leading `\p{Cf}` and `\p{Zs}` characters. Not `\s`, which would swallow a leading tab, and tab is itself a trigger.

- Updated dependencies [[`f2357a2`](https://github.com/LTplus-AG/ifc-lite/commit/f2357a2115d8787b62b68fa11951a76f01e6b2de), [`9a7b5a2`](https://github.com/LTplus-AG/ifc-lite/commit/9a7b5a2fc1bb85ce60e954ccf7819829e43431d6)]:
  - @ifc-lite/lists@1.22.1
  - @ifc-lite/data@3.1.0
  - @ifc-lite/query@1.14.15
  - @ifc-lite/ids@1.15.36

## 1.21.3

### Patch Changes

- Updated dependencies [[`0cfb88b`](https://github.com/LTplus-AG/ifc-lite/commit/0cfb88b3ac3e5615c7e125c5076ea75cf2039a09), [`382fa7c`](https://github.com/LTplus-AG/ifc-lite/commit/382fa7cf97c04bad07963e25052cbaeb6c2ba7e3), [`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`0f15d56`](https://github.com/LTplus-AG/ifc-lite/commit/0f15d5629c532a9ae6b8d79586e6b16613000498), [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661), [`8492e51`](https://github.com/LTplus-AG/ifc-lite/commit/8492e516f23775930e55a192abe526ff507d79bc), [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`ae0498a`](https://github.com/LTplus-AG/ifc-lite/commit/ae0498a23d61dd63baede3df86cd2f9ec74b1203), [`8799484`](https://github.com/LTplus-AG/ifc-lite/commit/87994844a5edb66404fa12b0719c89f5ec026c4d), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336), [`f8a3f39`](https://github.com/LTplus-AG/ifc-lite/commit/f8a3f3970844edf266ae6887884ed3be4293ff8c)]:
  - @ifc-lite/clash@1.6.4
  - @ifc-lite/create@1.17.0
  - @ifc-lite/encoding@1.15.0
  - @ifc-lite/data@3.0.0
  - @ifc-lite/drawing-2d@1.20.0
  - @ifc-lite/lists@1.22.0
  - @ifc-lite/parser@3.11.0
  - @ifc-lite/export@2.7.0
  - @ifc-lite/mutations@1.21.1
  - @ifc-lite/ids@1.15.35
  - @ifc-lite/query@1.14.14

## 1.21.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`3267aaf`](https://github.com/LTplus-AG/ifc-lite/commit/3267aaf5dfe98f9550695d44c1d12644f2c04b88), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/bcf@1.16.2
  - @ifc-lite/clash@1.6.2
  - @ifc-lite/create@1.16.4
  - @ifc-lite/data@2.5.2
  - @ifc-lite/drawing-2d@1.18.6
  - @ifc-lite/encoding@1.14.10
  - @ifc-lite/export@2.5.2
  - @ifc-lite/ids@1.15.27
  - @ifc-lite/lens@1.17.2
  - @ifc-lite/lists@1.18.3
  - @ifc-lite/mutations@1.18.1
  - @ifc-lite/parser@3.8.2
  - @ifc-lite/query@1.14.13
  - @ifc-lite/spatial@1.14.12

## 1.21.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/bcf@1.16.1
  - @ifc-lite/clash@1.6.1
  - @ifc-lite/create@1.16.3
  - @ifc-lite/data@2.5.1
  - @ifc-lite/encoding@1.14.9
  - @ifc-lite/export@2.5.1
  - @ifc-lite/ids@1.15.26
  - @ifc-lite/lens@1.17.1
  - @ifc-lite/lists@1.18.2
  - @ifc-lite/parser@3.8.1
  - @ifc-lite/query@1.14.12
  - @ifc-lite/spatial@1.14.11

## 1.21.0

### Minor Changes

- [#1626](https://github.com/LTplus-AG/ifc-lite/pull/1626) [`07f630e`](https://github.com/LTplus-AG/ifc-lite/commit/07f630e8373e52f37e5c5133d4b92ca5592368eb) Thanks [@louistrue](https://github.com/louistrue)! - Support Bonsai-style `/regex/` patterns for property-set / quantity-set and property / quantity names. A name wrapped in slashes (e.g. `/Qto_.*BaseQuantities/`, optionally with flags like `/qto_.*/i`) is matched as a regular expression; a plain name stays an exact match. This lets one list column or query read a value across several matching sets at once, for example `NetVolume` from `Qto_WallBaseQuantities` AND `Qto_SlabBaseQuantities` (issue [#1591](https://github.com/LTplus-AG/ifc-lite/issues/1591)). Applies to `@ifc-lite/lists` column extraction and filter conditions and to the SDK `bim.query().property()` / `quantity()` getters. `@ifc-lite/lists` exports the new `compileNameMatcher` / `isNamePattern` helpers.

### Patch Changes

- Updated dependencies [[`6be7ad4`](https://github.com/LTplus-AG/ifc-lite/commit/6be7ad477e1f20d6ba1a90e5b5db4645fc48a960), [`6be7ad4`](https://github.com/LTplus-AG/ifc-lite/commit/6be7ad477e1f20d6ba1a90e5b5db4645fc48a960), [`f6f8bd2`](https://github.com/LTplus-AG/ifc-lite/commit/f6f8bd2ca0be7b242fb78bef1bd1a1b8a5ab8944), [`07f630e`](https://github.com/LTplus-AG/ifc-lite/commit/07f630e8373e52f37e5c5133d4b92ca5592368eb)]:
  - @ifc-lite/bcf@1.16.0
  - @ifc-lite/clash@1.6.0
  - @ifc-lite/lists@1.18.0

## 1.20.1

### Patch Changes

- Updated dependencies [[`fec82b9`](https://github.com/LTplus-AG/ifc-lite/commit/fec82b9f3eea3655f92413fce82387ddce2f9722)]:
  - @ifc-lite/export@2.0.0

## 1.20.0

### Minor Changes

- [#1235](https://github.com/LTplus-AG/ifc-lite/pull/1235) [`1693b95`](https://github.com/LTplus-AG/ifc-lite/commit/1693b9593a07791439a6577bed5046d22fd21384) Thanks [@louistrue](https://github.com/louistrue)! - Add HBJSON (Honeybee / Ladybug Tools energy & daylight model) export.

  `ifc-lite export <file.ifc> --format hbjson` and `GeometryProcessor.exportHbjson(buffer, name)`
  produce a Honeybee-valid model: `IfcSpace` volumes become watertight, planar-faced Rooms
  (Floor / RoofCeiling / Wall) ready to load via `Model.from_hbjson` and run in Ladybug Tools /
  Pollination. `IfcWindow` and `IfcDoor` occurrences are placed as coplanar Apertures and Doors
  on the matching exterior walls. Rooms and openings are built analytically from extruded-area
  profiles (not the render mesh), so they are watertight by construction and wasm-safe.
  `IfcRailing` occurrences are emitted as shading `ShadeMesh` geometry, and `IfcMaterialLayerSet`
  build-ups become Honeybee opaque constructions (real layer names + thicknesses; thermal
  properties defaulted by material-name keyword, since IFC rarely carries them) assigned by face
  type. Shared interior walls are paired as `Surface` adjacencies so multi-zone energy models
  don't lose heat to ambient. Backed by a new pure-Rust `ifc-lite-export` crate (source of truth
  for CLI / SDK / wasm). Available in the viewer's export menu as "Export HBJSON (Energy Model)",
  on the CLI as `export --format hbjson`, and via the SDK as `bim.export.hbjson()` (delegated to a
  geometry-capable backend; the data-only SDK stays wasm-free).

### Patch Changes

- Updated dependencies [[`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb)]:
  - @ifc-lite/mutations@1.16.0
  - @ifc-lite/export@1.21.0
  - @ifc-lite/data@2.2.0
  - @ifc-lite/ids@1.15.15
  - @ifc-lite/lists@1.15.6

## 1.19.0

### Minor Changes

- [#1152](https://github.com/LTplus-AG/ifc-lite/pull/1152) [`ca8a856`](https://github.com/LTplus-AG/ifc-lite/commit/ca8a856308e5a6df1bb84d0c28f0c1e5059da19a) Thanks [@louistrue](https://github.com/louistrue)! - Add `bim.query.matchingActiveFilter()` — returns the entities matching the host's active advanced filter (or `null` when no filter is set). Backed by a new `QueryBackendMethods.entitiesMatchingActiveFilter()`. Lets scripted exports (e.g. the CSV quantity take-off) honour the current filtered view instead of always exporting the whole model (issue [#1107](https://github.com/LTplus-AG/ifc-lite/issues/1107)).

### Patch Changes

- Updated dependencies [[`61bad47`](https://github.com/LTplus-AG/ifc-lite/commit/61bad47257196b766fb0b8a17c56e53b763ca34a), [`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d), [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278), [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3)]:
  - @ifc-lite/mutations@1.15.5
  - @ifc-lite/data@2.1.0
  - @ifc-lite/parser@3.3.0
  - @ifc-lite/export@1.20.0
  - @ifc-lite/lens@1.15.3
  - @ifc-lite/lists@1.15.4
  - @ifc-lite/ids@1.15.12

## 1.18.3

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Dead-code and dependency hygiene: remove unused internal barrels/shims (clash engine-ts re-exports, collab doc barrel, sdk transport/types) and drop unused dependencies (renderer/cli: @ifc-lite/wasm; cli/mcp: @ifc-lite/encoding; mcp: @types/node out of runtime dependencies; collab: ws devDeps; data: @types/proj4). No public API changes.

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`da1999f`](https://github.com/LTplus-AG/ifc-lite/commit/da1999fc6e482fa3d668b9aa98a840d2bb838112)]:
  - @ifc-lite/create@1.16.2
  - @ifc-lite/export@1.19.6
  - @ifc-lite/parser@3.2.0
  - @ifc-lite/clash@1.1.3
  - @ifc-lite/data@2.0.3
  - @ifc-lite/ids@1.15.10
  - @ifc-lite/lists@1.15.3

## 1.18.2

### Patch Changes

- [#1055](https://github.com/LTplus-AG/ifc-lite/pull/1055) [`594b90c`](https://github.com/LTplus-AG/ifc-lite/commit/594b90c99cf5e2bc40735232e0b02691be7b2ed1) Thanks [@louistrue](https://github.com/louistrue)! - fix(ids): make IDS validation usable on large models with code-list IDS packs.

  Validating a 550k-entity model against an 848-spec IDS document took ~19
  minutes of CPU, produced multi-GB reports, and the CLI then hung forever
  after printing its results. Four root fixes:

  - parser: `yieldToEventLoop` leaked one open `MessageChannel` per yield;
    in Node an open `MessagePort` holds a libuv handle, so every CLI command
    on a large file kept the process alive after completion. Ports now close
    (helper consolidated into one shared module).
  - ids: `validateIDS` wraps the accessor in a per-run memoizing cache so
    property sets / types / attributes are extracted once per entity instead
    of once per entity _per specification_ (O(specs×entities) source
    re-parses → O(entities)). Enumeration constraints additionally compile
    into exact-match sets (real-world code lists carry 800+ values).
  - ids: per-entity result strings are now bounded — enumeration constraints
    render at most 10 values in failure messages, and the entity-independent
    requirement description is formatted once per requirement instead of per
    entity result (reports for failing models dropped from GBs to MBs).
  - cli: `ifc-lite ids` now uses the canonical `@ifc-lite/ids/bridge`
    accessor (the drifted local copy missed type-inherited property sets),
    reports real progress (`spec 312/848 (37%)` instead of
    `undefined (undefined/undefined)`), and skips retaining passing entity
    results for human-readable output (`--json` is unchanged).

  Behavior change (intentional): the CLI's PASS/FAIL verdict and exit code
  now come from the validator's per-spec status, which counts
  cardinality-only failures — a `minOccurs="1"` specification that matches
  zero entities now correctly FAILs (exit 1) where it previously passed
  silently. `bim.ids.summarize` likewise prefers the per-spec status when
  the report carries one, so `--json` and text mode agree on the verdict.

  Measured on the same model + IDS pack: 848 specs 19min→2min, 117 specs
  3.4min→12s, both with a clean exit instead of a hang.

- Updated dependencies [[`594b90c`](https://github.com/LTplus-AG/ifc-lite/commit/594b90c99cf5e2bc40735232e0b02691be7b2ed1)]:
  - @ifc-lite/parser@3.1.3
  - @ifc-lite/ids@1.15.8

## 1.18.1

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc), [`8d5bd67`](https://github.com/LTplus-AG/ifc-lite/commit/8d5bd6701dc9962c2de5e42a7462008b2b8c2885)]:
  - @ifc-lite/bcf@1.15.6
  - @ifc-lite/clash@1.1.2
  - @ifc-lite/create@1.16.1
  - @ifc-lite/data@2.0.2
  - @ifc-lite/drawing-2d@1.18.1
  - @ifc-lite/encoding@1.14.7
  - @ifc-lite/export@1.19.5
  - @ifc-lite/ids@1.15.6
  - @ifc-lite/lens@1.15.2
  - @ifc-lite/lists@1.15.2
  - @ifc-lite/mutations@1.15.3
  - @ifc-lite/parser@3.1.1
  - @ifc-lite/query@1.14.10
  - @ifc-lite/spatial@1.14.8

## 1.18.0

### Minor Changes

- [#1022](https://github.com/LTplus-AG/ifc-lite/pull/1022) [`7bd0459`](https://github.com/LTplus-AG/ifc-lite/commit/7bd045963b1339a35bd73d1aad18ff29de7db692) Thanks [@louistrue](https://github.com/louistrue)! - feat(spaces): interactive Space Sketch (DCEL) editor + headless generation

  A topology-aware space editor built on a persistent half-edge (DCEL) plate in
  the Rust geometry core, exposed via a stateful `SpacePlateHandle` wasm binding:

  - **Derive** rooms from a storey's walls, **drag** a shared vertex (both rooms
    follow), **split** a room between corners _or_ new nodes added anywhere on a
    wall, **merge** rooms across a shared wall, with undo/redo, and **bake** to
    real `IfcSpace` (via the existing `addSpace` path).
  - **Wall-axis recognition fixes** in `@ifc-lite/create`: read the extractor's
    reliable entity type instead of the columnar table's `'Unknown'` sentinel
    (every `Curve2D` Axis polyline — e.g. all of AC20-FZK-Haus — was skipped), and
    a body-footprint fallback (face sets, `IfcFacetedBrep`, vertically-extruded
    rect / arbitrary / IndexedPolyCurve profiles) for walls without an Axis.
  - Viewer "Space Sketch" tool: storey list with resolved names, auto-derive on
    selection, auto-escalating + manual snap tolerance to close centreline corner
    gaps.
  - **Headless generation** — derive IfcSpace across storeys from the CLI
    (`ifc-lite generate-spaces`), the SDK (`bim.spaces.generate`), or as a library
    function (`generateSpaces` from `@ifc-lite/create`), with auto-escalating snap,
    storey-datum ("slab") floor-to-floor heights, and rectangular corner cleanup
    ported into the TS detector.
  - **Production-grade baked spaces** — every derived `IfcSpace` now carries
    `Qto_SpaceBaseQuantities` (GrossFloorArea / NetFloorArea / GrossPerimeter /
    Height / GrossVolume, schema-aware) and an `IfcRelSpaceBoundary` per bounding
    wall. Generated spaces are stamped with `ObjectType 'IfcLite:GeneratedSpace'`,
    and a re-run skips a model that already contains them (idempotent; `--force`
    to override).

### Patch Changes

- Updated dependencies [[`cef9989`](https://github.com/LTplus-AG/ifc-lite/commit/cef99897ee287029c6db6bbaafcd2a35508af1be), [`7bd0459`](https://github.com/LTplus-AG/ifc-lite/commit/7bd045963b1339a35bd73d1aad18ff29de7db692)]:
  - @ifc-lite/create@1.16.0

## 1.17.1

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

- Updated dependencies [[`b33e1f7`](https://github.com/LTplus-AG/ifc-lite/commit/b33e1f7c4706fe4b0d850d3da782ea84267dd525), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`ca293ed`](https://github.com/LTplus-AG/ifc-lite/commit/ca293ed7080495b29dd555b191ae0095ff267e4b)]:
  - @ifc-lite/parser@3.1.0
  - @ifc-lite/query@1.14.9
  - @ifc-lite/mutations@1.15.2
  - @ifc-lite/drawing-2d@1.16.2
  - @ifc-lite/export@1.19.4
  - @ifc-lite/data@2.0.1
  - @ifc-lite/clash@1.1.1
  - @ifc-lite/bcf@1.15.5
  - @ifc-lite/lists@1.15.1
  - @ifc-lite/spatial@1.14.7
  - @ifc-lite/lens@1.15.1
  - @ifc-lite/ids@1.15.5

## 1.17.0

### Minor Changes

- [#891](https://github.com/LTplus-AG/ifc-lite/pull/891) [`d6b8986`](https://github.com/LTplus-AG/ifc-lite/commit/d6b89866b4c058531ce0c5c7472a297adc6580a8) Thanks [@louistrue](https://github.com/louistrue)! - Add representation-agnostic clash detection.

  `@ifc-lite/clash` is a new package: a source-agnostic clash core (STEP/IFCX
  adapters, BVH broad phase, exact triangle-intersection narrow phase, hard /
  clearance / touch classification) with a pluggable TS reference kernel and a
  Rust/WASM kernel kept in lockstep by a differential test. Results group into a
  _manageable_ set of BCF topics (deterministic topic GUIDs, caps-with-transparency,
  framing viewpoints, A/B coloring, optional snapshots) and round-trip status back.

  Surfaced through the existing tools:

  - `@ifc-lite/clash` — `rulesFromPresets(presets, mode, clearance?, reportTouch?)` builds
    runnable rules from any preset list (the discipline matrix is this over the built-ins),
    so hosts can run a user-curated rule set.
  - `@ifc-lite/viewer` — an interactive clash panel (run detection / discipline matrix /
    presets, A/B highlight + camera framing, configurable settings & custom rules, a
    controllable BCF export with optional rendered snapshots).
  - `@ifc-lite/sdk` — a `clash` namespace (`run`, `matrix`, `group`, presets).
  - `@ifc-lite/cli` — `ifc-lite clash <file>` with `--a/--b`, `--mode`, `--matrix`,
    `--clearance`, `--bcf`.
  - `@ifc-lite/mcp` — `clash_check` (omit selectors for a whole-model self-clash)
    and `clash_matrix`.

  The discipline matrix now threads a `clearance` value onto its rules, so
  `--matrix --mode clearance --clearance N` (and the SDK/MCP equivalents) report
  violations instead of silently dropping the override.

### Patch Changes

- Updated dependencies [[`d6b8986`](https://github.com/LTplus-AG/ifc-lite/commit/d6b89866b4c058531ce0c5c7472a297adc6580a8)]:
  - @ifc-lite/clash@1.1.0

## 1.16.1

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/parser@3.0.0
  - @ifc-lite/export@1.19.3
  - @ifc-lite/data@2.0.0
  - @ifc-lite/create@1.15.1
  - @ifc-lite/ids@1.15.4
  - @ifc-lite/query@1.14.8
  - @ifc-lite/drawing-2d@1.16.1
  - @ifc-lite/spatial@1.14.6
  - @ifc-lite/lists@1.14.13
  - @ifc-lite/mutations@1.15.1

## 1.16.0

### Minor Changes

- [#759](https://github.com/LTplus-AG/ifc-lite/pull/759) [`d356a46`](https://github.com/LTplus-AG/ifc-lite/commit/d356a46c632d36c361250c891f8054de655bdd11) Thanks [@louistrue](https://github.com/louistrue)! - Publish the bSDD namespace and the IDS/performance work that landed in the SDK
  since 1.15.0 but was never released.

  The published `@ifc-lite/sdk@1.15.0` build predates three source changes
  ([#607](https://github.com/LTplus-AG/ifc-lite/issues/607) hot-path memoization, [#615](https://github.com/LTplus-AG/ifc-lite/issues/615) the bSDD namespace, [#623](https://github.com/LTplus-AG/ifc-lite/issues/623) IDS document auditing
  and schema validation) because none of those PRs included a changeset bumping
  `@ifc-lite/sdk`. As a result the registry build is missing the `BsddNamespace`
  and `BsddHttpError` exports.

  `@ifc-lite/mcp` imports `BsddHttpError` from `@ifc-lite/sdk`, so a fresh
  `npx @ifc-lite/cli` (which depends on `@ifc-lite/mcp`) crashed at module load
  with `does not provide an export named 'BsddHttpError'`. Releasing `@ifc-lite/sdk@1.16.0`
  makes the existing `^1.15.0` ranges in the already-published `@ifc-lite/mcp` and
  `@ifc-lite/cli` resolve to a build that has the export — no republish of those
  two packages is required.

### Patch Changes

- Updated dependencies [[`58e2e9e`](https://github.com/LTplus-AG/ifc-lite/commit/58e2e9ed3e3f17b6d2fc73ae320ec95be5b17e36)]:
  - @ifc-lite/export@1.18.1

## 1.15.0

### Minor Changes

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

- [#576](https://github.com/louistrue/ifc-lite/pull/576) [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742) Thanks [@louistrue](https://github.com/louistrue)! - Add IFC scheduling entity support across the scripting SDK, LLM assistant, and
  CLI headless backend.

  **Create API** — `IfcCreator` gains `addIfcWorkSchedule`, `addIfcWorkPlan`,
  `addIfcTask` (with inline `IfcTaskTime`), `addIfcRelSequence` (with
  `IfcLagTime`), `assignTasksToWorkSchedule` (`IfcRelAssignsToControl`),
  `assignProductsToTask` (`IfcRelAssignsToProcess`), and `nestTasks`
  (`IfcRelNests`).

  **SDK** — new `bim.schedule` read namespace (`data()`, `tasks()`,
  `workSchedules()`, `sequences()`) backed by the parser's
  `extractScheduleOnDemand`. New `ScheduleBackendMethods` is now part of
  `BimBackend`; the viewer's `LocalBackend`, the `RemoteBackend` proxy, and the
  CLI `HeadlessBackend` all implement it.

  **Sandbox** — new `bim.schedule.*` QuickJS namespace plus schedule methods on
  `bim.create.*`, all carrying LLM semantic contracts so the auto-generated
  system prompt teaches the assistant when to use them. Autocomplete types
  (`bim-globals.d.ts`) regenerated.

### Patch Changes

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - Auto Spaces — diagnostics, broader wall coverage, and a sweep of
  review feedback.

  **Auto Spaces detection.** The "no enclosed regions detected"
  failure mode now surfaces actionable counts — both in devtools
  and in the panel itself.

  - `extract-walls.ts` now tries the standard `Axis` representation
    (`IfcShapeRepresentation` with `RepresentationIdentifier='Axis'`,
    `IfcPolyline` items) **before** falling back to the
    `addWallToStore` rectangle-profile convention. That covers
    walls authored by Revit / ArchiCAD / IfcOpenShell — the previous
    extractor only handled walls placed via the Add Element tool.
    The placement chain is read once and the polyline endpoints are
    transformed through it, so rotated walls work.
  - Every wall that gets dropped is recorded with a typed reason
    (`no-axis-or-rect-profile`, `placement-not-resolvable`,
    `zero-length-axis`, …) — the panel summarises them as
    `"3× no-axis-or-rect-profile, 1× zero-length-axis"`.
  - `detectEnclosedAreas` exposes a
    `detectEnclosedAreasWithStats(...)` companion that returns
    per-stage counts (vertices, edges-after-split, faces total,
    outer / below-min-area drops, largest area). The intersection
    splitter's iteration cap now scales with input size
    (`max(100, segments * 10)`) so dense floor plans don't bail
    out early.
  - `generateSpacesFromWalls` always logs a `console.info`
    one-liner and threads a new `debug?: boolean` flag down to the
    extractor + detector for verbose tracing. The viewer's Auto
    Spaces panel exposes a "Verbose console logging" checkbox.
  - The Auto Spaces diagnostic block now shows the graph stats
    (`123v / 456e / 78f`), the drop counts, and per-reason wall
    skips. Two amber hints fire automatically when walls were
    extracted but no faces formed (likely snap tolerance), or
    when nothing extracted (likely an unsupported geometry shape).

  **Review-feedback sweep (PR #598).**

  - `addElementMeshes.linearBox()` and the SVG `linearBoxCorners`
    helper honour each endpoint's Y so a sloped beam previews as
    a sloped prism instead of being flattened to the start.
  - `bridge-store.requireStoreyId` rejects `0` (EXPRESS ids are
    1-based, `#0` is never valid).
  - `addWindow` / `addDoor` `tsParamTypes` include
    `UserDefinedPartitioningType` / `UserDefinedOperationType`
    so typed sandbox callers can hit the IFC4 round-trip without
    casts.
  - `AnnotationLayer.resolveEntityType` no longer falls back to
    `ifcDataStore` when the annotation's `modelId` is missing
    from a federated `models` map (would resolve the wrong
    entity in multi-model sessions). Single-model sessions keep
    the fallback.
  - `addDoorToStore` / `addWindowToStore` validate
    `OperationType` / `PartitioningType` against the IFC4 enum
    and re-route unknown values through
    `.USERDEFINED.` + `User-defined…Type` so custom labels
    round-trip cleanly.
  - `addWallToStore` defaults `PredefinedType` to `.NOTDEFINED.`
    (was `.STANDARD.`) to match the rest of the in-store
    builders.
  - `duplicateInStore` / `resolveDuplicateSource` allow
    `OwnerHistory` to be `null` (IFC4 made it optional). The
    duplicate emits a bare `$` token instead of `#null` for the
    omitted case.
  - `StoreEditor.addEntity` accepts an injected schema-aware
    normalizer (`setEntityTypeNormalizer`); `@ifc-lite/sdk`
    registers `normalizeIfcTypeName` + `isKnownType` at load
    time so direct callers — CLI scripts, sandbox bridge,
    unit tests — see registry-grade rejection of typos like
    `IfcWal`, plus canonical PascalCase on `EntityRef.type`.

- Updated dependencies [[`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`16d7a63`](https://github.com/louistrue/ifc-lite/commit/16d7a6361a78bb39a2bd61bba6990db5d3df0c04), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c)]:
  - @ifc-lite/create@1.15.0
  - @ifc-lite/mutations@1.15.0
  - @ifc-lite/parser@2.2.0
  - @ifc-lite/query@1.14.7
  - @ifc-lite/export@1.18.0

## 1.14.6

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/bcf@1.15.2
  - @ifc-lite/create@1.14.5
  - @ifc-lite/data@1.15.1
  - @ifc-lite/drawing-2d@1.15.1
  - @ifc-lite/encoding@1.14.6
  - @ifc-lite/export@1.17.2
  - @ifc-lite/ids@1.14.9
  - @ifc-lite/lens@1.14.4
  - @ifc-lite/lists@1.14.9
  - @ifc-lite/mutations@1.14.5
  - @ifc-lite/parser@2.1.6
  - @ifc-lite/query@1.14.6
  - @ifc-lite/spatial@1.14.5

## 1.14.5

### Patch Changes

- [#374](https://github.com/louistrue/ifc-lite/pull/374) [`e20157b`](https://github.com/louistrue/ifc-lite/commit/e20157bd8c0a61e3ec99ea8bae963fba4862517c) Thanks [@louistrue](https://github.com/louistrue)! - ### CLI

  **Bug fixes:**

  - `export --where` now filters entities (was silently ignored)
  - `--group-by storey` resolves actual storey names via spatial containment instead of showing "(no storey)"

  **New flags:**

  - `--property-names`: discover available properties per entity type (parallel to `--quantity-names`)
  - `--unique PsetName.PropName`: show distinct values and counts for a property
  - `--group-by` + `--sum` combo: aggregate quantity per group (e.g. `--group-by material --sum GrossVolume`)

  **UX improvements:**

  - `info` command splits entity types into "Building elements" and "Other types" sections

  ### SDK

  - `bim.quantity(ref, name)` 2-arg shorthand now searches all quantity sets (previously required 3-arg form with explicit qset name)

## 1.14.4

### Patch Changes

- Updated dependencies [[`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5)]:
  - @ifc-lite/parser@2.0.0
  - @ifc-lite/export@1.14.4
  - @ifc-lite/query@1.14.4

## 1.14.3

### Patch Changes

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Align sandbox typings with runtime defaults and fail explicitly when `bim.sandbox` is used from transport-backed contexts.

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Add `addIfcGableRoof`, `addIfcWallDoor`, and `addIfcWallWindow` to the creation API and expose them through the sandbox bridge.

  Add richer IFC-aware query access in the sandbox for selection, containment, spatial paths, storeys, and single property/quantity lookups.

  Harden geometry generation guidance and validation so scripts use the correct roof and wall-hosted opening helpers, and improve prompt context around hierarchy, selection, and storey structure for multi-level generation.

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Fix sandbox creator/session isolation, sandbox lifecycle races, and geometry crash recovery messaging.

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Expose uploaded chat attachments to sandbox scripts through `bim.files.*`, teach the LLM prompt to reuse those files instead of `fetch()`, and add first-class root attribute mutation support for script/export workflows.

- Updated dependencies [[`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45), [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0), [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0)]:
  - @ifc-lite/mutations@1.14.3
  - @ifc-lite/create@1.14.3
  - @ifc-lite/export@1.14.3
  - @ifc-lite/bcf@1.14.3
  - @ifc-lite/data@1.14.3
  - @ifc-lite/drawing-2d@1.14.3
  - @ifc-lite/encoding@1.14.3
  - @ifc-lite/ids@1.14.3
  - @ifc-lite/lens@1.14.3
  - @ifc-lite/lists@1.14.3
  - @ifc-lite/parser@1.14.3
  - @ifc-lite/query@1.14.3
  - @ifc-lite/spatial@1.14.3

## 1.14.2

### Patch Changes

- Updated dependencies [[`740f7a7`](https://github.com/louistrue/ifc-lite/commit/740f7a7228413657d13014565d9e457f0e00e8a3), [`740f7a7`](https://github.com/louistrue/ifc-lite/commit/740f7a7228413657d13014565d9e457f0e00e8a3)]:
  - @ifc-lite/export@1.14.2
  - @ifc-lite/parser@1.14.2
  - @ifc-lite/bcf@1.14.2
  - @ifc-lite/create@1.14.2
  - @ifc-lite/data@1.14.2
  - @ifc-lite/drawing-2d@1.14.2
  - @ifc-lite/encoding@1.14.2
  - @ifc-lite/ids@1.14.2
  - @ifc-lite/lens@1.14.2
  - @ifc-lite/lists@1.14.2
  - @ifc-lite/mutations@1.14.2
  - @ifc-lite/query@1.14.2
  - @ifc-lite/spatial@1.14.2

## 1.14.1

### Patch Changes

- Updated dependencies [[`efb5c82`](https://github.com/louistrue/ifc-lite/commit/efb5c82e5ce0567443f348d382bce922e4b270f0), [`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607)]:
  - @ifc-lite/spatial@1.14.1
  - @ifc-lite/parser@1.14.1
  - @ifc-lite/bcf@1.14.1
  - @ifc-lite/create@1.14.1
  - @ifc-lite/data@1.14.1
  - @ifc-lite/drawing-2d@1.14.1
  - @ifc-lite/encoding@1.14.1
  - @ifc-lite/export@1.14.1
  - @ifc-lite/ids@1.14.1
  - @ifc-lite/lens@1.14.1
  - @ifc-lite/lists@1.14.1
  - @ifc-lite/mutations@1.14.1
  - @ifc-lite/query@1.14.1

## 1.14.0

### Minor Changes

- [#274](https://github.com/louistrue/ifc-lite/pull/274) [`060eced`](https://github.com/louistrue/ifc-lite/commit/060eced467e67f249822ce0303686083a2d9199c) Thanks [@louistrue](https://github.com/louistrue)! - Rename all public API methods to IFC EXPRESS names (`addWall` → `addIfcWall`, `addStorey` → `addIfcBuildingStorey`, etc.), fix STEP serialisation bugs (exponent notation, `IfcQuantityCount` trailing dot, `FILE_DESCRIPTION` double parentheses), add safety guards (`toIfc()` finalize-once, stair riser validation, `vecNorm` zero-length throw, `trackElement` missing-storey throw), and harden SDK create namespace (`download()` throws on missing backend, PascalCase params in `building()` helper).

### Patch Changes

- [#241](https://github.com/louistrue/ifc-lite/pull/241) [`7b81970`](https://github.com/louistrue/ifc-lite/commit/7b81970ea12ba0416651315963c7c6db924657a3) Thanks [@louistrue](https://github.com/louistrue)! - Add IFC STEP export support to the SDK (`bim.export.ifc`) for IFC2X3, IFC4, and IFC4X3 models, including backend contract updates for local viewer integrations.

- Updated dependencies [[`060eced`](https://github.com/louistrue/ifc-lite/commit/060eced467e67f249822ce0303686083a2d9199c)]:
  - @ifc-lite/create@1.14.0
  - @ifc-lite/bcf@1.14.0
  - @ifc-lite/data@1.14.0
  - @ifc-lite/drawing-2d@1.14.0
  - @ifc-lite/encoding@1.14.0
  - @ifc-lite/export@1.14.0
  - @ifc-lite/ids@1.14.0
  - @ifc-lite/lens@1.14.0
  - @ifc-lite/lists@1.14.0
  - @ifc-lite/mutations@1.14.0
  - @ifc-lite/parser@1.14.0
  - @ifc-lite/query@1.14.0
  - @ifc-lite/spatial@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/bcf@1.13.0
  - @ifc-lite/data@1.13.0
  - @ifc-lite/drawing-2d@1.13.0
  - @ifc-lite/encoding@1.13.0
  - @ifc-lite/export@1.13.0
  - @ifc-lite/ids@1.13.0
  - @ifc-lite/lens@1.13.0
  - @ifc-lite/lists@1.13.0
  - @ifc-lite/mutations@1.13.0
  - @ifc-lite/parser@1.13.0
  - @ifc-lite/query@1.13.0
  - @ifc-lite/spatial@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies [[`2562382`](https://github.com/louistrue/ifc-lite/commit/25623821fa6d7e94b094772563811fb01ce066c7)]:
  - @ifc-lite/export@1.12.0
  - @ifc-lite/bcf@1.12.0
  - @ifc-lite/data@1.12.0
  - @ifc-lite/drawing-2d@1.12.0
  - @ifc-lite/encoding@1.12.0
  - @ifc-lite/ids@1.12.0
  - @ifc-lite/lens@1.12.0
  - @ifc-lite/lists@1.12.0
  - @ifc-lite/mutations@1.12.0
  - @ifc-lite/parser@1.12.0
  - @ifc-lite/query@1.12.0
  - @ifc-lite/spatial@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/bcf@1.11.3
  - @ifc-lite/data@1.11.3
  - @ifc-lite/drawing-2d@1.11.3
  - @ifc-lite/encoding@1.11.3
  - @ifc-lite/export@1.11.3
  - @ifc-lite/ids@1.11.3
  - @ifc-lite/lens@1.11.3
  - @ifc-lite/lists@1.11.3
  - @ifc-lite/mutations@1.11.3
  - @ifc-lite/parser@1.11.3
  - @ifc-lite/query@1.11.3
  - @ifc-lite/spatial@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/bcf@1.11.1
  - @ifc-lite/data@1.11.1
  - @ifc-lite/drawing-2d@1.11.1
  - @ifc-lite/encoding@1.11.1
  - @ifc-lite/export@1.11.1
  - @ifc-lite/ids@1.11.1
  - @ifc-lite/lens@1.11.1
  - @ifc-lite/lists@1.11.1
  - @ifc-lite/mutations@1.11.1
  - @ifc-lite/parser@1.11.1
  - @ifc-lite/query@1.11.1
  - @ifc-lite/spatial@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/bcf@1.11.0
  - @ifc-lite/data@1.11.0
  - @ifc-lite/drawing-2d@1.11.0
  - @ifc-lite/encoding@1.11.0
  - @ifc-lite/export@1.11.0
  - @ifc-lite/ids@1.11.0
  - @ifc-lite/lens@1.11.0
  - @ifc-lite/lists@1.11.0
  - @ifc-lite/mutations@1.11.0
  - @ifc-lite/parser@1.11.0
  - @ifc-lite/query@1.11.0
  - @ifc-lite/spatial@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/data@1.10.0
  - @ifc-lite/parser@1.10.0
  - @ifc-lite/ids@1.10.0
  - @ifc-lite/lists@1.10.0
  - @ifc-lite/bcf@1.10.0
  - @ifc-lite/drawing-2d@1.10.0
  - @ifc-lite/encoding@1.10.0
  - @ifc-lite/export@1.10.0
  - @ifc-lite/lens@1.10.0
  - @ifc-lite/mutations@1.10.0
  - @ifc-lite/query@1.10.0
  - @ifc-lite/spatial@1.10.0

## 1.9.0

### Minor Changes

- [#227](https://github.com/louistrue/ifc-lite/pull/227) [`67c0064`](https://github.com/louistrue/ifc-lite/commit/67c00640a0ca344337e5e79d80888d329df9130d) Thanks [@louistrue](https://github.com/louistrue)! - Add scripting platform with sandboxed TypeScript execution and full BIM SDK.

  New packages:

  - `@ifc-lite/sandbox` — sandboxed script runner that transpiles and executes user TypeScript in a Web Worker with BIM globals (`bim.query`, `bim.select`, `bim.viewer`, etc.) isolated from the host page.
  - `@ifc-lite/sdk` — BIM SDK defining the full host↔sandbox message protocol and all namespaces: `query`, `mutate`, `viewer`, `spatial`, `export`, `lens`, `bcf`, `ids`, `drawing`, `list`, `events`.

  New viewer features:

  - **Command Palette** — `Cmd/Ctrl+K` fuzzy-search launcher for viewer actions and scripts.
  - **Script Panel** — full-screen code editor (CodeMirror) with run/stop controls, output log, and CSV download.
  - **6 built-in script templates** — quantity takeoff, fire-safety check, MEP equipment schedule, envelope check, space validation, federation compare.
  - **Recent files** — persisted list of previously opened IFC files.

### Patch Changes

- [#227](https://github.com/louistrue/ifc-lite/pull/227) [`67c0064`](https://github.com/louistrue/ifc-lite/commit/67c00640a0ca344337e5e79d80888d329df9130d) Thanks [@louistrue](https://github.com/louistrue)! - Fix scripting CSV exports missing property and quantity data.

  - `@ifc-lite/sdk` export namespace now resolves quantity-set dot-paths (`Qto_WallBaseQuantities.NetVolume`) in addition to property-set paths, so quantity columns are no longer empty in exports.
  - All 6 built-in script templates (quantity takeoff, fire-safety check, MEP schedule, envelope check, space validation, data-quality audit) updated to dynamically discover and include relevant property/quantity columns instead of hardcoding minimal attribute lists.

- Updated dependencies []:
  - @ifc-lite/bcf@1.9.0
  - @ifc-lite/data@1.9.0
  - @ifc-lite/drawing-2d@1.9.0
  - @ifc-lite/encoding@1.9.0
  - @ifc-lite/export@1.9.0
  - @ifc-lite/ids@1.9.0
  - @ifc-lite/lens@1.9.0
  - @ifc-lite/lists@1.9.0
  - @ifc-lite/mutations@1.9.0
  - @ifc-lite/parser@1.9.0
  - @ifc-lite/query@1.9.0
  - @ifc-lite/spatial@1.9.0
