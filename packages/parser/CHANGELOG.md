# @ifc-lite/parser

## 11.10.1

### Patch Changes

- [#16261](https://github.com/LTplus-AG/ifc-lite/pull/16261) [`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f) Thanks [@louistrue](https://github.com/louistrue)! - `extractMaterials`, `extractClassifications`, and `extractGeoreferencing` previously returned empty results when called directly with the uppercase STEP entity maps produced by `IfcParser.parse()`. They now accept both uppercase STEP names and PascalCase EXPRESS names, returning the same extracted materials, classifications, and georeferencing data for both spellings.

- [#16111](https://github.com/LTplus-AG/ifc-lite/pull/16111) [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659) Thanks [@louistrue](https://github.com/louistrue)! - Explain why an empty recovery parse found no readable records. Valid empty DATA sections stay quiet. The validating loaders reject invalid input before publishing a partial store.
  
  If the parser times out waiting for an entity index, its warning now identifies the missing geometry handoff and the fallback scan.

- [#16255](https://github.com/LTplus-AG/ifc-lite/pull/16255) [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038) Thanks [@louistrue](https://github.com/louistrue)! - Headless `bim.store.removeEntity` (`openModel`, `HeadlessBackend`, CLI scripts, and MCP `script_run_mutate`) now logs one `console.warn` when deleting a product other than a spatial element (an assembly, or an alignment with its segments) leaves `IfcRelAggregates` or `IfcRelNests` parts in the model without a living parent, naming the deleted element, how many parts stay behind (up to 10 ids), and how to collect them with `bim.decomposes(ref)` before deleting the parent and remove each with `bim.store.removeEntity(part.ref)`. Only deletions, reparenting, or undo performed before the next timer turn or session close suppress the warning; the browser viewer, MCP `entity_delete`, and direct `StoreEditor` / `@ifc-lite/create` calls do not emit it. `@ifc-lite/parser`'s effective relationship overlay now also resolves bracketed STEP reference lists in named list attribute edits, matching the STEP exporter.

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

- [#16182](https://github.com/LTplus-AG/ifc-lite/pull/16182) [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb) Thanks [@louistrue](https://github.com/louistrue)! - Report a reference in a single-value property's NominalValue as unreadable when properties are read through the columnar store. Distinguish missing GlobalIds from empty strings in parser warnings for entities whose root metadata is extracted (relationships are not covered), while keeping the entity table unchanged. Follow edits and deletions on nested material properties when reading through a material overlay.

- [#16223](https://github.com/LTplus-AG/ifc-lite/pull/16223) [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb) Thanks [@louistrue](https://github.com/louistrue)! - In the plain case (a property keeping its name in the only set with that name on the element, or a wholly new property), leave out unsupported STEP property list edits (empty lists in IFC2X3, `null`/`undefined` members, sparse array gaps, nested lists, and non-null non-array values such as `'a, b'` with `PropertyValueType.List`; `null` still clears) with a warning naming object, set, property, and reason while saving all other edits. Existing properties keep their exact old values, new bad properties leave no empty set or dangling reference behind, and the edit stays pending for correction. When the property or set was renamed or moved, the element has multiple sets with the same name, or the list in the file has no members and the target is IFC2X3 (which does not allow that), the exporter keeps writing the existing fallback output with a warning that says so.
  
  Keep literal `'null'` and `'undefined'` string members when reading property lists, enumerations, and tables by checking the raw member instead of its stringified text (saving and reading back is covered for lists).

- [#16253](https://github.com/LTplus-AG/ifc-lite/pull/16253) [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6) Thanks [@louistrue](https://github.com/louistrue)! - Stop reading two-element STEP lists as typed values in attribute, property, unit, and elevation extraction. Lists of two items (such as a two-element reference list or a pair of reinforcement values) were previously flattened into their second item instead of being left out like lists of other lengths. Typed values under an IFC type name keep returning their underlying value, including through overlays and edited stores. `EntityNode.allAttributes()` no longer returns text, boolean or logical values under type names outside the IFC naming convention, such as `LABEL('A')`.

- [#16252](https://github.com/LTplus-AG/ifc-lite/pull/16252) [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2) Thanks [@louistrue](https://github.com/louistrue)! - Return a typed element's type name and id from `extractTypePropertiesOnDemand` and `bim.typeProperties` when the type owns no property sets, with empty lists. Return null when no type can be resolved.

- [#16186](https://github.com/LTplus-AG/ifc-lite/pull/16186) [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9) Thanks [@louistrue](https://github.com/louistrue)! - Keep occurrence properties and quantities ahead of type defaults even when the occurrence has several sets with the same name.

- [#16173](https://github.com/LTplus-AG/ifc-lite/pull/16173) [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99) Thanks [@louistrue](https://github.com/louistrue)! - Measure now uses the current material assignments and density units. It explains when it cannot calculate a mass because a unit is unreadable or the density covers only part of the element. Different densities require known shares of the volume.
- Updated dependencies [[`355a83e`](https://github.com/LTplus-AG/ifc-lite/commit/355a83eb2a10e01f2dc309fc71aac06aab44556b), [`6445e50`](https://github.com/LTplus-AG/ifc-lite/commit/6445e50363a87033bdcc0735e7b2d2ab01fb01f0), [`1634b9a`](https://github.com/LTplus-AG/ifc-lite/commit/1634b9accf2300f4a035e1a3e8c029a0b7f29106), [`d640cb6`](https://github.com/LTplus-AG/ifc-lite/commit/d640cb6feeefbc02916a66b8d5b80e0f9f0888e8), [`9750176`](https://github.com/LTplus-AG/ifc-lite/commit/975017682cb7959580816970a2b4cfcb60fb6e65), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`fa7e86f`](https://github.com/LTplus-AG/ifc-lite/commit/fa7e86ff30524bebac14e32f75b2102733bc039c), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05)]:
  - @ifc-lite/wasm@20.1.1
  - @ifc-lite/ifcx@8.0.2

## 11.10.0

### Minor Changes

- [#16066](https://github.com/LTplus-AG/ifc-lite/pull/16066) [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09) Thanks [@louistrue](https://github.com/louistrue)! - Temperatures in degrees Celsius are now compared in kelvin with their zero point. 20 °C and 293.15 K count as the same temperature in the model comparison of the viewer, the CLI and the MCP server, and 20 °C no longer counts as 20 K. The same holds for rules that compare in SI, for rules that compare two temperatures, and for a temperature limit written to IDS, also in degrees Fahrenheit. Degrees Celsius with an SI prefix get their zero point too, also in IDS checks, in the IFC5 export and in the display units of the viewer. Values per degree, such as a thermal transmittance, are unchanged.

- [#16093](https://github.com/LTplus-AG/ifc-lite/pull/16093) [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b) Thanks [@louistrue](https://github.com/louistrue)! - A save says so when a deleted `IfcProject` leaves its contents behind in another length unit ([#16082](https://github.com/LTplus-AG/ifc-lite/issues/16082)).
  
  - Deleting an `IfcProject` keeps its elements and its map conversion in the file. Readers then take their numbers in the length unit of a project that is left, so between metres and millimetres they are 1000 times too large or too small. Both STEP exporters now warn, with the deleted project, both units, the number of elements and the factor. The viewer shows the warning in every language, and the SDK, the CLI and the MCP server report it like the other warnings of a save.
  - The new warning codes of `@ifc-lite/export` are `deletedProjectElements` and `deletedProjectMap`, and `deletedProjectUnknownUnit` and `deletedProjectMapUnknownUnit` where a unit cannot be read.
  - The written file is the same as before. There is no warning if the units are equal or nothing of the project is left.
  - `@ifc-lite/parser` exports `projectLengthUnitScale` and `propertySetOwnerProject`.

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

- [#16058](https://github.com/LTplus-AG/ifc-lite/pull/16058) [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units are read in each project's own units outside the 3D view too: section and floor plan lines, mapped plan symbols, door and window frames in drawings, grid lines and annotations of files opened out of core, alignment sampling, extrusion definitions, authored quantities, costs, structural glyphs and derivation, storey levels, walls and rooms read by the authoring tools, the site elevation used for sun position, section, LOD0, simplified-mesh, Honeybee, Dragonfly, Rhino and Radiance exports, the rebar schedule, and the placements, storey heights and material layer thicknesses in data rows. Before, a later project in millimetres after a first one in metres came out 1000 times too large. Drawing annotations are written in the unit of the project that has the storey. Merging another model into such a file no longer puts its elements on a storey of a project with other units. A material layer set or type is assigned only to elements whose project has the same length unit. Appearance editing leaves out elements of a later project with other units and says so, and the flood check refuses a file with different length units (`mixed-length-units`). Files with one project are unchanged.
  
  For files with projects in different length units only, these calls now refuse where they returned a value:
  
  - `@ifc-lite/sdk`: assigning a type or a material layer set, and adding a layer set usage, throws `ProjectUnitRefusalError` when the thicknesses are in another unit than the element.
  - `@ifc-lite/create`: fitting a wall or column to a storey throws when the length unit of that storey cannot be read, and window sizes and stair dimensions of an element in another unit are not returned.
  - `@ifc-lite/flood-check`: the check throws `mixed-length-units`.

- [#16065](https://github.com/LTplus-AG/ifc-lite/pull/16065) [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48) Thanks [@louistrue](https://github.com/louistrue)! - Export `extractRelFast`, which reads the relating and related entities of one relationship record from its bytes, and the type `RelatedLookup`, the lookup that `resolveOwningIfcProjectId` takes. With both, a reader that holds only the relationships of a file can tell which project owns an element.

- [#16076](https://github.com/LTplus-AG/ifc-lite/pull/16076) [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8) Thanks [@louistrue](https://github.com/louistrue)! - The model comparison no longer reads small values as 0. An expansion coefficient of 1.2e-5 and one of 2.4e-5 counted as the same, and so did two very small areas. Small values below 0.1 (in SI units) are now compared with 4 significant digits, so more small differences can appear. A length below 1e-6 m still counts as 0, and so do an area, volume, angle or temperature below 1e-9 in SI and a number without a unit below 1e-15, because such a value can come out of computing. Any other value is 0 only when it is exactly 0. From 0.1 upwards values are compared with 4 decimals as before; only a value exactly halfway between two of them can now be rounded the other way.
  
  The viewer's details of a change compare the same values: there, two small values that differ get a row, and the two sides of a row never read the same. An attribute with a number, such as the height of a door, no longer gets a row that reads `-0 -> 0` when it only differs from 0 by noise.
  
  `roundToScale` takes the unit type as an optional second argument. Fingerprints that were stored outside ifc-lite have to be built again before they are compared with new ones.

### Patch Changes

- [#16078](https://github.com/LTplus-AG/ifc-lite/pull/16078) [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5) Thanks [@louistrue](https://github.com/louistrue)! - The model comparison takes a large value in two units as one value up to about 2.7e11 in SI: 260.958 GPa against 260958000000 Pa could count as a change. Above that, a converted number no longer holds the fourth decimal reliably, so one value in two units can still count as a change, and a difference in the last decimals can be missed.
  
  The change details of the viewer and `git-diff` also list a change when a property or quantity set has the same name twice, and they say `(range)` or `(list)` when one became a single value. The viewer now shows a changed classification and another class of the assigned type, no longer lists a type without a name that only got a new GlobalId, and shows labels in quotes where two of them would read like a single one with a comma.

- [#16087](https://github.com/LTplus-AG/ifc-lite/pull/16087) [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing a file with several projects after an edit deleted one of them.
  
  - `bim.georef.set` with `replace` works again when the session deleted the first project and the georeference belongs to a later one in another length unit. It was refused with `NO_ANCHOR`.
  - The values of a georeference are in the length unit of the project the opened file names. If the session deleted that project and no context or site that is left is known to be in the same unit, no new georeference is written, and the message says so: `bim.georef.set` refuses, and both STEP exporters warn with the new code `georefDeletedProject`. Before, the georeference was saved at a wrong size, 1000 times too large or too small between metres and millimetres, without a message. Projects in the same unit, and files with one project, are saved as before.
  - `bim.georef` no longer calls convention property sets "not attached to any object" when one relationship names them together in an `IfcPropertySetDefinitionSet`.

- [#15060](https://github.com/LTplus-AG/ifc-lite/pull/15060) [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A damaged `.ifczip` no longer opens as a model with altered content. Each entry is now checked against its CRC-32: a damaged model is refused with a message that says so, and a damaged image is left out like other unreadable images. The viewer tells you to copy or download the file again.

- [#16049](https://github.com/LTplus-AG/ifc-lite/pull/16049) [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323) Thanks [@louistrue](https://github.com/louistrue)! - The schedule export writes special characters in names and descriptions the way the rest of the IFC export does. A task called "Lüftung", or one with a line break in its name, went into the file as direct UTF-8, which programs such as Solibri can refuse or show wrongly. Umlauts, line breaks and other special characters of tasks, schedules and calendars are now written as `\X2\…\X0\`.
- Updated dependencies [[`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`ca1d2ba`](https://github.com/LTplus-AG/ifc-lite/commit/ca1d2baa8182cd5f5e2584ef13b1afce8a422ab0), [`3705139`](https://github.com/LTplus-AG/ifc-lite/commit/3705139f2165e9c16b9ee1fc78e623692d6afd12), [`ff3329e`](https://github.com/LTplus-AG/ifc-lite/commit/ff3329e0d91341e6779e94ba6caa89d029b65d5f), [`c7af50b`](https://github.com/LTplus-AG/ifc-lite/commit/c7af50b1c7dd58a31ce6430bdbed80c37296da56), [`2d66614`](https://github.com/LTplus-AG/ifc-lite/commit/2d6661483be51b586cbf62bc76450a07df09fe77), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`1de5762`](https://github.com/LTplus-AG/ifc-lite/commit/1de5762829525e4891f6f00231edcee706040da7), [`9a71542`](https://github.com/LTplus-AG/ifc-lite/commit/9a71542cbc2e358cbcce01bbf5e2bc6da83f35f4), [`e486338`](https://github.com/LTplus-AG/ifc-lite/commit/e4863383b6c854a309ab99531a9daad582258282), [`4276efe`](https://github.com/LTplus-AG/ifc-lite/commit/4276efe2c494131734a7b36cc440b2d6c57fede2), [`4d01c58`](https://github.com/LTplus-AG/ifc-lite/commit/4d01c58028e5e7fa7b3286f188b1cde244ffb8c4), [`dd822ac`](https://github.com/LTplus-AG/ifc-lite/commit/dd822ace61ecd65b0e8d8f108d8c075942d275aa), [`5015ecc`](https://github.com/LTplus-AG/ifc-lite/commit/5015ecc04499bf1bf5e34449221ef511c02d6bcc), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`dba7f5f`](https://github.com/LTplus-AG/ifc-lite/commit/dba7f5ffbb063258bb64cfb411b0c308b97352ee), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`1c63484`](https://github.com/LTplus-AG/ifc-lite/commit/1c63484344f2651c5b6f1ecc6206e1634bc362a7), [`4a446d8`](https://github.com/LTplus-AG/ifc-lite/commit/4a446d8ed8cb28e8a8566e17a488338c0ab33d6d), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`5e863a8`](https://github.com/LTplus-AG/ifc-lite/commit/5e863a857b83eee694bfe5718d007104a8105d71), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`53cdabf`](https://github.com/LTplus-AG/ifc-lite/commit/53cdabf78f9a21e202144cfe8a3fe33c8c1f819c), [`47a8f21`](https://github.com/LTplus-AG/ifc-lite/commit/47a8f216071fa422551aedca68606581c1e2e203), [`2b4a0f4`](https://github.com/LTplus-AG/ifc-lite/commit/2b4a0f465ed2d9fda341c3c27d87a70a711e3aaa), [`415fddc`](https://github.com/LTplus-AG/ifc-lite/commit/415fddc1564bcd6cf69e576f22b6f395b848b2ff), [`849fbe2`](https://github.com/LTplus-AG/ifc-lite/commit/849fbe292624097cf249c1fc46986bc80ad50999), [`3609b4e`](https://github.com/LTplus-AG/ifc-lite/commit/3609b4e650a86af5a5cd375f2639f9d9d3c3ee25), [`41e1202`](https://github.com/LTplus-AG/ifc-lite/commit/41e120227c4a8928f7ac9ea76f59c5cf36ed3829), [`98155fe`](https://github.com/LTplus-AG/ifc-lite/commit/98155fea1143a407825c65c7127bb24573e70bf9), [`b8aeffb`](https://github.com/LTplus-AG/ifc-lite/commit/b8aeffba62f855d0def51d4f34913b1dbf8a32df), [`d852a63`](https://github.com/LTplus-AG/ifc-lite/commit/d852a639e3e53cfd4328cc7d26b7c8bf4f87a279), [`9ba5663`](https://github.com/LTplus-AG/ifc-lite/commit/9ba5663ea54b3e36ddd15b89d19d6311099815e2), [`17b699c`](https://github.com/LTplus-AG/ifc-lite/commit/17b699cbd1312cc6d86edf3a1f9ca35fe92e967d), [`c830733`](https://github.com/LTplus-AG/ifc-lite/commit/c8307334b77b89c53875d63855cbdca5b8bbd469), [`781b19a`](https://github.com/LTplus-AG/ifc-lite/commit/781b19a86b7a17c1fdd585dedd85b51fb5dde15b), [`f2cfeec`](https://github.com/LTplus-AG/ifc-lite/commit/f2cfeecac8b43be7319a810cde069a0aea332abc), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`c24b060`](https://github.com/LTplus-AG/ifc-lite/commit/c24b0604d3542818f722e7f42ef3edd8d3bfb255), [`e59763b`](https://github.com/LTplus-AG/ifc-lite/commit/e59763ba6838628d404c892c0112529e5ccdc345), [`af91365`](https://github.com/LTplus-AG/ifc-lite/commit/af913652f18c7f9cc35982d9956d0ff06b566e03), [`3d82582`](https://github.com/LTplus-AG/ifc-lite/commit/3d825823c83f5f37e72de63f01e88202065472d2), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd), [`c75eb81`](https://github.com/LTplus-AG/ifc-lite/commit/c75eb815fb0e10334c5819d3bf12787e968d2d3b), [`7cab5a5`](https://github.com/LTplus-AG/ifc-lite/commit/7cab5a54fcc72268b211605704042ea22d22b633)]:
  - @ifc-lite/wasm@20.1.0
  - @ifc-lite/ifcx@8.0.1
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0

## 11.9.1

### Patch Changes

- [#15938](https://github.com/LTplus-AG/ifc-lite/pull/15938) [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f) Thanks [@louistrue](https://github.com/louistrue)! - Pending property and quantity edits now follow a set when its `Name` changes, including shared and type-owned sets. STEP export keeps edits with their original set when a sibling reuses the old name.
  
  **Breaking change in `@ifc-lite/mutations` and `@ifc-lite/sdk`**. Local calls to `MutablePropertyView.setAttribute`, `MutablePropertyView.setPositionalAttribute`, `bim.store.setPositionalAttribute` and `bim.mutate.setAttribute` now throw `SetRenameConflictError` before changing the name if a pending edit or deletion could land on another set. Catch this error and choose another name or undo the conflicting edit. Undo, redo, journal import and remote room changes still apply the rename and warn about conflicts.
  
  Migrating `@ifc-lite/sdk` scripts: a script that edits or deletes properties and then renames their set (`Name`, positional index 2) must catch the error. The call throws before it writes, so the set keeps its name and the pending edits stay as they were. Import `SetRenameConflictError` from `@ifc-lite/mutations` for `instanceof`; it names the element (`entityId`), the set (`setId`), `memberName`, `oldName`, `newName` and `kind`. A context connected through a transport receives a plain `Error` whose message begins with `Cannot rename property set` or `Cannot rename quantity set`. A rename with no pending edit to a member of the set, or to a name that no other set of the element uses, works as before.
- Updated dependencies [[`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`681c1d9`](https://github.com/LTplus-AG/ifc-lite/commit/681c1d9dfee260ef6ee95ba1d4fc217bac484ded), [`bbc961c`](https://github.com/LTplus-AG/ifc-lite/commit/bbc961c9b2ae11c5c3bd26504625816a4f5dd482), [`ae521cc`](https://github.com/LTplus-AG/ifc-lite/commit/ae521cc3e6d3dccc21f8e86355d08e8a04bed4e3), [`4465a78`](https://github.com/LTplus-AG/ifc-lite/commit/4465a782a990900207e846e85e3e6fc0537034b4), [`5f329ff`](https://github.com/LTplus-AG/ifc-lite/commit/5f329ff03501563633cae95ba2b8d174260fa4aa), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`8ca0070`](https://github.com/LTplus-AG/ifc-lite/commit/8ca007069c8b9976ce1b06e27bb0009d3995409f), [`1d40742`](https://github.com/LTplus-AG/ifc-lite/commit/1d40742efc4a271bc77aeb7607b497ca86694b3a), [`afe1804`](https://github.com/LTplus-AG/ifc-lite/commit/afe180406a2ec804b0e760c721e2f2840253dc5a), [`8248ba5`](https://github.com/LTplus-AG/ifc-lite/commit/8248ba51964bafb89c345433abae16a9fd343988)]:
  - @ifc-lite/wasm@20.0.0
  - @ifc-lite/ifcx@8.0.0

## 11.9.0

### Minor Changes

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - CLI and MCP content comparisons distinguish 2 m from 2 mm and 2 m² while recognising 2000 mm as 2 m. The parser's scaledPropertyValue accepts an extracted property and its source store to include the dimension in comparisons.

- [#15888](https://github.com/LTplus-AG/ifc-lite/pull/15888) [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1) Thanks [@louistrue](https://github.com/louistrue)! - Allow classification usage trees to report direct assignments without expanding type assignments to occurrences.

- [#15773](https://github.com/LTplus-AG/ifc-lite/pull/15773) [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb) Thanks [@louistrue](https://github.com/louistrue)! - Eliminate the first-edit reverse-reference scan stall on large IFC models by indexing per-block reference Bloom filters during off-thread block compression, carrying them through SharedArrayBuffer and OPFS snapshots, resolving reverse references on demand with early exit on shared leaves, keeping placement-dependent lookups scoped, and switching to one full scan once lookups by ID have cost as much, so deleting a storey or retiring a shape never reads the file once per record.

- [#15509](https://github.com/LTplus-AG/ifc-lite/pull/15509) [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255) Thanks [@louistrue](https://github.com/louistrue)! - Read an `IfcTypeObject`'s own `HasPropertySets` (and `IfcRelDefinesByProperties` sets) in viewless on-demand STEP property readers (`store.getProperties`, `extractPropertiesOnDemand`, `attachDataStoreAccessors`, and `createNamedSetReader`), matching what an untouched `MutablePropertyView` already returns.
  
  Affected readers and downstream packages:
  - **`@ifc-lite/parser`**: `store.getProperties`, `extractPropertiesOnDemand`, `attachDataStoreAccessors`, and `createNamedSetReader` now return an `IfcTypeObject`'s own `HasPropertySets` and `IfcRelDefinesByProperties` sets without a `MutablePropertyView`. For related sets on a type, source `IfcRelDefinesByProperties` relationship order now determines which same-named set appears first (matching the mutation-view path rather than ordering ordinary sets ahead of predefined sets).
  - **`@ifc-lite/sdk`, `@ifc-lite/cli`, and `@ifc-lite/mcp`**: `bim.properties`, typed `bim.query().byType('<TypeClass>').where(...)` queries, and MCP model-diff fingerprints (`diff-fingerprints`) now include an `IfcTypeObject`'s own property sets on unmodified STEP models instead of an empty list. Untyped `bim.query().where(...)` continues to exclude `IfcTypeObject` via `isQueryableObjectType`.
  - **`@ifc-lite/viewer`**: model comparison still takes a type's authored key only from sets related to it, and sharing a STEP model to a room sends the record of its type-owned sets in the same update as its elements. The room keeps explicit property units. Set or member names containing `::` cannot be shared as IFCX keys. STEP export preserves these properties and reports the omission.
  - `IfcQuery.all().whereProperty(...)` still searches all entities, including type definitions with related or table-backed properties. It now also finds their own on-demand sets.
  - STEP export retains each generated type property set when names repeat. Shared room exports report distinct skipped edits even for dotted names and suppress writes that depend on a skipped rename.
  - **Known limits**: Parquet property export (`@ifc-lite/export`) enumerates property owners from `onDemandPropertyMap` keys, so a type object carrying only `HasPropertySets` is still omitted there while one carrying both related and own sets exports both. When exporting a shared room seeded by an older viewer before this change, missing `HasPropertySets` on type objects (and any same-named set on that type) are kept rather than deleted because the older room cannot distinguish an unseeded set from a deleted one, and skipped deletes or renames are reported in export warnings. Properties without a value (`null`) are not seeded into shared rooms and remain in the exported STEP file (a set that also has seeded properties is still removed when all its seeded properties are deleted). Edits or deletions targeting an ambiguous duplicate property name across same-named property sets in a shared room (including deleting a duplicated set and re-adding one of its duplicated property names in the same session) are omitted from STEP export and reported in export warnings instead of modifying the wrong set. For integers exceeding `2^53`, a real edit in a shared room to the exact IEEE-754 rounded value cannot be distinguished from an untouched room seeded before exact integer support and is neither written nor reported.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Reuse schema name indexes across property edits while keeping bundled registries mutable and directly cloneable with `structuredClone` and `postMessage`. Lookups continue to respect the first matching name in registry order ([#15344](https://github.com/LTplus-AG/ifc-lite/issues/15344)).

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The new piece of a split element carries the current name, including one changed in the session, and now also the description, object type and tag (the long name for a space). Previously it got the name from the file and none of the others.
  
  Newly created walls, slabs, beams, columns, members, plates, roofs, doors, windows, openings and spaces, split pieces included, now keep a name, description, object type, tag or long name that looks like a STEP reference (number sign and 12), an enumeration (`.A.`), a derived marker (`*`), or null (`$`), including in export warnings and tabular/IFCX exports. Previously such a text was saved as a reference, an enumeration, a derived value or nothing.
  
  `@ifc-lite/parser` now exports `SKIP_DISPLAY_ATTRS` so overlay attribute synthesis omits the same non-display slots as loaded entities.

### Patch Changes

- [#15722](https://github.com/LTplus-AG/ifc-lite/pull/15722) [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c) Thanks [@louistrue](https://github.com/louistrue)! - Support inch, yard, mile, kilometre, and the EPSG survey length units (such as Clarke's link, Gold Coast foot, Indian yard, and German legal metre) across the TypeScript and Rust georeferencing readers, STEP exporters, SDK validation, and viewer authoring. Synchronize existing `ePSet_MapConversion` and `ePSet_ProjectedCRS` property sets beside written `IfcMapConversion` and `IfcProjectedCRS` records in both STEP exporters, preserving set identities, descriptions, and unrelated properties, and emitting explicit warnings when legacy sets cannot safely follow. A property that a written `IfcComplexProperty` still lists is now kept in the exported file.

- [#15864](https://github.com/LTplus-AG/ifc-lite/pull/15864) [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b) Thanks [@louistrue](https://github.com/louistrue)! - Harden `@ifc-lite/parser` against malformed-input crashes, exponential hangs, stack overflows, silent type-index truncation, invalid derived unit scales, and unbounded deflate block expansion.

- [#15543](https://github.com/LTplus-AG/ifc-lite/pull/15543) [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549) Thanks [@louistrue](https://github.com/louistrue)! - IFC5 export and live filters now use the model's attribute order for text
  edits, drop absent fields after entity retypes, and trim padded enumeration
  tokens to match STEP serialization. Names and descriptions keep literal
  punctuation, and clearing an attribute removes its previous value from filter
  results.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep federated IFCX exports aligned with the layers that produced the model, even when progress callbacks add overlays. With all layers off, the viewer can still write newly created rows to JSON and IFCX. Exports that need STEP bytes refuse the retained IFCX base. Full and changes-only exports also honor clearing an already-empty IFCX `Description`, `ObjectType`, `Tag`, or `LongName`.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep every IFCX layer on the store when `buildIfcxDataStore` receives a federated parse result, so a later export can read overlay edits and nulls.

- [#15739](https://github.com/LTplus-AG/ifc-lite/pull/15739) [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928) Thanks [@louistrue](https://github.com/louistrue)! - Deleting the first project of a file with several projects no longer turns a later one into metres. A later project that declares no length unit is in the units of the first, so once that is deleted its sizes have no known unit in `bim.model.units()`, `bim.quantities()`, the CSV export and material volumes. Before, a file in millimetres then came out 1000 times too large. A project with a length unit of its own keeps it.

- [#15795](https://github.com/LTplus-AG/ifc-lite/pull/15795) [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1) Thanks [@louistrue](https://github.com/louistrue)! - A length unit whose conversion chain cannot be followed to metres is now refused instead of being read as metres. This covers a chain that loops, names a missing unit or one that cannot be read as a length, or is too long. The parser reports the unit as unconfirmed, and geometry stops with the existing unusable-unit warning. The streamed viewer checks gaps in the initial unit records against the full file before rendering. Partial readers can pass an optional warning callback to `resolveLengthUnit`.

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15793](https://github.com/LTplus-AG/ifc-lite/pull/15793) [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3) Thanks [@louistrue](https://github.com/louistrue)! - Deduplicate large property and quantity set lists in linear time when indexing and reading property relationships, and avoid per-row Set allocations and redundant membership checks for occurrence property relations. Output ordering and membership remain unchanged.

- [#15746](https://github.com/LTplus-AG/ifc-lite/pull/15746) [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c) Thanks [@louistrue](https://github.com/louistrue)! - Make the parser worker about 330 KB smaller. Reading an attribute that was edited by name now takes its number type from the schema registry the worker already carries, instead of a second attribute table. The values read stay the same.

- [#15774](https://github.com/LTplus-AG/ifc-lite/pull/15774) [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9) Thanks [@louistrue](https://github.com/louistrue)! - Make the parser worker about 310 KB smaller by reading cross-schema entity metadata, inheritance chains, attribute lists, and PredefinedType enum domains from the bundled EXPRESS schema registries the worker already carries instead of importing the three entity tables from `@ifc-lite/data`.

- [#15801](https://github.com/LTplus-AG/ifc-lite/pull/15801) [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1) Thanks [@louistrue](https://github.com/louistrue)! - Keep the three generated EXPRESS schema registries, the main-thread on-demand attribute readers, the exceptional-relationship fallback, and the georeference reader out of the parser worker's startup bundle by answering worker-side schema lookups from compact derived tables, lazy-loading exceptional relationship indexing only when unverified or missing rows occur, and loading worker georeferencing through the existing deferred publisher chunk.

- [#15906](https://github.com/LTplus-AG/ifc-lite/pull/15906) [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d) Thanks [@louistrue](https://github.com/louistrue)! - Breaking change for STEP export. When a renamed scalar property came from a detached set and its recorded source cannot be verified, `StepExporter` now throws `Cannot recover source record for "<set>.<prop>"` instead of writing a file with a potentially incorrect value. Replay the journal against its original model or correct the missing source record before retrying.
  
  The parser and mutation fixes restore the existing rule that a deletion applies only to the original attachment. A property set attached to an element or a type after a set of the same name was deleted there now shows in the edit view, with all its properties. Before, the deletion hid it, so its properties could not be edited or deleted. Editing, adding, renaming or deleting a property of that name now reaches the attached set, is recorded, and can be undone and redone. The set deleted before stays deleted. Sessions saved earlier show the attached set as well.
  
  STEP export writes the same: an edit joins the attached set instead of leaving a second set of that name beside it. Where several sets of the name were attached again, a new property joins the first. The TypeScript and Rust writers agree on these cases. The Rust writer preserves each same-named set’s description when it can match the set to its source by name and `GlobalId`. Malformed IDs or duplicate saved IDs can prevent a match. Without a match, the writer uses a shared description if the eligible sources agree and writes `$` otherwise.

- [#15709](https://github.com/LTplus-AG/ifc-lite/pull/15709) [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9) Thanks [@louistrue](https://github.com/louistrue)! - After `createPropertySet` or `createQuantitySet` over a set added in the session, `getPropertyValue` and `getQuantityMutation` no longer find the members that the new set replaced, also in a view without a file reader. Lookup and list now agree. The replaced edits are kept, so undo brings them back, and they count again if a reader that is attached later finds the set in the file. In a view without a property reader, `getPropertyMutation` still returns such an edit.
  
  Code that reads the sets of the file itself can pass `{ includeReplaced: true }` to `getQuantityMutation` to find these edits. The quantity readers of the parser, the update of wall quantities after a height change, copies of elements and the STEP and Parquet exports do so. If you call `getQuantityMutation` for quantities you read from the file with a view without a quantity reader, pass it too.

- [#15826](https://github.com/LTplus-AG/ifc-lite/pull/15826) [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce) Thanks [@louistrue](https://github.com/louistrue)! - When a STEP file repeats an express ID, the last record wins. Columnar parsing reports discarded records through `onDiagnostic` and `console.warn`. IDS applicability checks, SDK queries and relationship lookups, and MCP GlobalId lookups now use only the surviving records.
  
  STEP export skips raw source passthrough for repeated IDs, writes each ID once and warns about dropped records. EXPRESS validation checks the last record and still reports `duplicate-id`.

- [#15544](https://github.com/LTplus-AG/ifc-lite/pull/15544) [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f) Thanks [@louistrue](https://github.com/louistrue)! - Keep the original STEP Description for non-relationship entities in IFCX and Parquet exports, including after a Name edit. Relationship records (`IfcRel*`) still export an empty Description. Older viewer caches refresh once to populate the missing values.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - `resolveEffectiveEntityRecord` and `effectiveMetadataRecord` now apply `EntityTypeMutation.predefinedType` (matching `StepExporter`: known enum symbol, `.USERDEFINED.` + `ObjectType`/`ElementType` fallback, or clearing an out-of-domain carried enum). The new piece of a split element now carries the `PredefinedType` of the original (including elements drawn or reassigned in the current session, `.ROOF.`, `.USERDEFINED.`, and unset `$` across IFC2X3 and IFC4). A new room also takes over `CompositionType` and `ElevationWithFlooring` and keeps `Pset_SpaceCommon.IsExternal` in sync with `.EXTERNAL.`. A generated room that was marked as manual by editing its `ObjectType` by attribute name is no longer redrawn when a wall moves, and one marked as generated is.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve exact integer digits through property storage and cache.

- [#15723](https://github.com/LTplus-AG/ifc-lite/pull/15723) [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440) Thanks [@louistrue](https://github.com/louistrue)! - Read an element in the units of its own project. In a file with several projects, `resolveOwningIfcProjectId` now also finds the project of an opening, of a door or window in it, and of an object or type that is declared to a project, and answers with the earliest project in the file when several are reached. Rules on properties and quantities compare in the units of the element's project, and the MCP volume and area tools convert each element into the unit they report. A later project that declares no length unit is read in the units of the first one, now also in rules, material volumes, model statistics, `bim.model.units()`, `bim.quantities()` and the unit conversion of the CSV export; one whose length unit cannot be read stays unknown. The new `ProjectUnits.withFileUnits` holds that rule. A file with one project is read as before.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Geometry now uses the declared length conversion for an IfcConversionBasedUnitWithOffset with zero offset, including when another unit refers to it. A one-yard cube measures 0.9144 metres on each side. A nonzero or unreadable offset or a context-dependent length unit now triggers the existing unusable-unit warning and stops geometry generation.
- Updated dependencies [[`8d399b4`](https://github.com/LTplus-AG/ifc-lite/commit/8d399b4ee263c9c7bb76988a591fe4dde37a0215), [`ddd8d7c`](https://github.com/LTplus-AG/ifc-lite/commit/ddd8d7c97e7b4892d0952ba89aac7bd5c1fcc337), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0905a74`](https://github.com/LTplus-AG/ifc-lite/commit/0905a741e91fc8969b735627329519dd15413633), [`8cb191f`](https://github.com/LTplus-AG/ifc-lite/commit/8cb191f02c8059cecb31c8b3ff73c4904a95b645), [`d835738`](https://github.com/LTplus-AG/ifc-lite/commit/d835738106d626fdd151690699b2c559efac7afa), [`b61cbd0`](https://github.com/LTplus-AG/ifc-lite/commit/b61cbd0fe907ae734778d44f122642cdd24c6941), [`2e40d9c`](https://github.com/LTplus-AG/ifc-lite/commit/2e40d9c22c82815cccf9afb3a1df7dbc9d78e1cb), [`2676092`](https://github.com/LTplus-AG/ifc-lite/commit/26760924982b8ade68ebab1c2f9fa2b8165f716b), [`acba378`](https://github.com/LTplus-AG/ifc-lite/commit/acba378dd3610d36c85c571f6e7f14467c3a518d), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`4ea2e00`](https://github.com/LTplus-AG/ifc-lite/commit/4ea2e00873702dc025b67c4417c332d6c0682e8a), [`80ad353`](https://github.com/LTplus-AG/ifc-lite/commit/80ad353ac9a21ce2fcb3f45a3e571b03f266ce77), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`9d0f943`](https://github.com/LTplus-AG/ifc-lite/commit/9d0f943112a08e7f5de5af95822886ee8b5af071), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`c179423`](https://github.com/LTplus-AG/ifc-lite/commit/c1794239a5a0743b3e537de478a089e825f0ba42), [`27c095b`](https://github.com/LTplus-AG/ifc-lite/commit/27c095b31f76f12fd940ebd7fc9b87fd943d6ffb), [`3e77566`](https://github.com/LTplus-AG/ifc-lite/commit/3e7756676bb2e6381554985a4203ab9380215a3b), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`51c33c3`](https://github.com/LTplus-AG/ifc-lite/commit/51c33c37334ab4ad172272e263958d80b8209017), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94), [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f), [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0), [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306), [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`f820040`](https://github.com/LTplus-AG/ifc-lite/commit/f820040bd8eb9fdc3783fad1c1ab529ea6912d34), [`1f93bf9`](https://github.com/LTplus-AG/ifc-lite/commit/1f93bf9c631ce4fbaa805566492b1df609c6a2a7), [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6), [`b319422`](https://github.com/LTplus-AG/ifc-lite/commit/b319422ff9f25de390235bb93b48d84967859d70), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b), [`e01c396`](https://github.com/LTplus-AG/ifc-lite/commit/e01c396321e2d91d7264b782bfab9bb72dd04834), [`16225c1`](https://github.com/LTplus-AG/ifc-lite/commit/16225c14df18464f44518bd71e29568f62bc586c), [`f0f98ec`](https://github.com/LTplus-AG/ifc-lite/commit/f0f98ecc128e4a4ce39169180972a730f3520fa8), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`b2a9470`](https://github.com/LTplus-AG/ifc-lite/commit/b2a947060ba0460096c82993064d0e2b8fbd2cab), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`08fd0c3`](https://github.com/LTplus-AG/ifc-lite/commit/08fd0c3e5b8e6dbc2864e75c7f4ca22a13022da7), [`c455f64`](https://github.com/LTplus-AG/ifc-lite/commit/c455f64ee986e270fad83bc8d0326527ddc4360d), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`7f80870`](https://github.com/LTplus-AG/ifc-lite/commit/7f808705da01eda6de7e1c4509c49ecb14f62ee4), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`600fba9`](https://github.com/LTplus-AG/ifc-lite/commit/600fba97dd9706c37ceddac055f81998c78d2a33), [`a168cfb`](https://github.com/LTplus-AG/ifc-lite/commit/a168cfb9e1b7083db6b322402bfb5e49fb90bf78), [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`4abf804`](https://github.com/LTplus-AG/ifc-lite/commit/4abf8049be202d35d1c9a661f39dba5d07959bd3), [`ffb68df`](https://github.com/LTplus-AG/ifc-lite/commit/ffb68df71f99fb84aabccf61eeb93c41455be835), [`9e6e6ce`](https://github.com/LTplus-AG/ifc-lite/commit/9e6e6cec72502d21a85144671228d5c1177bae56), [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e), [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`46faa0f`](https://github.com/LTplus-AG/ifc-lite/commit/46faa0f1953de029dc455269f90ad081bbfc1b57), [`6a16d1d`](https://github.com/LTplus-AG/ifc-lite/commit/6a16d1de7bf99102bdbf98e349c64b82f7a7bef0), [`25480b4`](https://github.com/LTplus-AG/ifc-lite/commit/25480b43cb614a95cd06d1d0f633056942642ae8), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`789e4f8`](https://github.com/LTplus-AG/ifc-lite/commit/789e4f8ba039e37df249ac693748d3416bc7a728), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`285921e`](https://github.com/LTplus-AG/ifc-lite/commit/285921eff886e3127c8454fd0f7ba05c3a680e43), [`75c6dad`](https://github.com/LTplus-AG/ifc-lite/commit/75c6dad9ceb5d2ca213dab0430d8efa4b067f7a2), [`7006a15`](https://github.com/LTplus-AG/ifc-lite/commit/7006a15824369a211440fca5d998f13a6041aec4), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0672451`](https://github.com/LTplus-AG/ifc-lite/commit/06724516d28d5282627a127b6eae535190e26019), [`8258591`](https://github.com/LTplus-AG/ifc-lite/commit/82585918b0ddbb89a49420c973188ecf3ff9b1bf), [`a822ce9`](https://github.com/LTplus-AG/ifc-lite/commit/a822ce95c71c37fcdc615dcb8e0cd326718a08de), [`d2ea5ef`](https://github.com/LTplus-AG/ifc-lite/commit/d2ea5ef9881290029f08809c30e661f63691e223), [`b2b0d37`](https://github.com/LTplus-AG/ifc-lite/commit/b2b0d3789dcd577f9128ab99c7559c308173fc93), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`ada8dc3`](https://github.com/LTplus-AG/ifc-lite/commit/ada8dc35db4ea9910fc6edc4ce777f0826d6d0b0), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/wasm@19.2.0
  - @ifc-lite/ifcx@7.0.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/encoding@2.6.1

## 11.8.1

### Patch Changes

- [#15388](https://github.com/LTplus-AG/ifc-lite/pull/15388) [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120) Thanks [@louistrue](https://github.com/louistrue)! - A property or quantity filter rule without a class rule naming a type class no longer returns `IfcTypeObject` rows (including for missing-property rules like `isNotSet`, even before any element is selected), keeping results identical without a mutation view, with an untouched view, and after an unrelated edit ([#15341](https://github.com/LTplus-AG/ifc-lite/issues/15341)). A rule set that explicitly names a type class now evaluates the type object's own property and quantity sets identically across all three states, and `extractTypeEntityOwnProperties`, `extractTypePropertiesOnDemand`, and `extractTypeEntityOwnQuantities` validate `HasPropertySets` with the same checked reference reader across source and live view reads.
  
  In the viewer, Lens auto-colour and discovery leave `IfcTypeObject` rows out across all three states, typed Lists targeting a type class read the type object's own property and quantity sets consistently (including filtered lists), and Search schema discovery includes type-object property and quantity sets only when the filter names a type class.
  
  `@ifc-lite/rules` adds `isTypeObjectClass`, `ownTypeObjectPropertySetsFor`, and `ownTypeObjectQuantitySetsFor` as the shared helpers for reading a type object's own property and quantity sets.

- [#15414](https://github.com/LTplus-AG/ifc-lite/pull/15414) [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff) Thanks [@louistrue](https://github.com/louistrue)! - **Note for existing files:** If a file declares a length unit (such as millimetres) without declaring an area or volume unit, any area or volume quantities written into it by an earlier version of ifc-lite were stored in `m²` and `m³` and will now appear far too small (for example, `38.7 m²` read as `38.7 mm²`). Write those quantities again so they are saved in the derived unit.
  
  When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare ([#14995](https://github.com/LTplus-AG/ifc-lite/issues/14995)).
  
  In copy, Duplicate, array, copy to storeys, and assistant preview, refusing an element in a file whose declared length unit cannot be read (or a shared model with unknown units) now reports the unit refusal instead of claiming the element has no placement to copy from.

- [#15432](https://github.com/LTplus-AG/ifc-lite/pull/15432) [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94) Thanks [@louistrue](https://github.com/louistrue)! - Reduce temporary allocations when reading GlobalId and Name from contiguous STEP records by extracting plain ASCII strings in a single pass.

- [#15432](https://github.com/LTplus-AG/ifc-lite/pull/15432) [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94) Thanks [@louistrue](https://github.com/louistrue)! - Reuse type classification and index lists while preparing STEP records, reducing repeated lookups when opening large IFC models.
- Updated dependencies [[`e3b2404`](https://github.com/LTplus-AG/ifc-lite/commit/e3b2404639d113f366da3576e90c21ace5626cbf), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b73e565`](https://github.com/LTplus-AG/ifc-lite/commit/b73e565dd15273311d7926b305fb1bff6511ce42), [`400d96e`](https://github.com/LTplus-AG/ifc-lite/commit/400d96e029548655b45eefcc3436763e8a4f794f), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`5d02111`](https://github.com/LTplus-AG/ifc-lite/commit/5d02111ed060c91dda248aaf4d408845c81c5283), [`73ad887`](https://github.com/LTplus-AG/ifc-lite/commit/73ad88775dfc31422df79eabbbcd5a85ace5ed0f), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d), [`3f08e9b`](https://github.com/LTplus-AG/ifc-lite/commit/3f08e9b26d475aeaa7474b22b94919337e90db95), [`262c7d8`](https://github.com/LTplus-AG/ifc-lite/commit/262c7d8ec57288d7a2058e5d63c3b7822ad31b92)]:
  - @ifc-lite/ifcx@6.2.1
  - @ifc-lite/data@7.5.1
  - @ifc-lite/wasm@19.1.1

## 11.8.0

### Minor Changes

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

- [#15014](https://github.com/LTplus-AG/ifc-lite/pull/15014) [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893) Thanks [@louistrue](https://github.com/louistrue)! - The Groups tab lists classifications with their references and the elements of each, and Isolate shows one reference or everything below it. Selecting a classified element elsewhere opens its reference and scrolls to its row ([#14504](https://github.com/LTplus-AG/ifc-lite/issues/14504)).
  
  `@ifc-lite/parser` exports `buildClassificationUsageTree(store, view?)`, which returns every used `IfcClassification` with its nested `IfcClassificationReference`s and their elements.
  
  In a model opened from the processing server, a classification given to a type in this session now also applies to the elements the file gave that type. `extractClassificationsOnDemand` left them out, so Properties, lists and filters did too.

- [#15285](https://github.com/LTplus-AG/ifc-lite/pull/15285) [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite export` without a filter to GLB, glTF, OBJ, OpenUSD, CityJSON, CityJSONSeq, GeoParquet, Rhino 3DM, HBJSON, DFJSON, IFCX, STEP or JSON-LD is up to twice as fast and uses about half the memory. It no longer reads a sound model into the TypeScript tables before it gives the file to the exporter. Output, messages and exit codes stay the same. A model the parser has something to say about is still parsed first.
  
  - `@ifc-lite/parser` adds the small entry point `@ifc-lite/parser/step-input` with `validateStepInput`, `assertParsedEntities` and `plainStepModelBytes`, which returns the bytes of a model that needs no parse to be checked.
  - `@ifc-lite/export` adds the small entry point `@ifc-lite/export/artifact-content` with the functions that count what an exported file holds.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps the unit of a value it writes again ([#14672](https://github.com/LTplus-AG/ifc-lite/issues/14672)). In a metre project, 30 mm could be saved as `30.` without a unit and read as 30 m.
  
  - Editing one quantity no longer drops the units of the other quantities in its set. A copy or a split piece of an element with an edited set keeps its units too.
  - A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`), by name (`MILLIMETRE`) or by its record in the file (`#` and the record number). A unit of the file with that kind and size is reused, otherwise one is added.
  - Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. One case, in the export guide, still stops it.
  - A value still loses a unit that is unknown, ambiguous, deleted or of another kind, and a quantity its unit when it changes its kind, but the export now says so.
  
  The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file return them as `warnings`. The viewer shows them after an export.
  
  `@ifc-lite/parser` adds `standardUnit`, `readFileUnits`, `findFileUnit` and `unitNameStatesScale`. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.

- [#15373](https://github.com/LTplus-AG/ifc-lite/pull/15373) [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067) Thanks [@louistrue](https://github.com/louistrue)! - Filters and rules by a property stay fast on a STEP model after an element was selected or edited. `MutablePropertyView.getForEntity` takes a test of set names as the option `asked` and returns only the sets it accepts, with all edits applied. An on-demand property reader registered with `setOnDemandExtractor(extractor, { readsByName: true })` gets the test and need not read the others; the type for it is `NamedPropertyExtractor`. Any other reader is called as before. `extractPropertiesOnDemand` in `@ifc-lite/parser` takes the same option after the occurrence and does not decode the members of sets it refuses. `ownPropertySetsFor` in `@ifc-lite/rules` takes it as well and hands it to the view, if there is one. Without the test both work as before. Sets inherited from a type are still decoded in full.

- [#15356](https://github.com/LTplus-AG/ifc-lite/pull/15356) [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f) Thanks [@louistrue](https://github.com/louistrue)! - Filters and rules by a property or quantity are much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets that its rules ask for, patterns and names in another case included. `@ifc-lite/parser` exports the reader for this as `createSourceSetReader(store, kind)`: it reads one kind of set from the file by a name or a test of names, and keeps no sets between elements. A filter no longer warns about a damaged value in a set that it does not ask for.
  
  Fixed: `createNamedSetReader`, and with it `EntityQuery.whereProperty()` and `bim.query().where()`, failed with a `RangeError` on a model with a set name that has a malformed escape. Such a set is now reported and passed over, as in a full read.

- [#15231](https://github.com/LTplus-AG/ifc-lite/pull/15231) [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b) Thanks [@louistrue](https://github.com/louistrue)! - A model whose map conversion states only one of `XAxisAbscissa` and `XAxisOrdinate` is now shown without rotation everywhere ([#14849](https://github.com/LTplus-AG/ifc-lite/issues/14849)).
  
  - IFC gives neither value a default, so one alone says nothing about the rotation. The parser already read it that way; the viewer's map, sun, DXF export, point cloud alignment and placement tools, and the IFCX export, filled in the missing value and turned the model, by up to 180°.
  - Moving a model without turning it no longer writes a rotation the file did not state.
  - `@ifc-lite/parser` exports `mapAxisPair`, the rule itself.
  - The georeferencing check also reports a lone `XAxisAbscissa` of -1, which other software may read as a half turn.

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#15075](https://github.com/LTplus-AG/ifc-lite/pull/15075) [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the georeferencing of the model, with the edits of the session over it. Before, neither was in the file. The offsets and the scale are converted to metres, the unit of IFCX geometry. A changes-only file holds an edited georeferencing, also when that is the only edit.
  
  `Ifc5Exporter` takes the edits as `georefMutations`. What the format cannot hold, such as a reference system without an EPSG code or an incomplete map conversion, is left out and named with the reason in `stats.georeferencingLeftOut`. The viewer and `ifc-lite convert --schema IFC5` show it. `resolveIfc5Georeference` gives the same answer before an export. A georeferencing that a shared room cleared stays out of the file, and a changes-only file takes it away from its source.
  
  `@ifc-lite/ifcx` exports `checkIfcxGeoreference`, the rule of its reader, for writers, and `parseIfcx` returns the paths of the nodes that carry the value as `georeferencePaths`. In `@ifc-lite/parser`, `MapConversion.unstated` names the coordinates the file does not state, which are still read as 0, `MapConversion.zeroFactors` names factors the file states as 0, `IfcDataStore.sourceGeoreferencing` keeps what the file states where a shared room replaced `georeferencing`, and `GeoreferenceInfo.ifcxPaths` holds those paths.

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - A space inside another space now has a storey as soon as the file is opened ([#14643](https://github.com/LTplus-AG/ifc-lite/issues/14643)).
  
  `spatialHierarchy.elementToStorey` maps an `IfcSpace` or `IfcSpatialZone` nested in other spaces to the storey above them. Before, it mapped only the spaces a storey holds directly, so splitting a nested room was refused until some other edit was pending. A space that is part of the building and only contained in a storey is on that storey. The IFCX hierarchy does the same for nested spaces, and so does the server's data model, whose `element_to_storey` table now also lists spaces. There, too, a space held by an `IfcRelNests` counts like an aggregated one. The server still reads at most 100 levels of nesting.
  
  `effectiveStoreyId` and `effectiveStoreyResolver` now settle malformed files as the parsed model does. A space with several parents follows the first one declared. An element in spaces on several storeys goes to the lowest storey express id, and a storey that contains it directly still wins. A storey of the file that is not connected to the project never counts. `effectiveStoreyId` returns `undefined` for the elements on such a storey. A storey created in the session counts while it or the new building above it has no parent yet, also when its building was deleted in the session. For this, `EffectiveSpatialContext` has a new optional function `isCreated`. A caller that builds its own context and leaves it out gets no storey for a new storey until the storey is connected to the project.
  
  `resolveDuplicateSource` follows the same rule. A storey of the file that is not connected to the project counts once a relationship added in the session connects it.
  
  The server parses a file again the next time a client uploads it, so that its rooms get their storeys. A model opened only by its hash answers `404` until you upload the original file again.

- [#15176](https://github.com/LTplus-AG/ifc-lite/pull/15176) [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e) Thanks [@louistrue](https://github.com/louistrue)! - New exports for readers that build geometry. `resolveLengthUnit()` returns the length scale of a project with its source, and `unusableFactor: true` when a conversion factor in the unit's chain is unusable, where the native reader refuses to build geometry. `declaredPlaneAngleToRadians()` returns the size of the project's angle unit in radians as the native geometry reader reads it, or `undefined` when the project declares none that can be used; it reports an unknown SI prefix through its `onDiagnostic` argument. The type `ResolvedLengthUnit` is exported too.
  
  `EntityExtractor.isReference()` tells whether an attribute is an entity reference (`#` and a record number), which is decoded to the same value as the plain number. The length unit uses it: a conversion factor that is a reference or a bare list is now unusable as in the native reader. For example, an `IFCMEASUREWITHUNIT` whose value is a reference to record 99 used to be read as 99.
  
  `EntityExtractor.referencesInList()` gives the entities that a list names, without the plain numbers in it. Units are now found only through real references, and a unit type or an SI prefix counts only as an enumeration such as `.MILLI.`, as in the native reader. The number `3` used to be taken for the unit in record 3, and the text `'MILLI'` for the prefix, which made such a model a thousand times too small.

- [#15202](https://github.com/LTplus-AG/ifc-lite/pull/15202) [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6) Thanks [@louistrue](https://github.com/louistrue)! - A replayed detach that names a predefined property set, such as `IfcDoorLiningProperties`, is no longer counted as a change. Such a set stays on its element, but `getEffectiveChanges()` listed it as deleted on ordinary elements, and `hasPendingChanges()`, `hasChanges()` and `getPendingWriteGroupCount()` counted it everywhere. A detach of an ordinary set is still reported, also where no reader lists that set. What a set is now decides, also when the session changed its class.
  
  `extractPredefinedPropertySetRefs` in `@ifc-lite/parser` returns the GlobalId and record number of each predefined set beside its name. A lookup for `MutablePropertyView.setPredefinedSetNames` may now return these instead of names. With names only, a detach on an ordinary element is still counted, because a name does not say which set is meant.

- [#15283](https://github.com/LTplus-AG/ifc-lite/pull/15283) [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf) Thanks [@louistrue](https://github.com/louistrue)! - Filtering elements by a property or quantity in `bim.query().where()` and `EntityQuery.whereProperty()` is much faster on STEP models. A filter now reads the names of the sets first and decodes only the sets it asks for. `@ifc-lite/parser` exports the reader for this as `createNamedSetReader`. A filter no longer warns about damaged or too deeply nested values in a set that it does not ask for.

- [#15085](https://github.com/LTplus-AG/ifc-lite/pull/15085) [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joins a shared room now sees the quantities of a file in the file's own units, for example 3000 mm, and no longer as 3000 m. This holds for each model in the room, also in feet and inches. A file without a unit assignment is read in metres, as its owner sees it. If the assignment is broken, its units count as unknown. A kind of unit the file does not define, a file whose projects use different units, and a room shared by an older version show the number without a unit, unless the room still holds the file and its units can be read from it. Even then, a kind of quantity of which some have a unit of their own is shown without a unit in a room shared by an older version. In a list with other models, a number whose unit is not known has a question mark and is not added up. The measuring tool leaves such quantities out of its totals too, and both say so.
  
  A quantity with a unit of its own is converted into the unit of the file when the file is shared: 3 m arrive as 3000 in a millimetre file, and no longer as 3. If it cannot be converted, it is shown in its own unit, or without a unit if that is not known, and an export by someone who joined keeps it as the file has it if nobody changed it. In a room shared by an older version, an edit of such a quantity is converted when it is exported, or left out with a warning when its unit cannot be read.
  
  If the project's unit assignment is removed or replaced in this session, the units count as unknown and are no longer those of the file as it was opened.
  
  `ModelSlotRecord` has a new optional field `units`, where `null` marks a unit that the file declares but that cannot be read. New in the parser: `declareProjectUnits`, `declaredProjectUnits`, `measureUnitTypes`, `ProjectUnits.unitForType` and `ProjectUnits.isUnreadable`. In `@ifc-lite/create`, nothing is written in SI any more where a shared file declares a unit that cannot be read, and no new element at all where none of its units is known.

- [#15169](https://github.com/LTplus-AG/ifc-lite/pull/15169) [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878) Thanks [@louistrue](https://github.com/louistrue)! - Undo in the viewer keeps the unit of a quantity in a type's own set ([#15006](https://github.com/LTplus-AG/ifc-lite/issues/15006)). This was the one case that undoing an edit of a quantity with its own unit ([#14755](https://github.com/LTplus-AG/ifc-lite/issues/14755)) had left open, and it is fixed now: if you edit 30 mm to 35 and then to 36 and undo once, the card and the saved file say 35 mm, and not 35 m.
  
  The viewer did not know the sets a type has in the file, only those that a relationship gives it. It knows both now, and each set shows once:
  
  - The properties of a selected type list its own quantity sets, with their units also after an edit.
  - The table tools of the assistant, the rules and the scripts (`bim.quantities`) find the quantities of a type object that is not edited yet.
  - The list of changes shows an edited type quantity as `30 → 35`, and not as a new set.
  
  A type's quantity set that has no `GlobalId`, or the same one as another set, still cannot be edited. If you undo such an edit, the card shows the quantities again and the file can be saved. Before, both stayed refused until the file was opened again.
  
  `@ifc-lite/parser` adds `quantitySetsUnchanged`, which says whether the quantity sets of one name are the same as in the file.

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

- [#15088](https://github.com/LTplus-AG/ifc-lite/pull/15088) [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852) Thanks [@louistrue](https://github.com/louistrue)! - A project unit that the file declares but that cannot be read is no longer taken for metres, square metres, cubic metres or kilograms. The same goes for an area or volume unit that the file leaves out next to a length unit that cannot be read. A list gives such numbers without a unit. Where its column has a known unit, or a quantity has an unreadable unit of its own, the list shows the number as `3000 ?` and leaves it out of sums, with a notice. A rule with a bound in SI on such a value, and a list condition on a number shown as `3000 ?`, stop with a message that names the value instead of passing or failing on the bare number. A list condition on a number in the project's unit still compares the numbers as the file has them. Comparing two models reports the same number in a known and in an unknown unit as a change, and shows the unit. Material volumes, zone volumes, densities and the totals of `stats` leave such values out and say so. Base quantities of drawn walls, slabs and beams are not written in a unit that is not known. A property that was copied with an element keeps the size of its unit in such rules. The parser adds `fileUnitByName`, `projectUnitSiScale`, `scaledQuantityValue` and `ProjectUnits.isOmitted`, and `quantitySiScale` answers `NaN` in this case.

### Patch Changes

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A length unit defined through another conversion-based unit, such as a chain of 66 `FOOT`, now takes the size of that unit. Both readers used to treat the inner unit as metres, so the model came out 3.28 times too large. When the inner unit's own conversion factor is zero, negative, missing or too large to represent, the length unit is now reported as unusable instead of being read as metres: the 3D view refuses the geometry and says why, and `@ifc-lite/parser` reports the unit as unknown.
  
  In `@ifc-lite/parser`, project units also follow an inner derived or conversion-based unit, as the native reader does, also when the model has edits, and a length unit whose conversion factor cannot be read is reported as unknown instead of taking the scale of its component.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A unit the file declares but the reader cannot convert now shows no unit instead of the SI default or part of itself. In the native reader this covers a derived unit with an unreadable or cyclic element, a context-dependent unit and a unit with an offset such as Fahrenheit. In `@ifc-lite/parser` it covers a derived unit with no readable element. The native reader also keeps the first of several monetary units, as `@ifc-lite/parser` does.

- [#15289](https://github.com/LTplus-AG/ifc-lite/pull/15289) [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31) Thanks [@louistrue](https://github.com/louistrue)! - Reading large 4D construction schedules from IFC files is faster: deduplicating task, work-schedule, output-product, and work-calendar links now scales linearly with the number of tasks instead of scanning each growing list on every link, while keeping the exact same order and output.

- [#15357](https://github.com/LTplus-AG/ifc-lite/pull/15357) [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69) Thanks [@louistrue](https://github.com/louistrue)! - Speed up property and quantity reads after an edit by reusing records from unchanged IFC entities.

- [#15346](https://github.com/LTplus-AG/ifc-lite/pull/15346) [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32) Thanks [@louistrue](https://github.com/louistrue)! - Editing one coordinate no longer sets the others to 0 when the viewer cannot see what the file states ([#14848](https://github.com/LTplus-AG/ifc-lite/issues/14848)).
  
  - When the viewer cannot read a model's georeferencing, for example after processing on a server, it now refuses the edit and says why. Before, it saved the edited value and 0 for the coordinates that were not edited.
  - A model that is still being opened beside others keeps the coordinates its file states when one of them is edited.
  - `createSyntheticDataStore` now sets `georeferencing: null` on a store without source bytes, an empty source included: it has no georeferencing, which is not the same as an unknown one.

- [#15217](https://github.com/LTplus-AG/ifc-lite/pull/15217) [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes measures in properties in SI units with their type and unit, as it does for quantities. Before, a length property of 3000 in a millimetre file stayed 3000 without a unit, and readers of IFCX take lengths as metres. Lists and ranges are converted number by number, and a range of lengths in metres is written under an official name such as `Height` too. Temperatures become kelvin, and a count keeps its fraction. In a file with several projects the properties of an element are converted with the units of its own project. Units changed in the session count. A value whose unit was named in an edit keeps that unit, and values of an IFCX source keep their type and unit.
  
  `Ifc5ExportResult.stats.propertiesLeftOut` lists each property left out because of its unit or value and why: a measure whose unit is not known, a table, a range or group that would lose a bound or a unit, or a value under an official name that stands for something else, such as a plain number called `Height`. That includes a number without a type or unit that is added to an IFCX model under an official name; such values already in the file stay as they are. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. A property read from an IFCX file in the SI unit of its measure now has the size of that unit (`unitSiScale`).
  
  A `changesOnly` export removes the old value of an edited property from its source if the new one is not in the file under the same key.
  
  The parser reads the unit of an enumerated value from its `IfcPropertyEnumeration`. Before, the value counted as one in the unit of the project. `readCurrentProjectUnits` can be asked for the currency alone (`MONETARYUNIT`), so that a unit of another kind that cannot be read does not hide it.

- [#15078](https://github.com/LTplus-AG/ifc-lite/pull/15078) [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. This also holds for the quantity sets a type names itself, and for a session that reads only the file.
  
  What cannot be written is named, and nothing else is lost with it. A quantity without a value is left out and named; before, the file said 0. An unreadable quantity set costs only its own quantities. After an edit of a project unit, only the quantities that depend on this unit can be left out. `readCurrentProjectUnits`, asked for some unit types only, no longer fails because a unit of another type was deleted.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.
  
  A quantity that the session measured again after an edit of the shape keeps its size, also where its number equals the one of the file or the user typed over it. `QuantityBaseRevision` therefore has two new optional fields, which `refreshedBaseQuantitySets` fills: `globalId` of the set, and `measured`, the names of the quantities measured from the shape. Where it stays open which values were measured, a quantity is named instead of written with a guessed size.
  
  SDK, CLI and MCP sessions read an edited quantity record too, for elements and types. `bim.quantities()` returned the value of the file before.

- [#15221](https://github.com/LTplus-AG/ifc-lite/pull/15221) [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3) Thanks [@louistrue](https://github.com/louistrue)! - A length that is set by name is now read back as a number in every length attribute. The `Width` of L and C profiles, the `Height` of `IfcRectangularPyramid`, `IfcRightCircularCone` and `IfcRightCircularCylinder`, and some attributes of `IfcChamferEdgeFeature` and `IfcRigidOperation` came back as text, such as `"90"`. The exported file was correct before.

- [#14863](https://github.com/LTplus-AG/ifc-lite/pull/14863) [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167) Thanks [@louistrue](https://github.com/louistrue)! - A length unit whose conversion factor overflows or rounds to zero once its component's prefix is applied is now reported as an unusable length unit; the 3D view used to stay empty with no reason. `@ifc-lite/parser` reports such a unit as unknown, and both readers show no unit for one in the project units. A length unit with a known name, such as `FOOT`, keeps its known size in the 3D view, even if the file states another factor.

- [#15143](https://github.com/LTplus-AG/ifc-lite/pull/15143) [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302) Thanks [@louistrue](https://github.com/louistrue)! - Drop the unused inline scan worker (`scan-worker-inline.ts` / `scan-worker-source.ts`) from `parser.worker.ts` by injecting it from main-thread entry points (`scanIfcEntities`, `IfcParser`), keeping the default worker-scan path and public API unchanged while shrinking the parser worker bundle by ~23 KB.

- [#15139](https://github.com/LTplus-AG/ifc-lite/pull/15139) [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1) Thanks [@louistrue](https://github.com/louistrue)! - The drop census, which counts the records a load kept and skipped, is no longer lost on the way. A model parsed in a worker now carries the same census as a direct parse, and so does a model reopened from the browser database cache. Models cached before this change stay cached and have no census, which means "unknown", not "nothing skipped".
  
  The census no longer counts a relationship class as indexed when all its records were refused as too wide to build. It lists such a class with the classes that give no edges.
  
  A record that is too wide to build and that only the georeferencing step reads is now reported while the file loads, in the `refused: …` line of `onDiagnostic`. Before, it could be found only after that line, and the viewer could then cache the load. In a direct parse this covers `IfcRigidOperation`, `IfcMapConversionScaled`, `IfcGeographicCRS`, `IfcWellKnownText`, `IfcConversionBasedUnitWithOffset`, `IfcContextDependentUnit` and `IfcMonetaryUnit`. The parser worker reports a record of any type that this step refuses. If it finds one after the first line, a second line gives the number of further records.

- [#14601](https://github.com/LTplus-AG/ifc-lite/pull/14601) [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7) Thanks [@louistrue](https://github.com/louistrue)! - A STEP record that is refused because it holds more than 256 attributes or 16,777,216 values is now reported when the file loads. Each load logs a refused element, relationship, property set or property (single or complex) once, though a few later readers, such as a repeated cost extraction, can log it again. It leaves elements out of the entity table, where a wall used to stay with its name but without attributes. A refused spatial container, such as a building, a storey or a spatial zone, is reported too but keeps its row, so what it contains stays in the spatial hierarchy. A refused property or quantity set stays linked to its elements but has no values, both after a fresh load and from the cache. A refused record stays in the id index, so an export still writes it back, and the drop census counts it as skipped unless the store still holds its row or its links. Geometry records are not checked at load; the geometry pass counts those it refuses. If the parser refused a record while loading, it says so on `onDiagnostic` (`refused: …`), and the viewer does not cache that load, so reopening the file reports the record again. The Rust data model, which the server and the cache use, counts the refused records and names up to ten of them in one warning.

- [#15034](https://github.com/LTplus-AG/ifc-lite/pull/15034) [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a) Thanks [@louistrue](https://github.com/louistrue)! - Carry the decoder of the generated schema registries once instead of once per IFC version.
  
  The registries of IFC2X3, IFC4 and IFC4X3 each contained the same decoder. The generator now writes it to its own file, `schema-registry-decoder.ts`, and the three registries in `@ifc-lite/parser` share one copy, which makes a bundle that holds all three about 2.3 KB smaller. The registries, the package exports and the text `generateTypeScript` returns are unchanged.

- [#15283](https://github.com/LTplus-AG/ifc-lite/pull/15283) [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf) Thanks [@louistrue](https://github.com/louistrue)! - Counting, paging and listing elements with `bim.query()` is much faster on large models, and finding the container or the storey of an element is faster too.

- [#15326](https://github.com/LTplus-AG/ifc-lite/pull/15326) [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2) Thanks [@louistrue](https://github.com/louistrue)! - - `@ifc-lite/parser`: add optional `lengthUnitUnknown?: true` on `IfcDataStore` so sourceless tabular stores can explicitly mark an unknown, refused, absent (including older servers omitting `length_unit_scale`), or multi-project length unit without conflating it with an absent scale on synthetic stores.
  - `@ifc-lite/export`: leave out file quantities with `reason: 'unknown-unit'` in IFC5 export when `lengthUnitUnknown` is set, when a sourceless tabular store has more than one `IfcProject`, or when a sourceless tabular store has `lengthUnitScale !== 1` and a file area/volume quantity has no explicit unit; emit `stats.serverLengthUnitNote` once per IFC5 export when lengths are converted with a non-1 project scale on a sourceless tabular store.
  - `@ifc-lite/ids`: keep area and volume values unconverted (`1`) for sourceless tabular stores instead of squaring/cubing `lengthUnitScale`, and ignore `lengthUnitScale` when `lengthUnitUnknown` is set or a sourceless tabular store has more than one `IfcProject`.
  
  **Breaking for `@ifc-lite/export`:** `StepExporter`, `exportToStep` and `MergedExporter` now throw for a model without STEP records (`sourceKind: 'tabular'`), for example one opened from an IFCX file or through the server. Before, they wrote an IFC file without the content of that model, and gave no warning.
  
  - A merge that includes such a model now stops as a whole. Before, the file held the other models and left this one out without a warning. Remove such models from the list before you merge.
  - Elements created in the session on top of such a model can no longer be written to STEP. Before, the file held only those elements.
  
  To export such a model with its content, use `Ifc5Exporter`, which writes IFCX.

- [#15012](https://github.com/LTplus-AG/ifc-lite/pull/15012) [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3) Thanks [@louistrue](https://github.com/louistrue)! - An element's property and quantity sets are now listed in the order of the file on every way a model is loaded ([#14624](https://github.com/LTplus-AG/ifc-lite/issues/14624)).
  
  Before, the order could depend on how the model was opened: a model read with a ready-made record index listed the sets by the number of the record that attaches them, and a model reopened from the viewer's cache by the number of the set. This matters when an element has two sets with the same name: where ifc-lite takes a value from the first one, such as a volume for the material amounts, that value can change for a model opened in one of these two ways. It is now the value a fresh read of the file gives. A model already in the cache keeps the order it was stored with until the file is read again.
  
  A model loaded from the server no longer lists a set twice when the file attaches it to the same element twice.

- [#15293](https://github.com/LTplus-AG/ifc-lite/pull/15293) [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5) Thanks [@louistrue](https://github.com/louistrue)! - A value in an SI unit with a prefix or a name IFC does not define, such as `.BANANA.`, is no longer labelled or converted as if the prefix were missing or the unit not declared. The property and quantity cards show the number from the file without a unit. The totals of a selection leave such a quantity out and report how many elements are affected. The same holds for a derived unit or a conversion factor built on such a unit. A readable unit for the same measure, and a unit without a prefix, work as before. Quantities in any other unit that cannot be read lose the wrong `m`, `m²` or `m³` label too. A map unit whose conversion factor is stated in such a unit no longer counts as resolved. The MCP tools `geometry_volume` and `geometry_area` return `unit: null` then.

- [#15063](https://github.com/LTplus-AG/ifc-lite/pull/15063) [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191) Thanks [@louistrue](https://github.com/louistrue)! - A length or angle unit with an SI prefix IFC does not define, such as `.BANANA.`, is now reported when geometry is built, on the browser console or the server's error output. It used to be read as plain metres or radians without a word. The file still loads at that scale. The native result cache no longer stores such a file, because a stored result would lose the report, so the server processes it again on every request. `@ifc-lite/parser` already reported such a length unit and now also reports one that a conversion factor is stated in; `lengthUnitSource` is then `'default'`. Read-only streaming takes such an angle unit as radians like the normal import, no longer as degrees.

- [#15178](https://github.com/LTplus-AG/ifc-lite/pull/15178) [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a) Thanks [@louistrue](https://github.com/louistrue)! - Split internal leaf modules (`ifc-input-error`, `table-data-store-accessors`, `filter-group-rule-shape`) and direct barrel re-exports, and read `IfcBuildingStorey.Elevation` directly from its schema-invariant slot 9 so browser bundlers tree-shake generated IFC schema tables and optional evaluation engines out of viewer cold boot without changing public APIs.

- [#15133](https://github.com/LTplus-AG/ifc-lite/pull/15133) [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e) Thanks [@louistrue](https://github.com/louistrue)! - Distinguish known zero-attribute IFC entity classes (such as `IfcVertex`) from unknown classes and EXPRESS non-entity types on retype across attribute matching (`@ifc-lite/mutations`) and effective entity record resolution (`@ifc-lite/parser`), backed by shared schema attribute-name and non-entity lookups in `@ifc-lite/data` (`getNonEntityTypeNamesUpper`, `schemaEntityAttributeNames`, `resolveSchemaEntityAttributeNames`).
- Updated dependencies [[`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`8f224c9`](https://github.com/LTplus-AG/ifc-lite/commit/8f224c927bee6e777538318f7ea97ffa8fc72df4), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`57641a9`](https://github.com/LTplus-AG/ifc-lite/commit/57641a912261435ce9e38e528bc7479b8870b962), [`137d2c4`](https://github.com/LTplus-AG/ifc-lite/commit/137d2c4c73d24351f67b5921aa9f02845edce7eb), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`865816a`](https://github.com/LTplus-AG/ifc-lite/commit/865816a51cf0cce2382e4cc6841c639f0c9d38cf), [`cbdf4fc`](https://github.com/LTplus-AG/ifc-lite/commit/cbdf4fc1fb6e258e37048441b788ec6dd4a5c1f6), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7d03fe1`](https://github.com/LTplus-AG/ifc-lite/commit/7d03fe1415dd7d304dd0618413ef7f04abe1be16), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`9372206`](https://github.com/LTplus-AG/ifc-lite/commit/937220639ed15ddb47c5d13f6bcab53fb400ac80), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d470be0`](https://github.com/LTplus-AG/ifc-lite/commit/d470be08b2351ad1e5ddd93b40c5a6e417ecfbcb), [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de), [`af735f2`](https://github.com/LTplus-AG/ifc-lite/commit/af735f246752947fc81b971eecac8bafbe383ffd), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`43efe71`](https://github.com/LTplus-AG/ifc-lite/commit/43efe717016e8ff8bcef7ef1aa5a744c9969aae6), [`9815f5e`](https://github.com/LTplus-AG/ifc-lite/commit/9815f5ea70637884205e064a739dab7349719075), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e), [`16c03bb`](https://github.com/LTplus-AG/ifc-lite/commit/16c03bbe6469228e8827ed43e9e67cd0ca739086), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba321c7`](https://github.com/LTplus-AG/ifc-lite/commit/ba321c752743bec09856e2580ba3fbd64557a0e7), [`5eadd13`](https://github.com/LTplus-AG/ifc-lite/commit/5eadd1368101e92f0a94975296b94f55f1bfd1bb), [`f7a7189`](https://github.com/LTplus-AG/ifc-lite/commit/f7a7189dadbdeea4989f741cbc19a2639f688ecd), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`f6b417b`](https://github.com/LTplus-AG/ifc-lite/commit/f6b417b99f964b0f6591a092b5245ad38187667a), [`646bcf0`](https://github.com/LTplus-AG/ifc-lite/commit/646bcf01f3f5a3132d00b87473df4e6ff7479a9f), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/data@7.5.0
  - @ifc-lite/wasm@19.1.0
  - @ifc-lite/ifcx@6.2.0

## 11.7.0

### Minor Changes

- [#14873](https://github.com/LTplus-AG/ifc-lite/pull/14873) [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950) Thanks [@louistrue](https://github.com/louistrue)! - The IFC export of an edited schedule now keeps a dependency lag that is given as a ratio of the predecessor's duration, and it keeps whether a lag runs in working time or in elapsed time. Before, a ratio was dropped and elapsed time was written as working time. The name and the data origin of an `IfcLagTime` are still lost.
  
  When a lag has no value the reader can use, for example the plain number of an IFC2X3 file, the dependency is written without it, and a short message in the viewer gives the number of such dependencies. The message appears when the schedule is written, before the export has finished. A value that is not a valid duration, such as `two days`, is still written as a duration with the same text and is not counted.
  
  In `@ifc-lite/parser`, `ScheduleSequenceInfo` has the new fields `timeLagRatio`, `timeLagDurationType` and `timeLagUnsupported`, and the statistics of `serializeScheduleToStep` have `lagsNotWritten`.

### Patch Changes

- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`0d25913`](https://github.com/LTplus-AG/ifc-lite/commit/0d25913e29930a8403dae6febfbb195e8c14d41d), [`3323af9`](https://github.com/LTplus-AG/ifc-lite/commit/3323af9283564b8355b33d81c4c63366fc873886), [`0dcf3fb`](https://github.com/LTplus-AG/ifc-lite/commit/0dcf3fb5310375f1f0309543cab599305fe72667)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/wasm@19.0.1

## 11.6.0

### Minor Changes

- [#14527](https://github.com/LTplus-AG/ifc-lite/pull/14527) [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820) Thanks [@louistrue](https://github.com/louistrue)! - Keep an element's type in an edit view when the file writes the type of its `IfcRelDefinesByType` row as a one-item list, such as `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`. The type's properties and quantities now match a read without a view. Assigning another type moves the element out of such a row, a copied element keeps its type, and a mirrored door gets a mirrored type. Mirroring a door also saves its new type and relationship with entity references instead of plain numbers, so the door keeps a type in every file. Assigning a classification extends a row that lists it this way, and an export after a retype removes the assignments that no longer fit.
  
  The parser exports `relatingValue`, which returns the reference inside such a list.

### Patch Changes

- [#14506](https://github.com/LTplus-AG/ifc-lite/pull/14506) [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529) Thanks [@louistrue](https://github.com/louistrue)! - An apostrophe that is not doubled in the header of an IFC file, as in `FILE_NAME('Bob's.ifc',...)`, no longer makes the TypeScript scans lose entities. Some of these losses were not reported. A header string that never closes now ends where the data starts. Files with a parenthesis in such a string are no longer rejected as truncated.
  
  A header that is written as the standard asks is read as before. When a quote or a parenthesis in it is wrong, `onDiagnostic` and the console now say that the header is damaged and that entities may be missing. This warning can be absent when an entity comes before the end of the header is recognised, or when the header does not end within 1 MiB.

- [#13610](https://github.com/LTplus-AG/ifc-lite/pull/13610) [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0) Thanks [@louistrue](https://github.com/louistrue)! - A STEP record that holds more than 256 attributes, or more than 16,777,216 values counting every list member, is refused with an error that names it and the limit. The Rust decoder and the TypeScript readers refuse at the same width, and the Rust decoder counts the record with its other refused records. No IFC entity has more than 27 attributes, and one face set may still hold about 4 million triangles. `@ifc-lite/encoding` exports the check as `stepRecordWidthRefusal`.
  
  Breaking for a record over either limit: copying it in `@ifc-lite/create` and `readStepRecord` in `@ifc-lite/validate` now throw, and so does `planSectionExport` in `@ifc-lite/wasm` for a file that holds one.

- [#14544](https://github.com/LTplus-AG/ifc-lite/pull/14544) [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4) Thanks [@louistrue](https://github.com/louistrue)! - Read an entity reference written in an edit the way the saved file does. A type, element or placement set as `' [#20](https://github.com/LTplus-AG/ifc-lite/issues/20) '` or `'#020'` was exported as a valid reference, but the open session did not find the entity until the file was reopened.

- [#13912](https://github.com/LTplus-AG/ifc-lite/pull/13912) [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Update exhaustive `MutationType` handlers for `DETACH_PROPERTY_SET` and `DETACH_QUANTITY_SET` before upgrading. Pass `{ globalId }` to `deletePropertySet` or `deleteQuantitySet` to detach one source set. STEP export preserves other same-named sets and the original references of other owners.
  Detaching the derived `IfcxParam_Values` set by its GlobalId is refused, like its other edits.
- Updated dependencies [[`dc41e85`](https://github.com/LTplus-AG/ifc-lite/commit/dc41e85bae53e80737bd45190633a53acbc4aae8), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`9fd9aba`](https://github.com/LTplus-AG/ifc-lite/commit/9fd9aba2a44db61622bea127b233b0ac9f693a28), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`c8fb335`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb335df1152d29124f4042efca85e7e3239a0c), [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`270b781`](https://github.com/LTplus-AG/ifc-lite/commit/270b781d1b8eb750ef6c140fab0dd1139156297a), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`280a069`](https://github.com/LTplus-AG/ifc-lite/commit/280a069714eee73ddf516ed859f0a19619f82012), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`d960252`](https://github.com/LTplus-AG/ifc-lite/commit/d960252e35ed29f043750f6c4754c55f1e913ed9), [`6b538bc`](https://github.com/LTplus-AG/ifc-lite/commit/6b538bc7f6bf435e3d57e931301706924899ac23), [`63f8864`](https://github.com/LTplus-AG/ifc-lite/commit/63f88646c1b75ef19b83da4d3e2e40f310ca6ec8), [`6652023`](https://github.com/LTplus-AG/ifc-lite/commit/665202326fb2bc4f297aa6a487e58314238b0c3b), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`e1443da`](https://github.com/LTplus-AG/ifc-lite/commit/e1443da35ab5caa5e03da9ed51c546a4b7b0a8b9), [`7c52c65`](https://github.com/LTplus-AG/ifc-lite/commit/7c52c6577a5d7ff961ce2ebda51046a088340070), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`95d81c4`](https://github.com/LTplus-AG/ifc-lite/commit/95d81c4c9422668f5570bca58f2c75c5b90594fd), [`7890713`](https://github.com/LTplus-AG/ifc-lite/commit/789071373a038d2a1f1bf813aa56d1cfee113a68), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`7c7dbd9`](https://github.com/LTplus-AG/ifc-lite/commit/7c7dbd96d6f47367873faca5e094a2b65f88e02b), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`d84c8c1`](https://github.com/LTplus-AG/ifc-lite/commit/d84c8c1a783bc2c9f6afc24cb4fc86043f37faa1), [`cb59525`](https://github.com/LTplus-AG/ifc-lite/commit/cb59525d3102c4d2b34841f6d132f34db86f1287), [`b429d4e`](https://github.com/LTplus-AG/ifc-lite/commit/b429d4e4d635b32057d394de094b73080ddeabf8)]:
  - @ifc-lite/wasm@19.0.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/ifcx@6.1.0
  - @ifc-lite/encoding@2.6.0

## 11.5.2

### Patch Changes

- [#14227](https://github.com/LTplus-AG/ifc-lite/pull/14227) [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8) Thanks [@louistrue](https://github.com/louistrue)! - Two malformed-input readings now follow the documented rules. A record whose type is `DATA` before `ISO-10303-21;` (for example `[#7](https://github.com/LTplus-AG/ifc-lite/issues/7)=DATA('x');`) no longer hides the header's `FILE_SCHEMA` from the schema reader: it ends the header only where the entity scanner already takes the `DATA` section to start. And `IfcRelDefinesByProperties.RelatingPropertyDefinition` reads references out of a typed value only when it is `IFCPROPERTYSETDEFINITIONSET`: a typed value of another type round one reference, such as `IFCLABEL([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))` or `IFCOTHERSET([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`, names no property definition, as `IFCOTHERSET(([#20](https://github.com/LTplus-AG/ifc-lite/issues/20)))` already did, and neither does a typed value inside the definition set (`IFCPROPERTYSETDEFINITIONSET(IFCLABEL([#20](https://github.com/LTplus-AG/ifc-lite/issues/20)))`). A plain set whose first member is a string, such as `('x',[#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`, still reads `[#20](https://github.com/LTplus-AG/ifc-lite/issues/20)`. This holds in the WASM decoder and in the parser's `propertyDefinitionRefsOfValue` and byte reader alike.

- [#14254](https://github.com/LTplus-AG/ifc-lite/pull/14254) [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2) Thanks [@louistrue](https://github.com/louistrue)! - IFCX type nodes of every class the IFC schema gives a type class, MEP included, are read as types (`IfcValveType`, `IfcPipeFittingType`), related to their occurrences by `IfcRelDefinesByType` and kept out of the spatial tree. The stored input values of a parametric object show as one `IfcxParam_Values` property set on the type and on each occurrence, with the IFC measure type where the file embeds the pinned definition; other `ifcxparam::` keys no longer show as properties. The set is read-only: `MutablePropertyView` refuses to change it, and `draftApplyOps` now rejects `set_property`/`set_attribute` on `IfcxParam_Values`. An IFCX export writes it as an ordinary `User IfcxParam_Values` set. `PropertyTable` rows can carry an IFC measure type. The `IfcxParam_Values` set is new, so existing callers that never wrote that name are not broken.

- [#14290](https://github.com/LTplus-AG/ifc-lite/pull/14290) [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467) Thanks [@louistrue](https://github.com/louistrue)! - Show the correct relationship classes for IFCX files when a relationship and an entity share a numeric ID.

- [#14399](https://github.com/LTplus-AG/ifc-lite/pull/14399) [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933) Thanks [@louistrue](https://github.com/louistrue)! - Clarify mesh grouping, winding, shading and view selection. Keep the parser's data type exports available under their existing names.

- [#14456](https://github.com/LTplus-AG/ifc-lite/pull/14456) [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf) Thanks [@louistrue](https://github.com/louistrue)! - Shorten the pause when a large model's parsed data reaches the viewer. The parser worker now transfers relationship, storey, container and property lookups as typed columns instead of maps that the browser rebuilds entry by entry, and builds each map when something first reads it. The viewer no longer prints and hashes a line of text per element to key its annotation cache, and the status bar and model panel share one scan of the elements that have geometry. `relationshipGraphToColumns` takes an optional second argument that packs the row lookup.

- [#14400](https://github.com/LTplus-AG/ifc-lite/pull/14400) [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8) Thanks [@louistrue](https://github.com/louistrue)! - Evaluate `IfcArithmeticOperatorEnum.MODULO` in IFC4X3 cost expressions using exact decimal truncated remainder, left-associative folding across multiple operands, existing unit/currency checks, zero-divisor and underflow diagnostics, and schema-gated refusal on older schemas.

- [#14385](https://github.com/LTplus-AG/ifc-lite/pull/14385) [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d) Thanks [@louistrue](https://github.com/louistrue)! - Resolve emitted worker URLs with query strings and fragments while preserving examples embedded in JavaScript strings and comments.

- [#14396](https://github.com/LTplus-AG/ifc-lite/pull/14396) [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238) Thanks [@louistrue](https://github.com/louistrue)! - Refresh entity and type relationship readers when a store's source bytes or entity indexes change, and resolve deferred entity attributes through the active source and deferred index.

- [#14468](https://github.com/LTplus-AG/ifc-lite/pull/14468) [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d) Thanks [@louistrue](https://github.com/louistrue)! - Read type properties faster after an edit in models where one type relationship cannot be read. The element's own relationships are read first; the whole model is indexed once that is about as cheap, for example when many elements are read or a caller holds the attribute arrays of many added records. Renaming a type relationship no longer changes which type an element gets. If an element in such a model has two type relationships, it now gets the same type after the model is reopened from the cache.
  
  A type or property relationship no longer applies to an element that it names only as quoted text (`{ literal: '[#12](https://github.com/LTplus-AG/ifc-lite/issues/12)' }`) or as a typed value (`{ typed: { type: 'IfcInteger', value: 12 } }`). In some states such a relationship gave the element a type, although the saved file never held a reference there. Types, property sets and type quantities now treat such members the same way, as the saved file does. This includes quoted text in an opened file.

- [#14409](https://github.com/LTplus-AG/ifc-lite/pull/14409) [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e) Thanks [@louistrue](https://github.com/louistrue)! - Refresh cached type assignments after edits or relationship index changes. Bound the work needed to read large relationship lists and report incomplete quantity reads instead of returning partial totals.
  
  When the model-wide quantity inventory is too large, type properties still use the selected element’s relationships. A lookup that exceeds its own relationship or reference limit returns no type properties.

- [#14352](https://github.com/LTplus-AG/ifc-lite/pull/14352) [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78) Thanks [@louistrue](https://github.com/louistrue)! - Isolate how the IFCZIP reader checks JSZip entry sizes and streams bytes. Existing extraction limits and support for empty entries are unchanged.

- [#14436](https://github.com/LTplus-AG/ifc-lite/pull/14436) [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373) Thanks [@louistrue](https://github.com/louistrue)! - Replace double type casts in the entity index, parser worker, structural geometry and georeferencing update code with checked types. Behaviour is unchanged.
- Updated dependencies [[`f60c21e`](https://github.com/LTplus-AG/ifc-lite/commit/f60c21ef9b995940e30858d62977807ce9570121), [`bbef76c`](https://github.com/LTplus-AG/ifc-lite/commit/bbef76cb07ec6bab6c6938be9ffadd22a4d25443), [`7bc37f0`](https://github.com/LTplus-AG/ifc-lite/commit/7bc37f0f5cdc23d5cf7f9468544be2bfae305e9b), [`c11c5d7`](https://github.com/LTplus-AG/ifc-lite/commit/c11c5d79ba7e87f6d34b0dd356436f05af36fe14), [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3), [`96771b4`](https://github.com/LTplus-AG/ifc-lite/commit/96771b487088fbb666ba8978aa930e50097edbc4), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`af2d064`](https://github.com/LTplus-AG/ifc-lite/commit/af2d0645c6d243f554e562301215f1012ca8d3b9), [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879), [`efd0705`](https://github.com/LTplus-AG/ifc-lite/commit/efd070554ff433743ae285cf58da1b148824a4bb), [`5301ed5`](https://github.com/LTplus-AG/ifc-lite/commit/5301ed559bb6eaf90fc1fa41178f62cddc1701ee), [`e6beae0`](https://github.com/LTplus-AG/ifc-lite/commit/e6beae0d423ab3136bb78e40fd59718dabb44134), [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126), [`062185f`](https://github.com/LTplus-AG/ifc-lite/commit/062185faacfab981e22084506e4ed0a79799c47c), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930), [`fd8eb9b`](https://github.com/LTplus-AG/ifc-lite/commit/fd8eb9b2a2816e0b436e02f64f54c3641c54f9b4), [`0929b98`](https://github.com/LTplus-AG/ifc-lite/commit/0929b981e46b212780cb4856a7a3ecd6ca26c0ea), [`fc285f1`](https://github.com/LTplus-AG/ifc-lite/commit/fc285f1268b6c574b339b4240279d0ceb75ddb2f), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`b4492f3`](https://github.com/LTplus-AG/ifc-lite/commit/b4492f381a94978b819f58e82362807f8fb9788a), [`afb9c14`](https://github.com/LTplus-AG/ifc-lite/commit/afb9c146532c42aa0b8be830def74f3623642773), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`53af6b4`](https://github.com/LTplus-AG/ifc-lite/commit/53af6b4f834af08ed6fb925fea7b6d879df75031), [`23cd2b6`](https://github.com/LTplus-AG/ifc-lite/commit/23cd2b6cab06c305f235d36c223f4105a2cbf6d2), [`4c623fc`](https://github.com/LTplus-AG/ifc-lite/commit/4c623fc7db825b71f27dec7901be6a2652710323), [`853884d`](https://github.com/LTplus-AG/ifc-lite/commit/853884d4e86e4a4de78400ae62838b1c18e8d8b1), [`3658eee`](https://github.com/LTplus-AG/ifc-lite/commit/3658eee4b8b5ed4ba0e1630d2304686f30cf7e5c), [`824abc3`](https://github.com/LTplus-AG/ifc-lite/commit/824abc37b7bbaaf46705ba4cb28b5efb010c55d8), [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`6b77815`](https://github.com/LTplus-AG/ifc-lite/commit/6b77815e57c0a7c44bd852276324c7b080f7d428), [`9ffd4db`](https://github.com/LTplus-AG/ifc-lite/commit/9ffd4dbc69df6560832a7cb30816605afd557330), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a), [`7500cd3`](https://github.com/LTplus-AG/ifc-lite/commit/7500cd3d18beecbb981d19183b21ca87fe78a6ba), [`c6d1200`](https://github.com/LTplus-AG/ifc-lite/commit/c6d12004286af228f8b85fabd097852af4ea5317), [`57504c7`](https://github.com/LTplus-AG/ifc-lite/commit/57504c7aeb78650c2727de1da1b9af4d1fedba19), [`c64e524`](https://github.com/LTplus-AG/ifc-lite/commit/c64e5243e39d3afc85873f0af69d89ef59ca8d66), [`05d3576`](https://github.com/LTplus-AG/ifc-lite/commit/05d357677065e403dc92c579b102082e7222d5a0), [`1673e5a`](https://github.com/LTplus-AG/ifc-lite/commit/1673e5a3641ce800f9da1824467c6b95a117d9ff), [`c951ba5`](https://github.com/LTplus-AG/ifc-lite/commit/c951ba5ebb3e2cb3727feb788e6a268f11e2dc09), [`fb5e526`](https://github.com/LTplus-AG/ifc-lite/commit/fb5e52602dd869230e4eafa87bd3841b08eccfe7), [`a60d349`](https://github.com/LTplus-AG/ifc-lite/commit/a60d349896118887c3c18b6f23774c2ca4a9b46e), [`0dc8362`](https://github.com/LTplus-AG/ifc-lite/commit/0dc8362623ad0fa850f79c8421a9f31b283d4125), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`4dbcf08`](https://github.com/LTplus-AG/ifc-lite/commit/4dbcf08ec078d028fb864b8af5cfb6df996de46d), [`ba57690`](https://github.com/LTplus-AG/ifc-lite/commit/ba57690444941fa691dae91342b10597191bb9ee), [`a20e344`](https://github.com/LTplus-AG/ifc-lite/commit/a20e344fc968cd8b175ed60d891c81f850f1f379), [`8a6f8dc`](https://github.com/LTplus-AG/ifc-lite/commit/8a6f8dc01860315e59a19a66b06cc000c5da2f0f), [`5c5ff9a`](https://github.com/LTplus-AG/ifc-lite/commit/5c5ff9ab166af4ef950bbf8598440c4a76fd7e08), [`a616b5f`](https://github.com/LTplus-AG/ifc-lite/commit/a616b5fccfa944565b5c9b628cb46391ace8d6ad), [`0a35847`](https://github.com/LTplus-AG/ifc-lite/commit/0a35847b386ac645712a2082f15683b23a11b317), [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29), [`6988fce`](https://github.com/LTplus-AG/ifc-lite/commit/6988fcecd12a1ac4f47701692c7df04a9bd1a2ce), [`0fc28aa`](https://github.com/LTplus-AG/ifc-lite/commit/0fc28aaa561e008341d0855542174659f38c83e7), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`696c409`](https://github.com/LTplus-AG/ifc-lite/commit/696c409348e254603d92625bf90889c78e35383b), [`3550b53`](https://github.com/LTplus-AG/ifc-lite/commit/3550b5322daba3bf69ca67b1fd93aadf35116306), [`5f5ecf4`](https://github.com/LTplus-AG/ifc-lite/commit/5f5ecf49e821c6f03dcd99c5673eb49978b32d2c)]:
  - @ifc-lite/wasm@18.0.0
  - @ifc-lite/data@7.4.0
  - @ifc-lite/ifcx@6.0.0

## 11.5.1

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.

- [#13759](https://github.com/LTplus-AG/ifc-lite/pull/13759) [`8c2f4c0`](https://github.com/LTplus-AG/ifc-lite/commit/8c2f4c046f38de478e5c902d2f0e2189e4767e40) Thanks [@louistrue](https://github.com/louistrue)! - Move the relationship extractors (`extractRelationshipsOnDemand`, `extractGroupMembersOnDemand`) into their own module. Exports and behaviour are unchanged.
- Updated dependencies [[`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`fcdc329`](https://github.com/LTplus-AG/ifc-lite/commit/fcdc329b220cce3d6478f4fea64ba51be1094e30)]:
  - @ifc-lite/data@7.3.0
  - @ifc-lite/wasm@17.1.0

## 11.5.0

### Minor Changes

- [#13606](https://github.com/LTplus-AG/ifc-lite/pull/13606) [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b) Thanks [@louistrue](https://github.com/louistrue)! - Bound IFCZIP archive metadata before JSZip materialization and inflate each entry into one validated output allocation. The default model limit stays at 4 GiB, but the ZIP reader cannot extract a single entry of 2 GiB or more.
  
  `unwrapIfcZip`, `unwrapIfcZipView`, `unwrapIfcZipWithResources`, and `parseAuto`/`parseModel` on IFCZIP input now refuse archives they used to open:
  
  - more than 4096 central-directory entries;
  - a central directory over 16 MiB, central-directory extra fields over 1 MiB in total (counting the bytes JSZip reads when a field runs past its extra-field region), or local file names over 16 MiB in total;
  - ZIP64 sizes or offsets of 4 GiB or more, which JSZip truncated and read from the wrong place.
  
  On ZIP input, `unwrapIfcZipWithResources` also throws a `RangeError` for a NaN or negative `maxModelBytes`; NaN used to mean no limit. Non-ZIP input still returns unchanged.
  
  Archives that already failed in JSZip now fail earlier with a clear message: multi-volume ZIP64 archives, ZIP64 extensible data, directory, local-header or ZIP64-record offsets of 2 GiB or more, directory entries with a ZIP64 sentinel but no usable ZIP64 field, entries of 2 GiB or more, and entries whose data does not match their declared size.
  
  An image whose data does not match its declared size, whose size metadata JSZip misread, or whose buffer cannot be allocated used to fail the whole load. It is now skipped and sets `resourcesIncomplete`, and the bytes it allocated count against the 512 MiB image budget. A DEFLATE stream error that the decompressor detects in an image still fails the archive.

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

- [#12585](https://github.com/LTplus-AG/ifc-lite/pull/12585) [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Keep an edited `IfcPropertyEnumeratedValue` an enumerated value on export, with its `EnumerationReference`, when its source enumeration holds string members and the new value is one of the enumeration's values (or joins several unambiguously), in both the TypeScript exporter and the Rust mutation-log writer. A non-string enumeration or a value outside the enumeration is still written as a single value. Only the enumeration as the source wrote it is trusted: when the same session edited that enumeration's `EnumerationValues` (or retyped or deleted it), the value is written as a single value. A member the session retyped or deleted itself is likewise written as a single value, and a value longer than 4096 characters is written as a single value rather than split. An enumeration of `IfcDescriptiveMeasure`, `IfcDate`, `IfcDateTime`, `IfcTime` or `IfcDuration` members is carried like one of labels. A string two members spell with different wrappers (`IfcLabel('ON')` and `IfcText('ON')`) is written as a single value, and a value naming any other member of that enumeration still keeps it. `MutablePropertyView.createPropertySet`, `setProperty`, and `applyMutationsBatch` now preserve optional `dataType` declarations on `CREATE_PROPERTY`, `UPDATE_PROPERTY`, and `CREATE_PROPERTY_SET` mutations so both writers agree on explicit `dataType` overrides. A property member the session renamed (its `Name`, by name or by position) is exported under its new name: an edit under its old name is a separate property and no longer replaces it, and an edit under its new name keeps its enumeration. When a renamed member and an edited property share a name, each keeps its own source unit. A regenerated set lists its rows by member, each read as the export writes it: a member the session deleted leaves it, one it named or renamed keeps its row under its new name, one it attached through `HasProperties` (an existing or a created property) stays in it, and an edited member keeps its edited class, value type and unit. A member left with no Name is no property and leaves the set. A renamed member with another edit the writer cannot spell keeps its new name in the set, so the export fails where it writes that member instead of silently leaving it out. The Rust writer now refuses an unwritable edit of a regenerated set's membership, as the TypeScript exporter does. `@ifc-lite/parser` now exports `extractPsetMemberRows`, which reads the rows of property records the caller already holds, and `ComplexPropertyBudget` so callers rebuilding property-set rows across multiple edited hosts can share one model-scoped budget. An `UPDATE_PROPERTY` mutation now records `oldDataType`, so undoing an edit restores the explicit `dataType` it replaced, in the viewer and in MCP `mutation_undo`. `MutablePropertyView.getBasePropertiesForEntity` is now public.

- [#13009](https://github.com/LTplus-AG/ifc-lite/pull/13009) [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9) Thanks [@louistrue](https://github.com/louistrue)! - Export tree-shakeable `forEachTypeId` and `sampleTypeIds` helpers from `@ifc-lite/parser`, and use them with `CompactEntityIndex.getByteRange` when reading authored coordinates for georeference checks without materializing multi-million-entry buckets.

- [#13360](https://github.com/LTplus-AG/ifc-lite/pull/13360) [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6) Thanks [@louistrue](https://github.com/louistrue)! - Add `setMaterialColorInStore` to change the surface colour of an existing `IfcMaterial` for all elements that use it. Created material attributes keep ordinary text as strings and use literal markers for STEP tokens such as `[#9](https://github.com/LTplus-AG/ifc-lite/issues/9)`. The edit survives STEP export and preserves other materials that share the original style. In `@ifc-lite/mutations`, `createEntity` (`StoreEditor.addEntity`) and `setPositionalAttribute` snapshot nested arrays and plain-object markers on write so later caller edits to retained arrays or markers cannot alias stored overlay records or bypass the attribute exposure barrier. The new `@ifc-lite/export/step-records` entry point provides `serializeStepValue`, `effectiveSourceRecord`, `effectiveCreatedRecord` and `effectiveReferencers` without loading WASM. `@ifc-lite/parser` exposes `namedMetadataValue` and `positionalMetadataValue` to decode edits.
  
  `EffectiveSourceRecord` adds an optional `unreadable?: boolean` field that is `true` when pending edits on a source record were dropped because its argument list does not scan.

- [#12949](https://github.com/LTplus-AG/ifc-lite/pull/12949) [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432) Thanks [@louistrue](https://github.com/louistrue)! - Use the same IFC2X3 georeferencing rules for edited sessions and reopened files. Preserve the site fallback for an unnamed zero conversion, read TargetCRS when the projected CRS name is absent, and refuse overflowing coordinates even when a later duplicate is finite.
  
  Preserve each untouched property record when exporting an edited set with repeated property names.
  
  An IFC2X3 update or replacement can preserve an existing unnamed CRS. Updating or replacing it with all offsets set to zero still requires a CRS name.

- [#12999](https://github.com/LTplus-AG/ifc-lite/pull/12999) [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7) Thanks [@louistrue](https://github.com/louistrue)! - Add an opt-in `lazyIndexes` parse option (default false; `WorkerParser` and `parseColumnar`). Without it every load keeps plain `Map`s exactly as before. With it, pre-pass column parses back `byType` with a lazy columnar `LazyByTypeMap`, borrow SharedArrayBuffer pre-pass columns instead of copying them, and `WorkerParser` requests the `columns-by-type-v1` worker transport, whose on-demand relationship maps arrive as CSR-packed `LazyPackedIdListMap`s. A `keys()` + `get(type)` walk over a `LazyByTypeMap` costs O(entities), not types x entities. Also forward optional pre-interned `typeIndices`/`typeStrings` on `WorkerParser.setEntityIndex`, and avoid eager `byType` bucket materialization in data, SDK, create, and viewer readers.

- [#13351](https://github.com/LTplus-AG/ifc-lite/pull/13351) [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c) Thanks [@louistrue](https://github.com/louistrue)! - List definitions can opt into ordered layer rows or material component schedules. Single materials, lists, profiles and constituents retain the source element for selection. The parser reads direct assignments, tapered profile endpoints and explicit constituent widths from matching layer quantities.

- [#13351](https://github.com/LTplus-AG/ifc-lite/pull/13351) [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c) Thanks [@louistrue](https://github.com/louistrue)! - Server-backed schedules now read directly assigned layers, profiles and constituents, profile references and both taper endpoints, matching the browser reader.

- [#12975](https://github.com/LTplus-AG/ifc-lite/pull/12975) [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10) Thanks [@louistrue](https://github.com/louistrue)! - Prepare data, parser, and renderer foundations for zero-copy instant model re-open:
  
  - `@ifc-lite/data`: build `EntityTable` lookup indexes lazily and binary-search sorted `expressId` columns on cache/OPFS rehydration.
  - `@ifc-lite/parser`: add opt-in `directLazyLookup: true` on `attachDataStoreAccessors` to resolve single-entity `getProperties`/`getQuantities` via `RelationshipType.DefinesByProperties` when on-demand maps are lazy and unmaterialized (O(degree) for single-set entities; multi-set ordering lazily caches `byType` ranks once per store).
  - `@ifc-lite/renderer`: extend finished-scene snapshots (revision 6) with optional compact GPU pages + LOD1 buffers, zero-copy `Uint8Array` subview decoding, `sceneSnapshotPolicyCompatible` (`f32` snapshot adoption on quantized renderers), `Picker.waitLanesReady()` for immediate lane picking after snapshot adoption, pristine-capture preservation across `requantizeEarlyBatches`, and `queue.writeTexture` upload for `SymbolicTextAtlas`.

- [#13008](https://github.com/LTplus-AG/ifc-lite/pull/13008) [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d) Thanks [@louistrue](https://github.com/louistrue)! - Support parsing block-compressed `IfcSourceBytes` / `IfcSourceTransfer` directly in `ColumnarParser`, `IfcParser`, and `WorkerParser`, add LZ4 raw block decoding (`storedMask === 2`) to `BlockStore`, and order non-resident `on-demand-georeferencing` property-set scans by byte offset.

- [#12604](https://github.com/LTplus-AG/ifc-lite/pull/12604) [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Export `inferMapUnitScaleFromLabel` and `CONVERSION_BASED_UNIT_FACTORS`, so writers checking `ePSet_ProjectedCRS.MapUnit` labels and named conversion-based project length units share the same tables as the parser.

- [#13363](https://github.com/LTplus-AG/ifc-lite/pull/13363) [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a) Thanks [@louistrue](https://github.com/louistrue)! - Add `extractMaterialVolumes` to split an element's measured volume across material members in source order. Repeated layers stay separate, and each share reports its fraction, allocation method and volume in cubic metres.

### Patch Changes

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13113](https://github.com/LTplus-AG/ifc-lite/pull/13113) [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434) Thanks [@louistrue](https://github.com/louistrue)! - `extractAllEntityAttributes` now names IFC4 and IFC4X3 attributes in the model's own schema. On IFC4X3 files, `IfcAnnotation.PredefinedType` and the other IFC4X3-only slots on classes IFC4 also has were dropped, and renamed slots (`IfcProperty.Specification`) came back under their IFC4 names. Model-diff data hashes of the affected IFC4X3 entities change accordingly. Classes the model's schema lacks still fall back to the bundled schema union.

- [#13592](https://github.com/LTplus-AG/ifc-lite/pull/13592) [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.

- [#13249](https://github.com/LTplus-AG/ifc-lite/pull/13249) [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd) Thanks [@louistrue](https://github.com/louistrue)! - Emit only referenced `types`, `enums`, and `selects` imports in generated `entities.ts`, reference all imported symbols in generated `test-compile.ts`, remove the dead `_generateGeometryCategories_removed` function from `rust-generator.ts`, and regenerate the committed schema outputs.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#13119](https://github.com/LTplus-AG/ifc-lite/pull/13119) [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b) Thanks [@louistrue](https://github.com/louistrue)! - `extractAllEntityAttributes` names IFC2X3 records in the IFC2X3 layout. Classes where IFC4 inserted attributes read under the wrong names before: an IFC2X3 `IfcTask` reported its status as `LongDescription` and its work method as `Status`. Slots IFC4 renamed in place now carry their IFC2X3 names (`ItemReference`, `NumberOfRiser`, `TaskId`, ...), as IDS attribute facets on IFC2X3 files expect. The IFC2X3 slots that hold what IFC4 calls `PredefinedType` (`ShapeType` on roofs, stairs and ramps, `InteriorOrExteriorSpace`, proxy `CompositionType`, `OperationType`, `WorkControlType`, `ProcedureType`, `DistributionPointFunction`) are also reported as `PredefinedType`, so lens filters and IDS predefined-type checks keep matching. Slots that only sat where IFC4 has `PredefinedType` (e.g. `IfcReinforcingBar.BarRole`, `IfcInventory.InventoryType`) no longer report as one, and `IfcCostSchedule` reads its real `PredefinedType`; model-diff data hashes of those IFC2X3 entities change accordingly.

- [#13600](https://github.com/LTplus-AG/ifc-lite/pull/13600) [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `compact-entity-index`, `data-store-transport`, and `material-resolver` under the 400-line ceiling.

- [#13603](https://github.com/LTplus-AG/ifc-lite/pull/13603) [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `source-bytes` contract types and utilities into a leaf sibling module under the 400-line ceiling.

- [#13706](https://github.com/LTplus-AG/ifc-lite/pull/13706) [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e) Thanks [@louistrue](https://github.com/louistrue)! - Read relationships and attributes correctly when a comment in a record head holds a `(`, as in `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) /* ( */ = IFCRELDEFINESBYPROPERTIES(...)`. The byte readers took the first `(` as the start of the argument list, so such a relationship got no edges (its property sets were missing) and GlobalId, Name and Representation reads landed on the wrong attribute.

- [#13725](https://github.com/LTplus-AG/ifc-lite/pull/13725) [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50) Thanks [@louistrue](https://github.com/louistrue)! - Read past comments in a record head (`[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) /* ( */ = IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = /* c */ IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = IFCX /* ( */ (...)`) in six more readers that took the first `(` or the bytes after `=` ([#13707](https://github.com/LTplus-AG/ifc-lite/issues/13707)): the parser's pre-pass type reader (`buildEntityRefsFromIndex`), the SDK's dangling-reference check, the export's opening propagation for hidden walls, `findOuterArgs` (unit rescaling), `parseStepAttributeToken` (merge), and the Rust leading-GlobalId readers. Before, a comment in the head could type a record as `/*`, report a `#N` inside the comment as a dangling reference, drop the openings of a hidden wall, or read a GlobalId-shaped string in the comment as the record's GlobalId. `@ifc-lite/export` now exports `stepArgumentListOpenInBytes`.

- [#13602](https://github.com/LTplus-AG/ifc-lite/pull/13602) [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61) Thanks [@louistrue](https://github.com/louistrue)! - Accept STEP comments on either side of an entity's `=` ([#13370](https://github.com/LTplus-AG/ifc-lite/issues/13370)). `EntityExtractor` accepts them, the export passes that read record heads (map units, vertical datum, style flattening, structural axes and diagnostics, internal property-set ids) now read heads through `step-record-frame`, `stepRecordFrame`, `frameArgs`, `literalClosedCleanly` and `skipStepTrivia` are exported so the viewer shares the same STEP record framing rules, and the viewer's schedule splice uses the shared ASCII-only `STEP_TRIVIA`, so a commented record such as `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5) /* c */=IFCWALL(...)` is no longer skipped. Rust and TypeScript share accept and reject vectors for these cases.

- [#13357](https://github.com/LTplus-AG/ifc-lite/pull/13357) [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f) Thanks [@louistrue](https://github.com/louistrue)! - Add `addRelConnectsElementsToStore`, which writes an `IfcRelConnectsElements` between two existing elements and refuses when the pair is already connected in either direction (including by `IfcRelConnectsPathElements` or `IfcRelConnectsWithRealizingElements`). `@ifc-lite/export` exposes `serializeStepValue`, `StoreEditor.isForStore` checks that a store belongs to an editor, and overlay snapshots now restore literal STEP strings in entity attributes.
  
  `EntityExtractor` accepts STEP comments on either side of `=` in an entity record.

- [#13362](https://github.com/LTplus-AG/ifc-lite/pull/13362) [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321) Thanks [@louistrue](https://github.com/louistrue)! - Rename property sets and properties or move properties between sets with `MutablePropertyView.renameProperty` and `ifc-lite mutate --rename`. Use `MutablePropertyView.propertyPathStatus` to check which owners have the source before renaming. Each selection can be undone in one step. The TypeScript `StepExporter` preserves source property records for renames and leaves unselected owners of shared sets unchanged, while the native Rust `step_log` writer refuses logs with rename history as `Unsupported`.
- Updated dependencies [[`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`3414034`](https://github.com/LTplus-AG/ifc-lite/commit/34140348e828c38d8953771956d56e002cf933c0), [`f97ea34`](https://github.com/LTplus-AG/ifc-lite/commit/f97ea3441870a86392d1376063eb88001b5fb7a3), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`80f0a39`](https://github.com/LTplus-AG/ifc-lite/commit/80f0a39a437326acdfb77f19553a93d0d0180682), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad), [`8465c33`](https://github.com/LTplus-AG/ifc-lite/commit/8465c335b4a17ff54a80ffef4696e7c41a1132c8), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`7e6b50a`](https://github.com/LTplus-AG/ifc-lite/commit/7e6b50a0f4d5b2c124fc7c6b9961c1fb88fe999b), [`80872e8`](https://github.com/LTplus-AG/ifc-lite/commit/80872e8cd26d5deb43c7cd66d82ec13ffcecf8cb), [`960c166`](https://github.com/LTplus-AG/ifc-lite/commit/960c166be61401b1cf72e158719116ac86f3ecd6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`f5e4ccc`](https://github.com/LTplus-AG/ifc-lite/commit/f5e4ccc449ec74332cd4cd05e29979882dab5982), [`140a715`](https://github.com/LTplus-AG/ifc-lite/commit/140a7154484e187ccf91dcd71dcb4d216a65c011), [`0e81087`](https://github.com/LTplus-AG/ifc-lite/commit/0e81087a2068c683a4f2e716d156d11ad76c1ff9), [`9ab8730`](https://github.com/LTplus-AG/ifc-lite/commit/9ab87304a3a72e06cd6be5959408aba342b2dd7b), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e), [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47), [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609), [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213), [`4bf465e`](https://github.com/LTplus-AG/ifc-lite/commit/4bf465eb86c1f572ea93063cbbb5637b321d2c9a), [`6efea2d`](https://github.com/LTplus-AG/ifc-lite/commit/6efea2ddc17dc679b7dc365c09a2ac41a0bd3f72), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`08ca21d`](https://github.com/LTplus-AG/ifc-lite/commit/08ca21d119cb93d26516d854367f03f339f8ce04), [`9ce555c`](https://github.com/LTplus-AG/ifc-lite/commit/9ce555c823bff035e286d2e70847c715db5ba26a), [`313e2c4`](https://github.com/LTplus-AG/ifc-lite/commit/313e2c43aef7194cf71d3af8418fbdde25010b16), [`5d0dac3`](https://github.com/LTplus-AG/ifc-lite/commit/5d0dac3c6fb74b97c873fe82a1ef522e1c61d040), [`f2e7911`](https://github.com/LTplus-AG/ifc-lite/commit/f2e7911a34cf3d905f7628766aa192ce5e6d54cd), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb), [`147bdb2`](https://github.com/LTplus-AG/ifc-lite/commit/147bdb28d5468bd1114b9f0da4b0a7456ea919b0), [`5f3c901`](https://github.com/LTplus-AG/ifc-lite/commit/5f3c9012a0e495a96698c142ff3d19bd62ab209d), [`dd649a8`](https://github.com/LTplus-AG/ifc-lite/commit/dd649a8092dd7ecca37985368ced162667cefda4), [`01da177`](https://github.com/LTplus-AG/ifc-lite/commit/01da177ee0df416b95ee027bfaca08b6925230e4), [`4cd1427`](https://github.com/LTplus-AG/ifc-lite/commit/4cd1427c4cb8deed2da5ede2d40b356351a976be), [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07), [`b78fbdf`](https://github.com/LTplus-AG/ifc-lite/commit/b78fbdffdb7ab1b62bbc8fb4b33d5a168db96ea9)]:
  - @ifc-lite/wasm@17.0.0
  - @ifc-lite/ifcx@5.0.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/wasm-lifecycle@0.3.1
  - @ifc-lite/load-trace@0.4.1
  - @ifc-lite/encoding@2.5.1

## 11.4.3

### Patch Changes

- [#12708](https://github.com/LTplus-AG/ifc-lite/pull/12708) [`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419) Thanks [@louistrue](https://github.com/louistrue)! - A file whose only georeference is an `ePSet_ProjectedCRS` property set, with no `ePSet_MapConversion`, `ePSet_MapConversionScaled` or `ePSet_RigidOperation`, now reads back as that CRS (name, datum and map unit) with no placement, as an `IfcProjectedCRS` without an `IfcMapConversion` does ([#12665](https://github.com/LTplus-AG/ifc-lite/issues/12665)). The TypeScript and Rust readers agree, and `bim.georef.get()` on an edited IFC2X3 model says the same. Such a file no longer falls back to the IfcSite location, as with a lone `IfcProjectedCRS`. A blank `ePSet_ProjectedCRS` Name now counts as no name in TypeScript, as it already did in Rust: alone it declares nothing, and beside an operation set the operation's `TargetCRS` names the CRS.
- Updated dependencies [[`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`dbad45b`](https://github.com/LTplus-AG/ifc-lite/commit/dbad45bbd8fdbb873722ddfc760528a5655ebc32), [`94d4861`](https://github.com/LTplus-AG/ifc-lite/commit/94d48617f9f29998f77c783cba8f48d812dbb603), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3)]:
  - @ifc-lite/wasm@16.0.0
  - @ifc-lite/ifcx@4.8.1

## 11.4.2

### Patch Changes

- [#12596](https://github.com/LTplus-AG/ifc-lite/pull/12596) [`bf4887c`](https://github.com/LTplus-AG/ifc-lite/commit/bf4887ccd151213a9e6d08e24f3a6fb3fde71dc7) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A property inside a material property set (`IfcMaterialProperties`, `IfcExtendedMaterialProperties`) that declares its own `Unit` now reports `unit`, `unitSiScale` and `unitSiOffset`, as a property in an ordinary property set does. IDS therefore compares such a value in its own unit instead of the project unit. Properties without an own unit are returned unchanged.

## 11.4.1

### Patch Changes

- [#12421](https://github.com/LTplus-AG/ifc-lite/pull/12421) [`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac) Thanks [@louistrue](https://github.com/louistrue)! - Read the custom CRS definition from ePSet_ProjectedCRS.Description when its Name is WKT, so IFC2X3 models using the IfcOpenShell convention can be placed in World View.
- Updated dependencies [[`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`63b0cef`](https://github.com/LTplus-AG/ifc-lite/commit/63b0cef669d38ea692e49db9d21bd16734caa2c3), [`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2), [`1c7b954`](https://github.com/LTplus-AG/ifc-lite/commit/1c7b95444303cbab253d893201c8d0420d9effa0), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767)]:
  - @ifc-lite/wasm@15.0.0
  - @ifc-lite/ifcx@4.8.0

## 11.4.0

### Minor Changes

- [#12295](https://github.com/LTplus-AG/ifc-lite/pull/12295) [`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing now reads the IFC4X3 coordinate operations carried as property sets in IFC2x3 and IFC4 files: `ePset_MapConversionScaled`, `ePset_RigidOperation` and `ePset_GeographicCRS` (any casing), with the entity attribute names as property names. They are read after the IFC4 entities, where `ePset_MapConversion` already was.
  
  - `ePset_MapConversionScaled` places the model like `IfcMapConversionScaled`, FactorX/Y/Z included. Beside an `ePset_MapConversion` it supplies the factors, and `ePset_MapConversion` wins where both name a property.
  - `ePset_RigidOperation` (FirstCoordinate, SecondCoordinate, Height) is a pure translation, like `IfcRigidOperation`. It is refused in the same cases: mixed or untyped coordinates, plane angles without a geographic CRS, lengths against one, or an angle unit that cannot be resolved. The viewer shows it read-only.
  - `ePset_GeographicCRS` declares a lon/lat CRS. Plane-angle coordinates use its `AngleUnit` label (DEGREE, RADIAN, GRAD), else the project's plane-angle unit.
  
  All three report the `ePSetMapConversion` source, so their offsets are read in the project length unit as before. FactorX/Y/Z are now also read from an `ePset_MapConversion` that carries them, and refuse the placement when out of range, like its other members.
  
  An `ePset_RigidOperation` is treated like an `IfcRigidOperation` downstream: the SDK's `bim.georef.get()` reports it as `RigidOperation` and `update` refuses it, georef-check labels it (and an `ePset_GeographicCRS`) as the rigid operation and geographic CRS it carries, and `ifc-lite site-context` refuses it as no map conversion. `bim.georef` counts the three new sets as convention sets when the reader uses them: `update` refuses while one is present (it does not edit them), and `remove` and `set` with `replace` delete every convention copy and list it. While one is present, a property edit makes `get()` report the file's own reading as `untrusted`, with a map unit no write carries. A set the reader ignores (an `ePset_GeographicCRS` beside an `ePset_ProjectedCRS`) neither georeferences the model nor blocks a write.
  
  A normalized merge (`unitReconciliation: 'normalize'`) keeps an `ePset_RigidOperation` model where it was: its coordinates stay as written when the CRS set names a MapUnit, and are rescaled as project lengths otherwise.

### Patch Changes

- Updated dependencies [[`141b44e`](https://github.com/LTplus-AG/ifc-lite/commit/141b44e8f10dd84c0f07c04266c640c6f4d3b1a3), [`0668e66`](https://github.com/LTplus-AG/ifc-lite/commit/0668e66165a5913d6e321b5c56d8905814645f6e), [`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b)]:
  - @ifc-lite/wasm@14.3.0

## 11.3.0

### Minor Changes

- [#12230](https://github.com/LTplus-AG/ifc-lite/pull/12230) [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44) Thanks [@louistrue](https://github.com/louistrue)! - A STEP file whose DATA section has content but no record the parser can read is now refused instead of loading as an empty model. `parseModel` (and so the SDK's `openModel`) and `parseAuto`'s STEP branch throw `IfcInputError` with code `MISSING_DATA`, and the new `assertParsedEntities(store, bytes, label)` applies the same rule to a store from the tolerant `IfcParser.parseColumnar`. The CLI loader uses it, so every command that loads a model (`info`, `query`, `export`, …) now exits 1 with the reason on a file whose DATA section is only `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=garbage;` or a stray line, instead of printing `Entities: 0`; `check` and `delivery` report it as an error entry. A store with no entity from a file that has no `END-ISO-10303-21;` terminator is refused as `TRUNCATED_STEP`, the code `parseModel` gives it, so `parseAuto` and `delivery` no longer accept a file cut off inside DATA as empty. An empty DATA section (only whitespace or comments, as a delta export with no changes writes) still loads as an empty model. `oci push`, which checks the envelope without parsing, and the MCP recovery loader are unchanged.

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
- Updated dependencies [[`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314), [`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6), [`f961878`](https://github.com/LTplus-AG/ifc-lite/commit/f96187893032cea9f8dd5ff9e4d05d64f742dae8), [`8fc9e9f`](https://github.com/LTplus-AG/ifc-lite/commit/8fc9e9ff3efeb1a5aa2f4929211afadeeaa9ba71), [`dc1dafb`](https://github.com/LTplus-AG/ifc-lite/commit/dc1dafbba863b4f4894645741c4e78b44a6b7baf), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1), [`f87680d`](https://github.com/LTplus-AG/ifc-lite/commit/f87680dd8d2b8784811bdf532a525232d8de9895), [`8a195ae`](https://github.com/LTplus-AG/ifc-lite/commit/8a195ae3c5839a8ed7aec300fe168032c8088488)]:
  - @ifc-lite/ifcx@4.7.2
  - @ifc-lite/wasm@14.2.0
  - @ifc-lite/data@7.2.0

## 11.2.0

### Minor Changes

- [#12080](https://github.com/LTplus-AG/ifc-lite/pull/12080) [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242) Thanks [@louistrue](https://github.com/louistrue)! - Files declaring an IFC 4.4 draft schema (`IFC4X4_DEV_*`, `IFC4X4_PREVIEW_*`)
  now read as IFC4X3, the family 4.4 extends, instead of IFC4. TS and Rust share
  the rule and its parity vectors. The parser reports a `schema:` diagnostic for
  such files (a warning in the CLI), and re-export without conversion keeps the
  original `FILE_SCHEMA` token. An IDS `ifcVersion` spelled that way maps the
  same way. `schemaFromIdentifier` is now exported from `@ifc-lite/parser`.

### Patch Changes

- Updated dependencies [[`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242), [`f5813dd`](https://github.com/LTplus-AG/ifc-lite/commit/f5813ddc520d451ac9f8bf55d586ae4c6826fd8b), [`7ed3cef`](https://github.com/LTplus-AG/ifc-lite/commit/7ed3cef12e318236109543c00a69cd791cc4684e), [`b2cf69d`](https://github.com/LTplus-AG/ifc-lite/commit/b2cf69d832a8ee2d4bc2b138d979d4ab031a4953), [`4765d03`](https://github.com/LTplus-AG/ifc-lite/commit/4765d03cb2489488aeb7b633090b8c3c47e8cf6b)]:
  - @ifc-lite/encoding@2.5.0
  - @ifc-lite/wasm@14.1.0

## 11.1.1

### Patch Changes

- [#11230](https://github.com/LTplus-AG/ifc-lite/pull/11230) [`136e57c`](https://github.com/LTplus-AG/ifc-lite/commit/136e57c5344406699a0ae715cf34ecf1b85c4c37) Thanks [@louistrue](https://github.com/louistrue)! - IDS attribute facets can now find `GlobalId` through patterns and enumerations, and check the presence of `OwnerHistory`, `ObjectPlacement`, and `Representation` on parsed and newly created entities. The parser's `extractAllEntityAttributes` accepts `{ includeDisplaySkipped: true }` to include populated attributes that the default display extraction omits. ([#10543](https://github.com/LTplus-AG/ifc-lite/issues/10543))

- [#11933](https://github.com/LTplus-AG/ifc-lite/pull/11933) [`82ec67a`](https://github.com/LTplus-AG/ifc-lite/commit/82ec67a330192ed20395dedfbf3496a7e4d00fab) Thanks [@louistrue](https://github.com/louistrue)! - `WorkerParser.parseColumnar` now honours the per-call `workerUrl` option. It was
  declared on `WorkerParserOptions` but never read, so the call spawned the default
  bundled (or spare) worker instead. A per-call URL takes precedence over the
  constructor's `workerUrl`.

## 11.1.0

### Minor Changes

- [#11621](https://github.com/LTplus-AG/ifc-lite/pull/11621) [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41) Thanks [@louistrue](https://github.com/louistrue)! - Load IFCX files and trusted OCI model references in MCP. Share the IFCX tabular-store adapter with the viewer and the OCI model client with the CLI.

- [#11583](https://github.com/LTplus-AG/ifc-lite/pull/11583) [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f) Thanks [@louistrue](https://github.com/louistrue)! - MCP: add `model_merge`, `model_convert`, `model_extract`, `model_anonymize`, `model_simplify` and `model_lod`, the CLI's model transforms. Each writes to `file_path` (replacing a file already there, never a loaded model's source) and declares a title, annotations and an `outputSchema`; tools can now declare `outputSchema` in `tools/list`.
  
  `@ifc-lite/export` now holds the raw STEP subset engine behind `ifc-lite extract-entities` (`parseStep`, `selectSubsetSeeds`, `buildSubset`, `serializeSubset`, and `SubsetSelectionError` for selectors that match nothing), so the CLI and MCP share one implementation.
  
  `ifc-lite extract-entities --storey` now matches the storey's decoded Name exactly, then its LongName (doubled quotes, `\X2\` escapes and raw UTF-8 included), instead of any quoted text in the record, refuses a name two storeys share, reads a bare number that is no storey id as a name, and selects the storey plus its elements by spatial ownership: contained in it or in a space it aggregates (openings and assembly parts follow their host), with the placement chain deciding only for elements no storey owns. Elements assigned to one storey stay with that storey even if another storey shares its placement. Unassigned elements can match both.
  
  The subset parser treats `/* */` comments as trivia (between records, inside records and around references), finds `DATA;` outside header strings, and reads a record that follows `DATA;` on the same line. Void, fill and projection relations are kept with their host.
  
  The parser exports `detectSchemaVersion` for header-based schema resolution without a full parse. CLI extraction uses this resolver for subtype and placement selection.

### Patch Changes

- [#11691](https://github.com/LTplus-AG/ifc-lite/pull/11691) [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be) Thanks [@louistrue](https://github.com/louistrue)! - `quantitySiScale` now scales an `IfcQuantityWeight` or `IfcQuantityTime` without its own `Unit` by the project's `MASSUNIT`/`TIMEUNIT`. It returned `1` for both, so a value in a tonne or minute project was read as kilograms or seconds when converted to SI, compared across files, or re-expressed in project units for lists ([#11469](https://github.com/LTplus-AG/ifc-lite/issues/11469)).

- [#11593](https://github.com/LTplus-AG/ifc-lite/pull/11593) [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7) Thanks [@louistrue](https://github.com/louistrue)! - Allow strict project unit reads from saved IFC data when no mutation view is active.

- [#11490](https://github.com/LTplus-AG/ifc-lite/pull/11490) [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `spatialHierarchy.elementToStorey` now names the storey of an element contained in an `IfcSpace` (or `IfcSpatialZone`) that the storey aggregates, and of that element's aggregated parts. Before, only elements the storey contained directly were mapped, so the same element had a storey after an edit and none on the parsed model.
  
  The server's Rust data model (`element_to_storey` in `ifc-lite-processing`) applies the same rule, so server-parsed models answer the same: direct storey containment still wins, and a space reached through another space counts. An element reached through spaces on more than one storey (a malformed file) goes to the lowest storey express id on both paths, and the server now also maps the aggregated parts of a directly contained element to its storey, as the parser already did. In `@ifc-lite/rules`, the `storey in` prefilter used by AND queries now holds every element `elementToStorey` puts on the storey, so AND and OR return the same elements.

- [#11633](https://github.com/LTplus-AG/ifc-lite/pull/11633) [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90) Thanks [@louistrue](https://github.com/louistrue)! - Loading a saved IFC file with `IfcProject.UnitsInContext` set to `$` now uses SI defaults in both source and view-backed reads. Explicitly clearing the assignment during editing keeps the unit context unavailable until the saved file is reopened or units are reassigned.
- Updated dependencies [[`cfbec1d`](https://github.com/LTplus-AG/ifc-lite/commit/cfbec1d35a0e4b8d732b4250e6f75bfe4a5117a7), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`74b0c13`](https://github.com/LTplus-AG/ifc-lite/commit/74b0c13f5ee7c94c991b14c3f649c0a76d28f7a6), [`80cf23b`](https://github.com/LTplus-AG/ifc-lite/commit/80cf23b6d390effcd2abc25ec67d5d71212499c0), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16)]:
  - @ifc-lite/wasm@14.0.0
  - @ifc-lite/data@7.1.0

## 11.0.1

### Patch Changes

- [#11488](https://github.com/LTplus-AG/ifc-lite/pull/11488) [`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Material sets whose members are `IfcMaterialLayerWithOffsets` or `IfcMaterialProfileWithOffsets` (IFC4 subtypes of `IfcMaterialLayer` / `IfcMaterialProfile`) now resolve their members. Previously the exact-name member test dropped every such layer or profile, so the set came back empty and flagged unresolved, losing thickness and material.
- Updated dependencies [[`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c), [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa), [`a9483ae`](https://github.com/LTplus-AG/ifc-lite/commit/a9483ae86580d34d0cdc3cc1f67484736a7c1a8a), [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e), [`bc0ed4e`](https://github.com/LTplus-AG/ifc-lite/commit/bc0ed4ea86766bd88806f4f1bc448591bde74613), [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b), [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11), [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a)]:
  - @ifc-lite/wasm@13.1.0

## 11.0.0

### Major Changes

- [#10382](https://github.com/LTplus-AG/ifc-lite/pull/10382) [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b) Thanks [@louistrue](https://github.com/louistrue)! - Read and write georeferencing from the SDK, the CLI and the MCP server.
  
  - SDK: `bim.georef.get/set/update/remove` on headless contexts, plus `readGeoreferencing(store)`. Each write is one undo step: `mutation_undo` takes a whole write back, never part of one, and `get()` reports what the export contains, or says it cannot: when a generic edit (a positional attribute, a re-pointed `MapUnit` or conversion reference, an edited unit record, a retyped or second conversion record created through the store API) changes something the state is read from that `get()` does not interpret, `get().untrusted` lists why, a same-name unit is not carried, `update` refuses with `UNSUPPORTED_RECORD`, and a record created through the generic API blocks `set`/`update`/`remove` until it is deleted. IFC4/IFC4X3 write `IfcProjectedCRS` + `IfcMapConversion` (IFC4X3 with FactorX/Y/Z: `IfcMapConversionScaled`) through the exporter's existing georeferencing writer; IFC2X3 writes the `ePSet_MapConversion` / `ePSet_ProjectedCRS` property sets. Writes fail closed with a `GeoreferencingError` naming the missing input: no CRS, map unit, scale or factor is guessed, a model without a representation context (IFC2X3: IfcSite) is refused, an existing georeferencing is replaced only with `replace: true`, contradicting values are refused, and unknown keys are refused by `set` and `update` alike. A map unit is carried from an existing same-named CRS only when the reader resolved it. FactorX/Y/Z are accepted only for FILE_SCHEMA `IFC4X3` / `IFC4X3_ADD2` (not the IFC4X3 release candidates). `bim.export.ifc` throws when the exporter could write the session's georeferencing only in part. On IFC2X3, `Description` is written as IfcText and a CRS rename carries `ePSet_MapConversion.TargetCRS` along.
  - CLI: `ifc-lite georef show|set|update|remove`; `info` reports the model's georeferencing.
  - MCP: `georeferencing_write`; `georeferencing` now also returns the SDK shape as `georef`, including unsaved session writes.
  - Export: `StepExporter` writes `IfcMapConversionScaled` when all three factors are requested and the output FILE_SCHEMA declares it (`IFC4X3` / `IFC4X3_ADD2`; otherwise a plain `IfcMapConversion` and a warning), and edits FactorX/Y/Z on an existing scaled conversion (Rust mutation-log writer in parity). New: `isExpressibleMapUnit`, `declaresMapConversionScaled`, and `stats.georeferencingWarnings` (the warnings of the georeferencing phase).
  - Parser: the on-demand georeferencing reader now resolves a conversion-based MapUnit through its IfcMeasureWithUnit, so `US SURVEY FOOT` (as ifc-lite itself writes it) no longer reads back as METRE. `ProjectedCRS.mapUnitResolved` (new, optional) says whether `mapUnit` was read or is the METRE default for a unit the reader could not resolve, and an `IfcConversionBasedUnitWithOffset` MapUnit with a zero offset now resolves like its supertype (the Rust reader too).
  - Export: a georeferencing request that carries no plan (the viewer's own edits) and is incomplete (a new `IfcProjectedCRS` with no position, or a position missing Eastings, Northings or OrthogonalHeight) is refused with an error, in the TypeScript and the Rust writer. The viewer shows it as an export failure. A planned request (SDK, CLI, MCP) keeps the warning.
  
  Compatibility: the export package takes a major bump because incomplete new map-conversion requests now fail instead of fabricating zero coordinates. Callers creating a conversion must provide Eastings, Northings and OrthogonalHeight. The parser takes a conservative major bump because resolving FOOT, US SURVEY FOOT, zero-offset conversion-based units and their declared measure scale corrects the existing IFC unit-reading contract but changes returned unit/scale values for previously misread files; no exported name or input shape is removed. Callers must use the returned unit and scale rather than rely on the former incorrect METRE fallback for resolvable units.
  
  WASM compatibility: the public `exportStep` binding now throws when an unplanned new georeferencing request lacks a complete position, matching the TypeScript exporter refusal instead of returning bytes with fabricated zero coordinates. The WASM package therefore also takes a major bump.

### Minor Changes

- [#10673](https://github.com/LTplus-AG/ifc-lite/pull/10673) [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c) Thanks [@louistrue](https://github.com/louistrue)! - Report which linked curve members the structural movement and axis-drift rules compared ([#10640](https://github.com/LTplus-AG/ifc-lite/issues/10640)). `structuralConsistencyReport(store, options)` returns the issues plus `coverage`: the linked curve member count and each skipped member with its reason per rule. `ifc-lite validate` reports skipped members as `structural-unchecked-member`, in text and JSON. The viewer's analysis model check lists them from the same report, with one row per member and all applicable reasons.

### Patch Changes

- [#10530](https://github.com/LTplus-AG/ifc-lite/pull/10530) [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44) Thanks [@louistrue](https://github.com/louistrue)! - Read standalone IFC4 and IFC4X3 surface reinforcement results and preserve their ordered reinforcement measures. Expose the collection and list fields in the SDK types. Show the stored values and units on the structural properties card, including results referenced by load configurations.
- Updated dependencies [[`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef), [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c), [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97), [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6), [`90889b7`](https://github.com/LTplus-AG/ifc-lite/commit/90889b75e6e7063c2a120ee1eacdcb9a5aa863cd), [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035), [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967), [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81), [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74), [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974), [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca)]:
  - @ifc-lite/wasm@13.0.0
  - @ifc-lite/ifcx@4.7.1

## 10.0.0

### Major Changes

- [#9461](https://github.com/LTplus-AG/ifc-lite/pull/9461) [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c) Thanks [@louistrue](https://github.com/louistrue)! - Typed STEP attribute markers also accept positive integer arrays for `IfcLineIndex` and `IfcArcIndex`, preserving IFC4 indexed-polycurve segments when copying a file element with its own shape. Invalid segment aggregates refuse export.
  
  Breaking type change: code reading `value.typed.value` must now narrow arrays before treating the payload as a scalar. For scalar-only consumers, use `!Array.isArray(value.typed.value)` before reading it as `string | number | boolean`.

- [#9666](https://github.com/LTplus-AG/ifc-lite/pull/9666) [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180) Thanks [@louistrue](https://github.com/louistrue)! - Structural extraction now reads more of the analysis domain across IFC2X3, IFC4 and IFC4X3:
  
  - Physical-to-analytical links (`IfcRelAssignsToProduct` in either direction, IFC2X3 `IfcRelConnectsStructuralElement`) as `physicalElementIds` per member and connection. Only `IfcElement` ends count, so a storey, grid, annotation or `IfcProxy` is not reported as the analysed element.
  - Each `IfcRelConnectsStructuralMember` / `IfcRelConnectsWithEccentricity` with its `AppliedCondition`, `AdditionalConditions`, `SupportedLength`, `ConditionCoordinateSystem` and point eccentricity.
  - Member and curve-connection `Axis` (IFC4X3 `AxisDirection`), point-connection `ConditionCoordinateSystem`, and activity `ProjectedOrTrue`.
  
  Breaking for IFC2X3 files: attribute positions and names now come from the file's own schema, so component keys use the IFC2X3 EXPRESS names (`LinearStiffnessX` instead of `TranslationalStiffnessX`, `DeltaT_Constant` instead of `DeltaTConstant`), and previously dropped `IfcStructuralLinearActionVarying` loads are now read. Session-deleted records referenced by a structural relation no longer read back from the source file.

### Minor Changes

- [#9843](https://github.com/LTplus-AG/ifc-lite/pull/9843) [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0) Thanks [@louistrue](https://github.com/louistrue)! - Expose analysis-model placement references, IFC2X3 action cause and varying-load references, and varying surface-member thickness stations from structural extraction.

- [#9774](https://github.com/LTplus-AG/ifc-lite/pull/9774) [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32) Thanks [@louistrue](https://github.com/louistrue)! - Derive a structural analysis model from the physical one ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Beams, columns and members become curve members on their axis; slabs and walls become surface members on their mid-plane; member ends within a tolerance (default 0.05 m) share a node; a free member end moves along its own axis to meet another member's axis within a reach (default half that member's section plus the tolerance), and a member met in its interior is split, so beam-column joints on centroid axes become shared nodes; the report lists every moved end and every free end; footings and piles carry supports, or the nodes at the lowest level of the whole load-bearing structure do when no footing exists, flagged as guessed. Every member and node is linked to its physical element with `IfcRelAssignsToProduct`, and elements that already have a structural counterpart are skipped, so a second run writes nothing. `@ifc-lite/create` exports the three steps (`readStructuralDerivationFacts`, `planStructuralDerivation`, `applyStructuralDerivation`); `bim.store.planStructuralDerivation` and `bim.store.deriveStructuralAnalysisModel` are wired in the headless backend (`ifc-lite eval` and `run` scripts); the CLI adds `ifc-lite derive-structural`. A model that already has an analysis model is refused unless `whenAnalysisModelExists: 'add'` (CLI `--analysis-model-exists add`) derives the missing members into a new one. The plan carries that refusal (`plan.refusal`), so a caller can report it before applying. Apply checks the whole plan before its first write and writes in one atomic edit, so a refused plan writes nothing. Works on IFC2X3, IFC4 and IFC4X3. `@ifc-lite/parser` exports `effectiveStructuralView(store, view)`, the one adapter from an editable overlay to the structural read model, now shared by the viewer and the derivation. It also exports `effectiveStoreyResolver(store, context)`, which resolves the storeys of many products under one set of session edits without rebuilding the edited parent maps per product.

- [#9977](https://github.com/LTplus-AG/ifc-lite/pull/9977) [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5) Thanks [@louistrue](https://github.com/louistrue)! - `detectFormat` now returns `'3dm'` for a Rhino archive, read from the 24-byte header magic. A `.3dm` used to fall through to `'unknown'` and on into the IFC path. This adds a `3dm` member to the return union; exhaustive switches need a new case. The viewer opens one as a model: dropping or picking a `.3dm` reads it in its own worker and loads its geometry, colours, entities and Attribute User Text through the same path every other format uses. Its store is labelled IFC4, the schema its classes belong to, and marked `sourceKind: 'tabular'`, so the STEP export, the merged export, appearance authoring and a room seed refuse it with a stated reason instead of writing an empty file.

- [#10386](https://github.com/LTplus-AG/ifc-lite/pull/10386) [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8) Thanks [@louistrue](https://github.com/louistrue)! - New package `@ifc-lite/georef-check` says what is wrong with a model's georeferencing and how to fix it. `diagnoseGeoreference(facts, { reprojector?, crsCatalog? })` is a pure function that returns the Levels of Georeferencing found (LoGeoRef 10 to 50, per the published definition) with stricter notions kept as separate `indicators`, and a list of findings. Each finding has a stable code, a severity, a one-sentence explanation, the numbers it is based on, and structured fixes: each change names a real entity instance and EXPRESS attribute, and each fix says how it can be applied (one `bim.georef.update`, one grouped `bim.georef.set` with the values only the user can supply marked, or manual with the reason). It covers the map position applied twice (by the site placement or by the geometry), Scale and unit slips, a UTM zone number in front of the Easting, LV03 numbers in an LV95 model, positions outside the CRS's area, authoring-tool default site locations, site latitude/longitude that contradicts the map conversion (naming which side is suspect), a CRS with no map conversion, a missing or unresolvable CRS, a missing MapUnit or vertical datum, invalid rotations, sources that disagree, and IFC2X3 without the ePSet convention. `collectGeorefFacts(store)` reads the facts from a parsed `IfcDataStore` without meshing, measuring IfcCartesianPoint and point-list coordinates separately and reading each point list through a bounded prefix. The injected `Reprojector` takes metres and returns `[longitude, latitude]`; `crsRequirements(facts)` lists the CRSs to resolve before diagnosing, so an asynchronous resolver can feed it.
  
  `@ifc-lite/parser` adds `extractGeoreferenceCandidates` and `extractGeoreferenceCandidatesOnDemand`. They return every georeferencing source in a file (IFC4 entities, `ePSet_MapConversion`, the IfcSite reference point, every IfcMapConversion with its own TargetCRS) instead of only the one that wins. `extractGeoreferencing` and `extractGeoreferencingOnDemand` are unchanged.

- [#10127](https://github.com/LTplus-AG/ifc-lite/pull/10127) [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167) Thanks [@louistrue](https://github.com/louistrue)! - Read raw authored property sets and current members through the session view, including type-owned sets and atomic drafts. Preserve empty type names and replace raw sets when high-level property edits are exported.

- [#9617](https://github.com/LTplus-AG/ifc-lite/pull/9617) [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7) Thanks [@louistrue](https://github.com/louistrue)! - Add the public `WASM_SOURCE_BYTE_LIMIT`, `WasmSourceSizeError` and `assertWasmSourceSize` API so browser consumers can refuse whole-source allocations at the exclusive 2 GiB boundary before copying the source.
  
  Tighten the WASM byte-scan eligibility gate from 2.5 billion bytes to that same boundary: sources at or above 2 GiB now select the existing JS tokenizer fallback instead of attempting a WASM scan that cannot succeed. This does not impose a new source-size rejection on the parser itself. **Invalid-input behavior correction:** `CompactEntityIndexBuilder.add`, `buildCompactEntityIndex` and `buildCompactEntityIndexAsync` now throw `RangeError` for byte offsets or lengths outside uint32 instead of silently wrapping them. Callers must supply finite, non-negative integer offsets and lengths no greater than 4,294,967,295; callers constructing indexes from external refs should validate these values or handle `RangeError`. No valid uint32 byte span changes behavior. Only `@ifc-lite/parser` changes its published contract; the viewer is a private consumer.
  
  `assertWasmSourceSize` rejects non-finite, negative and fractional sizes with `RangeError`; the scan eligibility gate returns false for those values.

- [#9900](https://github.com/LTplus-AG/ifc-lite/pull/9900) [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1) Thanks [@louistrue](https://github.com/louistrue)! - Small `.ifc` files open without the set-up a large file needs. While the page is idle the viewer prepares one spare parser worker, used by the next parse of any size, and one spare geometry worker. An eligible pick hands that worker the file before the interface resets. The load uses the run only if it meshes with the same settings, and otherwise meshes as before. `?perf.fastPath=0` turns it off.
  
  - `@ifc-lite/geometry`: `GeometryProcessor.meshingSettings()` returns the settings a processor meshes with (`GeometryMeshingSettings`); the worker pool forwards exactly these. `compileSharedWasmModule` is exported.
  - `@ifc-lite/parser/browser`: `prepareSpareParser`, `hasSpareParserWorker` and `releaseSpareParserWorker` manage one spare parser worker that the next `WorkerParser` without a custom `workerUrl` takes.

- [#9976](https://github.com/LTplus-AG/ifc-lite/pull/9976) [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0) Thanks [@louistrue](https://github.com/louistrue)! - A data store now says what backs it, separately from its schema. `IfcStoreBase.sourceKind` is `'step'` for a parsed STEP file and `'tabular'` for a store a reader built from finished tables (IFCX). `iterateEffectiveEntities` and `countEffectiveEntityTypes` walk the entity table of a `'tabular'` store, where they used to do so only for a store labelled `'IFC5'`. `EffectiveEntitySource` gains `sourceKind` and keeps `schemaVersion` as a deprecated fallback: when `sourceKind` is absent, an `'IFC5'` label still selects the entity table, so a caller that passes the label alone gets the rows it used to get. An explicit `sourceKind` overrules the label. The paths that need STEP records (`export.ifc`, the changes export and its schedule splice, ion upload and its model list, wall joins, hosted openings, stairs and railings, trim/extend, carried joins, curtain walls, remeshing, the IDS worker, the alignment section, the analytic source decoder and registry publishing) refuse a tabular store whatever its schema label. Two sites of the same class still decide by the label alone and are left for a follow-up: the main Export dialog's STEP and merged branches (`ExportDialog.tsx`), and the collab share seed (`share-scope.ts`). Neither is reachable until a reader builds a tabular store under a non-IFC5 label. Loading and exporting STEP and IFCX files is unchanged.
  
  `declareLengthUnitScale` takes the unit's source as an optional third argument, so a reader whose file declares its unit is no longer reported as defaulted.

- [#9773](https://github.com/LTplus-AG/ifc-lite/pull/9773) [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate` reports where the physical model and the structural analysis model in one file disagree ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)), as warnings naming each entity by express id and `GlobalId`: a load-bearing beam, column, member, slab, wall, footing or pile with no structural item assigned (`structural-unlinked-element`; validate lists the first 50 and counts the rest in one summary), a structural member or connection with no physical element (`structural-unlinked-item`), and a curve member on a slab or wall or a surface member on a beam, column or member (`structural-class-mismatch`). `ValidationIssue` gains optional `globalId` and `targetGlobalId`. `@ifc-lite/parser` exports the checks as `structuralConsistencyIssues(store, options)`, which returns every finding uncapped. An element whose `LoadBearing` is missing or not a boolean counts as load bearing unless `unsetLoadBearing: false`.

- [#9937](https://github.com/LTplus-AG/ifc-lite/pull/9937) [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis models draw more of what the file states ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Reactions draw as glyphs in their own colour (`reaction: true` on the glyph). IFC2X3 varying linear actions draw their `SubsequentAppliedLoads`, interpolated along the member. A point action with only a placement draws where that placement puts it on its curve or surface item. An `IfcRelConnectsStructuralActivity` written with its two ends swapped is read as the same link. For structural members only, the mesh pipeline now also draws topology typed `'Undefined'`, IFC2X3 members held in a bare `IfcProductRepresentation`, bare `IfcFace` surfaces, faces on an `IfcCurveBoundedPlane`, and faces made of several outer bounds (AxisVM, GeometryGym). Every other product meshes as before.

- [#9930](https://github.com/LTplus-AG/ifc-lite/pull/9930) [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4) Thanks [@louistrue](https://github.com/louistrue)! - Two more structural model checks ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). `structural-unconnected-member` reports a structural member with no `IfcRelConnectsStructuralMember`, in a file where other members are connected; `ifc-lite validate` now lists it too. `structural-axis-drift` reports a curve member whose end lies more than `axisDriftTolerance` (default 0.05 m, `DEFAULT_AXIS_DRIFT_TOLERANCE`) off the axis of the physical element it is assigned to, with the `distance` in metres. It runs when `structuralConsistencyIssues(store, { physicalAxes })` is given each element's axis; `@ifc-lite/create` reads them with `structuralPhysicalAxes(store)`, by the structural derivation's rules.

- [#9763](https://github.com/LTplus-AG/ifc-lite/pull/9763) [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a) Thanks [@louistrue](https://github.com/louistrue)! - The properties card now links the physical and the analytical model (Part of [#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Select a beam, column, slab, wall or footing that a structural member or connection is assigned to, and the Structural Analysis card lists those items. Select a structural member or connection, and the card lists the physical elements it idealises. Click a row to select that entity. An entity with no link shows no such section. Works for IFC2X3, IFC4 and IFC4X3.
  
  `@ifc-lite/parser` exports `structuralCounterparts(extraction, expressId)`, which answers the same question from either end and returns `{ side, expressIds }` or `null`. The index over both directions is built once per extraction.

- [#10173](https://github.com/LTplus-AG/ifc-lite/pull/10173) [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8) Thanks [@louistrue](https://github.com/louistrue)! - Structural derivation records provenance, and a new check reports derived members whose physical element moved ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). `applyStructuralDerivation` writes an `IfcLite_StructuralDerivation` property set on each curve member: the element's GlobalId and its analytical line at derive time (`PlannedCurveMember.physicalAxis`), recorded in metres in the storey's axes, so moving a storey or site that carries both the element and the member reports nothing. With `physicalAxes`, `structuralConsistencyIssues` adds the `structural-stale-item` rule: a member whose recorded element's line now lies more than `staleTolerance` (default 1 mm) from the record. A move along the element's own axis is reported, which `structural-axis-drift` cannot see. Members without a record are not checked. `PlannedCurveMember.physicalAxis` is optional: a plan without it applies as before and writes no record.

- [#9808](https://github.com/LTplus-AG/ifc-lite/pull/9808) [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9) Thanks [@louistrue](https://github.com/louistrue)! - The viewer draws the supports and loads of a structural analysis model ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Point, curve and surface connections with a restraining boundary condition show a fixed, pinned, roller or spring support symbol; actions show force arrows (one per point, a row along a member, a sparse grid over a face), moment arrows, and temperature and displacement markers. Symbols keep their screen size, capped at 3% of the model diagonal, but never below 0.25 m. Clicking one selects its connection or activity. The "Supports & loads" switch in the class visibility menu turns them off.
  
  `@ifc-lite/parser/structural-glyphs` exports `structuralGlyphs(store, extraction)`, which returns the glyph list as plain data in IFC world metres: kind, position, direction, magnitude, the size relative to the largest load of its kind in its load group (an action in no load group scales on its own), and the source entity. It is a subpath of its own so the viewer loads it only for a model with structural data.
  
  Embed hosts reach the same switch as the `structuralGlyphs` flag of `SET_TYPE_VISIBILITY` (`TYPE_VISIBILITY_FLAG_KEYS`).

- [#10100](https://github.com/LTplus-AG/ifc-lite/pull/10100) [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea) Thanks [@louistrue](https://github.com/louistrue)! - Add selective positional STEP attribute decoding for metadata ownership walks, avoiding decoding unrequested values.

### Patch Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - The generated schema registries carry the same eager-constant marker as `@ifc-lite/codegen`'s copies (see that package). No change in behaviour.

- [#9839](https://github.com/LTplus-AG/ifc-lite/pull/9839) [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e) Thanks [@louistrue](https://github.com/louistrue)! - The generated schema registries are about a tenth of their former size and are decoded the first time they are used in bundles that do not read the exported constant. Each `schema-registry.ts` used to be one object literal (IFC4 1.6 MB of source, IFC4X3 1.9 MB, IFC2X3 1.3 MB) that every bundle carrying it compiled and evaluated on load. It is now a compact string (each name once, each distinct attribute once, inherited attribute lists and ancestry recorded as "derived from the parent" where that is exact) that decodes to the same registry: the same keys in the same order and the same values. `SCHEMA_REGISTRY` and the lookup helpers are unchanged and stay synchronous. The new `getSchemaRegistry()` in `@ifc-lite/codegen/ifc4`, `/ifc4x3` and `/ifc2x3` returns the same object, decoding it on first call, so a bundle whose code reads only the getter carries no load-time decode. An unbundled Node import still evaluates each exported constant when its module loads, as it evaluated the object literal before (now through the faster decode): `/* @__PURE__ */` lets a tree-shaking bundler drop a constant nothing reads, it does not defer it. The parser's per-version lookup (`getSchemaRegistryForVersion`) goes through it.

- [#9840](https://github.com/LTplus-AG/ifc-lite/pull/9840) [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192) Thanks [@louistrue](https://github.com/louistrue)! - The generated schema tables in `@ifc-lite/data` (attributes, entities, property sets and data types per IFC version) are less than half their former size and are decoded the first time they are used. They used to be object literals (`attributes.ts` alone was 1 MB of source) that every bundle carrying them compiled and evaluated on load. Each is now a compact string (every string and every object shape named once) that decodes to the same value: the same keys in the same order, including the `parent: undefined` of a root entity. The exported constants (`ENTITIES_IFC4X3`, `IFC_DATA_TYPES`, …) are unchanged and synchronous. New getters `getEntitiesIfc2x3()`, `getEntitiesIfc4Express()`, `getEntitiesIfc4x3()` and `getIfcDataTypes()` return the same arrays, decoding on first call. The parser's cross-schema entity lookup and the package's versioned lookups (`getEntities`, `getAttributes`, `getPropertySets`, `getAttributeXsdTypes`, …) use them, so a bundle whose code reads only the getters (the viewer) decodes no table until something asks. An unbundled Node import still evaluates each exported constant when its module loads, as it evaluated the object literal before (now through the faster decode): `/* @__PURE__ */` lets a tree-shaking bundler drop a constant nothing reads, it does not defer it.

- [#9768](https://github.com/LTplus-AG/ifc-lite/pull/9768) [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f) Thanks [@louistrue](https://github.com/louistrue)! - `CompactEntityIndex.has` answers from a membership bitset built once after warm-up (dense id ranges only) instead of a binary search per call; relationship queries filter every related id through it.

- [#9797](https://github.com/LTplus-AG/ifc-lite/pull/9797) [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323) Thanks [@louistrue](https://github.com/louistrue)! - `CompactEntityIndex.has` keeps its binary search when the membership bitset cannot be allocated, instead of throwing.

- [#9256](https://github.com/LTplus-AG/ifc-lite/pull/9256) [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0) Thanks [@louistrue](https://github.com/louistrue)! - Selecting an element on a large model no longer reads every typing relationship from the source on the way to the Properties panel ([#9192](https://github.com/LTplus-AG/ifc-lite/issues/9192)). `readCurrentTypeQuantities` now takes them from the parsed relationship graph, and reads a relationship's record only when an edit touched it, the parser recorded no edge for it, it is a definition set naming a non-definition, or it names the element or type being read. One more case is read only when it decides the answer: a definition relationship that an edit over-counts (it names a definition the edit removed) is read when that bound would cross the reference budget. Answers are unchanged, with one narrowing: an unreadable relationship whose every reference the parsed graph lists, on its related side and on its relating side, now refuses only the elements and types it names, rather than every read in the file. Examples are valid references mixed with an empty member (`([#10](https://github.com/LTplus-AG/ifc-lite/issues/10),$,[#14](https://github.com/LTplus-AG/ifc-lite/issues/14))`) or a list in `RelatingType` (`([#40](https://github.com/LTplus-AG/ifc-lite/issues/40))`). A record the byte reader cannot read cleanly (a nested or typed value, as in `(([#10](https://github.com/LTplus-AG/ifc-lite/issues/10)),[#14](https://github.com/LTplus-AG/ifc-lite/issues/14))`) gets no edges and is read up front, so it refuses the whole model, as before. A refusal now holds for the edit revision like an answer does (model-wide, per relationship and per type), instead of being worked out again on every click.

- [#10414](https://github.com/LTplus-AG/ifc-lite/pull/10414) [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49) Thanks [@louistrue](https://github.com/louistrue)! - Preserve explicit literal STEP strings, including dollar and asterisk labels, when copying structural thickness aspects. Existing omitted and derived marker inputs keep their meanings.

- [#9866](https://github.com/LTplus-AG/ifc-lite/pull/9866) [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54) Thanks [@louistrue](https://github.com/louistrue)! - The relationship gate no longer decodes all three schema registries to find the relationship types. `getConcreteRelationshipTypes` and `getAllConcreteRelationshipTypes` read the lists `@ifc-lite/codegen` generates with each registry (about 1 KB per schema) instead of walking the decoded registries, so in a bundle a parse of an IFC4 file decodes only the registries it reads. (An unbundled Node import still decodes all three when it loads their modules, because their exported `SCHEMA_REGISTRY` constants are evaluated there.) Same types, in the same order.

- [#9411](https://github.com/LTplus-AG/ifc-lite/pull/9411) [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4) Thanks [@louistrue](https://github.com/louistrue)! - Publish synchronous authoring transactions and compound undo from touched overlay entries instead of copying the entire session. Index authored references for copy source resolution, add entity-scoped effective changes, and reuse schema name snapshots in relationship reads.

- [#9841](https://github.com/LTplus-AG/ifc-lite/pull/9841) [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4) Thanks [@louistrue](https://github.com/louistrue)! - In a bundle, loading the parser no longer decodes all three schema registries. The hierarchy relationship gate (every concrete `IfcRelationship` subtype across IFC2X3, IFC4 and IFC4X3, minus the property and association relationships) was built when its module loaded, which walked all three registries, so every bundle that loaded the parser (the browser parser worker before it could accept a parse) decoded them whatever schema the file declared. It is now built the first time a parse needs it, with the same contents. (An unbundled Node import still decodes the three registries when it loads their modules, because their exported `SCHEMA_REGISTRY` constants are evaluated there.)

- [#9309](https://github.com/LTplus-AG/ifc-lite/pull/9309) [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637) Thanks [@louistrue](https://github.com/louistrue)! - `getAttributeNamesForSchema` and `getAttributeTypeForSchema` now accept a FILE_SCHEMA identifier as well as a schema family: `IFC4X3_ADD2` resolves to the IFC4X3 layout, and `IFC2X3_TC1` / `IFC4_ADD2_TC1` to theirs, using the same rule as `detectSchemaVersion`. Before, the identifier was stripped to `IFC4X3ADD2`, matched no family and silently returned the IFC4 answer (e.g. `Description` instead of `Specification` for `IfcPropertySingleValue`). Callers passing `store.schemaVersion` are unaffected.

- [#9838](https://github.com/LTplus-AG/ifc-lite/pull/9838) [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486) Thanks [@louistrue](https://github.com/louistrue)! - The browser parser worker no longer carries jszip and decimal.js. It imported `IfcParser` from the package index, which also reaches `.ifczip` unwrapping and the cost evaluator, so both libraries were in the worker bundle (about 130 KB) and were evaluated every time a worker started, though the worker uses neither. `IfcParser` now lives in its own module and the index re-exports it unchanged.

- [#10132](https://github.com/LTplus-AG/ifc-lite/pull/10132) [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0) Thanks [@louistrue](https://github.com/louistrue)! - Distinguish hosted type operations with matching labels, refuse incomplete low-level copy associations before writing, and follow independently indexed nested ancestors. Preserve beam top-face defaults, expose the attached element kind in storey notices, and diagnose invalid raw opening dimensions without fabricating quantities.
  
  Validate parsed type membership against the source before extending a relationship, and expose bounded source spans for builder integrity checks.

- [#9909](https://github.com/LTplus-AG/ifc-lite/pull/9909) [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e) Thanks [@louistrue](https://github.com/louistrue)! - Opening the hierarchy's Presentation layers grouping no longer blocks for tens of seconds on a large BREP model ([#9906](https://github.com/LTplus-AG/ifc-lite/issues/9906)). The viewer now builds the `IfcPresentationLayerAssignment` membership index once per model and overlay revision instead of once per tree build, and reads only the records a product owns down to its shape representations unless a layer is assigned to an item below one. In `@ifc-lite/parser`, a schema entity-name lookup without a snapshot (`getCanonicalEntityName`, `getAttributeNamesForSchema`, `effectiveMetadataRecord` on a model with no overlay) compares the registry's ordered keys directly instead of serialising them on every call; results are unchanged.

- [#9556](https://github.com/LTplus-AG/ifc-lite/pull/9556) [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8) Thanks [@louistrue](https://github.com/louistrue)! - Keep per-operation authoring cost independent of session size. Read-only borrows (`readNewEntity`, `readNewEntities`, `readNewEntitiesOfType`, `getNewEntitiesReferencing`) now return frozen copies, so a write through one throws instead of silently bypassing the reference index. Inside a transaction they read unmodified rows without copying them into the draft. New `hasNewEntity` and `getNewEntityCount` answer without reading payloads. The express-id watermark is computed once per store. The effective entity index reads created rows on demand. Re-mesh context roots find created relationships through the reference index. Copy batches resolve each source's storey once. Effective metadata reads borrow rows and use one schema-name snapshot per overlay revision.

- [#9959](https://github.com/LTplus-AG/ifc-lite/pull/9959) [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4) Thanks [@louistrue](https://github.com/louistrue)! - Resolve single-element type quantities, materials, classifications and documents through incident relationships without model-wide selection or publication work. Cache narrow relationship edits and decoded rows per revision so pending property edits and bulk reads remain fast. Exclude unrelated attribute edits before decoding, index edited relationship endpoints once per revision, and retain native refusal ordering.
  
  Keep domain refusals cached per revision and reuse source records for type-relationship edits. Check unchanged definition coverage lazily when its upper bound crosses the reference budget.

- [#9319](https://github.com/LTplus-AG/ifc-lite/pull/9319) [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968) Thanks [@louistrue](https://github.com/louistrue)! - Inherited type quantities now show on large models such as a 170 MB tower with 80,276 typing and definition relationships, or a 340 MB building with 92,432 ([#9192](https://github.com/LTplus-AG/ifc-lite/issues/9192)). The current type-quantities read refused any model past 65,536 such relationships, so the Properties panel said inherited quantities were unavailable there. Since it now reads them from the parsed relationship graph, a first read on those models takes about 0.1 s, and the limit is raised to 131,072. The 262,144 reference budget is unchanged: the largest model needs 140,475. A model past either bound still refuses, and the reason now names the bound it crossed. While such a large model is still loading its property relationships, the panel says so instead of reading every relationship during the click, and shows the inherited quantities once loading finishes. Only the store the parser emits from `onSpatialReady` counts as still loading: it carries the new `IfcDataStore.relationshipsPending` marker, which also crosses the worker hand-off. A complete store never carries it, so a fully parsed model with no definition relationships still answers for one an edit creates.

- [#9311](https://github.com/LTplus-AG/ifc-lite/pull/9311) [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa) Thanks [@louistrue](https://github.com/louistrue)! - The byte reader that builds the relationship graph now records no edges for a relationship record it cannot read cleanly, instead of part of one ([#9192](https://github.com/LTplus-AG/ifc-lite/issues/9192)). A nested or typed value in a related list (`(([#10](https://github.com/LTplus-AG/ifc-lite/issues/10)),[#14](https://github.com/LTplus-AG/ifc-lite/issues/14))`, `([#10](https://github.com/LTplus-AG/ifc-lite/issues/10),IFCLABEL('x'),[#14](https://github.com/LTplus-AG/ifc-lite/issues/14))`) used to end the list early and shift the rest into the relating slot, so `[#14](https://github.com/LTplus-AG/ifc-lite/issues/14)` became the relating entity of `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)` for every consumer of the graph: spatial containment, aggregation, voids, typing, property and quantity lookups. A record is now skipped when its related list, or a property definition set, is not a plain comma-separated list of references (empty `$` members are still allowed; `(([#24](https://github.com/LTplus-AG/ifc-lite/issues/24)),[#41](https://github.com/LTplus-AG/ifc-lite/issues/41))` and `([#24](https://github.com/LTplus-AG/ifc-lite/issues/24),'x')` are skipped rather than read as `[#41](https://github.com/LTplus-AG/ifc-lite/issues/41)` or `[#24](https://github.com/LTplus-AG/ifc-lite/issues/24)`), when a relating value other than a property definition set names more than one entity (`([#40](https://github.com/LTplus-AG/ifc-lite/issues/40),[#41](https://github.com/LTplus-AG/ifc-lite/issues/41))`, including a material, classification or document association), or when a value is followed by anything other than the next attribute or, for the last attribute, the record's own closing `)`. Property set definition sets stay valid in both spellings, `([#24](https://github.com/LTplus-AG/ifc-lite/issues/24),[#41](https://github.com/LTplus-AG/ifc-lite/issues/41))` and `IFCPROPERTYSETDEFINITIONSET(([#24](https://github.com/LTplus-AG/ifc-lite/issues/24),[#41](https://github.com/LTplus-AG/ifc-lite/issues/41)))`. Valid files produce the same graph as before. One consequence for the type-quantities read: a related list mixing references with a string or a number (`([#10](https://github.com/LTplus-AG/ifc-lite/issues/10),'x',[#14](https://github.com/LTplus-AG/ifc-lite/issues/14))`) now refuses the whole model, as a read of every relationship does, rather than only the elements it names, because a string such as `'[#14](https://github.com/LTplus-AG/ifc-lite/issues/14)'` or a number decodes as a reference the graph could not see. The first-selection type-quantities read no longer needs its own guards against such records: they had answered some elements differently from a read of every relationship, depending on which element was selected first.

- [#10383](https://github.com/LTplus-AG/ifc-lite/pull/10383) [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3) Thanks [@louistrue](https://github.com/louistrue)! - The anchor of a notched face (the marker of a face support or load when the 3 x 3 lattice misses the face) is now a more open point than before: the scanline candidate refined polylabel-style within a fixed search budget (8192 cell evaluations), so a face of extreme aspect ratio may keep the scanline candidate.

- [#10376](https://github.com/LTplus-AG/ifc-lite/pull/10376) [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836) Thanks [@louistrue](https://github.com/louistrue)! - The structural item reader keeps every region of a face written as several `IfcFaceOuterBound` loops (AxisVM slabs): the on-face test and the centre use all of them, the 3 x 3 lattice spans their union, and a region the lattice misses gets a station of its own (at most nine), and a loop inside another is read as its opening. A point load on any triangle of such a slab is on the face.

- [#9844](https://github.com/LTplus-AG/ifc-lite/pull/9844) [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f) Thanks [@louistrue](https://github.com/louistrue)! - Keep structural support and load stations and face markers outside face openings. Normalize a multi-group action against the first assigned IfcStructuralLoadCase when present, otherwise its first assigned load group; ungrouped actions scale independently. The viewer excludes hidden and isolated-out actions before normalization, follows entity visibility, and exposes glyph buttons and scene Pins to assistive technology.

- [#10369](https://github.com/LTplus-AG/ifc-lite/pull/10369) [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643) Thanks [@louistrue](https://github.com/louistrue)! - The structural read model gives `StructuralMemberConnectionInfo` and its `ConnectionConstraint` a `type` (their EXPRESS entity name).

- [#9383](https://github.com/LTplus-AG/ifc-lite/pull/9383) [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b) Thanks [@louistrue](https://github.com/louistrue)! - Reuse decoded classification references across products, invalidating on source replacement and overlay edits while returning independent result objects.
- Updated dependencies [[`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`46f0026`](https://github.com/LTplus-AG/ifc-lite/commit/46f0026937c3f3274ed3e4954ea9feac3b5c3ee2), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`575b0c3`](https://github.com/LTplus-AG/ifc-lite/commit/575b0c34f4175b257d21ec69beae02fd0a7e610a), [`428b14c`](https://github.com/LTplus-AG/ifc-lite/commit/428b14cbc58781b065e647076bc420f2c0ed8b27), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`16008fa`](https://github.com/LTplus-AG/ifc-lite/commit/16008fa91b391bad93b2b3920b290ac0193a7b50), [`61ada75`](https://github.com/LTplus-AG/ifc-lite/commit/61ada754aaac4adfbacbfd541f63e9b99d34a1c3)]:
  - @ifc-lite/data@7.0.0
  - @ifc-lite/ifcx@4.7.0
  - @ifc-lite/wasm@12.3.0
  - @ifc-lite/load-trace@0.4.0
  - @ifc-lite/wasm-lifecycle@0.3.0

## 9.9.0

### Minor Changes

- [#8441](https://github.com/LTplus-AG/ifc-lite/pull/8441) [`f7330db`](https://github.com/LTplus-AG/ifc-lite/commit/f7330db71ccf3b3bce6cf690fe17b2660827c650) Thanks [@louistrue](https://github.com/louistrue)! - The viewer keeps one copy of each model's IFC source instead of up to three, and stores it compressed once the load has finished ([#2183](https://github.com/LTplus-AG/ifc-lite/issues/2183)).
  
  - **Compressed source after load.** When a model has finished loading (fresh parse, federated add or cache hit), the viewer deflates its source into 64 KiB blocks in a short-lived worker and swaps the model's `IfcDataStore.source` to block storage in place (`compressSourceInPlace`). On a 343 MB model the resident source drops to about 67 MB. Property, attribute, search and export reads work as before through the source accessor. Whole-file operations (IFC export, remesh, clash, overlay parses) now inflate the source first, which adds a few milliseconds per MB to each run.
  - **`COMPRESSION_MIN_BYTES` is now 32 MiB (was 150 MiB)**, so `shouldCompressSource` accepts typical federation members, not only very large single models.
  - **No second copy for files streamed into a SharedArrayBuffer.** The loader no longer copies a file of 256 MB or more into an ArrayBuffer for the zip check and format detection. Only an `.ifczip`, IFCX or GLB source, which needs an `ArrayBuffer`, is copied. When a smaller file is copied into a SharedArrayBuffer for the parser worker, the original ArrayBuffer is no longer kept for the session.
  - **The geometry cache no longer stores the raw source.** On a cache hit, a source stored in IndexedDB (up to 150 MB) used to be read back in addition to the freshly read file. New entries hydrate from the fresh file and are validated by the file's mtime and full-content hash, as entries for 150-400 MB files already were. Entries written by earlier versions still load.
  - **Recent files store the `File` itself** in IndexedDB instead of reading up to five files of 150 MB or less into ArrayBuffers on the main thread. Records written by earlier versions still load.
  
  `BinaryCacheWriter.write` now also accepts a `Uint8Array` for `sourceBuffer`, which it reads only when `omitSourceHash` is not set.

### Patch Changes

- Updated dependencies [[`fc6eceb`](https://github.com/LTplus-AG/ifc-lite/commit/fc6eceba53a538b826bc05073c2b55bb1a2fef73), [`be22560`](https://github.com/LTplus-AG/ifc-lite/commit/be22560cb4c4c260fb08de8a960990b9f106feee), [`1a3d4a8`](https://github.com/LTplus-AG/ifc-lite/commit/1a3d4a83a79bdad791125eebc64a6a69776c7b42), [`32f8544`](https://github.com/LTplus-AG/ifc-lite/commit/32f8544d1de26a0191d75251313c2d860d910f23), [`b85f83d`](https://github.com/LTplus-AG/ifc-lite/commit/b85f83d63b54a8c9c48094f1892e1f4821f0eaf0), [`0684ccc`](https://github.com/LTplus-AG/ifc-lite/commit/0684ccc3fa758b75ef6d8fe9deb8b24e825b5983), [`5585ccc`](https://github.com/LTplus-AG/ifc-lite/commit/5585ccc95bcc9289ae8be4c3355323e926366f79), [`83ef670`](https://github.com/LTplus-AG/ifc-lite/commit/83ef670305f048f2a236d447a55291606d18d470), [`54ae125`](https://github.com/LTplus-AG/ifc-lite/commit/54ae125d1664c97dbd3f75c24be2b1b0a604c243), [`70c91e8`](https://github.com/LTplus-AG/ifc-lite/commit/70c91e8e617402ea2ca8949117fa2acbe61d97b7), [`0d38459`](https://github.com/LTplus-AG/ifc-lite/commit/0d38459eae8f8c7f4a286992597d2db7ec52ffe1), [`c7ddb2b`](https://github.com/LTplus-AG/ifc-lite/commit/c7ddb2b9a0aa071d6c67048dfbdf3ba32035e87c), [`f140f2f`](https://github.com/LTplus-AG/ifc-lite/commit/f140f2f0d3bd969d2433abc09312ac04c59ea399), [`a199008`](https://github.com/LTplus-AG/ifc-lite/commit/a1990082d0c3ff5782410faccf41814d6086066a), [`3cbc311`](https://github.com/LTplus-AG/ifc-lite/commit/3cbc3114e7ce20eb5b9698679187213fac993e19), [`84d684e`](https://github.com/LTplus-AG/ifc-lite/commit/84d684ee97d29ab58445295f3ae8abb215999659), [`37cbaf2`](https://github.com/LTplus-AG/ifc-lite/commit/37cbaf2af4f5ef936379b084d90db33c3321e491), [`e4c796e`](https://github.com/LTplus-AG/ifc-lite/commit/e4c796e9435c8b67dfb720338eabbce6a6d57e13), [`2aa7abf`](https://github.com/LTplus-AG/ifc-lite/commit/2aa7abf2e4032783ac9d88fe31339e21013d048b), [`255876e`](https://github.com/LTplus-AG/ifc-lite/commit/255876e0b9ea5e147c3cc19225445bcc40eb03c1), [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31), [`d8f3e69`](https://github.com/LTplus-AG/ifc-lite/commit/d8f3e69228ea51820938f540baf26db9789adbc6)]:
  - @ifc-lite/wasm@12.2.0

## 9.8.0

### Minor Changes

- [#8195](https://github.com/LTplus-AG/ifc-lite/pull/8195) [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0) Thanks [@petruconduraru](https://github.com/petruconduraru)! - New `declareLengthUnitScale(entityIndex, scale)` for a format with no `IfcProject` to read a unit from (IFCX). `extractLengthUnitScale` and `resolveLengthUnit` answer the declared scale without the "No IFCPROJECT found, defaulting to meters" warning or diagnostic, still reporting `source: 'default'` because the file declares nothing. `IFCX_LENGTH_UNIT_SCALE` is re-exported, and `IfcDataStore` gains an optional `derivedEntities`.

- [#8244](https://github.com/LTplus-AG/ifc-lite/pull/8244) [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622) Thanks [@louistrue](https://github.com/louistrue)! - Federated composition can keep every layer's own value per attribute, not only the winning one. Pass `retainOpinions: true` to `composeFederated`, `parseFederatedIfcx` or `addIfcxOverlay`; composed nodes then carry `opinions` (weakest first, strongest last, matching the buildingSMART `GetOpinions` shape) and the parse result carries `attributeOpinions`. `findDivergentAttributes` lists the attributes where layers hold different values, so a disagreement such as two layers setting different fire ratings is no longer silently decided by stack order. Off by default; ordinary composition is unchanged. `@ifc-lite/parser` re-exports `findDivergentAttributes` and the opinion types alongside its other IFCX exports.

### Patch Changes

- Updated dependencies [[`91664f0`](https://github.com/LTplus-AG/ifc-lite/commit/91664f0d0efbdea31b6c537631431c58a974d512), [`704aa7e`](https://github.com/LTplus-AG/ifc-lite/commit/704aa7e7e108de83e001eeea0e3104ab339c34fe), [`fd67a97`](https://github.com/LTplus-AG/ifc-lite/commit/fd67a97aa9bb4f5019f6430e6795d327fb91b613), [`8d3ffe9`](https://github.com/LTplus-AG/ifc-lite/commit/8d3ffe9d1f6220e1fcf54201a551e94b454c03c0), [`853d7c9`](https://github.com/LTplus-AG/ifc-lite/commit/853d7c9781b34fb41c83425d38de58c39141fc69), [`80b18cb`](https://github.com/LTplus-AG/ifc-lite/commit/80b18cbb72f63c4a0d52b23e4c129b70c6c3e054), [`a74ba25`](https://github.com/LTplus-AG/ifc-lite/commit/a74ba259ba0bdf634e7ea3509a1a0b4891651988), [`f713740`](https://github.com/LTplus-AG/ifc-lite/commit/f713740fb5b20dfef563fe99bac28be41f318998), [`8a268b6`](https://github.com/LTplus-AG/ifc-lite/commit/8a268b6750ed97823654492b708e2d7c801981d5), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622), [`e62a506`](https://github.com/LTplus-AG/ifc-lite/commit/e62a506dd6cacec073c6d4e2f1268141784d3445), [`2b8dd0f`](https://github.com/LTplus-AG/ifc-lite/commit/2b8dd0ff13722c15f19bb720e12df3e5b358ece9), [`1cf390d`](https://github.com/LTplus-AG/ifc-lite/commit/1cf390dc5cdd0b461673693e1f7cbc2734801257), [`0218827`](https://github.com/LTplus-AG/ifc-lite/commit/021882742fba0202a8d4532e7f277f5e7e16db62), [`c7c9b31`](https://github.com/LTplus-AG/ifc-lite/commit/c7c9b3171f8d0281d8a47c4e65f5522abde74400), [`91ca463`](https://github.com/LTplus-AG/ifc-lite/commit/91ca46369e02e60ea304910390235929903725a8), [`a772159`](https://github.com/LTplus-AG/ifc-lite/commit/a772159ec7a0f414c0d056f065ddf90896366051), [`e890f5e`](https://github.com/LTplus-AG/ifc-lite/commit/e890f5e7a018403675e3768d8f78eacb0b046d26), [`a6c07ae`](https://github.com/LTplus-AG/ifc-lite/commit/a6c07ae5defae5016d4df90771db704b9ad03ef1), [`62ae255`](https://github.com/LTplus-AG/ifc-lite/commit/62ae255524a275cf6abc6f931829e1fadc8c6cdf), [`921bceb`](https://github.com/LTplus-AG/ifc-lite/commit/921bceb16a8844f1186355564af894e29c979320), [`70cbe7d`](https://github.com/LTplus-AG/ifc-lite/commit/70cbe7d2428722fc306356adabfa9c8f899731a2), [`8821987`](https://github.com/LTplus-AG/ifc-lite/commit/882198715d5e1a700147c441b0758c174772c217), [`8134e00`](https://github.com/LTplus-AG/ifc-lite/commit/8134e00214d63f4214cb2532f6610666c0859aa8), [`51f4d47`](https://github.com/LTplus-AG/ifc-lite/commit/51f4d4739199347f3bfc83cee7996755f2b520d4)]:
  - @ifc-lite/wasm@12.0.0
  - @ifc-lite/data@6.4.0
  - @ifc-lite/ifcx@4.6.0

## 9.7.0

### Minor Changes

- [#8170](https://github.com/LTplus-AG/ifc-lite/pull/8170) [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing reads the IFC4X3 coordinate operations beside `IfcMapConversion`. An `IfcRigidOperation` (a pure translation) is read into `mapConversion` with `operation: 'rigidOperation'`, an identity axis and unit scale, and `source: 'rigidOperation'`. Length measures translate map coordinates. Plane-angle measures translate (longitude, latitude) of an `IfcGeographicCRS` in its AngleUnit, else the project plane-angle unit. An `IfcMapConversion` still takes precedence when both are authored. The CRS read is now the operation's own TargetCRS (`IfcProjectedCRS` or `IfcGeographicCRS`, the latter with `kind: 'geographic'`), falling back to the first CRS in the file as before. An `IfcWellKnownText` attached to that CRS is exposed as `projectedCRS.wellKnownText`, and a CRS defined only by its WKT counts as georeferenced together with a parsed coordinate operation (on its own it places nothing, and the IfcSite/ePSet fallbacks run as before). `@ifc-lite/pointcloud` adds `extractWktHorizontalCrs` and `extractWktBoundingBox`.

### Patch Changes

- Updated dependencies [[`b40187e`](https://github.com/LTplus-AG/ifc-lite/commit/b40187ee85e2a72ed772072b06a22f22594963fe), [`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`97abc5b`](https://github.com/LTplus-AG/ifc-lite/commit/97abc5bc0124ee3f13b50c3c5ac2d544245d6196), [`ce55b3d`](https://github.com/LTplus-AG/ifc-lite/commit/ce55b3d3df7839acd1986e5d862a39cfa4a1f187), [`1d6aa49`](https://github.com/LTplus-AG/ifc-lite/commit/1d6aa494af31ae62f9ad33611cacdfc1e7483796), [`2d7ccb7`](https://github.com/LTplus-AG/ifc-lite/commit/2d7ccb7a4bd947dd0485c15de4bbbf2a552d892d), [`86d818c`](https://github.com/LTplus-AG/ifc-lite/commit/86d818cbb3d417f541948d0569099b221c330313), [`eaf210f`](https://github.com/LTplus-AG/ifc-lite/commit/eaf210fe63caa9a96f5a2c7869833b6feef78aa7), [`a656bff`](https://github.com/LTplus-AG/ifc-lite/commit/a656bff6863b177d3fe63a43d8faeb480030aae8), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/wasm@11.0.0
  - @ifc-lite/data@6.3.1
  - @ifc-lite/ifcx@4.5.1

## 9.6.0

### Minor Changes

- [#7632](https://github.com/LTplus-AG/ifc-lite/pull/7632) [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6) Thanks [@louistrue](https://github.com/louistrue)! - Add validated STEP/IFCZIP loading with structured record-scan completeness and diagnostic codes. Reuse parser input validation in the CLI and MCP while preserving tolerant low-level parsing, the existing MCP recovery loader, and diagnostic messages.

- [#7704](https://github.com/LTplus-AG/ifc-lite/pull/7704) [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity sets linked through `IfcRelDefinesByProperties.RelatingPropertyDefinition` written as the typed `IFCPROPERTYSETDEFINITIONSET(([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#22](https://github.com/LTplus-AG/ifc-lite/issues/22)))` are now read, so the viewer's property panel and IDS validation show them like the CSV, JSON and IFCX exports already do ([#7681](https://github.com/LTplus-AG/ifc-lite/issues/7681)). `@ifc-lite/parser` exports `propertyDefinitionRefsOfValue`, the reader for an already decoded attribute 5 (a single reference, a bare set or the typed set), and `propertyDefinitionsInModel`, which keeps only the members that name a property definition of the model; a set that repeats a member (`([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`) no longer adds its relationship twice. Native current type quantities no longer become unavailable for a whole file because one relationship names a set. In `@ifc-lite/create`, duplicating an element now copies the property and quantity sets it is linked to through such a set, and keeps the set as `(#a,#b)` on the copy, never writing a stray number or a non-definition member as a reference.

### Patch Changes

- [#7718](https://github.com/LTplus-AG/ifc-lite/pull/7718) [`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a) Thanks [@louistrue](https://github.com/louistrue)! - Bound the `IfcComplexProperty` walk by work and by output, not only by depth. A complex property that lists the same member several times was read once per path (`k^8` reads). A long name was copied at every level, and every entity sharing a property set walked it again. A small file could therefore build gigabytes of property text and run the tab out of memory: 200 walls sharing one set in a 27 KB file did.
  
  One walk now reads at most 1024 nested members. Every complex property a property set lists is resolved once per store, against one output budget for the model: 16 bytes per source byte, at least 1 MiB. A complex property is walked once however many sets list it; each further listing is charged only what it keeps (its value and its `values` list), so a de-duplicating optimiser's file, where one property is shared by thousands of sets, keeps every value. A property set id that appears in more than one record is read once, at its last record, the one the entity index resolves. Every entity reading that set shares the one value, and the shared values are frozen. A value cut by either bound ends with `(truncated: nested properties over the walk budget)`. Its `values` and `members` end with the same marker, so a member past the cut reads as truncated rather than absent, including for a rule's `memberPath`. The cut is counted (`complexPropertyCuts`) and logged once per store.
  
  The server's data model and the Rust STEP exporter apply the same policy, so all three write the same value. The server now also reads a nested member that has no `Name` for its value and shows it as a bare part, as the browser and the exporter always did: a complex property with an unnamed member used to read `P: v` on the server and `anon, P: v` in the browser, and now reads `anon, P: v` in both.
  
  `CompactEntityIndex` now resolves an express id written more than once to its last record, as the Rust core, the server and the exporter do, so a duplicate with different content reads the same everywhere (it used to be whichever copy the binary search landed on).

- [#7840](https://github.com/LTplus-AG/ifc-lite/pull/7840) [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee) Thanks [@louistrue](https://github.com/louistrue)! - `parseSourceHeader` reads the HEADER with the same rules as the Rust header reader: square brackets are ordinary text and no longer nest an argument, a keyword must be a whole identifier followed by `(` (or `;` for `ENDSEC`), a `/*` that never closes hides every later record, and the scan window is 256 KiB, matching the native scanner's `DATA;` search.

- [#7822](https://github.com/LTplus-AG/ifc-lite/pull/7822) [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89) Thanks [@louistrue](https://github.com/louistrue)! - The cost-lexeme reader now uses `isCompleteStepNumericLiteral` (the one STEP numeric grammar) instead of its own regex copy, and that grammar is pinned by the shared vector file `rust/core/tests/fixtures/step_numeric_vectors.json`, which the Rust tokenizer and byte readers read too (F4-1, [#7778](https://github.com/LTplus-AG/ifc-lite/issues/7778)).

- [#7825](https://github.com/LTplus-AG/ifc-lite/pull/7825) [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241) Thanks [@louistrue](https://github.com/louistrue)! - One `PlacementRelTo` chain walker for TypeScript. `@ifc-lite/data` now exports `walkPlacementChain` (iterative, visited set, no depth cap), pinned to the Rust resolver by shared vectors in `rust/geometry/tests/fixtures/placement_chain_vectors.json`. The placement walkers in `create` (storey chain, storey frame, element transform frames, host geometry frame), `export` (anonymised-export root finder, LOD0 world matrices), `cli` (`--storey` selection) and the viewer (compare world placement, storey elevation) now use it, so a legal chain longer than the old 64/128/256/10 000-link caps resolves instead of being dropped, and a cycle is refused everywhere. `extractPlacementElevation` promotes a 2D `Location` to z = 0 like the Rust reader.

- [#7595](https://github.com/LTplus-AG/ifc-lite/pull/7595) [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66) Thanks [@louistrue](https://github.com/louistrue)! - Attribute decoders now keep a `\S\` PAGE directive's apostrophe operand inside its string, so an entity whose Name is `'Para \S\' 5'` decodes ("Para § 5") instead of failing, and its later attributes (Representation, relationship references) are read from the right slots.

- [#7801](https://github.com/LTplus-AG/ifc-lite/pull/7801) [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion now treats attributes a schema renamed in place (`IfcStairFlight.NumberOfRiser(s)`, `ItemReference` to `Identification` on the classification, document and library references, `IfcPermit`, `IfcActionRequest`, `IfcProjectOrder`, `IfcCostValue`, the work plan and schedule types, the IFC4X3 `Specification` rename) as the same slot, so they are padded or trimmed to the target arity instead of keeping the source arity. The twin Rust converter (the CLI, wasm and Python `export` path) refuses an IFC4X3-only resource record on an IFC4 target, as this package already did, instead of writing it under its IFC4X3 name into an IFC4 file. `detectSchemaVersion` folds a `FILE_SCHEMA` identifier by ASCII only, like the Rust detector.
  
  Scope of the refusal: a record the target schema does not declare is refused (or becomes an `IFCPROXY` when it is an `IfcRoot` subtype) for an IFC2X3 target from any source, and for an IFC4 target ONLY when the source is IFC4X3 (infrastructure resources readers drop). IFC2X3 and IFC4 sources keep their previous behaviour for IFC4 and IFC4X3 targets: their IFC2X3-only or IFC4-only records (`IfcCalendarDate`, `IfcGeneralMaterialProperties`, ...) are written as they are. Upgrading an IFC2X3 or IFC4 file to IFC4X3 flattens `IfcPresentationStyleAssignment` in both converters, including assignments created in the editor, copied on write or created by a mutation log: each `IfcStyledItem.Styles` entry naming one is replaced by the assignment's own members (deduplicated, order kept, typed `IFCNULLSTYLE` dropped) and the assignment records are not written.

- [#7648](https://github.com/LTplus-AG/ifc-lite/pull/7648) [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af) Thanks [@louistrue](https://github.com/louistrue)! - Share emitted worker URL rewriting and verification across worker packages. Inspect every emitted module so new callers such as the geometry worker pool resolve shipped JavaScript workers in npm installations. Preserve parser all-asset verification and verify script assets separately where WASM is supplied by another package.

- [#7879](https://github.com/LTplus-AG/ifc-lite/pull/7879) [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e) Thanks [@louistrue](https://github.com/louistrue)! - Rename the private header scanner cursor field so it passes the required lint gate without changing parsing behavior.

- [#7588](https://github.com/LTplus-AG/ifc-lite/pull/7588) [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d) Thanks [@louistrue](https://github.com/louistrue)! - Keep the apostrophe operand of a STEP `\S\` page directive inside its string during entity scanning. Legal page-encoded text no longer drops intervening records or produces an incorrect unterminated-string diagnostic. Preserve the Rust, TypeScript, and Blob-worker record boundaries together.

- [#7591](https://github.com/LTplus-AG/ifc-lite/pull/7591) [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220) Thanks [@louistrue](https://github.com/louistrue)! - Report a record holding an unescaped apostrophe (`'it's'` where STEP needs `'it''s'`) instead of silently dropping the records after it. Every entity scanner (the TypeScript fast scan, the Blob worker and the Rust/WebAssembly scan) now requires a closing quote to be followed by `,` or `)`, refuses the record at a quote that is not, and resumes at the next record that begins a line or follows a `;`. Two such apostrophes no longer swallow the records between them with nothing reported; the scan diagnostic now names "an unterminated or unescaped quoted string".

- [#7798](https://github.com/LTplus-AG/ifc-lite/pull/7798) [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7) Thanks [@louistrue](https://github.com/louistrue)! - TS STEP readers match the core grammar ([#7785](https://github.com/LTplus-AG/ifc-lite/issues/7785), [#7790](https://github.com/LTplus-AG/ifc-lite/issues/7790)): `parseStepValue` keeps an overflowing REAL such as `1.E400` as raw text instead of `Infinity`; `readRefList` and the list/attribute splitters (`parseStepList`, the viewer schedule stripper) skip `/* ... */` comments through one shared `splitStepTopLevel` in `@ifc-lite/encoding`; `generateLod0` walks `PlacementRelTo` iteratively and refuses a cyclic placement, reporting the element in the new optional `skipped` list instead of overflowing the stack.

- [#7821](https://github.com/LTplus-AG/ifc-lite/pull/7821) [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419) Thanks [@louistrue](https://github.com/louistrue)! - The ePSet `MapUnit` reader resolves the US survey foot as exactly 1200/3937 m (it was the truncated `0.3048006096`, about 4e-12 relative), matching the Rust core, which now keeps one definition shared with the exporters. The Rust crates also gain one `IFCPROJECT` locator that returns every project id in file order, a cached `EntityDecoder::project_id()`, `ProjectUnits` carrying the length and plane-angle scalars, and storey elevations in the quick-metadata bootstrap reported in metres.
- Updated dependencies [[`bdfbde5`](https://github.com/LTplus-AG/ifc-lite/commit/bdfbde52b870c6835ff2284da986e199cc51c608), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`9ecc3a5`](https://github.com/LTplus-AG/ifc-lite/commit/9ecc3a5f4d66bfb12023e17e10b10130bb332caf), [`27a3469`](https://github.com/LTplus-AG/ifc-lite/commit/27a3469735ffd6523fb911b3dda4781bdcb5f78f), [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`9c26c31`](https://github.com/LTplus-AG/ifc-lite/commit/9c26c3134175d61efd68fa536e89ecff0bd13ca6), [`d8c1101`](https://github.com/LTplus-AG/ifc-lite/commit/d8c110166a07e494be45e509e31db2c614b31217), [`25a5ca2`](https://github.com/LTplus-AG/ifc-lite/commit/25a5ca28cc5837489015ed82cd6591e126fa595a), [`df73d74`](https://github.com/LTplus-AG/ifc-lite/commit/df73d74cabd968c56251fb92936b7ed7aebc6990), [`38b4254`](https://github.com/LTplus-AG/ifc-lite/commit/38b4254c4643608d2a707a0f985c15494234d670), [`be5c740`](https://github.com/LTplus-AG/ifc-lite/commit/be5c740cb9f1c57e4d1531ed574e2708839996be), [`cf5bc29`](https://github.com/LTplus-AG/ifc-lite/commit/cf5bc292eac4c854e303703d70e6274e6d5e4516), [`377be5c`](https://github.com/LTplus-AG/ifc-lite/commit/377be5c5c31ef136eb963959a6385c435d59049c), [`61bfa85`](https://github.com/LTplus-AG/ifc-lite/commit/61bfa85b235abda0acc9746131b78434b198e059), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`2fbeee8`](https://github.com/LTplus-AG/ifc-lite/commit/2fbeee85d6264e1bf68c5ccbedc26e72a7cbf6bd), [`da8050f`](https://github.com/LTplus-AG/ifc-lite/commit/da8050f03cda78c1a40bd82f71bc30cf48151e0e), [`a25c706`](https://github.com/LTplus-AG/ifc-lite/commit/a25c70603dc6596d1248ed86afadcfaeb0f6e954), [`ca6991f`](https://github.com/LTplus-AG/ifc-lite/commit/ca6991fdbe10633a0b879914daa8d8211091ba81), [`e143b95`](https://github.com/LTplus-AG/ifc-lite/commit/e143b95daac9a95198184f72f86582cde71e7d64), [`2cded81`](https://github.com/LTplus-AG/ifc-lite/commit/2cded81961ac7cf61402cee8253081a89b5e9b8c), [`ccf60b6`](https://github.com/LTplus-AG/ifc-lite/commit/ccf60b6bc018d3f9aefd901a5702ab5c0ecf0ee5), [`8f4b790`](https://github.com/LTplus-AG/ifc-lite/commit/8f4b79057704211d1c35d33619229630df3ba310), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`890652f`](https://github.com/LTplus-AG/ifc-lite/commit/890652f68009c51865934ba701b1425c16431400), [`590c1bc`](https://github.com/LTplus-AG/ifc-lite/commit/590c1bc7c2d0ba45d8145929741f56dc63af4686), [`73d4160`](https://github.com/LTplus-AG/ifc-lite/commit/73d41608d43994845427036240f097d9e3f70393), [`44814de`](https://github.com/LTplus-AG/ifc-lite/commit/44814de7b69ed19da383b522a2d5fbfad09d82a5), [`5b730c6`](https://github.com/LTplus-AG/ifc-lite/commit/5b730c6fdb9b8f12de89e772347ece03929ad28c), [`495634f`](https://github.com/LTplus-AG/ifc-lite/commit/495634fa4ca5f9e967beecdbfa552d9057d732fd), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`7d6dea0`](https://github.com/LTplus-AG/ifc-lite/commit/7d6dea0a6d0cde8d3ef7cd3859017574f0fa83af), [`76d38b1`](https://github.com/LTplus-AG/ifc-lite/commit/76d38b12439a6116e66a582a41c23c7d06d7af6d), [`f127294`](https://github.com/LTplus-AG/ifc-lite/commit/f12729447e1fb8727daabea8df6736e845b9f15d), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`30c2e62`](https://github.com/LTplus-AG/ifc-lite/commit/30c2e62df1b10b971b4bacb75e421b4ee25ed251), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`bf1a4d2`](https://github.com/LTplus-AG/ifc-lite/commit/bf1a4d2a144e5d3af28b94b621f1c5340e14cb90), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c), [`dbf11ee`](https://github.com/LTplus-AG/ifc-lite/commit/dbf11ee5344ad40ebfd3f0e87d46f3e18b6b96ad), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`65379de`](https://github.com/LTplus-AG/ifc-lite/commit/65379de4fb28d0896e144ff95b62f836627b3c6b), [`53f067f`](https://github.com/LTplus-AG/ifc-lite/commit/53f067f0ff5f8ee8e690f3debbc192f27316e3b9), [`406957e`](https://github.com/LTplus-AG/ifc-lite/commit/406957e683b7d27234565f4ec16194a7147fe3e2), [`2d5333f`](https://github.com/LTplus-AG/ifc-lite/commit/2d5333ff92026401fea57bc9ba47a60f734f6c97), [`d4e162f`](https://github.com/LTplus-AG/ifc-lite/commit/d4e162f4b64a9755e16eca25265a4698fdca2432)]:
  - @ifc-lite/wasm@10.5.0
  - @ifc-lite/data@6.3.0
  - @ifc-lite/ifcx@4.5.0
  - @ifc-lite/encoding@2.4.0

## 9.5.1

### Patch Changes

- [#7567](https://github.com/LTplus-AG/ifc-lite/pull/7567) [`cee54c8`](https://github.com/LTplus-AG/ifc-lite/commit/cee54c8aed396f7425907962873be4343d956d37) Thanks [@louistrue](https://github.com/louistrue)! - Bound the `IfcDerivedUnit -> IfcDerivedUnitElement -> Unit` walk in unit resolution, as the Rust resolver already is ([#4603](https://github.com/LTplus-AG/ifc-lite/issues/4603)) ([#7547](https://github.com/LTplus-AG/ifc-lite/issues/7547)). Behaviour changes:
  
  - A derived unit that names itself, directly or through other derived units, no longer throws `RangeError: Maximum call stack size exceeded`. It threw from `extractProjectUnits`, `extractPropertiesOnDemand`, `extractQuantitiesOnDemand` and the readers built on them (the IDS bridge, rules). It is now unresolved, reported the way any unit these readers cannot resolve already is. A property's own `Unit` reads as its STEP reference with no scale, and a quantity's own unit as `explicitUnitUnresolved`. In the project assignment it is skipped, or kept declared without a scale when some of its elements composed (the existing "incomplete" rule, [#4833](https://github.com/LTplus-AG/ifc-lite/issues/4833)). Rust skips it in both cases.
  - On the parsed-source path, a chain of 16 or more nested derived units is now unresolved; 15 still resolve. Such a chain resolved before up to between 1,000 and 1,500 levels, depending on the stack, and threw `RangeError` beyond.
  - On the parsed-source path, a derived unit is now unresolved, reported as above, once its charged entity reads pass 256 or read more than 64 KiB between them. Each read is charged before it is made, from the type the entity index gives. Inside the top-level unit, a read is free when the schema allows its type there: an `IfcDerivedUnitElement`, the `IfcNamedUnit` it names, and a conversion-based unit's `IfcMeasureWithUnit` and that measure's `IfcUnit`. Every other read is charged: a nested derived unit, every read below it, and any target the schema does not allow.
  - On the parsed-source path, each free read is now made once per walk. A named unit's resolution, a conversion factor and its `UnitComponent` are kept by id, so 1,000 elements over one metre read it once, not 1,000 times. An element id that `Elements` lists again is charged, since a SET holds each member once. So the free reads of one walk parse at most twice the file size, plus the top-level unit's own reads (at most three records). Symbols and scales do not change: a unit's resolution depends on its id alone.
  - So `main` resolved some units that are now refused. A fan-out of nested units took seconds there and composed a symbol exponential in its depth. A wide unit whose elements name nested units is refused too. Other units outside the schema are refused once they need more than 256 charged reads, or 64 KiB of them. That covers elements whose `Unit` is an `IfcMonetaryUnit`, and an `Elements` list that repeats one element more than 256 times. It covers conversion factors that are not an `IfcMeasureWithUnit`, where `main` used the name's known factor. And it covers factors whose `UnitComponent` is not a unit, which `main` took at 1.0.
  - Elements that are not `IfcDerivedUnitElement`s, or whose `Unit` is not a unit at all, never resolved. `main` read their target once per element, so a wide unit over one large entity cost its width times that entity's size. Those reads are now charged too.
  - A derived unit whose composed symbol passes the engine's string limit is now unresolved, reported as above. `main` threw `RangeError: Invalid string length`. `IfcLabel` has no length limit in IFC2X3, so a schema-valid 305 KB file reaches it: 2,700 elements over one unit with a 200,000-character name. On the native path of `extractProjectUnits` this is the existing `Native project unit is unresolved or unsupported` refusal.
  - Unchanged: a flat derived unit, as the schema types it, is never charged and resolves at any width with the same symbol and scale as before (`Elements` is `SET [1:?]`). A dangling reference reads nothing and costs nothing. Nothing is kept between walks, as on `main` and in Rust, so N references to one unit cost N walks. The Rust resolver charges every read, so there a flat unit of 128 or more SI elements is refused, as it already was.
  - The native read path keeps its walk from `main`. The depth cap, the budget and the memo do not apply there, and its path set refuses a cycle as before. Its callers' 512-read limit and their `exceed the read limit` refusal ([#7353](https://github.com/LTplus-AG/ifc-lite/issues/7353)) bound it, a chain of nested units included.

## 9.5.0

### Minor Changes

- [#7464](https://github.com/LTplus-AG/ifc-lite/pull/7464) [`e8d3d6c`](https://github.com/LTplus-AG/ifc-lite/commit/e8d3d6cf23aee7ed529d884c7c4f4a21cf6b50d3) Thanks [@louistrue](https://github.com/louistrue)! - Resolve occurrence quantity Units and their dependencies against an optional current native mutation view, so edits, replacement, deletion and Undo no longer retain stale source physical metadata ([#7379](https://github.com/LTplus-AG/ifc-lite/issues/7379)).
  
  Throw `OccurrenceQuantityReadError` when the current quantity inventory is unreadable or exceeds its bounds, so consumers can distinguish unavailable coverage from verified absence.

### Patch Changes

- [#7478](https://github.com/LTplus-AG/ifc-lite/pull/7478) [`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e) Thanks [@louistrue](https://github.com/louistrue)! - Count worker output transfers at the sender and publish terminal counters before worker shutdown; include parser WASM ingress in traced loads.
- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e)]:
  - @ifc-lite/load-trace@0.3.0

## 9.4.0

### Minor Changes

- [#7448](https://github.com/LTplus-AG/ifc-lite/pull/7448) [`7754c19`](https://github.com/LTplus-AG/ifc-lite/commit/7754c19b41179e4fde123e7427cea29fbb36aa89) Thanks [@madsik](https://github.com/madsik)! - Export the `LengthUnitSource` type (`'declared' | 'default'`) from the package index, so callers can name the type of `IfcDataStore.lengthUnitSource` without a deep import, and say in its JSDoc that the unit is read from the first `IFCPROJECT` ([#7395](https://github.com/LTplus-AG/ifc-lite/issues/7395) follow-up).

### Patch Changes

- [#7223](https://github.com/LTplus-AG/ifc-lite/pull/7223) [`10825f8`](https://github.com/LTplus-AG/ifc-lite/commit/10825f80a10a5fe2e7e8622f9e51b5fede830219) Thanks [@louistrue](https://github.com/louistrue)! - Read public StoreEditor reference tokens in current native type quantity reference lists while retaining whole-graph refusal for malformed references and existing read limits.

## 9.3.0

### Minor Changes

- [#7368](https://github.com/LTplus-AG/ifc-lite/pull/7368) [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321) Thanks [@louistrue](https://github.com/louistrue)! - Share canonical schema entity-name lookup and explicit operation snapshots for native Group graphs while preserving mutable public registries, ordered first matches, and current schema-specific metadata.

- [#7357](https://github.com/LTplus-AG/ifc-lite/pull/7357) [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad) Thanks [@louistrue](https://github.com/louistrue)! - Allow inherited type quantity extraction to read a current native mutation view, preserving the source-only default and the shared quantity collector rules.
  
  Expose bounded current-read coverage through `readCurrentTypeQuantities` and `CurrentTypeQuantityResult`, so unsupported or unreadable native inherited quantities remain explicitly unknown without stale source fallback.
  
  Resolve explicit quantity units through the canonical unit resolver using current native records; refuse unreadable, cyclic, or oversized current unit dependencies rather than reporting stale available scales.
  
  Expose bounded `readCurrentProjectUnits` coverage and an optional native provider for canonical project-unit extraction. Current properties and zone quantity cards follow native project unit edits and assignment changes without fabricating explicit units on implicit quantities; unreadable contexts remain unknown instead of restoring stale physical bases.

- [#7428](https://github.com/LTplus-AG/ifc-lite/pull/7428) [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7) Thanks [@louistrue](https://github.com/louistrue)! - IDS property requirements now compare more measure values in SI, as IDS 1.0 requires. A type object's own property sets, and the measure attributes of predefined property sets such as `IfcDoorLiningProperties.LiningDepth`, now take the project unit like any other property. Measures outside length, area and volume now take their declared project unit as well: plane angle (degrees to radians), thermodynamic temperature (Celsius to kelvin, offset included), mass, time, force, power and the other dimensioned measures. A temperature with its own Celsius unit is converted too. Members of an `IfcPropertyTableValue`, or of a list that mixes types, are each converted by their own type. Previously every number got an extra length-scaled copy, so a raw millimetre value, or a scaled `IfcReal`, could satisfy a requirement. The parser reports these member types as `valueDataTypes`. An in-session correction to a property that declares its own `Unit` is now written and read back in that unit rather than the project's.

- [#7439](https://github.com/LTplus-AG/ifc-lite/pull/7439) [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73) Thanks [@louistrue](https://github.com/louistrue)! - Resolve `IfcConversionBasedUnitWithOffset` (a degree Fahrenheit over kelvin) with its `ConversionOffset`: `ResolvedUnit`, `ExplicitPropertyUnit` and `ExtractedProperty` gain an optional additive SI offset (`siOffset` / `unitSiOffset`), and IDS validation converts such temperatures to kelvin, offset included (68 °F is 293.15 K), for a project unit and for a property's own unit.

- [#7405](https://github.com/LTplus-AG/ifc-lite/pull/7405) [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6) Thanks [@louistrue](https://github.com/louistrue)! - Lists can show and filter on the IFC `LongName` attribute, so a room schedule can put each IfcSpace's room name next to its number. The column works for every class that declares `LongName` (IfcSite, IfcBuilding, IfcBuildingStorey, IfcSpace, IfcProject and, from IFC4, IfcZone and the spatial zones and systems) and is empty for classes without it. The "Space Areas" and "Zones & Systems" presets now include it.
  
  `@ifc-lite/lists`: `ENTITY_ATTRIBUTES` gains `LongName`, and `ListDataProvider` gains the optional `getEntityLongName`. `@ifc-lite/parser`: `extractEntityAttributesOnDemand` also returns `longName`, read at the attribute position of the model's own schema.

- [#7006](https://github.com/LTplus-AG/ifc-lite/pull/7006) [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7) Thanks [@louistrue](https://github.com/louistrue)! - Load tracing (`?perfTrace=1`) now covers the parser worker and the post-stream phases. `@ifc-lite/load-trace` adds `createWorkerPhaseTrace` for spans inside one long worker handler. `WorkerParser.parseColumnar` takes an optional `trace` and records `parser.worker` with the worker's `parser.parse`, `parser.entityIndexWait`, `parser.wasmInit`, per-phase `columnar.*`, `parser.spatialReady.serialize` and `parser.transport.serialize` spans under it, plus the main-thread `parser.hydrate`. `Scene.flushPending` and `Scene.finalizeStreamingAsync` take an optional trailing `trace` and record `scene.flushPending` and `scene.finalize` (with `scene.finalize.regroup`). The viewer records streaming batches, camera fit and refit, queue drain, instanced shard decode/upload, the first placed BVH build and the first tier-1 search index on the load that produced them. With tracing off every call site stays a no-op.

- [#7124](https://github.com/LTplus-AG/ifc-lite/pull/7124) [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9) Thanks [@louistrue](https://github.com/louistrue)! - Allow canonical material readers to consume native mutation views for current assignment precedence, relationship edits and material/property fields. Add materialAssignmentsAvailable for consumers to distinguish proven complete membership from unavailable transported source relationships.

- [#7439](https://github.com/LTplus-AG/ifc-lite/pull/7439) [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73) Thanks [@louistrue](https://github.com/louistrue)! - Apply the additive SI offset of an `IfcConversionBasedUnitWithOffset` (°F) wherever a resolved unit's scale is used: `scaleMeasureValue` / `scaledPropertyValue` (model diff) now gives 293.15 K for 68 °F instead of 37.78, and the viewer's display-unit conversion, chart field columns and table-cell write-back keep the unit's offset. `Property` gains an optional `unitSiOffset`, which the mutation overlay carries through. Rules, whose SI conversion is a factor only, report no SI factor for such a value instead of a wrong one.

- [#7436](https://github.com/LTplus-AG/ifc-lite/pull/7436) [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4) Thanks [@madsik](https://github.com/madsik)! - A project length unit that defaulted to metres is now reported through `onDiagnostic`, and the parsed store records where its scale came from ([#7395](https://github.com/LTplus-AG/ifc-lite/issues/7395), part 3). `IfcDataStore.lengthUnitSource` is `'declared'` when the first IFCPROJECT's IFCUNITASSIGNMENT declares a LENGTHUNIT that resolves, and `'default'` when `lengthUnitScale` is the unconfirmed 1.0 assumed otherwise: no IFCPROJECT, no UnitsInContext, an assignment without a LENGTHUNIT, an unrecognised SI prefix, or an unreadable project or assignment. `parseColumnar` sends the reason to `onDiagnostic` once per parse, as `units: ` followed by the same sentence the console has printed since [#2104](https://github.com/LTplus-AG/ifc-lite/issues/2104) (`<reason>, defaulting to meters (unconfirmed — see issue [#2104](https://github.com/LTplus-AG/ifc-lite/issues/2104))`); the console line is unchanged. A caller of `validateIDS` can now qualify or withhold a result that compared lengths, areas or volumes under an assumed metre, without any change to the IDS report. The field travels through the worker transport; it is absent on stores not parsed from STEP here.

- [#7383](https://github.com/LTplus-AG/ifc-lite/pull/7383) [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a) Thanks [@louistrue](https://github.com/louistrue)! - Share the STEP writer's source-project assigned length-unit resolver and exact
  label normalization with canonical reader consumers. Export behavior keeps its
  existing source-record and deletion-filter eligibility contract.

- [#7201](https://github.com/LTplus-AG/ifc-lite/pull/7201) [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf) Thanks [@louistrue](https://github.com/louistrue)! - Share effective native metadata records with the existing structural reader and its bounded applied-load/support walk. Read current edited and authored structural fields with STEP precedence rather than immutable source values.

- [#7378](https://github.com/LTplus-AG/ifc-lite/pull/7378) [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af) Thanks [@louistrue](https://github.com/louistrue)! - Export default-history type-owned quantity edits through HasPropertySets instead of an invalid IfcRelDefinesByProperties type target. Reuse canonical source type quantity extraction and preserve raw untouched physical quantities, explicit native units, Formula, set metadata, unrelated definitions and shared owners with copy-on-write. Expose extractTypeEntityOwnQuantities for callers reading a type object directly; source-only reads retain their existing semantics.
  
  Preserve native quantity definition GlobalIds through canonical instance claiming. Add an opt-in empty-instance projection for native exporters so deleting a last numeric member removes only that definition ownership; ordinary quantity reads retain their default omission behavior.
  
  The current native type-quantity reader includes the resolved explicit IFC unit category so type-owned exports refuse dimension changes that would retain an incompatible unit. Source-only output remains unchanged.
  
  Project supported history-nominated type quantity journal values through the canonical current reader before native export. Retain GUID-based instance claiming and native unit metadata, resolve supported length replacement labels through shared unit resolvers, and preserve explicit unit removal. Standalone skipped-history export nomination and source-only reads remain unchanged.
  
  Share source-project assigned length-unit eligibility and label normalization
  between current Type quantity reading and STEP export. Preserve existing
  GUID-owned quantity-set order when projecting tracked edits.
  
  Generated quantity sets now reach the export target schema through one
  conversion site, so an IFC4 model exported as IFC2X3 writes four-slot
  occurrence and Type-owned quantities without the IFC4 Formula attribute.

- [#6801](https://github.com/LTplus-AG/ifc-lite/pull/6801) [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9) Thanks [@louistrue](https://github.com/louistrue)! - Read tasks' output products from `IfcRelAssignsToProduct` ([#6749](https://github.com/LTplus-AG/ifc-lite/issues/6749)). buildingSMART's construction-scheduling examples link each `IfcTask` to the product it builds this way: the task goes in `RelatedObjects` and the product in `RelatingProduct`. Before this change only `IfcRelAssignsToProcess` inputs were read, so these schedules reached the Gantt with no products. Each task now has `outputProductExpressIds` / `outputProductGlobalIds`, kept separate from the input lists. `taskProductExpressIds` / `taskProductGlobalIds` return inputs and outputs together. The 4D animation, Gantt ↔ 3D selection, the Properties schedule card, charts and product unassign all use both lists. Edited exports write outputs back as `IfcRelAssignsToProduct` and remove the original relation. Cost items assigned to the same product are kept. In sandbox scripts, outputs appear as `OutputProductExpressIds` / `OutputProductGlobalIds`.

### Patch Changes

- [#7213](https://github.com/LTplus-AG/ifc-lite/pull/7213) [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a) Thanks [@louistrue](https://github.com/louistrue)! - Keep an explicitly unset IfcMaterial Name resolved when decoding IfcMaterialList, while retaining uncertainty for unreadable or invalid material references.

- [#6991](https://github.com/LTplus-AG/ifc-lite/pull/6991) [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3) Thanks [@louistrue](https://github.com/louistrue)! - Main-thread health and structural counters ([#6957](https://github.com/LTplus-AG/ifc-lite/issues/6957)), all off unless load tracing is on (`?perfTrace=1`, benchmark runs). `@ifc-lite/load-trace` adds a realm-wide counter registry (`perfCounters`, `perfCount`, `perfTally`, `countCopy`) whose per-load deltas, plus every counter a worker posts back, land on `LoadTraceSnapshot.counters` / `.workerCounters`; a `long-animation-frame` / `longtask` monitor (`startFrameMonitor`) summarised per load and per innermost span as `.mainThread`; `accountWorkerMessages`, one wrapper counting a worker's messages, estimated structured-clone bytes, transferred and shared bytes per direction; and `meterTypedArrayArgs`, which counts the typed-array bytes handed to a wasm API object. The geometry pool, parser, scan and cache-compression workers go through that wrapper, geometry workers meter their wasm ingress and flush counters before the pre-pass worker is terminated, the renderer counts GPU buffer creations, uploaded bytes, `mergeGeometry` calls and finalize rebuilds, and the viewer counts store writes and notifications, full source copies and the per-append model-index re-spread. With tracing off each call site is one boolean test and every wrapper returns its target unchanged.

- [#7388](https://github.com/LTplus-AG/ifc-lite/pull/7388) [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722) Thanks [@louistrue](https://github.com/louistrue)! - Preserve unresolved explicit native quantity units and prevent project-unit fallback from publishing an unknown physical magnitude. Viewer declared-volume bases now honor canonical per-quantity units across Properties and zone tables.
  
  Zone writeback now refuses physical quantity output when the current project target volume unit is unavailable, while retaining readable explicit-unit totals and safe zone labels.

- [#7409](https://github.com/LTplus-AG/ifc-lite/pull/7409) [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed) Thanks [@louistrue](https://github.com/louistrue)! - `extractEntityAttributesOnDemand` now finds entities that are only in the deferred entity index, so their GlobalId, Name, Description, ObjectType, Tag and LongName are no longer empty.

- [#7191](https://github.com/LTplus-AG/ifc-lite/pull/7191) [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d) Thanks [@louistrue](https://github.com/louistrue)! - Read document metadata and assignments through the canonical native mutation readers. Preserve document target identity and unresolved source-origin markers when source bytes are unavailable.

- [#7124](https://github.com/LTplus-AG/ifc-lite/pull/7124) [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9) Thanks [@louistrue](https://github.com/louistrue)! - Decode public typed mutation values in the canonical property reader so live material and element properties retain their IFC data types before STEP export.

- [#7277](https://github.com/LTplus-AG/ifc-lite/pull/7277) [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a) Thanks [@louistrue](https://github.com/louistrue)! - Read columnar GlobalId and Name from existing schema metadata so non-root Names cannot pollute the root identity index; preserve absent and explicit-empty Names.

- [#7158](https://github.com/LTplus-AG/ifc-lite/pull/7158) [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890) Thanks [@louistrue](https://github.com/louistrue)! - Read classifications through live definition, reference, association and defining-type edits. Optional mutation views on the existing classification readers preserve model isolation, native export attribute precedence, revision freshness and unresolved source data. Rules now use those effective inputs and do not certify an explicit system as absent when a classification chain is unresolved.

- [#7398](https://github.com/LTplus-AG/ifc-lite/pull/7398) [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77) Thanks [@louistrue](https://github.com/louistrue)! - The WebAssembly entity scan now reports dropped and skipped records through `onDiagnostic`, the same as the TypeScript tokenizer ([#7393](https://github.com/LTplus-AG/ifc-lite/issues/7393)). `scanEntitiesFast` and `scanEntitiesFastBytes` still return an array, which now also carries `oversizedIdCount` and `malformedRecordCount` properties. `parseColumnar` with `wasmApi` passes both counts to `onDiagnostic` using the same messages as the tokenizer path, and to `EntityScanResult`. Each refusal is still logged to the console once.
- Updated dependencies [[`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2), [`97cb49c`](https://github.com/LTplus-AG/ifc-lite/commit/97cb49c1408e8661db35e914d1a71c2909f1a1dc), [`1ea1c40`](https://github.com/LTplus-AG/ifc-lite/commit/1ea1c4084c53dc941906ac7ed2d2debfa819787a), [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`caf0c30`](https://github.com/LTplus-AG/ifc-lite/commit/caf0c3077bf3b132fc60a6805eb849580d6fd5db), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`f4d37ab`](https://github.com/LTplus-AG/ifc-lite/commit/f4d37abcd7c4fa6f41c82daf81f8f62eb8fd4ae0), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`ffa9be8`](https://github.com/LTplus-AG/ifc-lite/commit/ffa9be8e4164ef0d2e54806ff2a923e0fe52cef9), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77)]:
  - @ifc-lite/load-trace@0.2.0
  - @ifc-lite/ifcx@4.4.0
  - @ifc-lite/wasm@10.4.0
  - @ifc-lite/data@6.2.0

## 9.2.0

### Minor Changes

- [#6625](https://github.com/LTplus-AG/ifc-lite/pull/6625) [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in STEP map-unit normalization to metres while preserving physical map coordinates, project geometry and project units. Export the immutable shared IFC SI-prefix factors for the normalization consumer, so readers and writers use the same factors. Unsupported coordinate operations, ambiguous project units and retained WKT unit definitions are preserved with explicit export warnings.

- [#6522](https://github.com/LTplus-AG/ifc-lite/pull/6522) [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4) Thanks [@louistrue](https://github.com/louistrue)! - Preserve per-model spatial metadata in collaboration rooms and allow reconstructed stores to retain pre-extracted georeferencing through worker transport. Synchronize subsequent georeference edits through the same room metadata and expose the canonical computeTransformMatrix helper to keep derived transforms coherent. Older rooms remain readable without fabricated coordinate offsets.

### Patch Changes

- [#6472](https://github.com/LTplus-AG/ifc-lite/pull/6472) [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b) Thanks [@louistrue](https://github.com/louistrue)! - The Model workspace rail gets Room ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232) M4). Room reads the storey's walls on demand and shows every area they enclose, with its area, in the plan and in 3D. Click inside one to make it an IfcSpace, or switch to Draw and outline a free room as a rectangle or a polygon. Auto makes every enclosed area that has no room yet a room, as one undo step, and never lays a second room over one the model already has. Rooms follow the walls' inner faces, axes or outer faces. A room is a snapshot of the walls when it is made: select rooms and press Update rooms to re-derive their outlines (and floor areas) from the walls as they are now. Shift+O or "Make rooms" in the command palette starts the tool. It replaces the interim "Draw spaces" command, whose rectangle and polygon drawing is now the Room tool's Draw mode.
  
  `effectiveStoreyId` now puts an IfcSpace its storey aggregates on that storey while edits are pending, as it already did without them. Split and Update rooms refused every IfcSpace of an edited model before.
- Updated dependencies [[`89be760`](https://github.com/LTplus-AG/ifc-lite/commit/89be760d4eb8adba93e9f5660f6e4ceda0c507d5), [`dd8e27c`](https://github.com/LTplus-AG/ifc-lite/commit/dd8e27cccbfd27cc6c16f09d66542c1c9bd17075), [`526a91b`](https://github.com/LTplus-AG/ifc-lite/commit/526a91bdf33e2be2d6167df95a68db343b5337c0), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0)]:
  - @ifc-lite/wasm@10.3.0

## 9.1.0

### Minor Changes

- [#6412](https://github.com/LTplus-AG/ifc-lite/pull/6412) [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d) Thanks [@louistrue](https://github.com/louistrue)! - [#5236](https://github.com/LTplus-AG/ifc-lite/issues/5236): structural extraction reads the session's effective entities.

- [#6054](https://github.com/LTplus-AG/ifc-lite/pull/6054) [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f) Thanks [@louistrue](https://github.com/louistrue)! - Property rules and rule-set property subjects take a `memberPath` that reads one member of an `IfcComplexProperty` by name, one entry per nesting level (`['Frame', 'Width']`). It works the same in search, applicability and validation, and a member keeps its own unit, so `valueUnit: 'si'` and unit checks see it. A property that is not complex, or has no such member, reads as absent. Without `memberPath` a complex property still reads as its members' joined text. A server-parsed model carries no member breakdown, so there a `memberPath` rule reads as absent. The IDS export refuses a rule with `memberPath`, because no IDS facet can address a member. The parser now exposes a complex property's members as `members` on each extracted property. The rule chips and the validation subject picker have a member field.

- [#6344](https://github.com/LTplus-AG/ifc-lite/pull/6344) [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a) Thanks [@louistrue](https://github.com/louistrue)! - Add effective spatial member enumeration for live containment edits.

- [#6418](https://github.com/LTplus-AG/ifc-lite/pull/6418) [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b) Thanks [@louistrue](https://github.com/louistrue)! - [#5236](https://github.com/LTplus-AG/ifc-lite/issues/5236): material property extraction now reads the live entity set.

- [#6406](https://github.com/LTplus-AG/ifc-lite/pull/6406) [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199) Thanks [@louistrue](https://github.com/louistrue)! - Add `effectiveStoreyId` for resolving edited containment and aggregation, and duplicate in-store products into their effective containing storey ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)).

### Patch Changes

- [#6069](https://github.com/LTplus-AG/ifc-lite/pull/6069) [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC material associations forwarded by the server, including their names, categories, and definition identities, so models parsed by the server can evaluate material values without mistaking partial legacy payloads for verified mismatches.

- [#6425](https://github.com/LTplus-AG/ifc-lite/pull/6425) [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5) Thanks [@louistrue](https://github.com/louistrue)! - Split material-property and structural parsing helpers into focused modules without changing the parser API.

- [#6054](https://github.com/LTplus-AG/ifc-lite/pull/6054) [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcPropertyReferenceValue` now reads as the `Name` of the object it references (a material, person, document, classification reference, …). If the object has no `Name`, it reads as its `Identification`, and failing that as `#<id>`. The parser used to take the `UsageName` slot for the reference, so every reference property read as empty. That was a bug, and rules and the property panel now see the referenced name. It also applies to references nested inside a complex property. IDS property checks on a reference property now compare against that name as well. The server's data model (`apps/server`) had the same slot bug and now reads references the same way, and so does the Rust mutation-log STEP writer's property base.
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`46efab7`](https://github.com/LTplus-AG/ifc-lite/commit/46efab72317a6f9603f236f6f4784e1c7bdb6be4), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`8ac81f7`](https://github.com/LTplus-AG/ifc-lite/commit/8ac81f7346ac346d2b8279b44df72a1679d105f3), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`443e013`](https://github.com/LTplus-AG/ifc-lite/commit/443e013ac6c1b5664a43c9b5df2e5600219c706b), [`d3d2d6f`](https://github.com/LTplus-AG/ifc-lite/commit/d3d2d6fd64ef66ffb6dc4f117c188661ecfa05a5), [`c2b72b7`](https://github.com/LTplus-AG/ifc-lite/commit/c2b72b78ac6da3830267eec5f32cc6baf22055d8), [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f), [`509a65e`](https://github.com/LTplus-AG/ifc-lite/commit/509a65e267ea45a4f5e8285a1e34b9b54fa70dbb), [`9bd4d3c`](https://github.com/LTplus-AG/ifc-lite/commit/9bd4d3c88336de33eb20d3d405989c1f2d8297cf), [`88b454a`](https://github.com/LTplus-AG/ifc-lite/commit/88b454a10da0f27b90799cbc1469fccf9d70a2c7), [`1eb821b`](https://github.com/LTplus-AG/ifc-lite/commit/1eb821b9e6223fdf0243d3ad3dd7e0ca14e84e13), [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb), [`773a54f`](https://github.com/LTplus-AG/ifc-lite/commit/773a54ff450d872bc6cd49ec7e0a1108b965cf96), [`da22190`](https://github.com/LTplus-AG/ifc-lite/commit/da22190245789a7e3240b8dbb6de5717415ac448), [`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180), [`673cb3f`](https://github.com/LTplus-AG/ifc-lite/commit/673cb3f38c1eea117c2176565b6937538c3dfaa5), [`0ae5784`](https://github.com/LTplus-AG/ifc-lite/commit/0ae5784d8251134aab778e9c86e787f2f77286cd)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/wasm@10.2.0
  - @ifc-lite/ifcx@4.3.0
  - @ifc-lite/encoding@2.3.0

## 9.0.0

### Major Changes

- [#5675](https://github.com/LTplus-AG/ifc-lite/pull/5675) [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d) Thanks [@louistrue](https://github.com/louistrue)! - STEP re-export no longer turns a source `FILE_NAME` author or organization of `$` (or `($)`) into `()`, which is not a valid `LIST [1:?]` and failed IfcOpenShell validation. The exporter now writes its `('')` default for those ([#5470](https://github.com/LTplus-AG/ifc-lite/issues/5470)).
  
  BREAKING: `IfcSourceHeader.author` and `.organization` (re-exported by `@ifc-lite/parser`, and returned by `parseSourceHeader`) are now optional. They are absent when the source wrote `$`, a list of only unset entries, or no `FILE_NAME` record. They are `[]` only for a literal `()`, which still round-trips as `()`. Code that reads them must handle `undefined`, e.g. `header.author ?? []`.

### Minor Changes

- [#5545](https://github.com/LTplus-AG/ifc-lite/pull/5545) [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9) Thanks [@louistrue](https://github.com/louistrue)! - **Behaviour change:** element rules now read list, enumerated and table property values member by member, in search, applicability and validation, and so in everything built on the same filter evaluator (appearance query scopes, clash set filters, chart filters). The `unit` requirement's reported value lists each member with its unit. In validation, `eq` and `ne` choose number or text comparison per member, so one text cell in a table no longer forces every number cell to a text comparison. A positive operator passes when ANY member matches. A negated operator (`ne`, `notContains`, `notMatches`) passes only when NO member has the value.
  
  Before, these rules compared the joined display string, so results change for existing list-valued properties. Against the list `Colors = (Red, Blue)`:
  - `Colors = Blue` used to fail and now passes.
  - `Colors = "Red, Blue"` used to pass and now fails.
  - `Colors != Red` used to pass and now fails.
  
  Each bound of a range is checked against the members on its own, so on a table `>= 15 AND <= 5` passes when some cell is ≥ 15 and another is ≤ 5. In search, negated operators also stop passing on a single non-matching property set when a regex set name matches several sets. That is the NONE rule validation already applied.
  
  The set checks (`unique`, `aggregate`, `compare`) still read each property as one whole value (a list's joined text, a table's `Table (N rows)` summary), so their results do not change.
  
  Bounded values and complex properties keep their display value. Lens colouring, the CLI's `--where` and bulk-edit queries are not rules and keep their own matching. Models whose properties come from a server-parsed property table carry no structure marker, so they keep the joined value.
  
  `@ifc-lite/parser` marks each extracted property with a `structure` (`enumerated`, `bounded`, `list`, `table`, `reference`, `complex`) when it is not a single value, and exports the `ExtractedProperty` type. `@ifc-lite/data`'s `Property` declares the same field, and `MutablePropertyView` keeps it on base properties. The filter value suggestions offer list members. `propertyCandidates` and `readSubjectWhole` are exported.

### Patch Changes

- Updated dependencies [[`bf32c6a`](https://github.com/LTplus-AG/ifc-lite/commit/bf32c6a128d9ce1c8d9d2a0efcfe7f8754c3d01c), [`d376d2c`](https://github.com/LTplus-AG/ifc-lite/commit/d376d2c02ff35ea25efca5983626fa0b8073bc90), [`975c430`](https://github.com/LTplus-AG/ifc-lite/commit/975c43086065cc7eaaf841d18f6f5ecbe626f0bd), [`b218ab4`](https://github.com/LTplus-AG/ifc-lite/commit/b218ab440fc09011c6bb1d39524525120e119cb1), [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9), [`6bf4181`](https://github.com/LTplus-AG/ifc-lite/commit/6bf418103e872f13666037ae4868e03468e3840c), [`d2cfb9e`](https://github.com/LTplus-AG/ifc-lite/commit/d2cfb9e66affc2674d6de5da44ecdc5d8a76b59e), [`477c1d5`](https://github.com/LTplus-AG/ifc-lite/commit/477c1d5ef5bb5057ff12f9d074270ec2359b39e1), [`db7f991`](https://github.com/LTplus-AG/ifc-lite/commit/db7f991eb63998c65389a28e7331ac984a5448ad)]:
  - @ifc-lite/wasm@10.1.1
  - @ifc-lite/data@6.0.0
  - @ifc-lite/ifcx@4.2.1

## 8.2.0

### Minor Changes

- [#5568](https://github.com/LTplus-AG/ifc-lite/pull/5568) [`579b759`](https://github.com/LTplus-AG/ifc-lite/commit/579b7590bfe79cad5689cc89ab8082f95b5d6ea3) Thanks [@louistrue](https://github.com/louistrue)! - Parsing no longer prints to the host console by default. Every `parseColumnar` call emitted ~16 unconditional `console.log` lines (`[parseLite] categorize …`, `[IfcParser] Fast scan …`), so the three-line snippet in the README produced fourteen lines of internal phase timings, and any CLI command writing JSON to stdout got them interleaved into its payload. These are telemetry, and the package already had two channels for them: the structured `onDiagnostic` callback, which is unchanged, and `@ifc-lite/data`'s `createLogger`, whose `debug` level is gated on `IFC_DEBUG` (`IFC_DEBUG=true` in Node, `localStorage.setItem('IFC_DEBUG', 'true')` in a browser). The timings are now routed through the latter, so `IFC_DEBUG=true` still prints exactly what it printed before.

### Patch Changes

- Updated dependencies [[`223f4d7`](https://github.com/LTplus-AG/ifc-lite/commit/223f4d71f26d074ba949f77031dc24f559da34ca), [`0576221`](https://github.com/LTplus-AG/ifc-lite/commit/0576221cbd57276bce8da8d709045e2ae398a0df), [`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0), [`69dceea`](https://github.com/LTplus-AG/ifc-lite/commit/69dceeac3743944ad476e4338d38712f5cd1f12d)]:
  - @ifc-lite/wasm@10.0.1
  - @ifc-lite/data@5.2.0

## 8.1.0

### Minor Changes

- [#5305](https://github.com/LTplus-AG/ifc-lite/pull/5305) [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking (`@ifc-lite/ids`):** `PropertyValueResult.dataType` and `PropertySetInfo` properties' `dataType` are now `string | undefined`, where `undefined` means the type is unknown. Code that assumed a `string` must handle `undefined`.
  
  An IDS property facet that requires a `dataType` now **fails** when the property's dataType is unknown, instead of skipping the check ([#5224](https://github.com/LTplus-AG/ifc-lite/issues/5224)). A spec that demanded `IFCBOOLEAN` used to pass `"not-a-boolean-at-all"` whenever the stored property carried no dataType.
  
  - `@ifc-lite/ids`: the new failure type `PROPERTY_DATATYPE_UNKNOWN` holds under every optionality, `prohibited` included, so "cannot verify" is never a pass. It has messages in both formatters and in en/de/fr. Only a property flagged `dataTypeMixed` (an `IfcPropertyTableValue`, whose columns differ in type by design) is exempt, and it defers to the value match, as upstream ifctester does. The property overlay resolver no longer manufactures `''` for a correction created without a dataType. `PropertySetInfo` properties now type `dataType` as `string | undefined` and gain `dataTypeMixed`. A predefined property set's attributes (`IfcDoorPanelProperties.PanelOperation`, …) take their declared EXPRESS type as their dataType.
  - `@ifc-lite/parser`: `IfcPropertyListValue` and `IfcPropertyEnumeratedValue` carry the one `dataType` their members share, and a table sets `dataTypeMixed`. The new export `getAttributeTypeForSchema` returns an attribute's declared EXPRESS type.
  - `@ifc-lite/data`: `Property` gains `dataTypeMixed`.
  - `@ifc-lite/server-client`: `Property` gains `data_type_mixed`, decoded from the server's new `data_type_mixed` column (data-model payload v7).

- [#5554](https://github.com/LTplus-AG/ifc-lite/pull/5554) [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456) Thanks [@louistrue](https://github.com/louistrue)! - Schedule reads pending entity edits, creations, deletions and retypes through export-equivalent records; the viewer refreshes cached schedule data when mutations change.

- [#5298](https://github.com/LTplus-AG/ifc-lite/pull/5298) [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5) Thanks [@louistrue](https://github.com/louistrue)! - `extractAllMaterialsOnDemand` now consults the relationship graph before it gives up on a store without source bytes, such as a server-parsed model ([#5227](https://github.com/LTplus-AG/ifc-lite/issues/5227)). The classification resolver already did this for [#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948). When the graph proves a material association, it returns one `{ type: 'Material', unresolved: true }` marker per association instead of `[]`, so callers can tell "has a material this store cannot read" apart from "no material". `MaterialInfo` gains the optional `unresolved` flag.

- [#5306](https://github.com/LTplus-AG/ifc-lite/pull/5306) [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610) Thanks [@louistrue](https://github.com/louistrue)! - Rule sets can now assert the unit a value is recorded in, e.g. "Width is recorded in mm". The new `unit` requirement kind (`{ kind: 'unit', subject, unit: 'mm' }`) takes a property or quantity subject. An element passes when every value of that subject is recorded in the unit. The unit is the value's explicit unit, or the project unit for its measure type when it has none. IDS 1.0 cannot express this check. `readSubject` reports those units as `valueUnits`. A quantity's explicit `Unit` now also sets the unit label shown for it, where before the project unit was always shown. The parser's quantity records carry that explicit unit's symbol as `explicitUnit`. The Data validation editor offers the new kind as "Unit".

### Patch Changes

- [#5337](https://github.com/LTplus-AG/ifc-lite/pull/5337) [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a broken classification chain (a dangling `ReferencedSource`, an unreadable entity, an entity of an unexpected type, or a cycle) reporting a confident `CLASSIFICATION_SYSTEM_MISMATCH` instead of `CLASSIFICATION_UNRESOLVED`. `walkClassificationChain` (`@ifc-lite/parser`) and the structurally identical `IfcExternalReferenceRelationship` walk in `@ifc-lite/ids`'s `resolveClassifications` both stopped without reporting anything when the chain could not be followed to an `IfcClassification` root, leaving `system` `undefined` — indistinguishable from a chain that legitimately ends without naming one (`ReferencedSource` omitted, which is schema-legal). Both walks now mark the classification record `unresolved` when the chain genuinely could not be resolved, so the IDS classification facet reports `CLASSIFICATION_UNRESOLVED` (the same fail-closed path [#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948) already established) instead of asserting a system mismatch the data never proved.

- [#5295](https://github.com/LTplus-AG/ifc-lite/pull/5295) [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590) Thanks [@louistrue](https://github.com/louistrue)! - Every schema-specific reader of the IFC4 entity table now uses `ENTITIES_IFC4_EXPRESS`, a new `@ifc-lite/data` export ([#5204](https://github.com/LTplus-AG/ifc-lite/issues/5204)). It is `ENTITIES_IFC4` checked against the IFC4 EXPRESS schema:
  - Rows IFC4 does not declare are dropped. These are the draft alignment-extension entities such as `IfcAlignment2DHorizontal` and `IfcLinearPlacement`.
  - Attribute lists follow EXPRESS, so `IfcCartesianPointList2D`/`3D` lose the IFC4X3-only `TagList`.
  - The attribute-less defined-type rows are kept.
  
  The corrections are generated from `@ifc-lite/parser`'s EXPRESS registry by `scripts/generate-ifc4-express-corrections.mjs`, and CI checks that they are up to date. This fixes:
  - `@ifc-lite/data`: `getEntities('IFC4')`, `findEntity('IFC4', …)` and `expandTypeNamesToDescendants`, which is what the IDS auditor reads;
  - `@ifc-lite/parser`: `getAttributeNamesAcrossSchemas` / `isKnownType`;
  - `@ifc-lite/mcp`: the schema tables;
  - `@ifc-lite/export`: the subset-export attribute reader, the product/root type sets and the STEP retype re-layout. The retype re-layout could previously write a class IFC4 lacks, or a spurious `TagList` argument, into a file declaring `FILE_SCHEMA(('IFC4'))`;
  - `@ifc-lite/ifcx`: the building-element family.

- [#5281](https://github.com/LTplus-AG/ifc-lite/pull/5281) [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412) Thanks [@louistrue](https://github.com/louistrue)! - Fix a corrupted STEP numeric literal (e.g. a dropped comma fusing `1.52,3.0` into `1.52.3`) silently parsing as the truncated value `1.52` instead of being refused. `parseAttributeValue`'s numeric fallback and `getNumber` now require the token to match the STEP REAL/INTEGER grammar in full before trusting `parseFloat`, and preserve the raw token otherwise — the same refuse-and-warn shape already used for an overflowing literal like `1.0E400`.

- [#5432](https://github.com/LTplus-AG/ifc-lite/pull/5432) [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97) Thanks [@louistrue](https://github.com/louistrue)! - Property and quantity rules can compare in SI units: `valueUnit: 'si'`, the "SI" toggle on the chip. Each value is converted with its own unit before the comparison: an explicit `Unit`, else the project unit for its measure type. This works in search, applicability and validation. `idsToRuleSet` sets it on every imported numeric check, so an imported IDS gives the same verdicts on a millimetre model as the IDS checker does. `ruleSetToIds` takes the loaded `models` and writes model-unit numeric checks to the IDS in SI. A rule whose unit can't be settled (no models, or models that disagree) is refused with the reason. The SI-units caveat note is gone. `readSubject` now also reports `valueSiScales`. `TypePropertyInfo` now declares the `unit` / `unitSiScale` its property rows already carry.
- Updated dependencies [[`2523acc`](https://github.com/LTplus-AG/ifc-lite/commit/2523acc5881252316439de2f69f7fab4266d559f), [`5909977`](https://github.com/LTplus-AG/ifc-lite/commit/5909977e0631cc242c421b5ded6c887acadd92ba), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`32ac1f9`](https://github.com/LTplus-AG/ifc-lite/commit/32ac1f9846a5703c63ea859e5aeaf224f164db0c), [`c8fcbfb`](https://github.com/LTplus-AG/ifc-lite/commit/c8fcbfbfcc8e45526ef93c84ee8a254df586c10b), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`3166183`](https://github.com/LTplus-AG/ifc-lite/commit/31661831c8137f31aa6c3b0da286832ed6e16a7b), [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d), [`87d62bc`](https://github.com/LTplus-AG/ifc-lite/commit/87d62bca61704029b92882f2dd280dd497a77bd7), [`be636b4`](https://github.com/LTplus-AG/ifc-lite/commit/be636b414c11e7c5b77c2b98d0e916822ac39d09), [`58691b3`](https://github.com/LTplus-AG/ifc-lite/commit/58691b362d67ab87f666d76d6ee27e39d1ec45f9), [`e6f46cb`](https://github.com/LTplus-AG/ifc-lite/commit/e6f46cbaf7d2ea515296f40497556b2b31bc5bd2), [`76d1119`](https://github.com/LTplus-AG/ifc-lite/commit/76d1119fb1573ef81f50d03c04026be3c83674ce), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`897eb6c`](https://github.com/LTplus-AG/ifc-lite/commit/897eb6c15342ad20a032b40fcb803559bf1a10f7), [`177f6d1`](https://github.com/LTplus-AG/ifc-lite/commit/177f6d18decd296ab6c25e7ec1d8200e461ceda0)]:
  - @ifc-lite/wasm@10.0.0
  - @ifc-lite/data@5.1.0
  - @ifc-lite/ifcx@4.2.0

## 8.0.0

### Major Changes

- [#4992](https://github.com/LTplus-AG/ifc-lite/pull/4992) [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342) Thanks [@louistrue](https://github.com/louistrue)! - Release `@ifc-lite/parser` as a new major because its public store implementations now satisfy the source-breaking `@ifc-lite/data` `EntityTable` contract introduced for absent-versus-empty entity names. Consumers implementing or structurally typing the previous table contract must not receive that change through a compatible parser range.

### Minor Changes

- [#5009](https://github.com/LTplus-AG/ifc-lite/pull/5009) [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43) Thanks [@louistrue](https://github.com/louistrue)! - Index every schema-resolvable `IfcRelationship` subtype as an exact typed edge, expose exact inbound/outbound relationship rows through the SDK, MCP, and viewer, and allow `related()` queries for every indexed `IfcRel*` name. Bump the cache format so graphs cached before the expanded indexing are reparsed instead of silently omitting the new edge buckets. `@ifc-lite/parser` also exports `resolveEffectiveEntityRecord`, the one place a read model folds a queued retype (name-based re-layout), named and positional edits into an entity record exactly as export writes it; the CLI, MCP and viewer read surfaces use it.

- [#5016](https://github.com/LTplus-AG/ifc-lite/pull/5016) [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837) Thanks [@louistrue](https://github.com/louistrue)! - Add the loaded-model cost-authoring foundation: mutation-aware cost reads, effective created-record export, schema-consistent cost builders, relationship assignment, reference-safe removal, and StoreEditor entity-type/schema lookup.

- [#4967](https://github.com/LTplus-AG/ifc-lite/pull/4967) [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca) Thanks [@louistrue](https://github.com/louistrue)! - Adapters for the successor-matching work (issue [#4955](https://github.com/LTplus-AG/ifc-lite/issues/4955)). **parser**: `spatialContainerPath` (an element's nearest spatial container as a name path, never GlobalIds) and `authoredKeyValue` / `parseAuthoredKeySpec` (an authored identifier: `Tag`, or `Pset.Prop`), shared by every diff adapter so three copies cannot drift. **cli**: `diff --key-from Tag|Pset.Prop` keys the comparison on an authored identifier (`prop:<value>` where present and unique, GlobalId elsewhere, shared values refused with a warning); `--lineage-out` / `--lineage-in` write and replay the 1:k lineage; `--accept <map.json>` folds a reviewed identity map into it as `replaced`; `--lineage-out` refuses to overwrite an input model like `--identity-out` does; and a new `ifc-lite rekey <table.csv|json> --lineage F --out F [--key-column] [--policy] [--orphans]` carries an external table across a revision. Every fingerprint now carries `container`. **mcp**: `model_diff` gains `key_from` and echoes `keyProperty` / `duplicateAuthoredKeys`. **viewer**: the compare adapter accepts `keyProperty` and fills `container`; a report row compared on an authored key exports it in a `Key` column (present only when one was used, so existing CSVs are byte-identical) and never in the GlobalId column; BCF text prints `Key:` for it.

- [#4991](https://github.com/LTplus-AG/ifc-lite/pull/4991) [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c) Thanks [@louistrue](https://github.com/louistrue)! - Add distinct relationship graph edge types for IFC structural activity, member, eccentricity, and IFC2X3 structural-element connections.

### Patch Changes

- [#4958](https://github.com/LTplus-AG/ifc-lite/pull/4958) [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157) Thanks [@louistrue](https://github.com/louistrue)! - `EntityTable` gains `getNameOrUndefined(expressId)`, a display-neutral sibling of `getName` that returns `undefined` for an entity whose `Name` attribute is genuinely absent (STEP `$`) instead of folding it into `''` the way `getName` still does for every existing display caller. **Major, not minor**: `getNameOrUndefined` is a REQUIRED interface member (not optional), so any downstream implementation of `EntityTable` (a typed mock, a third-party table) that doesn't already provide it fails to compile — a source-breaking change, not an additive one. `EntityTableBuilder.add`'s `name` parameter now accepts `string | undefined` so a builder can record that distinction in the first place, and the columnar parser (`@ifc-lite/parser`) now passes a real `undefined` through for an absent `Name` instead of coercing it to `''` before the entity table ever sees it ([#4930](https://github.com/LTplus-AG/ifc-lite/issues/4930)).

- [#4957](https://github.com/LTplus-AG/ifc-lite/pull/4957) [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77) Thanks [@louistrue](https://github.com/louistrue)! - `EntityTable.getTypeName()` returns the literal string `'Unknown'`, not `null`/`undefined`, for rows it can't resolve, so `getTypeName(id) || fallback` silently kept `'Unknown'` instead of falling back — breaking element duplication on imported models ([#4933](https://github.com/LTplus-AG/ifc-lite/issues/4933)) among other call sites. Added `resolvedTypeName()` to `@ifc-lite/data` (returns `undefined` for the sentinel) and switched every affected lookup in `create`/`parser`/`cli`/`mcp` to use it.

- [#5005](https://github.com/LTplus-AG/ifc-lite/pull/5005) [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe) Thanks [@louistrue](https://github.com/louistrue)! - `lineageOfDiff` now classifies an identity-map alias whose reason carries the `successor:` prefix as `replaced`, instead of always `identity`, while `--lineage-in` preserves the incoming artifact's explicit relation even when its free-form reason suggests otherwise (issue [#4989](https://github.com/LTplus-AG/ifc-lite/issues/4989)). This fixes replay without rewriting valid version-1 lineage semantics. Keyed lineage sidecars now use version 2, matching keyed identity maps, so old readers refuse authored keys instead of mistaking them for GlobalIds. The CLI also persists case-insensitive `--key-from tag` as canonical `Tag`, keeping its sidecars compatible with the viewer. CLI and MCP comparisons now fall back on both revisions when an authored key collides on either side, and shared `Pset.Property` identity lookup searches every same-named property set.
- Updated dependencies [[`faadbb4`](https://github.com/LTplus-AG/ifc-lite/commit/faadbb409bc67bb5ace32757db050dd0ed83814f), [`531246a`](https://github.com/LTplus-AG/ifc-lite/commit/531246a1a9f53ea6b66f7f1d140c7df268adc242), [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`dce19f5`](https://github.com/LTplus-AG/ifc-lite/commit/dce19f57399b9e75901fa5c4283adf781681301e), [`0e8a421`](https://github.com/LTplus-AG/ifc-lite/commit/0e8a4217514dcfacc7c488a230de244288428e1b), [`86dafce`](https://github.com/LTplus-AG/ifc-lite/commit/86dafced6e166889514a8514a23419659d0e7ce6), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`bab4e30`](https://github.com/LTplus-AG/ifc-lite/commit/bab4e30f438ac0bb585ea00a62a1a98a8221bede), [`24b2416`](https://github.com/LTplus-AG/ifc-lite/commit/24b24167e7213ed8f8c8d92211ec38c7221b9a11), [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f), [`6e283f0`](https://github.com/LTplus-AG/ifc-lite/commit/6e283f0fb187195aae76097dd4ee1660a20ae325), [`3a47a0c`](https://github.com/LTplus-AG/ifc-lite/commit/3a47a0c2bb70966741882f8a0bae996823b9881f), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c), [`50c23d4`](https://github.com/LTplus-AG/ifc-lite/commit/50c23d4321252a2fafff41e085e64e351c2cdb31)]:
  - @ifc-lite/wasm@9.2.0
  - @ifc-lite/data@5.0.0
  - @ifc-lite/ifcx@4.1.2

## 7.1.0

### Minor Changes

- [#4916](https://github.com/LTplus-AG/ifc-lite/pull/4916) [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.cost` now reports the cost graph the session would export, not the one on disk. Cost extraction read straight from a loaded model's source bytes, so an edit or a deletion staged in the model's edit overlay was invisible to `bim.cost.data()` / `items()` / `values()` / `evaluateItem()` while `bim.export.ifc()` applied it — the read model and the exported file disagreed about the same model. `extractCostOnDemand` takes an optional `CostMutationOverlay`, applied at `CostEntityReader`, the one funnel every cost extractor reads an entity through: a tombstoned entity is gone from the graph, a retyped entity is listed under its pending class, and an edited record is read from the text the exporter will write for it. Nesting, assignments, controlling schedules, unit resolution and every diagnostic recompute from that one read rather than from a second projection.
  
  What an edit becomes in the file is decided once, by the exporter. The new `effectiveSourceRecord` in `@ifc-lite/export` runs the exporter's own retype / named / positional mutation pipeline for one source record, and the SDK builds the cost overlay from it, so enum edits read as the enum the exporter writes, positional edits (`AppliedValue`, `UnitBasis`, `CostValues`, …) are visible, and an edit past the end of a truncated record is skipped exactly as export skips it. `ResolvedCostModel` carries the model's `mutationView`. An edit the exporter declines to write (a non-number in a REAL-typed slot, a record whose arguments do not scan) is reported as a `PENDING_EDIT_NOT_APPLIED` warning instead of the source value being passed off as current.
  
  A cost value deleted while an `IfcCostItem` still lists it in `CostValues` reads back as a `MISSING_REFERENCE` error against that item — the same answer the reader already gives for a file with a genuinely dangling reference — rather than being dropped from the canonical list, which would report a coherent graph the file does not contain.
  
  The cost reads accept `{ includeMutations: false }` for the graph as the file on disk states it. That is the file's own cost data, not an empty graph. It mirrors `bim.export.ifc`'s option of the same name, and `true` (the default) is what makes the two describe one file.

- [#4889](https://github.com/LTplus-AG/ifc-lite/pull/4889) [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940) Thanks [@louistrue](https://github.com/louistrue)! - Let element charts bind to an exact IFC attribute or property, persist the field interpretation, normalize scalar values for aggregation, and report missing sum contributions. Resolve named attributes across every bundled IFC schema so IFC2X3-only and IFC4X3-only classes participate too (`EntityNode.allAttributes()` now consults the store's own schema version). On-demand property extraction reports a property's explicit `Unit` as `unit` plus `unitSiScale`; an unresolvable unit reference is reported as `#<id>` with no scale instead of being dropped.

### Patch Changes

- [#4909](https://github.com/LTplus-AG/ifc-lite/pull/4909) [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - An explicit empty `Category` (`''`) on an `IfcCostValue` with no `AppliedValue` and no `Components` is no longer evaluated as a category total; it reports `MISSING_VALUE` as before. `ifc-lite eval --type` labels an entity whose `Name` is empty by its `GlobalId` ([#4881](https://github.com/LTplus-AG/ifc-lite/issues/4881)).

- [#4911](https://github.com/LTplus-AG/ifc-lite/pull/4911) [`9f34896`](https://github.com/LTplus-AG/ifc-lite/commit/9f34896cc7c8e19ce9a75367aa8b4cfa23877944) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `CostItemInfo.productExpressIds`/`productGlobalIds` no longer include a task,
  resource or actor assigned to a cost item via `IfcRelAssignsToControl`. That
  relationship legitimately binds those objects too, not just products, so the
  branch previously pushed every related object into fields documented (by
  name) as an `IfcProduct` view with no type check ([#4877](https://github.com/LTplus-AG/ifc-lite/issues/4877)). The branch now
  filters related objects to `IfcProduct` subtypes, matching the sibling
  `IfcRelAssignsToProduct` branch, which already only ever pushed a product.
  This is a bug fix, not a rename: the field names, types and shape are
  unchanged, and no consumer in this repo currently reads either field. A
  downstream consumer that was relying on the previous (undocumented,
  type-unfiltered) behaviour will see fewer entries in these two arrays.

- [#4909](https://github.com/LTplus-AG/ifc-lite/pull/4909) [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The cost read model no longer collapses an explicit empty `IfcLabel`/`IfcText` (`''`) to absent. `IfcCostSchedule.Name`/`Identification`/`Status`, `IfcCostItem.Name`/`Description`/`ObjectType`/`Identification`, `IfcCostValue.Name`/`Description`/`Category`/`Condition`/`CostType`, `IfcCostQuantity.Name`/`Description`/`Formula`, unit `Name`/`Symbol`, and relationship `GlobalId`/`Name`/`Description` now keep `''` distinct from an unset (`$`) attribute, matching IfcOpenShell ([#4881](https://github.com/LTplus-AG/ifc-lite/issues/4881)).

- [#4900](https://github.com/LTplus-AG/ifc-lite/pull/4900) [`39153d1`](https://github.com/LTplus-AG/ifc-lite/commit/39153d155e8c0a5620cdc1802837d6e0f9e7619b) Thanks [@LudwigJMarx](https://github.com/LudwigJMarx)! - Point the published worker URL at the file the package ships.
  
  `dist/worker-parser.js` carried `new URL('./parser.worker.ts', import.meta.url)`
  straight from source, but the tarball contains only `dist/parser.worker.js`. So
  `new WorkerParser()` rejected through `worker.onerror` for every npm consumer,
  and a bundler resolving the literal at build time failed outright — `vite build`
  stopped even when the app passed its own `workerUrl`. Affected 6.5.0 and 7.0.0.
  
  The build now rewrites those specifiers to the emitted `.js`, and a second step
  re-derives from the emitted files whether every `new URL('./…', import.meta.url)`
  resolves to something `dist` holds, failing the build when one does not.

- [#4908](https://github.com/LTplus-AG/ifc-lite/pull/4908) [`84941dd`](https://github.com/LTplus-AG/ifc-lite/commit/84941dd8413a153040714968dcd684a610334c9a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `WorkerParser.terminate()` now settles the in-flight `parseColumnar` promise instead of leaving it pending forever. Calling `terminate()` (or aborting a new `signal` option) terminates the worker and rejects the pending promise with an `AbortError`, so `await parser.parseColumnar(...)` no longer hangs after the documented cancellation path is used. `parseColumnar` also accepts `signal?: AbortSignal`: aborting before the call starts rejects immediately without spawning a worker, and aborting mid-parse terminates that parse's worker and rejects with `signal.reason` (a custom `abort(reason)` is passed through as-is). Overlapping `parseColumnar` calls on one `WorkerParser` are cancelled independently: a signal cancels only its own parse, while `terminate()` rejects every in-flight parse with an `AbortError`.
- Updated dependencies [[`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/data@4.5.0

## 7.0.0

### Major Changes

- [#4867](https://github.com/LTplus-AG/ifc-lite/pull/4867) [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053) Thanks [@louistrue](https://github.com/louistrue)! - Expose the canonical IFC 5D cost read model and decimal evaluation through
  `bim.cost`, CLI/headless and MCP backends, MCP tools, viewer-local SDK calls,
  remote capability reporting, and the sandbox bridge.
  
  Bound public cost-evaluation precision to 1 through 10,000 significant digits
  so caller-controlled division cannot request impractical decimal output.

### Minor Changes

- [#4863](https://github.com/LTplus-AG/ifc-lite/pull/4863) [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753) Thanks [@louistrue](https://github.com/louistrue)! - Add a schema-aware IFC cost graph and exact-decimal evaluator with exact relationships, direct CostQuantities-only rates, nested-category totals, dimensional units, currency, and IFC2X3 diagnostics.

## 6.5.0

### Minor Changes

- [#4835](https://github.com/LTplus-AG/ifc-lite/pull/4835) [`863a60e`](https://github.com/LTplus-AG/ifc-lite/commit/863a60ea70034cb8b5c2ebd27e7153a312556c6c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add IfcWorkCalendar / IfcWorkTime / IfcRecurrencePattern support to the 4D scheduling pipeline: calendars and their working / exception times are now extracted, round-tripped losslessly on export, and readable from `bim.schedule.data()`. `IfcCreator.addIfcWorkCalendar` (plus the `assignCalendarToTasks` alias) authors them, exposed through `bim.create.*`. Calendars are surfaced read-only — deriving working-day-aware task dates from a recurrence pattern is not implemented.

## 6.4.0

### Minor Changes

- [#4653](https://github.com/LTplus-AG/ifc-lite/pull/4653) [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b) Thanks [@louistrue](https://github.com/louistrue)! - Read `IfcMapConversionScaled` FactorX, FactorY and FactorZ and apply them per axis before the rotation, as the Rust georeference does. `MapConversion` gains optional `factorX`, `factorY` and `factorZ`, and the server-client `Georeferencing` gains optional `factor_x`, `factor_y` and `factor_z` (absent in older server responses; treat a missing factor as 1). A non-finite factor refuses the whole conversion; a zero factor reads as 1. The viewer now also applies the effective `Scale` to heights, as the IFC transform does, so a plain `IfcMapConversion` with a non-unit `Scale` after unit bridging (for example 0.9996) scales heights as well as eastings and northings.

### Patch Changes

- [#4717](https://github.com/LTplus-AG/ifc-lite/pull/4717) [`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0) Thanks [@louistrue](https://github.com/louistrue)! - The browser and the server now report the same georeferencing for a file whose only georeference is an `IfcProjectedCRS`. A named CRS with no `IfcMapConversion`, or next to a refused one, is the georeference on both sides, with no `source`, and it takes precedence over the `ePSet_MapConversion` and `IfcSite` fallbacks. The server used to skip it and report no georeference or the site location, and it labelled the refused case `mapConversion`. An `IfcProjectedCRS` whose mandatory `Name` is unset or blank no longer counts as a georeference on its own, so the fallbacks run.

- [#4725](https://github.com/LTplus-AG/ifc-lite/pull/4725) [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `EntityFlags.HAS_GEOMETRY` (and `entities.hasGeometry()`) now reflects an `IfcProduct` descendant's own `Representation` attribute presence instead of a class-bucket guess. Previously every entity of a class in the geometry bucket (`IfcElement`, `IfcSpace`, `IfcSite`, …) was stamped `HAS_GEOMETRY` unconditionally, so a placement-only stub — e.g. an `IfcBuildingElementProxy` authored with `Representation` set to `$` — reported geometry it did not have ([#4666](https://github.com/LTplus-AG/ifc-lite/issues/4666)). The flag still does not cover geometry contributed only by aggregated (`IfcRelAggregates`) children: a container whose own Representation is `$` reads `false` even when its aggregated parts have geometry.

- [#4672](https://github.com/LTplus-AG/ifc-lite/pull/4672) [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractRelFast`'s hand-written per-STEP-keyword branch ladder (`packages/parser/src/columnar-parser-relationships.ts`) is replaced by a single schema-derived algorithm: for any `IfcRelationship` subtype, the relating (single-reference) and related (reference-or-list) attribute positions are read straight from the codegen-generated schema registries, keyed by the `Relating*`/`Related*` EXPRESS naming convention, not a hand-typed table. `HIERARCHY_REL_TYPES` (the gate that decides which STEP keywords ever reach relationship extraction) is derived the same way, from every concrete `IfcRelationship` subtype across the bundled IFC2X3/IFC4/IFC4X3 registries, replacing an enumeration that [#3964](https://github.com/LTplus-AG/ifc-lite/issues/3964), [#3237](https://github.com/LTplus-AG/ifc-lite/issues/3237) and [#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075) each landed because it was missing one more class.
  
  17 previously wholly-unindexed relationship classes (`IfcRelAssignsToActor`, `IfcRelAssignsToResource`, `IfcRelAssignsToProcess`, `IfcRelAssignsToControl`, `IfcRelAssociatesConstraint`, `IfcRelAssociatesApproval`, `IfcRelAssociatesLibrary`, `IfcRelDeclares`, `IfcRelInterferesElements`, `IfcRelCoversBldgElements`, `IfcRelCoversSpaces`, `IfcRelServicesBuildings`, `IfcRelProjectsElement`, `IfcRelFlowControlElements`, `IfcRelSequence`, and the IFC4X3-only `IfcRelPositions`/`IfcRelAdheresToElement`) each get their own `RelationshipType` enum member and edge, instead of being invisible to the relationship graph. `RelationshipType`-keyed name maps in `relationship-graph.ts`, `parquet-exporter.ts`, `cache/sections/relationships.ts` and `duckdb-integration.ts` were extended for exhaustiveness; the last of those was also converted from a non-exhaustive `Record<number, string>` to `Record<RelationshipType, string>` (it had silently been missing `ConnectsPortToElement`, `ConnectsPorts` and `AssociatesDocument` since they were added).
  
  A handful of concrete relationship subtypes (`IfcRelDefinesByObject`, `IfcRelDefinesByTemplate`, `IfcRelConnectsStructuralActivity`, `IfcRelConnectsStructuralMember`, `IfcRelConnectsWithEccentricity`, `IfcRelConnectsWithRealizingElements`, `IfcRelSpaceBoundary1stLevel`/`2ndLevel`, plus ten IFC2X3-legacy classes such as `IfcRelAssignsTasks`) now pass the schema-derived gate but still have no dedicated `RelationshipType`/edge — a deliberately scoped remainder, not a regression, tracked against [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205).

- [#4734](https://github.com/LTplus-AG/ifc-lite/pull/4734) [`2ecf0f0`](https://github.com/LTplus-AG/ifc-lite/commit/2ecf0f096d0f2d6079963040d3293e5964785486) Thanks [@louistrue](https://github.com/louistrue)! - The TypeScript STEP scanners (`StepTokenizer.scanEntitiesFast`, `StepTokenizer.scanEntities`, and the scan worker) no longer drop a record whose entity keyword starts with a lowercase letter. A file written as `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=ifcwall(...)` used to yield no entities on those paths while the Rust scanner read it. Keyword case is not significant, so each record's `type` is now named in upper case: `ifcwall`, `IfcWall` and `IFCWALL` all come back as `IFCWALL`.

- [#4727](https://github.com/LTplus-AG/ifc-lite/pull/4727) [`4986957`](https://github.com/LTplus-AG/ifc-lite/commit/4986957c383b88616f3807ee5fe27d41fb0380f4) Thanks [@louistrue](https://github.com/louistrue)! - A conversion-based unit whose `ConversionFactor` does not resolve (a dangling or unreadable `UnitComponent`, or a missing or non-positive factor) is no longer read as if the factor were in SI base units. `extractProjectUnits` now uses the known factor for the unit's name, the same table the model length scale reads, so FOOT given as 304.8 of a dangling unit reads as 0.3048 m instead of 304.8 m. A unit whose name has no known factor shows no unit from `unitForMeasure` rather than the SI default, and `resolvedForUnitType` returns `undefined` for it.
- Updated dependencies [[`d03e3ce`](https://github.com/LTplus-AG/ifc-lite/commit/d03e3ce4a01dffb60d8951a3ac13f17db37c3415), [`b1a22d7`](https://github.com/LTplus-AG/ifc-lite/commit/b1a22d721e4873883badbdb637630ea0ff88ea82), [`aef7203`](https://github.com/LTplus-AG/ifc-lite/commit/aef7203665f5374f2e867aa4bd43f26ef517c578), [`2343871`](https://github.com/LTplus-AG/ifc-lite/commit/2343871ceed4f42503e770c0a4e593e8827e9f91), [`5f3a915`](https://github.com/LTplus-AG/ifc-lite/commit/5f3a915bc061d4155fb80a6f195b845f4a147a6b), [`8d6df23`](https://github.com/LTplus-AG/ifc-lite/commit/8d6df23e670fbdd771643631d8960db6af99c6da), [`d731f16`](https://github.com/LTplus-AG/ifc-lite/commit/d731f16988996bcba5f5ef01283cdf1c8ab041ba), [`b5920f3`](https://github.com/LTplus-AG/ifc-lite/commit/b5920f316c6dd27030f8b2390deb803a0b9deef8), [`74ba2f2`](https://github.com/LTplus-AG/ifc-lite/commit/74ba2f24e664b37b96e871620fbfdbab653042f3), [`c53b946`](https://github.com/LTplus-AG/ifc-lite/commit/c53b946b5411d613fb5316f48fd03949cf656f75), [`a1b2b77`](https://github.com/LTplus-AG/ifc-lite/commit/a1b2b77d7d3de6878d14e73d888e04b50295a5e2), [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`9f32c63`](https://github.com/LTplus-AG/ifc-lite/commit/9f32c63083c9341871adac1d645c533c7afcac87), [`eb1b2b1`](https://github.com/LTplus-AG/ifc-lite/commit/eb1b2b1704d0ad5c8a0ee546871e8a266eb53955), [`4091265`](https://github.com/LTplus-AG/ifc-lite/commit/4091265e59279c87444d13f1d25537c00a430797), [`ec446fd`](https://github.com/LTplus-AG/ifc-lite/commit/ec446fd10b5e09724d88be75400119c1456afe6a), [`5ae670d`](https://github.com/LTplus-AG/ifc-lite/commit/5ae670d9701623b98414aafbedc3e8606db9bfa3), [`bbedaf6`](https://github.com/LTplus-AG/ifc-lite/commit/bbedaf629c635e102a3f65e2f7ba3feb77300d98), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`a4e04e7`](https://github.com/LTplus-AG/ifc-lite/commit/a4e04e7868d6950e0139145319265788699d0afd), [`1f0f2ad`](https://github.com/LTplus-AG/ifc-lite/commit/1f0f2ad8fd3476cb705b0d32e00d07f874705088), [`c3492d1`](https://github.com/LTplus-AG/ifc-lite/commit/c3492d188d9353778dcb62e491cc8b1987d93767), [`7f31b01`](https://github.com/LTplus-AG/ifc-lite/commit/7f31b014f917ac038a316867673528810d9ba46a), [`9df0f93`](https://github.com/LTplus-AG/ifc-lite/commit/9df0f936e291c509c5914a8418535b1dae505517), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7), [`56cc096`](https://github.com/LTplus-AG/ifc-lite/commit/56cc09672219d33e094b81d419d360ca3ec6e26e), [`478b5fb`](https://github.com/LTplus-AG/ifc-lite/commit/478b5fba37108dd0cf19cd2f71d71158e204f42f), [`6f5e74b`](https://github.com/LTplus-AG/ifc-lite/commit/6f5e74b028d4e8a2b94b05ead18163dd0c46ce9a), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/wasm@9.0.0
  - @ifc-lite/data@4.4.0

## 6.3.0

### Minor Changes

- [#4504](https://github.com/LTplus-AG/ifc-lite/pull/4504) [`3af8c93`](https://github.com/LTplus-AG/ifc-lite/commit/3af8c938050373cf95c09502573dead0fd425467) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `EntityNode.containedIn()` now resolves duplicate containment against the same reachable-node set `elementToStorey` uses, so the two APIs agree.
  
  When an element is duplicate-declared in more than one `IfcRelContainedInSpatialStructure` edge (a malformed file naming the same element from two different storeys) and the first-declared storey is itself an orphan with no `IfcRelAggregates` edge back to `IfcProject`, `containedIn()` used to return that orphan while `SpatialHierarchyBuilder`'s `elementToStorey` fell through to the reachable, later-declared storey — two APIs answering "which storey is this element on" with a present but different value.
  
  `SpatialHierarchy` gains an optional `reachableSpatialNodes` set, which `SpatialHierarchyBuilder` fills from the `computeReachableSpatialNodes` call it already made when resolving `elementToStorey`, and which survives the worker transport. `containedIn()` reads that set rather than deciding reachability for itself, so the two answers come from one computation and cannot drift. First-declared still wins among reachable containers, and `containedIn()` falls back to the first-declared candidate when no candidate is reachable or the store carries no spatial hierarchy, so a disconnected spatial tree never turns a present answer into `null`.

### Patch Changes

- Updated dependencies [[`3af8c93`](https://github.com/LTplus-AG/ifc-lite/commit/3af8c938050373cf95c09502573dead0fd425467)]:
  - @ifc-lite/data@4.3.0

## 6.2.1

### Patch Changes

- [#4638](https://github.com/LTplus-AG/ifc-lite/pull/4638) [`e46e766`](https://github.com/LTplus-AG/ifc-lite/commit/e46e766640bd37553b1f92f53bb384a47f58e66a) Thanks [@louistrue](https://github.com/louistrue)! - The legacy `IfcSite` georeference fallback reads `RefLatitude`/`RefLongitude` components by position and refuses the angle when a component is not a number. It used to drop non-numeric components and index what was left, so `($,51,30,0)` placed the site at 51°30' instead of reporting no georeference. The Rust extractor applies the same rule, and both are held to it by the shared georeferencing vectors.
- Updated dependencies [[`1120b6a`](https://github.com/LTplus-AG/ifc-lite/commit/1120b6a3acbbbb579a4e454083b862ed1d445200), [`c5c462e`](https://github.com/LTplus-AG/ifc-lite/commit/c5c462ec54535acd818375f33ffe3ea61d5981fb)]:
  - @ifc-lite/data@4.2.1
  - @ifc-lite/wasm@8.0.1

## 6.2.0

### Minor Changes

- [#4608](https://github.com/LTplus-AG/ifc-lite/pull/4608) [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c) Thanks [@louistrue](https://github.com/louistrue)! - Add portable STEP archive metadata to collaboration slots and a bounded IFCZIP resource extractor so shared annotations retain referenced appearance resources safely. Property overlays can now delete one quantity while retaining its quantity set.

### Patch Changes

- [#4597](https://github.com/LTplus-AG/ifc-lite/pull/4597) [`74aa364`](https://github.com/LTplus-AG/ifc-lite/commit/74aa364a14360f2af67a1902d7760b623d95c029) Thanks [@louistrue](https://github.com/louistrue)! - Bound the STEP scan's malformed-record recovery at the next declaration ([#4573](https://github.com/LTplus-AG/ifc-lite/issues/4573)). `findEntityLength` and the Blob worker's hand-duplicate walked from a refused record to the `)` balancing it anywhere in the buffer, so a record with no `)` of its own read to end of input, the scan resumed one byte past its `#`, and the next declaration repeated the walk: a file of `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=A(2;` repeated was O(n^2), measured 2.5s at 10 000 records and 10s at 20 000 in both `scanEntitiesFast` and the browser scan worker. The same walk balanced across a following declaration, so `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCA(2 [#2](https://github.com/LTplus-AG/ifc-lite/issues/2)=IFCWALL($));` dropped [#2](https://github.com/LTplus-AG/ifc-lite/issues/2) with nothing reported. Both walks now stop at the next top-level `=` (ISO 10303-21 has `=` only in `entity_instance_name '=' record`), answer unbalanced, and the scan re-hunts from the refused record's `#`: each refusal costs its own record's bytes, and [#2](https://github.com/LTplus-AG/ifc-lite/issues/2) is found. `scanEntities` (the balanced scan) stops and reports on that shape instead of yielding one mis-spanned record.
- Updated dependencies [[`0bd9521`](https://github.com/LTplus-AG/ifc-lite/commit/0bd9521554b616c101ab61425d6dc46beb3e904d), [`7562e5b`](https://github.com/LTplus-AG/ifc-lite/commit/7562e5b3f62ec57ca49cd412e35489bbf9e2ee6e), [`9a7710c`](https://github.com/LTplus-AG/ifc-lite/commit/9a7710c9c66e2285aeb215aec5600dfbce1b070e), [`624bfa3`](https://github.com/LTplus-AG/ifc-lite/commit/624bfa3b7d1d636a6142af984613eb5bd79c09b4), [`535055e`](https://github.com/LTplus-AG/ifc-lite/commit/535055ed47af49a22bc04788a1ff7e5755a54933), [`4eef3be`](https://github.com/LTplus-AG/ifc-lite/commit/4eef3be61bcc6fea16fb1a4376a7d7340ab5dc69), [`94074df`](https://github.com/LTplus-AG/ifc-lite/commit/94074df5c7e53557e45dd838ce22990c19544df8), [`ad4672f`](https://github.com/LTplus-AG/ifc-lite/commit/ad4672fc9007f8ac86076f123a1e6020b04af7b6), [`6295f8b`](https://github.com/LTplus-AG/ifc-lite/commit/6295f8b58ee5f85be27470463e4f333f5aa11b35), [`0d8c5da`](https://github.com/LTplus-AG/ifc-lite/commit/0d8c5dac6175255d12ce758fe69c177af849dd03), [`6cc1b43`](https://github.com/LTplus-AG/ifc-lite/commit/6cc1b4362ed7ab2e909b81995bd7d4d99bc268d0), [`f7ea57f`](https://github.com/LTplus-AG/ifc-lite/commit/f7ea57f0555ca77695e28e41cfcfb0e9e7e3a2bb), [`a3aaaf0`](https://github.com/LTplus-AG/ifc-lite/commit/a3aaaf0832b0924237841075f37e76391ef200a2)]:
  - @ifc-lite/wasm@8.0.0
  - @ifc-lite/ifcx@4.1.1

## 6.1.0

### Minor Changes

- [#4491](https://github.com/LTplus-AG/ifc-lite/pull/4491) [`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add a cost (5D) read model and on-demand extractor: `extractCostOnDemand` parses `IfcCostItem`, `IfcCostValue`, `IfcCostSchedule`, `IfcRelNests` (cost item breakdown) and `IfcRelAssignsToControl` (cost-schedule-to-cost-item and cost-item-to-product assignment) into a normalized `CostExtraction`. `CostItemInfo.costQuantities` resolves `CostQuantities` in place via the shared `collectQuantitiesFromRefs` walk and never falls back to a product's `Qto_` quantity sets, so a cost estimator's deliberately adjusted quantity is never silently overwritten by the geometry-derived one. IFC2X3 (whose `IfcCostItem` carries no attributes at all) is handled explicitly rather than assumed compatible with IFC4/IFC4X3.
  
  `CostValueInfo` now also carries `unitBasis` (`IfcAppliedValue.UnitBasis`, schema slot 3), resolved to a `{ valueComponent, unitSymbol, unitSiScale }` triple via the existing unit-resolution machinery in `project-units.ts`. `UnitBasis` is what distinguishes a rate ("$85 per hour") from a flat total ("$5,000") — without it, two cost values with the same `appliedValue` are indistinguishable, so a naive summing consumer would silently treat a unit price as a total. `unitBasis` is `undefined` when `UnitBasis` itself is absent or its reference does not resolve, matching this module's existing absent-vs-unresolved convention (`costValues`, `parentGlobalId`); the `valueComponent`/`unitSymbol` sub-fields are each individually `undefined` when that half of `IfcMeasureWithUnit` could not be resolved (e.g. an `IfcContextDependentUnit`, which carries no SI conversion) without discarding the rest of the record.
  
  This is the read-model + extractor slice of [#4322](https://github.com/LTplus-AG/ifc-lite/issues/4322) — no serializer, query namespace, creator API, or UI yet.

- [#4496](https://github.com/LTplus-AG/ifc-lite/pull/4496) [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two of the relationship-graph folds named in [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) that lost information at parse time:
  
  - `IfcRelNests` was indexed onto the exact same `RelationshipType.Aggregates` edge as `IfcRelAggregates`, with no way to tell a nesting edge apart from a real decomposition edge once indexed. It now also lands on a distinct `RelationshipType.Nests` edge (in addition to the existing `Aggregates` edge, so every current consumer — spatial hierarchy, decomposition, the IDS `partOf`/ancestors bridge — is unaffected).
  - `IfcRelAssignsToGroupByFactor` was indexed onto the same `RelationshipType.AssignsToGroup` edge as a plain `IfcRelAssignsToGroup`, and its `Factor` attribute was unreachable from the relationship graph. It now also lands on a distinct `RelationshipType.AssignsToGroupByFactor` edge, and `extractGroupAssignmentFactorOnDemand(store, groupId, memberId)` resolves the `Factor` value (`undefined`, not `0`, when the assignment is plain or absent).
  
  This is a narrow fix for the two folds the issue calls out as live defects, not the full schema-derived relationship-edge migration [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) also scopes — the hand-written 17-value `RelationshipType` enum and the hand-written relating/related attribute slots are unchanged.
  
  Two follow-up fixes for consumers that don't filter by relationship type and so double-counted or mislabeled the new secondary edges:
  
  - `ParquetExporter`'s `Metadata.json` `statistics.relationshipCount` counted raw graph edges, so a model with `IfcRelNests`/`IfcRelAssignsToGroupByFactor` relationships reported one extra per such relationship (the new secondary edge counted alongside its broad-bucket edge). It now counts distinct `IfcRel*` records instead.
  - The DuckDB-backed `relationships` SQL table (`@ifc-lite/query`) rendered `rel_type` as `'Unknown'` for both new types — its type→string map was missed when the other three were updated. Added, with the same display strings as those three maps.

- [#4510](https://github.com/LTplus-AG/ifc-lite/pull/4510) [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add a structural analysis extractor: `extractStructuralOnDemand` reads IfcStructuralAnalysisModel, the IfcStructuralMember / IfcStructuralConnection / IfcStructuralActivity branches, IfcStructuralLoadGroup and IfcStructuralLoadCase, IfcStructuralResultGroup, IfcBoundaryCondition, IfcRelConnectsStructuralMember, IfcRelConnectsStructuralActivity and IfcRelAssignsToGroup into one connected `StructuralExtraction`, cross-linked by GlobalId.
  
  An `IfcStructuralLoadConfiguration` reports one entry per `Values` slot, each carrying the `Locations` row at that same slot, so a nested load the reader could not resolve keeps its position with `value` absent and a `dropped` reason instead of shifting every later load onto an earlier station. `configuration.truncated` and `StructuralExtraction.loadsTruncated` say when a bound of the reader — the nesting cap, the node budget or the cycle guard — stopped the walk, so a truncated configuration is distinguishable from a genuinely small one.
  
  Which types count is derived from each type's inheritance chain, and where each attribute sits is resolved from the generated schema registry by EXPRESS attribute name, so a subtype outside the named branches reads correctly without a table entry. Loads and boundary conditions report their components under their exact EXPRESS attribute names, keeping an `IfcBoolean` stiffness boolean rather than collapsing a rigid support to the number 1.

### Patch Changes

- [#4285](https://github.com/LTplus-AG/ifc-lite/pull/4285) [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `SpatialHierarchyBuilder` dropping a real spatial subtree when a malformed `IfcRelAggregates` back-edge (a parent/child pair declared in both directions by mistake) is declared before the legitimate parent edge. `computeCanonicalParent` now skips any tied candidate parent that would close an aggregation cycle back through the child, instead of always taking whichever edge was declared first — so a genuine `IfcProject` anchor can no longer lose a tie to a spurious back-edge purely by STEP declaration order. A tied candidate that does not close a cycle (the pre-existing multiple-real-parents case, [#4095](https://github.com/LTplus-AG/ifc-lite/issues/4095)) is unaffected. Each time a back-edge is skipped, a warning is logged naming the child and the disqualified candidate.
  
  `apps/server`'s spatial-hierarchy extraction had the same shape: `spatial.rs`'s `canonical_parent` built with a bare `entry(...).or_insert(...)` over `IFCRELAGGREGATES` edges in file order, with no check for this back-edge case, so the same malformed file orphaned the same subtree there too. Split the resolution into `spatial_canonical_parent.rs` (to stay under the module-size ratchet, mirroring this same split on the TS side) and applied the identical rule: skip a candidate parent reachable from the child by walking forward `IFCRELAGGREGATES` edges, falling back to first-declared if every candidate closes a cycle. Both languages now agree on the same fixture (direct mutual back-edge and a longer indirect 3-node cycle).

- [#4310](https://github.com/LTplus-AG/ifc-lite/pull/4310) [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `SpatialHierarchyBuilder.elementToStorey` disagreeing with `packages/query`'s `EntityNode.containedIn()` on which storey an element is on when a malformed file names the same element in more than one `IfcRelContainedInSpatialStructure` edge (from different storeys). `elementToStorey` unconditionally overwrote its map entry while walking storeys in build order, so the answer depended on storey traversal order rather than file declaration order. It now resolves the same way `containedIn()` already does — first-declared wins, read directly off the element's inverse `ContainsElements` edge order — independent of which storey the tree walk reaches first or last. One documented divergence remains: `elementToStorey` only considers storeys reachable from `IfcProject` (an orphan storey with no `IfcRelAggregates` edge is never visited, so a later-declared reachable storey wins instead of the element being dropped), while `containedIn()` still returns the raw first-declared edge even when that storey is unreachable. Non-storey containers (`IfcSpace`) never compete for the storey slot.
  
  `apps/server`'s spatial-hierarchy extraction had a related gap on the same malformed shape, discovered while checking this PR's own "third path" note: `spatial.rs`'s `element_to_storey` isn't a map at all — it pushed every matching `IFCRELCONTAINEDINSPATIALSTRUCTURE` pair in file order with no winner picked at that layer. `packages/server-client`'s `data-model-decoder.ts` then flattens that lookup table into the viewer's `elementToStorey` `Map` with a plain forward loop and an unconditional `map.set`, so the LAST-declared row silently won — the opposite of the ruling above, and only reachable through the server-loaded (non-wasm) path. Deduped `element_to_storey` in `spatial.rs` to keep only the first-declared row per element before serialization, so the existing decoder logic (unchanged) now agrees with the parser path on the same fixture regardless of iteration order.

- [#4330](https://github.com/LTplus-AG/ifc-lite/pull/4330) [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a crash in `serializeScheduleToStep` when exporting a `WorkScheduleInfo`
  built without `childScheduleGlobalIds` — the field the `IfcWorkPlan` ->
  `IfcWorkSchedule` `IfcRelNests` grouping fix added. The viewer's standalone
  `IfcWorkPlan` builder (`buildWorkPlanInfo` in `apps/viewer`) constructs a
  `WorkScheduleInfo` with `kind: 'WorkPlan'` and no `childScheduleGlobalIds`,
  which threw `TypeError: Cannot read properties of undefined (reading
  'length')` on export.
  
  `childScheduleGlobalIds` is now optional on `WorkScheduleInfo`; the
  serializer treats an absent field the same as an empty array (both mean "no
  nested schedules to write"), so a producer that has no opinion on
  `IfcRelNests` grouping doesn't have to populate it.
  
  Now that both relations round-trip, the viewer's "Generate schedule" dialog
  also composes the grouping instead of shipping an orphan: `buildWorkPlanInfo`
  takes the generated `IfcWorkSchedule`(s) globalIds and sets
  `childScheduleGlobalIds` on the plan it builds, so a plan created through the
  dialog groups its schedule on export and survives a
  parse -> serialize -> reparse round trip. A plan generated with no schedules
  still emits no `IfcRelNests` relation.

- [#4495](https://github.com/LTplus-AG/ifc-lite/pull/4495) [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop silently dropping a legacy (IFC2X3/IFC4, removed-by-IFC4X3) entity's own attributes from the Rust attribute exporter.
  
  `rust/export/src/model_props.rs`'s `render_attributes` read `entity.ifc_type.attribute_names()`, and `entity.ifc_type` is decoded via a bare `IfcType::from_str` in the tokenizer — `Unknown` for any legacy entity, whose `attribute_names()` is `&[]`. So a legacy product or type product (`IFCDOORSTYLE`, `IFCPROXY`, `IFCSLABSTANDARDCASE`, …) already got a correctly-typed, correctly-meshed row — `model.rs` resolves the row's DISPLAY type legacy-aware — but every own-class attribute on that row (`IfcDoorType.OperationType`, `IfcBuildingElementProxy`'s attributes, …) silently vanished from the attribute export, for all 26 names `legacy_entities.rs` already resolves.
  
  The fix is not "use the resolved base type's attribute names" — that is unsafe. `IFCDOORSTYLE` (IFC2X3/IFC4) ends `…, OperationType, ConstructionType, ParameterTakesPrecedence, Sizeable`; its resolved base type `IfcDoorType` (IFC4X3) ends `…, PredefinedType, OperationType, ParameterTakesPrecedence, UserDefinedOperationType` — same length, different names from index 8 on, so borrowing the base type's names would rename `Sizeable`'s value to `UserDefinedOperationType` instead of merely dropping it.
  
  `scripts/generate-legacy-attribute-names.mjs` ([#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203)) generates `rust/core/src/generated/legacy_attribute_names.rs`: each legacy entity's OWN positional attribute names, read from the same EXPRESS-derived tables the TypeScript side already generates (`packages/data/src/ifc-schema/generated/entities-ifc2x3.ts`, `entities-ifc4.ts`) — not a new EXPRESS parser, and not an approximation. `render_attributes` now consults this table first and falls back to the modern enum's `attribute_names()` unchanged for every name the generated schema already resolves, so an ordinary IFC4X3 class's export is untouched.
  
  This addresses one half of [#4203](https://github.com/LTplus-AG/ifc-lite/issues/4203) (generating attribute data per schema version for the classes IFC4X3's `from_str` cannot resolve). It does not change `IfcType::from_str` itself, which still returns `Unknown(u32)` for these names — only the attribute-export path now has a version-correct answer. `legacy_entities.rs` and `rooted_type.rs`'s `LEGACY_ROOTED_TYPES` are unchanged and not attempted for deletion in this PR.
  
  Fix a case-sensitivity gap review caught in the lookup this change added. `legacy_attribute_names` matched the STEP keyword exactly, while `legacy_aware_ifc_type` (used to resolve the row's DISPLAY type) normalises case first — so a lowercase-typed legacy entity (`ifcproxy`) resolved the same display type as its uppercase form but MISSED the exact-match lookup, falling through to the resolved base type's `attribute_names()` instead. That silently relabelled the row's own attribute values under the base type's names (`IfcBuildingElementProxy`'s `Tag`/`PredefinedType` instead of `IfcProxy`'s own `ProxyType`/`Tag`) rather than merely dropping them — worse than the pre-fix empty-list behaviour this same change set out to fix. `legacy_attribute_names` now reuses the same `normalise_uppercase` helper `legacy_aware_ifc_type` already uses, so the two legacy lookups cannot diverge on case handling again.

- [#4330](https://github.com/LTplus-AG/ifc-lite/pull/4330) [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `schedule-extractor.ts` now reads an `IfcRelNests` relation whose `RelatingObject`
  is an `IfcWorkPlan` nesting `IfcWorkSchedule`s — `WorkScheduleInfo` gained
  `childScheduleGlobalIds` (on the plan) and `parentPlanGlobalId` (on the
  schedule) to carry it. Previously the `IfcRelNests` pass only resolved a
  nesting parent through the task table, so a plan grouping schedules was
  silently dropped on load with no trace in the extraction result.
  
  `schedule-serializer.ts` now emits that `IFCRELNESTS` relation on export from
  `WorkScheduleInfo.childScheduleGlobalIds`; previously it wrote `IFCRELNESTS`
  only for task/subtask hierarchy, so an authored `IfcWorkPlan` never grouped
  its schedules in the written STEP.
  
  `schedule-extractor.ts`'s `IfcRelAssignsToControl` pass now also resolves a
  `WorkPlan` grouping a `WorkSchedule` through that relation (the SDK's
  `assignSchedulesToWorkPlan` bridge in `packages/create/src/ifc-creator.ts`
  emits exactly this relation, not `IfcRelNests`) into the same
  `childScheduleGlobalIds` / `parentPlanGlobalId` fields — previously that pass
  only resolved `RelatedObjects` through the task table too, so an
  SDK-authored plan grouping was silently dropped on load the same way. A file
  that groups the same pair through both relations is not double-counted. The
  serializer still canonicalizes every grouping to `IFCRELNESTS` on write, so a
  plan grouped via either relation survives an edit-triggered
  strip-and-regenerate round trip.
  
  Found by comparing against buildingSMART's own IFC4 spec reference file for
  `IfcTask`, which uses this exact pattern. ifc-lite's own round-trip suite
  couldn't see the gap: it round-trips the writer through the reader, so a
  relation the writer never emitted couldn't appear as a mismatch there.
  
  A CodeRabbit finding then caught an unguarded append of the same shape in
  the `IfcWorkPlan` -> `IfcWorkSchedule` `IfcRelNests` pass (two distinct
  `IfcRelNests` entities nesting the same pair duplicated the edge); fixed
  with the same `includes()` guard the `IfcRelAssignsToControl` pass's
  grouping half already used. A sweep for the same shape elsewhere in this
  file found two more unguarded identity-list appends and fixed both: the
  task/subtask `IfcRelNests` hierarchy (`childGlobalIds`), and
  `IfcRelAssignsToControl`'s task-mapping half (`taskGlobalIds` /
  `controllingScheduleGlobalIds`, guarded together on one predicate so the
  paired arrays stay in lockstep). `IfcRelAssignsToProcess`'s
  `productExpressIds` / `productGlobalIds` append was deliberately left
  unguarded: that relation carries a `QuantityInProcess` attribute, so the
  same product can legitimately repeat across relations to the same task as
  separate quantity assignments — it is a multiset, not an identity set, and
  guarding it would silently drop real data.
- Updated dependencies [[`6fe4fc8`](https://github.com/LTplus-AG/ifc-lite/commit/6fe4fc8ddac8cbc18f3556fa7bfa778bf6115928), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7)]:
  - @ifc-lite/wasm@7.0.0
  - @ifc-lite/data@4.2.0

## 6.0.0

### Major Changes

- [#4305](https://github.com/LTplus-AG/ifc-lite/pull/4305) [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Remove the unused `RELATIONSHIP_TYPES` export. It carried a comment
  asserting it "MUST include ALL RelationshipType enum values to prevent
  semantic loss," but nothing in the codebase read the set — parsing is
  actually gated by the internal `HIERARCHY_REL_TYPES` and
  `PROPERTY_REL_TYPES` sets and by `REL_TYPE_MAP`.
  
  Anyone importing `RELATIONSHIP_TYPES` directly should switch to
  `REL_TYPE_MAP`, which this package still exports and which covers all 15
  `RelationshipType` values. `HIERARCHY_REL_TYPES` and `PROPERTY_REL_TYPES`
  are named above only to describe what really gates parsing — they are
  internal to `columnar-parser-indexes.ts` and have never been part of this
  package's public surface, so they are not available as a migration target.

### Minor Changes

- [#4356](https://github.com/LTplus-AG/ifc-lite/pull/4356) [`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Surface ambiguous direct storey containment as a detectable signal ([#4311](https://github.com/LTplus-AG/ifc-lite/issues/4311)), a follow-up to the first-declared-wins tie-break from [#4248](https://github.com/LTplus-AG/ifc-lite/issues/4248)/[#4310](https://github.com/LTplus-AG/ifc-lite/issues/4310).
  
  An element can be named by more than one `IfcRelContainedInSpatialStructure` edge pointing at different storeys — a malformed-but-real shape both `elementToStorey` and `containedIn()` silently resolved to a single answer, with no way for a caller to tell the containment was contested in the source file.
  
  - `SpatialHierarchy` (`@ifc-lite/data`) gains an optional `ambiguousStorey: Set<number>` field: the element ids whose direct storey containment named more than one distinct storey. `SpatialHierarchyBuilder.build()` / `buildFromCache()` (`@ifc-lite/parser`) always populate it (empty when nothing was ambiguous); it also round-trips through the parser worker transport.
  - `EntityNode.containedInAmbiguous()` (`@ifc-lite/query`) answers the same question per-call, for callers using `containedIn()` instead of the parser's aggregate hierarchy.
  
  Neither `elementToStorey`'s nor `containedIn()`'s existing resolution changes — both still return a single winner. Detection reuses the direct-containment lists (`byStorey` / inverse `ContainsElements` edges) each already builds, so it costs no extra graph traversal.

- [#4218](https://github.com/LTplus-AG/ifc-lite/pull/4218) [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Bring IFC2X3 into `@ifc-lite/codegen` ([#4202](https://github.com/LTplus-AG/ifc-lite/issues/4202)). `packages/codegen/schemas/`
  now carries `IFC2X3_TC1.exp` (the official buildingSMART express longform
  distribution) alongside the existing IFC4 and IFC4X3 schemas, and
  `generateAll()` / `pnpm generate:ifc2x3` produce
  `packages/codegen/generated/ifc2x3/` the same way the other two do — 653
  entities, 327 types, 164 enums, 46 selects, with EXPRESS attribute types,
  optionality, enum/select domains and inheritance chains, not just attribute
  names. `scripts/check-codegen-sync.mjs` regenerates it in CI and fails the
  build if the committed copy has drifted from `IFC2X3_TC1.exp`.
  
  `IFC2X3_TC1.exp` is the first schema in this repo sourced with CRLF line
  endings; committed normalized to LF (matching the other two) because a raw
  `\r` inside a multi-line `SELECT` type's underlying-type string breaks the
  generated `schema-registry.ts`'s string literal for `tsc`. It also has 12
  `SET/LIST … OF UNIQUE` occurrences — the syntax [#4212](https://github.com/LTplus-AG/ifc-lite/issues/4212) is filed against for
  IFC4/IFC4X3 — which the existing UNIQUE-stripping fix already handles
  correctly for this schema too (zero `UNIQUE` leaks into the generated
  output).
  
  `@ifc-lite/parser` gains `getSchemaRegistryForVersion('IFC2X3' | 'IFC4' |
  'IFC4X3')`, selecting the codegen-generated runtime registry by schema
  version. `getSchemaRegistryForVersion('IFC4')` returns the exact
  `SCHEMA_REGISTRY` object the package already exported, so every existing
  caller's answer is unchanged. The lookup throws rather than returning an
  empty registry if a version's `entities` map has zero keys, so a broken
  regeneration reads as a thrown error, never as a silently empty result.

- [#4261](https://github.com/LTplus-AG/ifc-lite/pull/4261) [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9) Thanks [@louistrue](https://github.com/louistrue)! - Expose original IFCZIP resource paths and model entry paths alongside the existing basename lookup, and report when image extraction limits omit archive resources.

- [#4216](https://github.com/LTplus-AG/ifc-lite/pull/4216) [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add a semantic drop census to the TypeScript parser ([#4208](https://github.com/LTplus-AG/ifc-lite/issues/4208)): every load now counts how many STEP records were scanned per class, how many entered the entity table, which classes the categoriser fell to `CAT_SKIP` for, which classes are unrecognised by the schema registry, and which `IFCREL*` classes were seen but never indexed as relationship-graph edges. The census is a pure, unit-testable computation (`buildDropCensus` in `@ifc-lite/parser`) built from counts collected during the existing single-pass categorisation, so it adds no extra scan of the file. It is always present on `store.dropCensus` after a parse — its absence, not a zero count, is what means the census did not run — and is now surfaced through `ifc-lite info` (table and `--json` output) and the MCP `model_audit` tool.
  
  Skipped classes are split into `expectedSkippedClasses` and `unexpectedSkippedClasses`, keyed on whether the class's EXPRESS inheritance chain includes `IfcRoot` (i.e. whether it carries a `GlobalId`). Geometry, placement, and style resource records (`IfcCartesianPoint`, `IfcAxis2Placement3D`, `IfcIndexedPolygonalFace`, …) have no `GlobalId`, are never `IfcRoot` descendants, and fall to `CAT_SKIP` on essentially every real IFC file — tessellated geometry alone can be the majority of a file's records. Reporting that at `model_audit`'s `warning` severity unconditionally, as the first cut of this census did, fires on every file and trains people to ignore the warning; `ifc-lite info`'s "In schema: yes" column gave no cue either, since these are all schema-known classes. `unexpectedSkippedClasses` (an `IfcRoot` descendant — something with its own identity — that still fell to `CAT_SKIP`) stays a `warning`; `expectedSkippedClasses` is now `info`. The split is derived from the schema's own inheritance chain, not a hand-maintained allowlist of class names, so it cannot drift as the schema grows and cannot silently reclassify a class that should have stayed loud.
  
  That inheritance-chain split had its own blind spot: `columnar-entity-preparation.ts`'s `RELEVANT_NON_PRODUCT_HELPERS` (`IFCMATERIAL`, `IFCSIUNIT`, `IFCCLASSIFICATION`, `IFCUNITASSIGNMENT`, and 19 other unit/material/classification/document helper classes) are retained by explicit set membership, not by `IfcRoot` descendancy — none of them reach `IfcRoot` in the schema's inheritance chain. If one were ever accidentally dropped from that set, `isRootDescendant` alone would file it under `expectedSkippedClasses` at `info` severity, worded "as expected" — indistinguishable from routine geometry noise, for the entire helper family. `buildDropCensus` now also takes `alwaysRelevantTypes` (the categoriser's own `RELEVANT_NON_PRODUCT_HELPERS` set, passed through rather than duplicated as a second hand-maintained list): a skipped class in that set now lands in `unexpectedSkippedClasses` regardless of `isRootDescendant`.
  
  `ifc-lite info`'s table output rendered `unexpectedSkippedClasses`, `expectedSkippedClasses`, and `unindexedRelClasses` but never `unknownClasses` (classes the bundled schema registry does not recognise at all — vendor extensions or a registry gap), even though the field was already in the `--json` payload. It is now rendered in the table output too; the JSON payload is unchanged.
  
  This instrument does not fix any of the drops it reveals; those are tracked as separate follow-up issues per [#4208](https://github.com/LTplus-AG/ifc-lite/issues/4208)'s scope.

### Patch Changes

- [#4467](https://github.com/LTplus-AG/ifc-lite/pull/4467) [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb) Thanks [@louistrue](https://github.com/louistrue)! - Say when `IfcComplexProperty` nesting was cut short instead of stopping silently at the depth cap (issue [#3972](https://github.com/LTplus-AG/ifc-lite/issues/3972)). A complex property nested deeper than 8 levels used to degrade to the bare `UsageName`, which is indistinguishable from a complex property that genuinely has no nested content; when the capped node had no `UsageName` the whole nested member vanished and its parent's own `UsageName` was shown in its place, so the reader saw a real value attributed to the wrong nesting level. The value now carries a `(truncated: nesting deeper than 8 levels)` suffix, byte-identical to the server's `resolve_complex_property_value`. The cap itself is unchanged — it is what makes a self-referencing `HasProperties` chain terminate.

- [#4217](https://github.com/LTplus-AG/ifc-lite/pull/4217) [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65) Thanks [@louistrue](https://github.com/louistrue)! - Add the missing MPL-2.0 file headers these packages ship without ([#4087](https://github.com/LTplus-AG/ifc-lite/issues/4087)).
  
  `packages/renderer/src/{bvh,raycaster,snap-detector}.ts`, `packages/geometry/src/huge-file-error.ts` and three test files carried no license notice at all. `scripts/add-license-headers.mjs --check` now runs in CI, so the omission cannot recur. No behaviour, API surface or output changes: every edit is a four-line comment at the top of a file.

- [#4464](https://github.com/LTplus-AG/ifc-lite/pull/4464) [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366) Thanks [@louistrue](https://github.com/louistrue)! - Fix the fast STEP entity scan swallowing the next record when one is missing its own `;`. `[#2](https://github.com/LTplus-AG/ifc-lite/issues/2)=IFCB(2)` with no terminator used to run on to the *next* record's `;`, so `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCA(1);\n#2=IFCB(2)\n#3=IFCC(3);\n#4=IFCD(4);` yielded `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)`, `[#2](https://github.com/LTplus-AG/ifc-lite/issues/2)` (with a byte span covering all of `[#3](https://github.com/LTplus-AG/ifc-lite/issues/3)`), and `[#4](https://github.com/LTplus-AG/ifc-lite/issues/4)`, with `[#3](https://github.com/LTplus-AG/ifc-lite/issues/3)` gone and `malformedRecordCount` still `0`. The same shape with a truncated last record absorbed the file's `ENDSEC;` footer into that record and still reported success.
  
  The scan is now bounded to the record's own body by two ISO 10303-21 grammar rules: the last significant byte before the terminator must be the `)` closing the parameter list, and no `=` may appear before it outside a string or comment (`=` occurs only in `entity_instance_name '=' record`). A record that fails either rule is dropped and reported, and the scan resumes at the `)` closing its own parameter list, so one bad record costs one record. Stopping instead would have cost far more: a shard whose scanner stops hands back no handoff, and the stitch then discards every later shard, turning one missing `;` into the loss of the whole tail of the model on the sharded viewer path (measured: 40 records in, 19 out). An unterminated string or comment still has nothing to resume from, so that case stops exactly as before.
  
  Applied to all three hand-duplicated copies of the scan: `tokenizer.ts`, the Web Worker's `scan-worker-source.ts`, and the Rust `EntityScanner` behind the wasm path, which is why `@ifc-lite/wasm` is bumped alongside the parser.
  
  A record with no closing `)` at all is dropped the same way rather than ending the scan: its literals and comments all closed, so the bytes after it are still readable and the scan re-hunts from past its `#`. Only a literal or comment that never closes leaves nothing to resume from, and that still stops the scan as before.

- [#4214](https://github.com/LTplus-AG/ifc-lite/pull/4214) [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The columnar parser now retains every `IfcRoot` descendant in the `EntityTable`, derived from the schema registry's inheritance chain, in addition to `IfcProduct` subtypes, `IfcGroup` subtypes and anything named `IfcRel*`. `IfcTask`, `IfcActor`, `IfcCostItem`, `IfcResource`, `IfcStructural*`, `IfcProjectLibrary`, `IfcPropertySetTemplate` and other non-product `IfcObject`/`IfcContext`/`IfcPropertyTemplateDefinition` classes previously fell to `CAT_SKIP` and were unaddressable: `getGlobalId` and `getTypeName` answered `''` and `'Unknown'` for them even though the scanner's byId/byType index still saw the record.
  
  The original `IfcRel*` name-prefix test is kept alongside the new schema-derived check, not replaced by it: it still matches lexically for `IfcRelaxation` (a real IFC2X3 material-property-resource entity, not a relationship, that is not an `IfcRoot` descendant) and for any vendor extension named `IfcRel*` that the bundled schema registry doesn't know at all, both of which the schema-derived check alone would miss. A schema-registry sanity check now throws rather than parsing silently if the inheritance walk ever fails to reach `IfcRoot`.

- [#4376](https://github.com/LTplus-AG/ifc-lite/pull/4376) [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb) Thanks [@louistrue](https://github.com/louistrue)! - Resolve containing spaces from the live canonical containment index so authored annotations, Undo and Redo cannot retain stale space membership. Aggregated descendants use their nearest containing space too.

- [#4306](https://github.com/LTplus-AG/ifc-lite/pull/4306) [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - New `@ifc-lite/wasm-lifecycle` package: extracts the WASM engine load-retry classification (`initWasmWithRetry`, `isTransientWasmLoadError`) and the cross-realm panic-location forwarder (`takeWasmPanicStash`, `restashWasmPanicLocation`) that `@ifc-lite/geometry` and `@ifc-lite/parser` each carried as an independently-editable "twin" copy, with nothing enforcing the two stayed in sync ([#4247](https://github.com/LTplus-AG/ifc-lite/issues/4247)).
  
  `@ifc-lite/wasm` — the one package both consumers already depend on — was deliberately not used as the shared home: it ships only the wasm-pack build output with no TypeScript build step, so a hand-written module there would gate every geometry/parser test run on a full Rust→wasm rebuild. `@ifc-lite/wasm-lifecycle` is a plain TypeScript package (its own `tsc` build, same shape as `@ifc-lite/regex-guard`) with no wasm dependency of its own, so it avoids that cost.
  
  `@ifc-lite/geometry` and `@ifc-lite/parser` now each re-export the shared module from their own `wasm-init-retry.ts` / `wasm-panic-forward.ts`, so existing imports are unchanged. No behavior change in either package.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`069020f`](https://github.com/LTplus-AG/ifc-lite/commit/069020f0ef51e8908c6fe86e6c3da011418d42d8), [`c5e583e`](https://github.com/LTplus-AG/ifc-lite/commit/c5e583e3c25349753dc415184359eba08db9c8ae), [`8ccd02d`](https://github.com/LTplus-AG/ifc-lite/commit/8ccd02dfa431b9194d7936b8966b5aabf4c34694), [`e776543`](https://github.com/LTplus-AG/ifc-lite/commit/e77654353eba7281429a2dbe7c7d973b3bbf0d9f), [`934d4e8`](https://github.com/LTplus-AG/ifc-lite/commit/934d4e819a0399b8f0b7d99b9c056e595e55cca5), [`de30321`](https://github.com/LTplus-AG/ifc-lite/commit/de303215ad631d54069067682f443ef33d7d37f3), [`32429a1`](https://github.com/LTplus-AG/ifc-lite/commit/32429a1e460fc4efee4c334037ac49a8738a5e0f), [`e844910`](https://github.com/LTplus-AG/ifc-lite/commit/e844910ce1b09db412687aa1a864649b8d77e4f6), [`cd0e214`](https://github.com/LTplus-AG/ifc-lite/commit/cd0e214cccbf81787a0b9c07735982cb101bad62), [`d4648ad`](https://github.com/LTplus-AG/ifc-lite/commit/d4648adb76466633733236087e527ff3e3780d81), [`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec), [`35fa016`](https://github.com/LTplus-AG/ifc-lite/commit/35fa016128b1c660ff822e6638d3274da68ebe09), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`be64c7c`](https://github.com/LTplus-AG/ifc-lite/commit/be64c7c3e0a8895869c459a798c2d1163f23c1b9), [`37f44ac`](https://github.com/LTplus-AG/ifc-lite/commit/37f44ac632f54322b89c7813723cad7e8e2b1ba5), [`c80a6cc`](https://github.com/LTplus-AG/ifc-lite/commit/c80a6cc2450252293761bf00174703e2bfd2483f), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`994cf95`](https://github.com/LTplus-AG/ifc-lite/commit/994cf950ab7a09613460f68f9ad16196b0bb64e1), [`a1d41d8`](https://github.com/LTplus-AG/ifc-lite/commit/a1d41d8187e564606d556e46c9a96a8022797234), [`5268ba3`](https://github.com/LTplus-AG/ifc-lite/commit/5268ba33f60577d0707ac5dcfdf3ab45a16e9bd0), [`68a6af8`](https://github.com/LTplus-AG/ifc-lite/commit/68a6af8c58f27895327ca0cf2b218ea15bd14050), [`f55a14e`](https://github.com/LTplus-AG/ifc-lite/commit/f55a14ec02d5a08e22bbd06dd960edc057aa9877), [`2ab5f15`](https://github.com/LTplus-AG/ifc-lite/commit/2ab5f15a60f22cb1ed8f066ff2f41b37e4f76698), [`6ff9efa`](https://github.com/LTplus-AG/ifc-lite/commit/6ff9efaf184d466639516c2728024aa23a2f6b33), [`d39d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/d39d9a499a3fbc81650bfab7562b6d89df4a53f8), [`52532e0`](https://github.com/LTplus-AG/ifc-lite/commit/52532e01ed9513cd49144f935fd282c19158339d), [`8f8b017`](https://github.com/LTplus-AG/ifc-lite/commit/8f8b0179be76fea8cb7f21b34bb6408084e410af), [`a88027b`](https://github.com/LTplus-AG/ifc-lite/commit/a88027b9ae642da850a3515d8eef83d750b655b3), [`8198c44`](https://github.com/LTplus-AG/ifc-lite/commit/8198c44e0297657f7775a3ee6bd10855bd23c132), [`7934571`](https://github.com/LTplus-AG/ifc-lite/commit/7934571755febaae5287cc4a876bcf2c8b8b2463), [`d4e7b99`](https://github.com/LTplus-AG/ifc-lite/commit/d4e7b99baa4349f1ae096fc2f194e46a8049ccb9), [`227a93c`](https://github.com/LTplus-AG/ifc-lite/commit/227a93cd166376b76c9feaa74e7f7fad27f5c941), [`379852a`](https://github.com/LTplus-AG/ifc-lite/commit/379852a658bae039f312dcb8547629703891d2f9), [`ae85338`](https://github.com/LTplus-AG/ifc-lite/commit/ae8533851faa4fe9508d36cfb1a2ca99c240ec7b), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f), [`6138db1`](https://github.com/LTplus-AG/ifc-lite/commit/6138db1220bd148f8226c922255441a2047d2c6b)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/wasm@6.5.0
  - @ifc-lite/wasm-lifecycle@0.2.0
  - @ifc-lite/ifcx@4.1.0

## 5.2.0

### Minor Changes

- [#4012](https://github.com/LTplus-AG/ifc-lite/pull/4012) [`a24b8cf`](https://github.com/LTplus-AG/ifc-lite/commit/a24b8cff9598e48c75c5f9fbebd036e72c09063e) Thanks [@louistrue](https://github.com/louistrue)! - Expose borrowed compact entity columns to compatible consumers and reuse them when writing binary cache indexes. Preserve the existing binary layout, normalized type order, generic iterable inputs and borrowed-buffer ownership while avoiding reference-object reconstruction for valid compact indexes.

- [#4013](https://github.com/LTplus-AG/ifc-lite/pull/4013) [`90f4859`](https://github.com/LTplus-AG/ifc-lite/commit/90f4859b73f694114baec821721be498757b9c48) Thanks [@louistrue](https://github.com/louistrue)! - Reuse immutable entity-index publications across parser worker messages, terminate completed workers before receiver hydration, and expose constant-time maxExpressId for model ingestion without scanning all references.

- [#4014](https://github.com/LTplus-AG/ifc-lite/pull/4014) [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b) Thanks [@louistrue](https://github.com/louistrue)! - Share an exact full-source fingerprint from the existing prepass through a fresh optional per-load cell. Preserve previous Rust and JavaScript methods, worker scheduling, parser fallback and partial/final source identity.

- [#3959](https://github.com/LTplus-AG/ifc-lite/pull/3959) [`5cbe8aa`](https://github.com/LTplus-AG/ifc-lite/commit/5cbe8aac32ee1b8871357c7dcd9c1154161322d5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractClassificationsOnDemand` now resolves real classification attributes on a server-parsed store instead of always returning `[]`.
  
  The server already extracts `IfcRelAssociatesClassification` associations correctly (`system`/`identification`/`name`/`location`, walking the `IfcClassificationReference` chain server-side), but a server-parsed `IfcDataStore` carries no raw source bytes, so `extractClassificationsOnDemand`'s `EntityExtractor`-based decoding always fell through to an empty result — indistinguishable from a genuinely unclassified entity, even when the relationship graph proved otherwise.
  
  `IfcDataStore` gains an optional `resolvedClassifications?: Map<number, ClassificationInfo[]>` field. When present, `extractClassificationsOnDemand` consults it (for the entity itself and, via `IfcRelDefinesByType`, its type) when nonempty, otherwise preserving unresolved markers, so a viewer- or MCP-side IDS check against a server-parsed model can now resolve system- and value-constrained classification facets instead of reporting them as unclassified. The wasm/source-bearing path is unaffected — it still resolves attributes directly from `store.source`.

### Patch Changes

- [#4132](https://github.com/LTplus-AG/ifc-lite/pull/4132) [`68c322f`](https://github.com/LTplus-AG/ifc-lite/commit/68c322f91195adcf5b206d020025e11824b80d08) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `SpatialHierarchyBuilder` building a different spatial hierarchy depending on relationship-traversal order when a space (or spatial zone) is both aggregated under one spatial container via `IfcRelAggregates` and merely contained under a different one via `IfcRelContainedInSpatialStructure` - a malformed but real cross-linked authoring-tool export.
  
  Previously the builder deduped a spatial child only through a global DFS `visited` set, so whichever parent was visited first won the real node while the other received an empty stub - AND that other parent's `children` still listed the id, a dangling reference to a node that lived elsewhere in the tree. The same file loaded fresh vs. from cache, or with its relationships listed in a different order, could therefore produce two disagreeing hierarchies.
  
  The builder now resolves each spatial child's ONE canonical parent globally, before recursion starts: aggregation always wins over containment, and a tie between multiple edges of the same kind resolves to whichever `IfcRelAggregates`/`IfcRelContainedInSpatialStructure` was declared FIRST in the file - not the lowest express id, which an earlier version of this fix used as a proxy for declaration order. STEP does not require express ids to ascend with declaration position, so a file that declares a high-id relationship before a low-id one made that proxy disagree with the Rust server's own tie-break. The relationship graph's inverse edge list already preserves declaration order (the parser appends edges while scanning `IfcRel*` records in file order, and the CSR build's counting sort is stable per key), so the first edge in that list is used directly. A losing parent no longer builds or lists the child at all. This mirrors the Rust server's `canonical_parent` pass (`apps/server/src/services/data_model/spatial.rs`), which keeps the first `IfcRelAggregates` it sees while iterating relationships in file-scan order.
  
  `computeCanonicalParent` was split into `packages/parser/src/spatial-hierarchy-canonical-parent.ts` to keep `spatial-hierarchy-builder.ts` under the repo's module-size budget.
- Updated dependencies [[`58504e7`](https://github.com/LTplus-AG/ifc-lite/commit/58504e7ad1cb5377e2ab48fe212a5d14998fccf9), [`9dd8ba1`](https://github.com/LTplus-AG/ifc-lite/commit/9dd8ba133f4d261b3ebc9d37fbf8962a63890b8c), [`2ac2d03`](https://github.com/LTplus-AG/ifc-lite/commit/2ac2d03b874bd9f58637c8c8d194b8f8a9e563af), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`85089b1`](https://github.com/LTplus-AG/ifc-lite/commit/85089b1ccbf43d7d9982cd8a2f7c31de8e2207df), [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10), [`e409924`](https://github.com/LTplus-AG/ifc-lite/commit/e40992485dd2a0c845225be237c65fd12603d689), [`96ea5f0`](https://github.com/LTplus-AG/ifc-lite/commit/96ea5f08e4872cb50fe9eac7a9878ff607eb3f4a)]:
  - @ifc-lite/wasm@6.4.0

## 5.1.0

### Minor Changes

- [#3951](https://github.com/LTplus-AG/ifc-lite/pull/3951) [`af067e5`](https://github.com/LTplus-AG/ifc-lite/commit/af067e598e64cbc8265fdcd462ac9cb9727711a2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a server-parsed (source-empty) store reporting a genuinely classified entity as unclassified ([#3948](https://github.com/LTplus-AG/ifc-lite/issues/3948)). `extractClassificationsOnDemand` and `extractClassificationSystemsOnDemand` (`packages/parser/src/classification-resolver.ts`) resolved classification ids via the relationship graph on server-parsed stores, then unconditionally discarded the result with `if (!store.source?.length) return [];` — a classified entity was byte-identical to an unclassified one to every caller, including the IDS bridge.
  
  The classification's own attributes (system name, identification code, reference chain) genuinely cannot be read without raw STEP bytes, and no equivalent precomputed table exists for them on a server-parsed store (unlike type-inherited property sets, fixed for the same shape of bug in [#1795](https://github.com/LTplus-AG/ifc-lite/issues/1795)/[#1787](https://github.com/LTplus-AG/ifc-lite/issues/1787)). So both functions now signal "classified, but unresolved" distinctly from "genuinely unclassified": `extractClassificationsOnDemand` returns one `{ unresolved: true }` entry per resolved id instead of `[]`, and `extractClassificationSystemsOnDemand`'s return type changes from `string[]` to `{ names: string[]; unresolved: boolean }` (a breaking signature change with no known external callers today).
  
  The IDS classification facet checker (`packages/ids/src/facets/classification-facet.ts`) now treats presence-only facets correctly (a classified entity passes an "any classification" requirement instead of a false `CLASSIFICATION_MISSING`), and reports a new `CLASSIFICATION_UNRESOLVED` failure — distinct from `CLASSIFICATION_MISSING`/`CLASSIFICATION_VALUE_MISMATCH`/`CLASSIFICATION_SYSTEM_MISMATCH` — when a system/value-constrained facet cannot be verified because the matching classification's attributes are unreadable, instead of silently passing or failing on data it never read.
  
  Both message formatters (`packages/ids/src/translation/service.ts` and `packages/ids/src/validation/validator.ts`) now have a case for `CLASSIFICATION_UNRESOLVED` — previously both fell through to their `default` branch and showed the raw enum ("Validation failed: CLASSIFICATION_UNRESOLVED") in the viewer's IDS panel and exported reports, indistinguishable from a genuine violation. The message now states plainly that the entity is classified but the details could not be read from this data source. `ClassificationCard.tsx` (properties panel) gets the same "unavailable on this data source" treatment already added to `ModelMetadataPanel.tsx`, instead of rendering an empty "Classification / Unknown" card for an unresolved entry.

### Patch Changes

- [#3921](https://github.com/LTplus-AG/ifc-lite/pull/3921) [`e1d807c`](https://github.com/LTplus-AG/ifc-lite/commit/e1d807cf4bf4f3bf25122fed4d7e3fde8296bf6d) Thanks [@louistrue](https://github.com/louistrue)! - Reduce cold IFC parsing work by reusing ordered entity references, avoiding redundant sorting, and limiting georeferencing property-set discovery without changing the parser API.

- [#3984](https://github.com/LTplus-AG/ifc-lite/pull/3984) [`6094e2f`](https://github.com/LTplus-AG/ifc-lite/commit/6094e2f16f27c80bc227f73bbdf634a770f17abc) Thanks [@louistrue](https://github.com/louistrue)! - Avoid Firefox stalls while publishing large-model metadata by keeping entity-cache eviction linear across scans and preparing georeferencing and source fingerprints in the parser worker.
- Updated dependencies [[`09f9419`](https://github.com/LTplus-AG/ifc-lite/commit/09f941947666f567cd1fd6fd362041e048868434)]:
  - @ifc-lite/wasm@6.3.0

## 5.0.0

### Major Changes

- [#3420](https://github.com/LTplus-AG/ifc-lite/pull/3420) [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096) Thanks [@louistrue](https://github.com/louistrue)! - Report a refused oversized express id on every load path, not just one ([#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395)).
  
  Refusing a record whose instance name does not fit `u32` is only half a guard; the other half is saying so. The first version of this fix wired the report into one TypeScript path and one wasm entry point, which left every other consumer returning a model that was quietly short — a missing bound corrupts, a missing report returns a truncated success, and the second failure is the harder one to notice because a load with nothing to refuse looks identical.
  
  **The canonical viewer path.** For a file at or above 2 MB the geometry pre-pass has already scanned it and hands the parser worker its entity-index columns, so `scanIfcEntities` never scans at all. A refused record is absent from those columns by construction, so nothing downstream can recount it. The refusal now travels with them: the pre-pass `entity-index` event carries `oversizedIdCount`, `processParallel`'s `onEntityIndex` callback receives it as a fourth argument, `WorkerParser.setEntityIndex` takes it as an optional fourth parameter, and `PreScannedEntityIndex.oversizedIdCount` feeds it into the existing `console.warn` + `onDiagnostic` report. `EntityScanResult.oversizedIdCount` is therefore trustworthy on the `pre-scanned` path now, where its own documentation previously had to warn that a zero proved nothing.
  
  **A shard hands back offsets, not a count, and does not report.** `scanEntityIndexShard` returns `oversizedIdStarts`, the global start byte of each record that shard refused. A shard begins at an arbitrary byte, so it can start inside a quoted value, and `EntityScanner` has no quote context — its only guard is the shape `#<digits>[ws]*=`, which a string literal containing `[#4294967297](https://github.com/LTplus-AG/ifc-lite/issues/4294967297)=IFCWALL(` satisfies. A shard therefore refuses records the file never declared, arbitrarily many of them, and a per-shard report would warn "skipped N records" about a file that is fine. The main-thread stitch keeps only the offsets at or after the boundary it validated for that shard — the same boundary its records are cut at — and reports once per load. Native does the same: `build_entity_index_parallel` reports after its stitch, and `ifc_lite_processing::scan_shard_with_refusals` / `scan_shard_classified_with_refusals` hand the offsets to whoever stitches them.
  
  **The native and second-wasm paths.** `ifc_lite_core::report_oversized_ids` is the one place Rust words this report; `build_entity_index`, `ColumnarEntityIndex::from_scan`, `build_entity_index_parallel`, the streaming processor scan and both wasm scan entry points call it, so the CLI, server and Python wheel no longer return a model silently missing the record. It goes to stderr by default, and the wasm bindings point it at the browser console from `#[wasm_bindgen(start)] init()`, which runs when the module loads, because `wasm32` has no stderr to write to.
  
  A refusal stays a **diagnostic, not an error**: `[#4294967297](https://github.com/LTplus-AG/ifc-lite/issues/4294967297)` is a legal ISO 10303-21 instance name, so failing the load would turn one lost record into a lost file that is otherwise fine, and would make native refuse a file the browser still opens.
  
  The `@ifc-lite/geometry` and `@ifc-lite/wasm` additions are optional or additive, so their
  callers compile and behave unchanged. `@ifc-lite/parser` is NOT: `EntityScanResult` gains a
  REQUIRED `oversizedIdCount`, so anything constructing that shape must supply it. See the
  `parser-express-id-u32-bound` entry for the breaking notice and migration.

- [#3420](https://github.com/LTplus-AG/ifc-lite/pull/3420) [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096) Thanks [@louistrue](https://github.com/louistrue)! - Refuse an express id above 4294967295 at the parse boundary instead of letting it truncate into a real entity's key ([#3395](https://github.com/LTplus-AG/ifc-lite/issues/3395)).
  
  **BREAKING**, in two ways a consumer can hit. `EntityScanResult` gains a REQUIRED `oversizedIdCount: number`, so anything that constructs one against the exported shape (a test double, a custom scanner adapter) stops compiling until it supplies the field; code that only reads the result of `scanIfcEntities` is unaffected. And `CompactEntityIndexBuilder.add` / `buildCompactEntityIndex` / `buildCompactEntityIndexAsync` now throw a `RangeError` on an id outside `[0, 4294967295]` where they previously narrowed it, so a caller that fed one an out-of-contract id and got a corrupt index back now gets an exception instead. The required field is what makes this a major rather than a minor: the old narrowing was silent corruption rather than a contract anyone could depend on, but the type was not corrupt before.
  
  Express ids have a de-facto 32-bit representation contract. `CompactEntityIndex`, the entity/property/quantity tables, the relationship graph, the data-store transport columns, the wasm boundary and the Rust core all store them as `u32`, but nothing enforced it on the way in. Every parse-boundary guard tested `Number.isSafeInteger`, which admits ids up to 2^53, so `[#4294967297](https://github.com/LTplus-AG/ifc-lite/issues/4294967297)` was accepted and then stored as `4294967297 % 2^32 = 1`: the index held a duplicate key `1` serving the oversized record's byte range and type, and because the narrowing happened after the ids were sorted, the entry also landed out of order and broke the sorted invariant `binarySearch` relies on. Measured on a three-record file, `store.entities.getGlobalId(1)` returned the oversized record's GlobalId.
  
  The bound now lives in one place (`isIndexableExpressId`) and every admission and reference site routes through it: both `StepTokenizer` scans, the inline scan worker, `EntityExtractor`, `getReference`, and the byte-level `readRefId`. `[#4294967295](https://github.com/LTplus-AG/ifc-lite/issues/4294967295)` (`u32::MAX`) is still admitted, and negative ids are refused for the same reason a large one is: `new Uint32Array(1)[0] = -1` reads back as 4294967295.
  
  Refusals are counted and reported rather than dropped silently. `StepTokenizer.oversizedIdCount` and the new `EntityScanResult.oversizedIdCount` carry the count, and `scanIfcEntities` emits an `onDiagnostic` message plus a `console.warn` when it is nonzero. The count is one per refused *record*, matching Rust's `EntityScanner`: both TypeScript scans test the bound only once `#<digits>[ws]*=` has matched, because an accepted record is left behind by skipping to its `;` while a refused one is not, so the scan walks the refused record's argument list — where `[#4294967297](https://github.com/LTplus-AG/ifc-lite/issues/4294967297)=IFCWALL([#4294967298](https://github.com/LTplus-AG/ifc-lite/issues/4294967298),[#4294967299](https://github.com/LTplus-AG/ifc-lite/issues/4294967299),…)` would otherwise be reported as three skipped records for the one that was dropped. Behaviour change for pathological files: a record with an out-of-contract id now visibly disappears from the load instead of silently corrupting the index. `CompactEntityIndexBuilder.add` and `buildCompactEntityIndex`/`buildCompactEntityIndexAsync` now throw a `RangeError` naming the id rather than narrowing it, so a future path that forgets the boundary guard fails where the mistake is.
  
  This supersedes the `Float64Array` id buffer added to the inline scan worker in [#3330](https://github.com/LTplus-AG/ifc-lite/issues/3330): with the tighter bound the widening carried ids no consumer could hold, so the buffer is back to `Uint32Array`.
  
  ## Migrating
  
  - Constructing an `EntityScanResult` by hand: add `oversizedIdCount: 0`. Reading one needs no change, and the new field is the count of records the scan refused.
  - Feeding `CompactEntityIndexBuilder.add` or `buildCompactEntityIndex`/`buildCompactEntityIndexAsync` from refs ifc-lite did not scan: bound the ids first, or catch the `RangeError`. Refs from `StepTokenizer`/`scanIfcEntities` are already bounded, and so is any `Uint32Array` id column, so neither of this repository's two non-scan call sites can reach the throw.

### Minor Changes

- [#3644](https://github.com/LTplus-AG/ifc-lite/pull/3644) [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - New export `scaleMeasureValue(value, dataType, projectUnits)`: scales a property value declared with a project-scoped IFC measure type (`IfcLengthMeasure`, `IfcAreaMeasure`, `IfcPositiveLengthMeasure`, …) to base SI, using `ProjectUnits.unitForMeasure`. A no-op for a value with no numeric type, no `dataType`, or a `dataType` with no project-scoped unit.
  
  Added to fix a false positive in every model-diff adapter (`ifc-lite diff --by-content`, the viewer's compare panel, `model_diff`): an `IfcPropertySingleValue` measure is stored in the project's raw author unit exactly like an `IfcElementQuantity` (`Qto_*`) quantity, which the diff engine's quantity path already scaled — nothing scaled the property path. A wall re-exported from a metre-authored file into a millimetre-authored one, with no design edit at all, hashed to two different `dataHash` values and was reported `modified · data` on every measure-propertied element in the model.

- [#3644](https://github.com/LTplus-AG/ifc-lite/pull/3644) [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - New exports `roundToScale(value)` and `scaledPropertyValue(value, dataType, projectUnits)`: the exact base-SI-scale-then-round transform every model-diff fingerprint adapter (CLI, viewer, MCP) applies to a measure-typed `IfcPropertySingleValue` before hashing it, factored out of three near-identical local copies (`scaleMeasureValue` + a private 4-decimal round) so the three adapters cannot drift the way three independent copies would. No behaviour change — same scale, same rounding, same call sites.

- [#3554](https://github.com/LTplus-AG/ifc-lite/pull/3554) [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extractMaterialsOnDemand`/`extractAllMaterialsOnDemand` scaling an `IfcMaterialLayer.LayerThickness` by the wrong project's length unit in a multi-`IfcProject` file — the shape `MergedExporter`'s default `unitReconciliation: 'auto'` produces when it federates a model whose length unit differs from the first model's (kept in its own `IfcProject`/`IfcUnitAssignment` rather than rescaled, per that module's docs).
  
  The thickness scale came from `store.lengthUnitScale`, which `extractLengthUnitScale` resolves for the file's FIRST `IfcProject` only — correct for an ordinary single-project file, wrong for a layer belonging to a LATER project. A federated millimetre model's 300&nbsp;mm layer, read back through a merged file whose first project is metres, came back as a fabricated "300 m" one instead of 0.3 m.
  
  Adds `resolveEntityLengthUnitScale(source, entityIndex, relationships, expressId)`: for the common single-project file it is identical to `extractLengthUnitScale` (no behaviour change); for a multi-project file it walks the entity's real spatial containment (`IfcRelContainedInSpatialStructure` / `IfcRelAggregates`, and `IfcRelDefinesByType` for a type-level material assignment) up to its OWN owning `IfcProject` and answers for that project's declared unit, rather than guessing from express-id ordering.

- [#3621](https://github.com/LTplus-AG/ifc-lite/pull/3621) [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The viewer's Lens (coloring/filtering rules) resolved type-inherited PROPERTY sets but not type-inherited QUANTITY sets: `getQuantityValue`/`getQuantitySets` looked only at an occurrence's own `IfcElementQuantity` sets, so a `Qto_*` set attached to the element's `IfcTypeProduct` (e.g. `Qto_WallBaseQuantities` on `IfcWallType` rather than each `IfcWall`) was invisible to every quantity-based Lens rule and absent from the rule builder's own set/quantity discovery, even though IFC inherits quantities exactly like properties. Adds `mergeInheritedQuantitySets` (the quantity counterpart of `mergeInheritedPropertySets`: occurrence wins per quantity name, not per whole set) and uses it in `apps/viewer/src/lib/lens/adapter.ts`.

- [#3549](https://github.com/LTplus-AG/ifc-lite/pull/3549) [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `quantitySiScale(quantityType, units)`: the SI scale factor for an `IfcElementQuantity` (`Qto_*`) Length/Area/Volume value, resolved against a file's declared `ProjectUnits`. A `Qto_` value is stored in the project's raw author unit, exactly like a length-typed property, and this is the single place a consumer converts it to base SI before comparing or hashing it — used by the model-diff CLI adapter to fix a false "modified" on a re-authored-unit re-export (see the `@ifc-lite/cli` changeset), and mirrors the conversion `[#3458](https://github.com/LTplus-AG/ifc-lite/issues/3458)` already applies on the IDS path.

- [#3555](https://github.com/LTplus-AG/ifc-lite/pull/3555) [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `resolveOwningIfcProjectId(entityIndex, relationships, expressId)`: resolves the express id of the specific `IFCPROJECT` that owns an entity, for a file with more than one (the shape `MergedExporter`'s documented `auto` unit-reconciliation mode produces for a federated merge of differently-unit'd models, see issue [#1332](https://github.com/LTplus-AG/ifc-lite/issues/1332)). Also add an optional `projectId` parameter to `extractLengthUnitScale` and `extractProjectUnits` so a caller can read a SPECIFIC project's declared units instead of always the file's first one; both default to the prior first-project behaviour when omitted, so this is not a breaking change.
  
  `@ifc-lite/ids` uses these to fix an entity in a later `IFCPROJECT` being scaled by the first project's units in IDS property/quantity comparisons (see the accompanying `@ifc-lite/ids` changeset).

- [#3782](https://github.com/LTplus-AG/ifc-lite/pull/3782) [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5) Thanks [@louistrue](https://github.com/louistrue)! - Fix `RelationshipGraphBuilder.addEdge` double-counting a relationship that a file declares twice.
  
  Nothing in EXPRESS forbids two `IfcRel*` instances from naming the same (relating, related) pair — two `IfcRelContainedInSpatialStructure` records can re-relate the same element to the same storey, and `IfcRelDefinesByProperties` carries only a `NoRelatedTypeObject` WHERE rule. The builder pushed both edges, so every consumer that walks the raw edge list saw the target twice: `store.spatialHierarchy.byStorey` listed the element twice, the viewer's generated schedule reported one product too many, and `SpatialHierarchy.parquet` emitted a duplicate row (which a `GROUP BY` in an external BI tool inherits).
  
  `addEdge` now folds a repeat of a `(source, target, type)` triple into the surviving edge instead of dropping it: the first instance's express id becomes `relationshipId`, later repeats are kept on `shadowedRelationshipIds`. Edges that differ in source, target, or type are untouched. The parser's on-demand property/quantity/classification/document maps — which a query reads in preference to the graph — now dedup the same way, so a redundant `IfcRel*` no longer duplicates a pset, qset, classification, or document either. `onDemandMaterialMap` is deliberately left as-is: `buildMaterialUsageIndex` already dedupes per (material, entity) downstream via its own `seenPerMaterial` set, a contract pinned by `material-fraction-and-associations.test.ts` (`onDemandMaterialMap.get(100)` for two redundant `IfcRelAssociatesMaterial` records is expected to equal `[300, 300, 999]`, not `[300, 999]`) — deduping upstream too would duplicate that work, not fix a gap.
  
  `shadowedRelationshipIds` is stored on the wire as three small, Transferable typed arrays (`shadowedEdgeIndex`/`shadowedGroupOffsets`/`shadowedRelIds`) rather than one slot per edge, because the obvious dense shape structured-clones (instead of transferring) across the parser worker boundary — measured +1.2s / +190MB on a 12M-edge model for a field that's empty on almost every edge. The fields are optional on `RelationshipEdges`/`RelationshipEdgesColumns`: absent entirely on a graph that tracks no duplicates, read via `?.`.
  
  Four places needed the extra ids, not just the deduped edge itself:
  - `related()` in both the CLI and MCP backends now treats a connection as alive as long as any one of `relationshipId` or `shadowedRelationshipIds` still exists (via a shared `edgeSurvives` helper), so deleting the surviving `IfcRel*` doesn't erase a connection a sibling instance still names.
  - `getRelationshipsBetween` reports `shadowedRelationshipIds` on each `RelationshipInfo`.
  - `Relationships.parquet` and the DuckDB `relationships` table (via a shared `flattenRelationshipEdges` helper) and the anonymized-subset exporter's `collectRelatedEntities` all emit one row/closure entry per shadowed id too, not just the survivor — each is a real STEP record in the source file.
  - The on-disk model cache (`@ifc-lite/cache`, FORMAT_VERSION 17 -> 18) persists the shadowed-id columns, so a model reloaded from cache gets the same delete-then-query behavior as a fresh parse. A v17 cache entry (written before this change) is read as having no shadowed ids rather than being treated as corrupt — matches the pre-fix in-memory behaviour exactly, since those graphs never tracked them either — and the cache lookup key already embeds `FORMAT_VERSION`, so an old entry simply misses and re-parses on next load.
  
  `Relationships.parquet` also drops a row whose own `IfcRel*` record has been deleted through the overlay, not only rows whose source or target endpoint was — an `IfcRel*` line is a row in `Entities.parquet` too, so a `RelId` for a deleted one was a dangling reference. Because each shadowed id is its own row, a deleted survivor drops while a live sibling keeps the connection, matching `edgeSurvives`.
  
  One consequence to note: `Relationships.parquet` is still built from the deduped graph, so a redundant second `IfcRel*` instance appears as its own row again (via `shadowedRelationshipIds`) rather than being silently dropped — every `IfcRel*` record that backs a surviving edge appears at least once, including deduplicated duplicates. (Not a 1:1 row-to-record count: a deleted endpoint still drops rows, and one `IfcRel*` with N `RelatedObjects` has always produced N rows, one per target — unchanged by this fix.)

- [#3701](https://github.com/LTplus-AG/ifc-lite/pull/3701) [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `byType()`, shared by `ifc-lite query --type`, MCP's `query_entities`/`count_entities` and the viewer SDK, expanded a caller's type through a fixed nine-entry table that only aliased `*StandardCase`/`*ElementedCase` pairs. An abstract EXPRESS supertype (`IfcBuildingElement`, `IfcElement`, `IfcBuiltElement`) is never a literal STEP entity type, so that table had no row for it and the query silently answered zero on a model full of walls, slabs and columns.
  
  `@ifc-lite/data` gains `expandTypeNamesToDescendants`, a descendant-closure resolver over the bundled `ENTITIES_IFC2X3`/`ENTITIES_IFC4`/`ENTITIES_IFC4X3` tables, and `@ifc-lite/parser`'s `expandTypes` delegates to it. Both take the queried model's `schemaVersion`, and `validate`'s scanned type lists are computed per store for the same reason.
  
  Three things about the resolution are deliberate:
  
  - **It reads the file's own schema first, and the other tables only for spellings that schema does not have.** Three parts: (a) the descendants the file's own schema table declares; (b) plus names that table does not declare *at all* and that are descendants of the requested type in the table that does declare them, which is how an IFC4X3-headered file still carrying `IFCSLABSTANDARDCASE` is found (`entityIndex.byType` is keyed by the names a file contains, not by what its `FILE_SCHEMA` header claims, and re-headered files are common); (c) plus the two alias relations below. A name the file's own schema declares under a different parent is never added: buildingSMART re-parented entities between versions, so a plain union would answer `byType('IfcBuildingElement')` on an IFC4 file with reinforcing bars, `byType('IfcObject')` with the `IfcProject`, and `byType('IfcSystem')` on IFC2X3 with an `IfcZone`.
  - **Cross-schema renames and the aliased leaves resolve too.** `IfcBuildingElement` and `IfcBuiltElement` reach each other's subtypes, and `byType('IfcGeotechnicalStratum')` now finds `IfcSolidStratum`/`IfcVoidStratum`/`IfcWaterStratum`, which no bundled table declares.
  - **The expansion does not cross an `IfcRoot` branch.** Descending the whole hierarchy from `IfcRoot` or `IfcObjectDefinition` would answer with every rooted record in the file (property sets, relationships, type objects), which contradicts what the same backends answer for an unfiltered query and breaks `group_by: storey`. A type named explicitly is never gated, so `byType('IfcPropertySet')` still works.
  
  The expansion order is now the requested type followed by its descendants sorted, rather than depth-first traversal order: callers page these results with `offset`/`limit`, and traversal order would shift a caller's page whenever the generated schema tables were regenerated.
  
  `expandTypes` is a published export of `@ifc-lite/parser` and of `@ifc-lite/mcp/browser`, so its `schemaVersion` parameter is optional and `expandTypes(['IfcWall'])` still compiles. Omitted, it falls back to the union across the three bundled schemas, which finds every leaf spelling but cannot tell a re-parented entity from a real subtype. Passing the queried model's `store.schemaVersion` is what makes the answer exact, and every caller in this repository passes it.
  
  Those two packages are minor rather than patch. The signature is compatible, but the array a surviving export returns is not: `expandTypes(['IfcWall'])` answered `['IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCWALLELEMENTEDCASE']` and now answers `['IFCWALL', 'IFCWALLELEMENTEDCASE', 'IFCWALLSTANDARDCASE']`, and for an abstract supertype the set itself grows from empty to the whole closure. A consumer indexing into that array reads a different name at the same position. The old order cannot be kept — it was the nine-entry table's insertion order, and there is no table any more — so the release is labelled for what it does instead.
  
  IDS entity-facet matching is unchanged, per the buildingSMART IDS spec's no-automatic-inheritance rule (now cited in a code comment on `checkEntityFacet`).

### Patch Changes

- [#3660](https://github.com/LTplus-AG/ifc-lite/pull/3660) [`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `IfcRelAssignsToGroupByFactor` (the proportional-factor subtype of `IfcRelAssignsToGroup`) being silently dropped from the relationship graph. It matched none of the parser's relationship-type gates (`RELATIONSHIP_TYPES` / `HIERARCHY_REL_TYPES` / `REL_TYPE_MAP`) or the `extractRelFast` byte scanner, so an element assigned to a zone/system exclusively through this relationship never appeared in that group's members, and the group never appeared in the element's own group list. `extractGroupMembersOnDemand` and `extractRelationshipsOnDemand` now resolve both relationship kinds.

- [#3565](https://github.com/LTplus-AG/ifc-lite/pull/3565) [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix eight `IfcTypeProduct`/`IfcGrid`/`IfcPath`/etc. attributes carrying a
  stray `UNIQUE` keyword (or a dropped array dimension) in `SCHEMA_REGISTRY`'s
  attribute-type metadata, from a stale `packages/codegen` regeneration.
  `entities.ts`'s TypeScript interfaces had been hand-patched to valid syntax
  in a prior commit, but `schema-registry.ts` — same bug, but a string value
  rather than a type, so `tsc` never caught it — still reported
  `type: 'UNIQUE IfcGridAxis'` for `IfcGrid.UAxes`/`VAxes`/`WAxes` and seven
  other attributes, and `type: 'number'` (missing a dimension) for
  `IfcStructuralLoadConfiguration.Locations` instead of `IfcLengthMeasure[][]`.
  See the `@ifc-lite/codegen` changeset in this release for the generator fix
  and the full attribute list.

- [#3546](https://github.com/LTplus-AG/ifc-lite/pull/3546) [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed the legacy `IfcSite.RefLatitude`/`RefLongitude` fallback silently flipping a southern/western site to northern/eastern when a writer carries the hemisphere sign on a zero-magnitude degree token. `IfcCompoundPlaneAngleMeasure` degrees are STEP INTEGER literals; the spec's canonical form puts the sign on the first non-zero component (0°30'S is `(0, -30, 0)`), which the extractor already honoured. Some writers instead sign the degree token itself even when it is `0`, e.g. `(-0, 30, 0)` for the same 0°30'S — a non-canonical but plausible (defensive) encoding. The STEP tokenizer parses that literal to IEEE-754 negative zero (`parseFloat('-0') === -0`), but the sign test was `degreesRaw < 0`, which evaluates `false` for `-0` in JavaScript, so the whole angle silently flipped positive. The sign check now also matches `Object.is(component, -0)` on every component (degrees, minutes, seconds, millionths).

- [#3627](https://github.com/LTplus-AG/ifc-lite/pull/3627) [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `IfcComplexProperty` being silently mis-decoded by the on-demand STEP property extraction path (`extractPropertiesOnDemand`, `extractTypePropertiesOnDemand`, and the material-pset resolver in `on-demand-extractors.ts`).
  
  `IfcComplexProperty`'s EXPRESS attributes are `[Name, Description, UsageName, HasProperties]` — the last a nested list of `IfcProperty` refs. The property-value parser's default branch, written for `IfcPropertySingleValue`, read attribute index 2 as a `NominalValue`; for a complex property that slot is `UsageName`, a label, not a value. So a complex property showed its `UsageName` string as if it were the value, and every nested property in `HasProperties` vanished from the panel/query output with no error.
  
  `resolveComplexPropertyValue` (new, in `property-value-parser.ts`) now walks `HasProperties`, recursing into any further nested `IfcComplexProperty`, and produces a `"Name: value, ..."` display string plus a flat `values` candidate list (mirroring the existing enumerated/list/bounded/table-value handling). `parsePropertyValueWithComplex` dispatches to it for `IfcComplexProperty` and to the existing single-entity parser otherwise; both `columnar-parser.ts`'s `extractPropertiesOnDemand` and `on-demand-extractors.ts`'s pset/material-pset resolvers now call it instead of the single-entity parser directly.

- [#3330](https://github.com/LTplus-AG/ifc-lite/pull/3330) [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop non-finite numbers entering the property table from STEP literals, and
  stop the paths downstream of it from substituting `0` for one.
  
  A STEP real whose exponent overflows the IEEE-754 double range — `1.0E400` —
  parses to `Infinity`, and `isNaN(Infinity)` is `false`, so the numeric guards in
  `entity-extractor` and `attribute-helpers` admitted it. The value then flowed
  into the property table and out through every writer, where `JSON.stringify`
  turns it into `null`: the exported file silently lost the value.
  
  The guards now test `Number.isFinite` on value paths, and `Number.isSafeInteger`
  on express-id / reference paths (an id is a key, not a measurement — see below):
  
  - An attribute literal that is not a finite number falls through to the existing
    raw-token branch, so `1.0E400` is preserved verbatim as the string `"1.0E400"`
    rather than being dropped or clamped. The value type reported alongside it
    changes from number to string for that attribute.
  - `getNumber` returns `undefined` for non-finite input on **every** branch,
    including when a number is passed in directly — `getNumber(Infinity)` and
    `getNumber(NaN)` previously returned the non-finite value unchanged, because
    only the string branch was guarded.
  - `getReference` returns `undefined` for anything that is not a safe integer,
    on every branch, for the same reason the express-id paths below do.
  
  Preserving the literal as a string is only honest where the consumer's value
  type admits a string. Several consumers type the field `number`, so the
  preserved string failed their `typeof x === 'number'` test and they fell back to
  `0` — converting a visibly missing value into a plausible wrong one:
  
  - `IfcElementQuantity` measures outside the double range are now dropped with a
    warning instead of being reported as `0`. This matches what the sibling
    `QuantityExtractor.extractQuantity` path already did for a non-numeric value.
    A genuine `0.0` measure is unaffected.
  - An `IfcMapConversion` whose `Eastings`, `Northings`, `OrthogonalHeight`,
    `XAxisAbscissa`, `XAxisOrdinate` or `Scale` is outside the double range is
    refused with a warning, leaving `GeoreferenceInfo.mapConversion` and
    `transformMatrix` absent, instead of placing the model at a substituted `0`
    origin. The three optional components are included because
    `computeTransformMatrix` reads an absent `Scale` as `1.0` and an absent axis
    pair as no rotation, so dropping just the field would substitute the schema
    default for a value the file stated. An absent (`$`) optional is unchanged.
    `IfcProjectedCRS` in the same file is still reported. A genuine `0` easting is
    unaffected.
  - The IFC2x3 `ePSet_MapConversion` twin of that path refuses on the same six
    property names, keeps any `ePSet_ProjectedCRS` it found, and warns before
    falling through to the legacy `IfcSite` fallback when nothing is left.
  - An `IfcSite` whose `RefElevation` is outside the double range is skipped, so
    the legacy geolocation path reports a later site or none rather than one at a
    substituted sea level. An absent `RefElevation` still reads as `0`.
  - An `IfcMaterialLayer` whose `LayerThickness` is outside the double range is
    dropped with a warning rather than recorded as `0` thick, and its
    `IfcMaterialLayerSet` reports no `totalThickness` rather than a total that is
    quietly short by that layer.
  
  The last three bullets, and the optional-component half of the one above them,
  are the same defect reached through the `?? 0` and `|| 0` fallbacks downstream of
  `getNumber`: while it answered `Infinity` those fallbacks were unreachable, and
  making it answer `undefined` armed every one of them.
  The guard is shared (`isUnrepresentableNumericValue`), and it covers a
  non-finite `number` as well as an overflowing token, so a value that arrives as
  an actual `Infinity` — a hand-built entity map, an `IfcPropertySingleValue`
  nominal value — cannot slip past the token check.
  
  An express id that is not a safe integer is now refused at the point it is
  read, on every path that accumulates one digit-by-digit (`StepTokenizer`'s two
  scans, the inline scan worker, `readRefId` on the byte-level relationship
  path, `extractEntity`'s own id parse, and both `parseInt`-based reference
  reads in `entity-extractor` and `getReference`). The guard is
  `Number.isSafeInteger`, not `Number.isFinite`: doubles lose integer precision
  past 2^53 (~16 digits), so two distinct ids that merely exceed that — not the
  ~309 digits it takes to overflow to `Infinity` — already accumulate to the
  *same* value, and one silently serves the other's data
  (`parseInt('100000000000000001', 10) === parseInt('100000000000000002', 10)`
  is `true`). `isFinite` alone missed this collision range entirely; it only
  ever caught the Infinity case. Refusing at the accumulator also removes the
  half-alive record the entity-level guard alone left behind — indexed under a
  colliding key, its pset still answerable, its own `GlobalId` and `Name`
  unreadable.

- [#3578](https://github.com/LTplus-AG/ifc-lite/pull/3578) [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc) Thanks [@louistrue](https://github.com/louistrue)! - Fix `resolveEntityLengthUnitScale` silently rescaling a material-layer thickness by 1000x when the entity's own `IFCPROJECT` declares no length unit in a multi-`IFCPROJECT` (federated-merge) file.
  
  `resolveEntityLengthUnitScale` resolved the owning project and then took `extractLengthUnitScale` for it unconditionally. That call answers `1.0` both for "this project declares metres" and "this project declares no `LENGTHUNIT` at all" - `UnitsInContext` is OPTIONAL on `IfcContext`, so a federated model can legitimately arrive with none. A 300 mm `IfcMaterialLayer.LayerThickness` owned by such a project was reported as 300 m. Only a project that actually declares a length unit now overrides the file-wide answer; an undeclared one falls back to the first project's scale, the same safe-miss direction the walk-failed fallback already takes.

- [#3868](https://github.com/LTplus-AG/ifc-lite/pull/3868) [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d) Thanks [@louistrue](https://github.com/louistrue)! - The geometry pre-pass hands the parser a finished entity index, and on that path the parser never scans the file, so anything the pre-pass dropped is invisible on the parser side. [#3695](https://github.com/LTplus-AG/ifc-lite/issues/3695) made a malformed-record stop (a quoted string or block comment that opened and never closed) reportable on the paths that do their own scanning, but the pre-scanned path had no field to carry it, and the sharded stitch could not tell a scan that stopped from a scan that reached the end of the entities. Both arrive as `handoff === -1`, the merge loop breaks either way, and every later record is dropped with nothing said. That is the load path a large model takes in a browser.
  
  `ShardColumns` now carries `malformedStart` and `stitchShards` returns `malformedRecordCount`, attributed against the boundary each shard's records are cut at. That is the rule `oversizedIdStarts` already uses, because a shard starting inside a quoted value reports a stop the file does not contain. The flag travels on through `onEntityIndex`, `WorkerParser.setEntityIndex` and `PreScannedEntityIndex.malformedRecordCount` to `EntityScanResult.malformedRecordCount`, where the existing `onDiagnostic` message fires as it does on every other path.
  
  Absence is carried as absence, not as zero. A shard can only report a stop, never "I reached the end cleanly", so `stitchShards` returns `undefined` when no shard reported one and nothing on the way through coerces it to `0`. Otherwise "nothing reported" and "scanned clean" would be the same value to every consumer, which is the shape of the bug this fixes.
  
  No producer sets `malformedStart` yet: the Rust sharded scan has no malformed-stop offset to return until [#3699](https://github.com/LTplus-AG/ifc-lite/issues/3699) lands, so today the field is always absent. This is the wiring, ready for that offset to arrive.

- [#3606](https://github.com/LTplus-AG/ifc-lite/pull/3606) [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Thread `IfcElementQuantity.GlobalId` through `readQuantitySet` (`CollectedQuantitySet.globalId`) and the on-demand quantity extractors (`extractQuantitiesOnDemand`, `extractQsetsFromIds`, `TypeQuantityInfo.quantities`), so callers can distinguish two same-named-but-distinct quantity-set instances on one entity — feeding `@ifc-lite/data`'s `QuantityTable.getForEntity` identity fix. The field is optional and additive; no existing caller's behavior changes.

- [#3464](https://github.com/LTplus-AG/ifc-lite/pull/3464) [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the legacy `RelationshipExtractor.extractRelationships()` silently dropping every `IfcRelAssociatesMaterial` relationship.
  
  Its "standard" attribute-slot branch assumed `RelatingObject` sits at attribute index 4 and `RelatedObjects` at index 5 — true for `IfcRelAggregates`, but backwards for `IfcRelAssociatesMaterial`: `RelatedObjects` (a list) is inherited from `IfcRelAssociates` at index 4, and `RelatingMaterial` (a single reference) is `IfcRelAssociatesMaterial`'s own attribute at index 5. Reading them swapped meant the list failed the "is this a number" check and the single reference failed the "is this an array" check, so `extractRelationship()` always returned `null` for this type — every material association vanished from the legacy `parse()` path's `relationships` array with no warning.
  
  `IfcRelAssociatesMaterial` now gets its own branch (`RelatedObjects` at 4, `RelatingMaterial` at 5), matching IFC4's `IfcRelAssociates`/`IfcRelAssociatesMaterial` schema.

- [#3695](https://github.com/LTplus-AG/ifc-lite/pull/3695) [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A string literal or comment that opened and never closed (an unescaped quote from a truncated download, a failed export, or a corrupted round-trip; or a `/* ... */` with no matching close) could make the fast entity scan run off the end of the buffer with no terminator and silently end the whole scan there. So could a `#id=TYPE(` declaration cut off before its own `(`, in the HEADER section, or between two DATA records. Every entity after that point, however well-formed, was missing from the result, and nothing said so: the caller got back a shorter `entityRefs` that looked like a complete, successful scan.
  
  `scanIfcEntities` now reports this on `EntityScanResult.malformedRecordCount`, a single 0-or-1 flag, and on the existing `onDiagnostic` channel ("scan: stopped early, a record had a string literal or comment that never closed, or was cut off, before end of input..."). It is 0 or 1, never a count of how many, because the scan always stops at the first one it hits: there is no reliable place to resume once a string, a comment, or a declaration's own header has failed to close, so the scan does not guess.
  
  Covers every copy of the scan: the main-thread `StepTokenizer.scanEntitiesFast`, its balanced-parenthesis sibling `StepTokenizer.scanEntities`, and the Web Worker's inline copy of the fast scan. Both `StepTokenizer` methods now reset the flag at the start of every run, so a truncated fast scan followed by a clean balanced scan on the same instance no longer leaves a stale 1 behind. The wasm scan path clears it too, for the same reason.

- [#3675](https://github.com/LTplus-AG/ifc-lite/pull/3675) [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Every entity scanner now treats a STEP `/* ... */` comment as trivia INSIDE a record, not only between records.
  
  ISO 10303-21 allows a comment anywhere whitespace is allowed, and real exporters emit them mid-record. Two spec-legal shapes misparsed, silently:
  
  - `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1) /* was [#7](https://github.com/LTplus-AG/ifc-lite/issues/7) */ = IFCWALL(...);` — the scanners wanted `=` straight after the instance name, so the record produced no entity at all.
  - `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL('a', /* pending; revise */ $);` — the semicolon-terminated scanners ended the record at the `;` inside the comment, so the byte span handed to every downstream decoder was truncated. An apostrophe inside a comment (`/* don't reuse */`) flipped the same scanners' quote parity and swallowed the terminator entirely, dropping the record.
  
  The fix lands on all four scanners at once, because they must agree on what a record is: `StepTokenizer.scanEntities`, `StepTokenizer.scanEntitiesFast`, the inline scan worker, and Rust's `EntityScanner` (which feeds `build_entity_index`, the sharded pre-pass, and the wasm `scanEntitiesFast`/`scanEntitiesFastBytes` entry points). The three TypeScript scanners share one `skipTrivia` helper in `step-lexing.ts`; Rust mirrors it as `skip_step_trivia`, and each side's comment names the other as its matched pair.
  
  The two skips compose in one direction only, and both directions are now pinned by tests: a string literal is taken first, so a `/*` inside one is literal text; a comment is then taken as a whole region, so a quote, a semicolon or a parenthesis inside it is comment text. `Rust`'s record-terminator scan widens `memchr2` to `memchr3` to see comment openers; a comment-free file costs one extra comparison per SIMD block there, and one extra byte test per whitespace run in the TypeScript scanners. Measured on `schependomlaan.ifc` (714,485 records) and `ISSUE_068_ARK_NUS_skolebygg.ifc` (945,194 records), entity counts, mesh counts, vertex and triangle counts are identical and the parse-phase timings move in both directions within run-to-run noise.
  
  An unterminated comment is still refused rather than run to end of input, unchanged on both sides.

- [#3675](https://github.com/LTplus-AG/ifc-lite/pull/3675) [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A STEP `/* ... */` comment preceding an attribute value is now trivia when the value is decoded, not just when the entity's byte span is scanned.
  
  PR [#3675](https://github.com/LTplus-AG/ifc-lite/issues/3675) fixed the SCANNER: a comment inside a record no longer truncates or drops the entity. It deliberately left the ATTRIBUTE-DECODE layer unfixed (issue [#3673](https://github.com/LTplus-AG/ifc-lite/issues/3673)) — with a correct span, decoding still read the comment's own text as part of the value it precedes. `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL('a', /* rev; b */ $)` decoded the second attribute as the string `"/* rev; b */ $"` instead of `null`, and a comment before a genuinely unset `$` made `has_non_null_attribute` report it as set.
  
  Fixed on every decoder PR [#3675](https://github.com/LTplus-AG/ifc-lite/issues/3675) named as comment-blind:
  
  - The TypeScript `EntityExtractor`'s attribute splitter and its nested-list parser, reusing `StepTextScan` (`step-lexing.ts`) rather than a third hand-rolled comment skip.
  - Rust's nom tokenizer (`parse_entity`): its whitespace combinator now shares `skip_step_trivia` with the scanners, so a comment between attributes is skipped the same way whitespace always was.
  - Rust's `EntityScanner::has_non_null_attribute`: the leading-whitespace probe and the comma-separator walk both now treat a comment as a region, so a `,`, `'` or `(` inside one no longer moves the attribute index or looks like the value.
  
  Composition is unchanged in both directions: a `/*` inside a string literal is still text, and a `'`, `;`, `(` or `,` inside a comment is still text, never structure. A comment-free record decodes byte-identically to before.

- [#3744](https://github.com/LTplus-AG/ifc-lite/pull/3744) [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed a TS/Rust STEP scanner divergence ([#3733](https://github.com/LTplus-AG/ifc-lite/issues/3733)): a form feed (`0x0C`) or vertical tab (`0x0B`) between STEP tokens was not treated as trivia by `isSpaceByte`/`skipTrivia` in `packages/parser/src/step-lexing.ts`, and the same gap existed in every hand-duplicated copy of that byte set — the inline fast path in `StepTokenizer.scanEntitiesFast`, the Blob-worker scanner, and the entity-index-to-refs fast path that reads a type name out of a pre-computed byte span. On a source carrying one of these bytes, `scanEntities`/`scanEntitiesFast`/the worker silently dropped the entity outright, or `buildEntityRefsFromIndex` produced a type name with the stray control byte still attached, while Rust's `EntityScanner` parsed the same file correctly — same file, different answer depending on which engine ran.
  
  The project already resolved this exact question once, for the HEADER-section scanner (`StepTextScan.isAsciiSpace` / `rust/export/src/source_header.rs`'s `is_step_space`): both spell out the full six-byte ASCII whitespace set (space, tab, LF, CR, form feed, vertical tab) rather than trust a stdlib "ASCII whitespace" helper, after a prior regression where doing exactly that mismatched the two halves on vertical tab. `isSpaceByte` and its TS-side duplicates now carry that same six-byte set, and `rust/core/src/parser/lexical.rs::skip_step_trivia` no longer calls `u8::is_ascii_whitespace` (which follows the WhatWG set and excludes vertical tab) — it now shares a spelled-out `is_step_space` with the same six bytes, also used by `EntityScanner`'s type-name boundary check in `scanner.rs`.
  
  A fourth, independent copy of the same four-byte (space/tab/LF/CR) set lived in `packages/parser/src/columnar-parser-attributes.ts` (`findQuotedAttrRange`, `readRefId`, `readRefList`) — the columnar batch-extraction path that reads GlobalId/Name and every relationship reference consumed by `columnar-parser-relationships.ts`. It had the identical gap: a GlobalId, Name, or relationship ref preceded by a form feed or vertical tab was silently unreadable even on an entity the (now-fixed) entity scanner found correctly. Fixed the same way, with the same six-byte set.

- [#3534](https://github.com/LTplus-AG/ifc-lite/pull/3534) [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop fabricating display placeholders (`Entity #<id>`, `PropertySet #<id>`, `QuantitySet #<id>`) for a spatial node, property set or quantity set the source declared no Name for.
  
  `SpatialHierarchyBuilder`'s `SpatialNode.name`, `store.getProperties()` and `store.getQuantities()` now leave the name empty (`''`) instead. Those placeholders were indistinguishable downstream from a genuinely-declared Name: `Ifc5Exporter` wrote an unnamed spatial node's fabricated `Entity #<id>` out as a genuinely-declared `bsi::ifc::prop::Name` on IFCX export (round-tripping back in as real on read), and `EntityNode.properties()`/`quantities()` — the surface MCP tools and the SDK's `bim.properties()`/`bim.quantities()` return verbatim — did the same for the pset/qset placeholders. A UI layer that wants a display label for an unnamed node/set now derives one at render time instead of receiving a value indistinguishable from a real one.
  
  Two places that composed sets from more than one source keyed on that name, and an empty name made unrelated sets compare equal there. Both now treat an absent name as evidence of nothing: `extractTypePropertiesOnDemand`, `extractTypeEntityOwnProperties` and `extractTypeQuantitiesOnDemand` dedupe a type's `HasPropertySets` list against its `IfcRelDefinesByProperties` sets by express id rather than by name, so a second unnamed set on a type is no longer dropped; and `mergeInheritedPropertySets` no longer folds an unnamed inherited set into an unrelated unnamed occurrence set.

- [#3606](https://github.com/LTplus-AG/ifc-lite/pull/3606) [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extractTypeQuantitiesOnDemand` (and its property counterparts, `extractTypePropertiesOnDemand`/`extractTypeEntityOwnProperties`) silently dropping a type-level property/quantity set when it shares a literal name with one already collected from the other source ([#3722](https://github.com/LTplus-AG/ifc-lite/issues/3722)) — the same defect shape [#3603](https://github.com/LTplus-AG/ifc-lite/issues/3603) and [#3606](https://github.com/LTplus-AG/ifc-lite/issues/3606) fixed for `PropertyTable.getForEntity`/`QuantityTable.getForEntity`, in a third, independent place.
  
  A type can carry two distinct `IfcElementQuantity`/`IfcPropertySet` instances that share a name: one reachable via its `HasPropertySets` attribute, one via a separate `IfcRelDefinesByProperties` (the shape a federated/merged export produces). The shared merge helper `appendSetsFromSecondSource` already dedupes the second source against the first by express id, but then also dropped any second-source set whose *name* collided with a first-source name — even when the two were provably distinct instances. Anything reading type-inherited quantities or properties (quantity takeoff, an IDS facet against a type) silently lost the second instance's data.
  
  `appendSetsFromSecondSource` now dedupes on `(name, globalId)` identity — via a new `setIdentityKey` helper using the same NUL-separated key shape `@ifc-lite/data`'s `groupPropertySetsByInstance`/`groupQuantitySetsByInstance` use — instead of name alone, so two distinct same-named instances both survive. A genuinely duplicate set (same name AND the same GlobalId, reachable both ways) still collapses to one, as before.

- [#3796](https://github.com/LTplus-AG/ifc-lite/pull/3796) [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop dropping an entity or typed value whose type name is separated from its opening `(` by whitespace or a `/* ... */` comment.
  
  `EntityExtractor.extractEntity`'s entity regex allowed whitespace around `=` but required the type name and `(` to be adjacent, so a record like `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5)=IFCSURFACESTYLERENDERING\r\n([#4](https://github.com/LTplus-AG/ifc-lite/issues/4),0.);` returned `null` and the entity was invisible to every extractor keyed on it (properties, quantities, materials, units, georeferencing). The typed-value regex in the same file had the same gap one level down: `IFCPOSITIVELENGTHMEASURE\r\n(1.)` fell through to a plain-string attribute instead of a typed value, which then made a downstream conversion-unit reader default an unreadable `ValueComponent` to `conversionValue 1.0` — silently wrong scaling for an inch-based `IFCCONVERSIONBASEDUNIT`.
  
  The same adjacency requirement was found in several more places that read or rewrite a decoded STEP record: `@ifc-lite/export`'s `scaleTypedMeasures` (unit-normalize rewrite), `replaceStepArgument` (positional attribute rewrite), the merged-export helpers that read one attribute of a subcontext, representation context, or spatial-structure line (`merged-subcontext.ts`, `merged-context.ts`, `merged-empty-containers.ts`), the two record-splitting regexes in `reference-collector.ts` that narrow or drop a relationship line, and `subset-entity-reader.ts`'s `readEntityArgs` (whose `null` makes the anonymizer silently skip the entity). Each had the same failure mode: a wrapped or commented record read as unparseable, which degrades from a lost dangling reference or an unscaled measure to (depending on the caller) a blocked empty-container drop or a subcontext kind-match collapsing into the wrong bucket.
  
  ISO 10303-21 additionally permits a comment anywhere whitespace is legal, including at this exact position, and the Rust tokenizer already tolerates one there (`skip_step_trivia`). Every site above now shares one pattern (`STEP_TRIVIA`, new in `@ifc-lite/parser`) that tolerates both a run of whitespace and a non-nesting `/* ... */` comment between the type name and `(`, so the TS and Rust halves agree on the same STEP bytes.
  
  `STEP_TRIVIA` is a `(?:whitespace|comment)*` run, and that shape backtracks catastrophically whenever either alternative gives the outer `*` more than one way to partition the same span: a failing suffix then makes the engine enumerate them all. Both alternatives were shaped to keep that count at one, and both hazards were measured against the real `EntityExtractor` rather than argued:
  
  - The comment body is `(?:[^*]|\*(?!/))*`, not a lazy `[\s\S]*?`. A lazy body is retried against every later `*/` when the overall pattern fails past a comment, so one comment absorbs the ones after it and the two alternatives overlap. With it, ~120 bytes of legal, correctly paired trivia (30 empty comments) took seconds. This also brings the pattern into line with the Rust scanner, which stops a comment at its first `*/`: `/* a */ */` is a comment followed by junk, not one long comment. That is a deliberate narrowing, pinned by a shared Rust/TS vector.
  - The whitespace alternative is a single-character class, not `[...]+`. `+` looks like it collapses a run into one iteration, but the outer `*` can still split an n-character run into any composition of `+` matches, which is the textbook `(?:A+|B)*` blowup, on the far more common input: plain whitespace is exactly what this issue is about. Measured with `+`: 26 spaces 510ms, 28 spaces 1.9s, 1000 spaces did not finish in two minutes. Without it, one million spaces match in ~4ms.
  
  `packages/parser/test/step-trivia-redos.test.ts` pins one case per axis.
- Updated dependencies [[`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`f283c62`](https://github.com/LTplus-AG/ifc-lite/commit/f283c62da53d672d590322edd3351e7b71724757), [`8904273`](https://github.com/LTplus-AG/ifc-lite/commit/890427360361fba5232bef614371fe69d9528e47), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`7b79a93`](https://github.com/LTplus-AG/ifc-lite/commit/7b79a93f80afe104ebe3e20ae742af26b48b21a2), [`82343f7`](https://github.com/LTplus-AG/ifc-lite/commit/82343f75dd2e6029946cbcd0990d3f8fd38a26ad), [`55b69fb`](https://github.com/LTplus-AG/ifc-lite/commit/55b69fbac09155f4cc9c8b2eecba17fd84067c32), [`59fae4c`](https://github.com/LTplus-AG/ifc-lite/commit/59fae4cb4c4841b27cbe26a618648407d74d2326), [`9f945d1`](https://github.com/LTplus-AG/ifc-lite/commit/9f945d1e2193cb27e5471f5272496b2791975ede), [`3d11231`](https://github.com/LTplus-AG/ifc-lite/commit/3d11231806fec3047c9ed32b9d095be3abe60c2f), [`7160b73`](https://github.com/LTplus-AG/ifc-lite/commit/7160b73d573e276e390f62c065b66eb80862c1c5), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef), [`cebcb21`](https://github.com/LTplus-AG/ifc-lite/commit/cebcb2133ef672e9199ee2f158578499d449d9e0), [`e986c81`](https://github.com/LTplus-AG/ifc-lite/commit/e986c81bf6d28fec57f1953fa53bf315dbd80a3a), [`8c181c9`](https://github.com/LTplus-AG/ifc-lite/commit/8c181c99f91964402ad352aead36d9619af5b427), [`6e48c4c`](https://github.com/LTplus-AG/ifc-lite/commit/6e48c4c5f441e8a42e4cc55440cf747ad8679f0a), [`8f08715`](https://github.com/LTplus-AG/ifc-lite/commit/8f087158a662a02c01a21dd2546fb863bb24e665), [`9b709c5`](https://github.com/LTplus-AG/ifc-lite/commit/9b709c51480fbabb68167aa4892f7e4c87b0e4e6), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`74d76bb`](https://github.com/LTplus-AG/ifc-lite/commit/74d76bb52d03397734022855c9cbcd6bdef38632), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`456d189`](https://github.com/LTplus-AG/ifc-lite/commit/456d1898cdfdc1e31b145777b0f33bad203cc62a), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`ce8ca9f`](https://github.com/LTplus-AG/ifc-lite/commit/ce8ca9f3b8fd51ed89a9c21a275f00d63c240875), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`4b043d4`](https://github.com/LTplus-AG/ifc-lite/commit/4b043d4e77345e77532c328ddd62d58c39b6bbe8), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef), [`0b13e2d`](https://github.com/LTplus-AG/ifc-lite/commit/0b13e2d89b51608c2be3425ba2e5c95bfb8c0e5e), [`c4dafbf`](https://github.com/LTplus-AG/ifc-lite/commit/c4dafbf418810c519d49d5739bfedb2da41651b0), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`2a2c73f`](https://github.com/LTplus-AG/ifc-lite/commit/2a2c73fc95044c5e6823f0dbc55f5e2c7a87a948), [`2213431`](https://github.com/LTplus-AG/ifc-lite/commit/22134312e50d7f2dbe5d45928740eef5f6ffa241), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c)]:
  - @ifc-lite/encoding@2.2.0
  - @ifc-lite/wasm@6.2.0
  - @ifc-lite/data@4.0.0
  - @ifc-lite/ifcx@4.0.0

## 4.3.2

### Patch Changes

- [#3255](https://github.com/LTplus-AG/ifc-lite/pull/3255) [`b456e27`](https://github.com/LTplus-AG/ifc-lite/commit/b456e279831dbde5b2889b788aada9bd06ff32b8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop reading `IfcPhysicalComplexQuantity` as if it were a simple quantity.
  
  A complex quantity groups other quantities rather than carrying a measure, so
  its `HasQuantities`/`Discrimination`/`Quality`/`Usage` attributes sit where a
  simple quantity keeps `Unit` and its value. Both quantity readers assumed the
  simple layout: the type fell through to `QuantityType.Count` and slot 3 — a
  label, not a number — settled at `0`, so every complex quantity surfaced as a
  phantom `Count = 0` bearing the complex quantity's name. That row satisfied IDS
  existence requirements, counted as "has quantities" in `validate`, entered the
  compare fingerprints and rendered as a bogus quantity card.
  
  Complex quantities are now skipped, matching what the legacy quantity extractor
  already did for a type it did not recognise. The walk over
  `IfcElementQuantity.Quantities` also moved into one shared reader, so the
  instance path and the type path can no longer drift apart.
  
  Quantities nested inside a complex quantity remain unreported, as before.

- [#3261](https://github.com/LTplus-AG/ifc-lite/pull/3261) [`8092522`](https://github.com/LTplus-AG/ifc-lite/commit/80925228ec72aca31d7e9fa3ab4466895c4b1f66) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Drop an `IfcElementQuantity` that carries no quantities, on both read paths.
  
  `Quantities` is `SET [1:?] OF IfcPhysicalQuantity` in IFC4 and IFC4X3, so an
  empty set is non-conformant data. The type path already dropped one; the
  instance path kept it, because its guard fell back to a synthetic
  `QuantitySet #<id>` name and so was true for every set. The same broken set
  therefore read one way if it hung off the occurrence and the other way if it
  hung off the type — as did a set written non-empty that walks to nothing, such
  as one holding only unresolvable references or complex quantities.
  
  A named set with zero quantities asserts "this element has quantities" on the
  strength of its name alone. `ifc-lite validate` counted such an element as
  quantified, so a file whose elements carried only empty sets reported no
  `quantity-completeness` issue at all; an IDS quantity-set existence check passed
  on nothing; and a phantom occurrence set suppressed the viewer's fallback to the
  quantities the element's type carries, hiding real numbers.
  
  The per-set read now lives in the shared quantity reader alongside the walk over
  `Quantities`, so the two paths cannot disagree about it again.

- [#3287](https://github.com/LTplus-AG/ifc-lite/pull/3287) [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Exact-match the `ePSet_ProjectedCRS.MapUnit` label instead of substring-sniffing it
  
  `inferMapUnitScaleFromLabel` tested `MILLI`/`CENTI`/`DECI`/`KILO` and then fell
  through to `includes('METRE')`. That substring is satisfied by every prefixed
  spelling, so a `DECAMETRE` map unit resolved to a scale of `1` instead of `10`,
  `HECTOMETRE` to `1` instead of `100`, and `MICROMETRE` to `1` instead of `1e-6`
  — a silent error in the CRS scale by the prefix's own factor. `SQUARE METRE`,
  an area unit, also resolved to `1`.
  
  The label is now folded to its alphanumerics and matched exactly against a set
  derived from the `IfcSIPrefix` EXPRESS enumeration (all sixteen members crossed
  with the METRE/METER spellings), the unprefixed base, and the shared
  conversion-based length units. Labels with no exact answer resolve to
  `undefined`, which is the documented ePSet convention: the project length unit
  applies downstream. Declining is deliberate — an absent MapUnit has a defined
  meaning, a wrong one relocates the model.
  
  The Rust twin (`ifc_lite_core::GeoRefExtractor`) carried the identical
  substring bug and is fixed the same way, so both halves were wrong together;
  the shared cross-language fixture now pins the behaviour to the enumeration
  rather than to either implementation.
  
  The exact match runs on a NORMALISED label, not the raw one: `MapUnit` is
  exporter free text, so case, separators, the English plural and the several
  word orders of the US survey foot are all ordinary real spellings. `METRES`,
  `Meters`, `MILLIMETRES`, `KILOMETERS`, `INCHES`, `foot (US survey)` and
  `SURVEY FEET (US)` therefore resolve; refusing them would have been a new
  defect of the opposite kind, silently handing the model back to the project
  length unit. `DECAMETRES` resolves to `10`, not to `1` — the normalisation
  strips one plural suffix and re-matches EXACTLY, it never collapses a prefixed
  spelling onto the base. Still refused: `SQUARE METRE(S)`, `BANANAMETRE`, bare
  abbreviations (`M`, `MM`, `MTR`) and a survey foot with no nationality
  (`SURVEY FOOT` — the Indian and Clarke feet are different ratios).

- [#3287](https://github.com/LTplus-AG/ifc-lite/pull/3287) [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Resolve every `IfcSIPrefix` on an `IfcProjectedCRS.MapUnit`, not four of them
  
  `extractGeoreferencing` carried a private four-entry SI prefix table
  (MILLI/CENTI/DECI/KILO), while the project length-unit reader in the same
  package uses the full `IfcSIPrefix` enumeration. A MapUnit in any other
  prefix — DECA, HECTO, MICRO, NANO, MEGA, GIGA and the rest — matched no
  entry and fell through to the base-metre default, so `mapUnitScale` read
  back as `1` and the georeference was wrong by that prefix's own factor
  (100x for a hectometre MapUnit). The same private table was used to scale an
  `IfcMeasureWithUnit` component, so a conversion factor expressed in a
  prefixed SI unit was mis-scaled the same way.
  
  Both call sites now use the shared table, matching the Rust extractor
  (`ifc_lite_core::GeoRefExtractor`), which already resolved the full set. A
  new cross-language harness pins both halves to one shared fixture whose
  expectations come from the EXPRESS schema rather than from either
  implementation.

- [#3190](https://github.com/LTplus-AG/ifc-lite/pull/3190) [`c1490aa`](https://github.com/LTplus-AG/ifc-lite/commit/c1490aa48037c396d014f1dcb9647934fc16e43d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Render the type geometry of IFC2X3 `IfcDoorStyle`, `IfcWindowStyle` and `IfcBuildingElementType`, which every pass silently dropped.
  
  `schema_helpers.rs` states the rule: a pass that *classifies* a keyword must resolve it through `legacy_aware_ifc_type`, because `DecodedEntity.ifc_type` is a bare `IfcType::from_str` and is deliberately literal. Six type-geometry candidate gates did not — the native processor, the streaming and sharded browser pre-passes, the sharded discovery pass, the styling pre-pass, and the attribute export's type-product pass. Five of the six ran `IfcType::from_str(keyword).is_subtype_of(IfcTypeProduct)` behind an `ends_with("TYPE") || ends_with("STYLE")` pre-filter. The sixth, the sharded discovery pass, ran neither: it re-labels a span some other pass already flagged, so it pushed a bare `IfcType::from_str(keyword)` unconditionally and put `Unknown` on the wire instead of dropping the entity.
  
  For the three IFC2X3 type products IFC4X3 dropped, `from_str` answers `Unknown`, `Unknown` is a subtype of nothing, and the entity was discarded before it could become a job. They also carry `has_geometry: false` in `legacy_entities.rs`, so the ordinary product route did not reach them either. An IFC2X3 file that authors its door geometry on an `IfcDoorStyle`'s `RepresentationMaps` — the IFC2X3 spelling of the [#957](https://github.com/LTplus-AG/ifc-lite/issues/957) orphan-type case — rendered nothing at all, in the browser, the CLI and every exporter alike.
  
  The six gates now share one predicate, `ifc_lite_core::type_product_ifc_type`, so a keyword one admits and another drops is no longer expressible. Sweeping the generated schema catalog and the whole legacy table shows it widens by exactly those three keywords and narrows nowhere; none of the three is also an ordinary geometry job or an `IfcProduct`, so nothing is double-counted, and no bundled fixture contains one, so no existing mesh or element count moves.

- [#3243](https://github.com/LTplus-AG/ifc-lite/pull/3243) [`38460bd`](https://github.com/LTplus-AG/ifc-lite/commit/38460bd543d6c869db15f867b129db6f965695da) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Read and write IFC4X3's `IfcMapConversionScaled`, not just its supertype.
  
  `entityIndex.byType` is keyed by the raw STEP type name, so a georeferencing lookup for `IfcMapConversion` alone never matched a file written with the concrete subtype `IfcMapConversionScaled` — the only subtype it has in any bundled schema, added in IFC4X3.
  
  On the read path this did not merely omit a field. `extractGeoreferencing` produced no `mapConversion`, and therefore no `transformMatrix`, so the model was placed at its local origin instead of its map position — while `hasGeoreference` stayed `true` off the `IfcProjectedCRS` alone and `source` was left undefined. The file reported a projected CRS it could not be transformed into.
  
  On the write path `StepExporter` saw a file with a map conversion as a file with none: a `georefMutations.mapConversion` edit was not applied to the record in the file, and a second coordinate operation was emitted against the same source CRS beside it.
  
  `IfcMapConversionScaled`'s first eight attributes are `IfcMapConversion`'s own (`SourceCRS`, `TargetCRS`, `Eastings`, `Northings`, `OrthogonalHeight`, `XAxisAbscissa`, `XAxisOrdinate`, `Scale`); the three it adds — `FactorX`/`FactorY`/`FactorZ` — sit after them, so reading it as its supertype is well-defined and the exporter's by-name attribute edits leave that tail alone.
  
  `MAP_CONVERSION_TYPE_NAMES` is now exported from `@ifc-lite/parser` so any consumer of `extractGeoreferencing` widens identically, and both it and the exporter's uppercase twin are pinned against the generated per-schema entity tables in both directions, so neither can silently fall behind a schema bump. The Rust extractor (`ifc-lite-processing`) classified by the same raw name and had the same gap; it is widened to match.

- [#3160](https://github.com/LTplus-AG/ifc-lite/pull/3160) [`e2c67f0`](https://github.com/LTplus-AG/ifc-lite/commit/e2c67f084bfca20ff82460ae54aa80a383fcb39a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add the missing `"'FEET'"` entry to `CONVERSION_BASED_UNIT_FACTORS` in `unit-extractor.ts`, and the matching `"'FEET'"` arm to `get_conversion_based_unit_factor` in `rust/core/src/units.rs`.
  
  Every other imperial spelling in the table (`FOOT`, `INCH`, `YARD`, `MILE`) has both a bare and a quoted key; `FEET` only had the bare one, on both sides. The quoted key is a real, reachable lookup: a STEP name attribute written as `''FEET''` in a file decodes, through STEP's doubled-quote escaping, to the four-character string `'FEET'` (embedded quote marks included), and `extractLengthUnitScale` looks that string up verbatim — it upper-cases the name but does not strip quotes. (The georeferencing extractor strips the surrounding quotes before the lookup, so it reached the bare `FEET` key already; it is the length-unit path that was affected.)
  
  A file spelling its length unit that way resolved as if the name were unknown. Where the file also carried no usable `ConversionFactor` that meant the `?? 1.0` default and a silent read as metres; where it did carry one, it meant the file's own declared factor was used in place of the defined 0.3048. It now resolves to 0.3048 like every other FEET/FOOT spelling, and identically in both readers.

- [#3266](https://github.com/LTplus-AG/ifc-lite/pull/3266) [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Recognise `IfcQuantityNumber` instead of relabelling it as a count
  
  IFC4X3 added `IfcQuantityNumber` to the `IfcPhysicalSimpleQuantity` family,
  but `QuantityType` stopped at `Time`, so the parser's lookup fell through to
  its `?? QuantityType.Count` default. The value survived; the type did not. A
  `Number` quantity was exported to Parquet as `Count`, described to IDS as
  `IFCCOUNTMEASURE`, and written back out by the STEP exporter as
  `IFCQUANTITYCOUNT` — a silent entity rewrite on round-trip.
  
  `QuantityType.Number` now exists and the parser, the Parquet and STEP
  exporters, the IDS data-type bridge and the viewer's unit table all carry it.
  A schema-derived test in `@ifc-lite/data` asserts the enum against the
  generated per-version entity tables in both directions, so the next subtype a
  schema regeneration introduces reds rather than falling through.

- [#3230](https://github.com/LTplus-AG/ifc-lite/pull/3230) [`08cbf72`](https://github.com/LTplus-AG/ifc-lite/commit/08cbf72dbb3e375d20f703c8c813d4cd873657c1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `byType('IfcFurnishingElement')` now returns furniture. `expandTypes` widens a
  supertype to its subtypes through `IFC_SUBTYPES`, a hand-maintained table that
  covered the nine `*StandardCase` families and nothing else — so an IFC4 model
  whose furniture is `IfcFurniture` (which is what exporters write) answered a
  query for the supertype with no rows at all. `IfcFurniture` and
  `IfcSystemFurnitureElement` join the table, which fixes the CLI (`ifc-lite query
  --type IfcFurnishingElement`, the `stats` element counts), the MCP
  `query_entities` tool and the viewer's query adapter together, since all three
  call the same shared table. The table is now pinned in tests against the
  subtypes the generated `SCHEMA_REGISTRY` declares, in both directions, so it
  cannot fall behind the schema again.

- [#3297](https://github.com/LTplus-AG/ifc-lite/pull/3297) [`c8049a0`](https://github.com/LTplus-AG/ifc-lite/commit/c8049a0bf464cd1fec7a4cd2aad2f08326e04737) Thanks [@louistrue](https://github.com/louistrue)! - STEP header scanning now treats a `/* ... */` comment as trivia, in both halves. ISO 10303-21 allows a comment wherever whitespace is allowed, so a header carrying one is ordinary input rather than malformed input.
  
  Three things were wrong, and each lost more than the comment it came from. An apostrophe inside a comment (`/* John's export */`) inverted quote state for the rest of the file, so no record was found and the whole header was lost. A comment between a keyword and its `(` dropped that record. A comma inside a comment read as an argument separator and shifted every later field along, so `originatingSystem` came back holding the preprocessor version.
  
  On the Rust side the cost is the exported file, because `export_step` falls back to its own defaults whenever `parse_source_header` returns nothing. One comment in a header was enough to turn this:
  
  ```text
  FILE_DESCRIPTION(('ViewDefinition [CoordinationView_V2.0]'),'2;1');
  FILE_NAME('export.ifc','2024-01-01T00:00:00',('Ann'),('Acme Ltd'),'ifc-lite','TheirSystem','contract-77');
  FILE_SCHEMA(('IFC4X3'));
  ```
  
  into this:
  
  ```text
  FILE_DESCRIPTION(('Exported from ifc-lite'),'2;1');
  FILE_NAME('export.ifc','',(''),(''),'ifc-lite','ifc-lite','');
  FILE_SCHEMA(('IFC4'));
  ```
  
  Author, organization, authorization and time stamp are emptied, the description is overwritten, `originatingSystem` becomes `ifc-lite`, and the file is converted to the wrong schema.
  
  `detect_schema` decides which schema a file is converted to on export, and had four separate ways to answer wrongly. A commented-out declaration (`/* was FILE_SCHEMA(('IFC2X3')); */`) was read as the real one. A comment after the keyword put its first apostrophe forward as the label, so `FILE_SCHEMA /* Jane's */ (('IFC4X3'))` reported `s */ ((` and wrote that into the exported header. A record with no label at all borrowed the next record's first string, so `FILE_SCHEMA(()); FILE_NAME('leak.ifc',...)` reported `leak.ifc`. And a label containing a doubled apostrophe was cut off at the escape, so `FILE_SCHEMA(('IFC''4X3'))` reported `IFC`.
  
  Keyword matching in the TypeScript reader now folds ASCII case per character rather than uppercasing a copy of the text. Indexing a copy shifted every offset after a value whose uppercase is longer, so a header describing `Straße` lost its entire `FILE_NAME` record, and a full Unicode fold read an unquoted `ENDſEC` as `ENDSEC` and truncated the header there. The Rust reader already folded per byte.
  
  One behaviour is now stricter, in the TypeScript reader only. Whitespace between a record keyword and its `(` is ASCII, which is what ISO 10303-21 means, where it previously accepted any Unicode space separator. A header written with `U+00A0` there resolved before and does not now. That is the answer the Rust half already gave, so the two agree rather than one being widened to match the other.
  
  The last-resort schema scan folds ASCII too, for the same reason. It only runs when no `FILE_SCHEMA` identifier resolves at all, and it uppercased the first 2000 bytes before looking for `IFC5` / `IFC4X3` / `IFC4` / `IFC2X3` as substrings. `ı` uppercases to `I`, so a description mentioning `ıFC5` selected IFC5 for a file that never said so. That input now falls through to the IFC4 default instead. Lower-case prose still resolves.
  
  The one thing this gives up is a Turkish-locale lowercasing: `ıfc4x3` written in free header prose used to resolve to IFC4X3 and now does not. ISO 10303-21 tokens are ASCII, and this scan only runs for a file that declares no resolvable schema at all, so the trade is one exotic spelling against the false positives above.

- [#3279](https://github.com/LTplus-AG/ifc-lite/pull/3279) [`bb3fc2c`](https://github.com/LTplus-AG/ifc-lite/commit/bb3fc2c5af754a120b98b545e186303de0fb4951) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Read the IFC schema version from the header's `FILE_SCHEMA` declaration instead of substring-scanning the raw header bytes.
  
  The old scan looked for `IFC4`, `IFC4X3`, `IFC2X3` anywhere in the first 2000 bytes, which also covers the free-text author, organisation and originating-system fields of `FILE_DESCRIPTION`/`FILE_NAME`. An IFC2X3 file exported by an application whose name contains `IFC4` was reported as IFC4, and because ISO 10303-21 places `FILE_SCHEMA` after `FILE_NAME`, a long author list could push the real declaration past the 2000-byte window so that even an unambiguous file fell through to the IFC4 default. The schema version selects attribute layouts downstream — schedule extraction reads IfcTask fields at IFC4 offsets — so a misdetection shifted output values.
  
  The declaration is now read from the already-parsed source header (matched by prefix, so `IFC4X3_ADD2` and `IFC4X1` still resolve correctly), and the previous raw scan remains as the fallback for files that declare no schema.
- Updated dependencies [[`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2), [`329008d`](https://github.com/LTplus-AG/ifc-lite/commit/329008d2324204ff39d2ac4a0423add6a60e8907), [`c658213`](https://github.com/LTplus-AG/ifc-lite/commit/c658213bfa5c17a767c8534e68f2416bac780979), [`da266c1`](https://github.com/LTplus-AG/ifc-lite/commit/da266c1138767208f193083eb8b39d48e34b9a5d), [`c1490aa`](https://github.com/LTplus-AG/ifc-lite/commit/c1490aa48037c396d014f1dcb9647934fc16e43d), [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4), [`8dd8a9d`](https://github.com/LTplus-AG/ifc-lite/commit/8dd8a9db10a2b2388a4e92f92f0835468ee58a69), [`c8049a0`](https://github.com/LTplus-AG/ifc-lite/commit/c8049a0bf464cd1fec7a4cd2aad2f08326e04737), [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d), [`24c7abc`](https://github.com/LTplus-AG/ifc-lite/commit/24c7abc6510f2e469992c0e76554471bf1cfe296), [`d470d76`](https://github.com/LTplus-AG/ifc-lite/commit/d470d768cea3eb18dbb9c1138e128bc23ebfca68), [`c2885ef`](https://github.com/LTplus-AG/ifc-lite/commit/c2885ef575fe57d9bc8e1960bb0ea31cb02f0665), [`ffe80a7`](https://github.com/LTplus-AG/ifc-lite/commit/ffe80a76ab269b6ce8abe52a9ebc7bd16c184db5)]:
  - @ifc-lite/data@3.5.0
  - @ifc-lite/ifcx@3.0.1
  - @ifc-lite/wasm@6.1.0

## 4.3.1

### Patch Changes

- [#3178](https://github.com/LTplus-AG/ifc-lite/pull/3178) [`224386a`](https://github.com/LTplus-AG/ifc-lite/commit/224386ac9cb1c2d94eca50808cdfdb7e8a3121e5) Thanks [@louistrue](https://github.com/louistrue)! - Stop dropping six concrete IFC2X3 products from mesh and attribute export, and remove an alias row that named no entity.
  
  `rust/core/src/legacy_entities.rs` is the table every classification pass is told to consult instead of a bare `IfcType::from_str`. It held 21 arms. Diffing `@ifc-lite/data`'s IFC2X3/IFC4 tables against the generated IFC4X3 enum — the method `merged.rs` already documents — turns up six concrete `IfcProduct` subtypes that carry both a placement and a representation and were in neither: `IfcElectricalElement`, `IfcElectricDistributionPoint`, `IfcChamferEdgeFeature`, `IfcRoundedEdgeFeature`, `IfcStructuralLinearActionVarying`, `IfcStructuralPlanarActionVarying`.
  
  A name the table misses resolves to `IfcType::Unknown`, and `Unknown` is a subtype of nothing. The attribute exporter keeps a row only if the type reaches `IfcProduct`, and `has_geometry_by_name` refuses `Unknown` outright, so an IFC2X3 file containing one of these lost it from the attribute export and from meshing at once. The two passes agreed, on dropping it — which is why nothing looked wrong. Each new arm maps to its own supertype from the older schema rather than to a generic proxy.
  
  The `IfcElectricDistributionPoint` arm was spelled `IFCELECTRICALDISTRIBUTIONPOINT`, with an "AL" no IFC2X3 entity has. It could never match a real file, and a Rust test asserted `has_geometry_by_name` on the same misspelling, so the table and its test certified each other while describing nothing.
  
  That misspelling had spread. [#2883](https://github.com/LTplus-AG/ifc-lite/issues/2883) mirrored it into `@ifc-lite/parser`'s `ENTITY_NAME_ALIASES` on the stated premise that it was "real, deprecated IFC2X3 syntax", and two tests plus a comment in `@ifc-lite/query` were then written against the mirror — five artifacts agreeing with each other about an entity that does not exist. The alias row is removed rather than respelled, because the correctly spelled name is in `ENTITIES_IFC2X3` and already resolves through `IfcFlowController` to `IfcDistributionElement` with no alias at all; that is also exactly what the new Rust arm answers. The dependents now assert the real name, plus a negative on the misspelling so restoring the alias turns them red.
  
  Fixing the table exposed a second live defect. The construction-projection filter from [#979](https://github.com/LTplus-AG/ifc-lite/issues/979) read `entity.ifc_type`, which the decoder fills with a bare `from_str` — so every legacy spelling of a feature element arrived as `Unknown` and passed straight through. Measured on AC20-FZK-Haus with its 17 openings respelled to `IFCOPENINGSTANDARDCASE`: 33 spurious void cross-sections in the floor plan before, none after.
  
  `scripts/check-legacy-entity-coverage.mjs` now runs that diff on every PR, in both directions: a concrete legacy product with no arm fails, and so does an arm whose key names no entity in any bundled schema.
- Updated dependencies [[`224386a`](https://github.com/LTplus-AG/ifc-lite/commit/224386ac9cb1c2d94eca50808cdfdb7e8a3121e5), [`cf84055`](https://github.com/LTplus-AG/ifc-lite/commit/cf840556aa529ba220ee1121a4c943ce05c3713b), [`cf0ad86`](https://github.com/LTplus-AG/ifc-lite/commit/cf0ad86deae6e7411dde42806be424c218d2e76c), [`5b89621`](https://github.com/LTplus-AG/ifc-lite/commit/5b89621c048e1a6bd1e121038ea2f14e82938372)]:
  - @ifc-lite/wasm@6.0.1

## 4.3.0

### Minor Changes

- [#3088](https://github.com/LTplus-AG/ifc-lite/pull/3088) [`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Four places where two things had to agree and nothing made them.
  
  **BCF `<Component>` read back none of what it wrote.** BCF 2.1 and 3.0 both model `OriginatingSystem` and `AuthoringToolId` as child ELEMENTS of `<Component>` — only `IfcGuid` is an attribute. `writeComponent` emits the element form and its docstring says so; `parseComponent` matched `AuthoringToolId="…"` and `OriginatingSystem="…"` as attributes, which the element form never produces. Both fields were dropped from every archive read, whether ifc-lite wrote it or another tool did. Worse, the guard `if (!ifcGuidMatch && !authoringToolIdMatch) return undefined` used a match that could never fire, so a component identified only by its authoring-tool id — legal, `IfcGuid` is optional — was discarded whole rather than losing one field.
  
  The existing writer tests could not see it: no fixture set either field, so the reader's `undefined` looked like a faithful round-trip of an empty input rather than a dropped value. A writer and a reader that only ever meet each other agree with each other, not with the format. The reader now reads the element form (unescaping entities, like every other element it parses) and still accepts the attribute spelling as a fallback, so files from tools that emit the non-spec form keep working.
  
  **`ifc-lite clash`'s "Top 20" was not the top 20.** The engine returns `result.clashes` in `byKeyThenRule` grouping order. Both cap sites sliced that directly — `slice(0, 20)` for the human summary, `slice(0, 1000)` for `--json` — under a header reading `Top N of M clashes`, so on any run above the cap the deepest penetrations could sit past the cut and never be printed. `@ifc-lite/clash` has exported `sortClashes(clashes, 'distance')` for this the whole time, and the viewer's clash panel uses it; the MCP `clash_check` tool had independently hit the same problem and grown a local copy of the sort, minus the deterministic id tie-break. All three now call the one helper, so "top N" means the same N rows on every surface and equal-distance rows stop reshuffling between runs.
  
  **`ifc-lite mcp --allow-origin <origin>` loaded the origin as a model file.** The standalone `ifc-lite-mcp` binary reads a flag and consumes its value in one branch, so it cannot disagree with itself. The `ifc-lite mcp` subcommand only needs to know WHICH flags carry a value, so it can skip them while collecting positional `.ifc` paths — and it kept a hand-written copy of that list. The copy drifted: `--allow-origin` reached the binary and never the list, so the subcommand skipped the flag, failed to skip the origin after it, and called `resolve('https://…')` as a model path. The flag tables now live in `@ifc-lite/mcp/cli-args` next to the binary's parser, which a test drives against them, and the subcommand imports them. Flags the subcommand cannot act on (`--allow-origin`, `--federate`) are now reported on stderr instead of silently appearing to work. `parseArgs` also stopped calling `process.exit` for `--help`/`--version` — it reports them and the binary acts — so it can be tested at all.
  
  **Three query backends, three copies of the same two lookup tables.** `IFC_SUBTYPES`, `expandTypes` and the `related()` relationship map were byte-identical in the viewer's `query-adapter`, `@ifc-lite/cli`'s `HeadlessBackend` and `@ifc-lite/mcp`'s `backend-query`, behind one SDK query API. Only the CLI copy had tests, so the other two were free to drift: deleting `IFCSLABELEMENTEDCASE` from the MCP copy left all 272 of its tests green, meaning `byType('IfcSlab')` could answer differently depending on which surface a caller reached. They now come from `@ifc-lite/parser`, the same home PR [#3009](https://github.com/LTplus-AG/ifc-lite/issues/3009)'s `isProductType` move used, and are covered there rather than by one consumer; that mutation now fails. `@ifc-lite/cli` and `@ifc-lite/mcp` keep publishing `expandTypes` under its old name, so no consumer surface changes.
  
  Putting the SDK's five-entry relationship map next to the parser's eighteen-entry `REL_TYPE_MAP` also makes visible, for the first time, that `related()` exposes five of the relationships the parser indexes — previously that narrowing was invisible in all three copies. Behaviour is unchanged; widening it is now a deliberate edit to one table.
  
  Also documented a near-miss: `harvestUpdatePaths` in `@ifc-lite/collab-server` pre-creates four of the five `TOP` shared types, omitting `annotations`, and reads like an enumeration missing an entry — which would make an `annotations/…` path lock unenforceable. It is not: `Y.applyUpdate` registers any top-level type the update names and `topLevelKeyOf` scans `doc.share`, so the path is harvested regardless. Verified by running, and pinned by two tests so a later "tidy-up" into a fixed list cannot quietly create the hole.
  
  **A fifth pair, found reviewing the fourth: the `<Component>` splitter read two components as one.** Fixing the field parsing above made this reachable, so it belongs in the same change rather than after it. The splitter was `<Component[^>]*(?:\/>|>[\s\S]*?<\/Component>)`, and `[^>]*` is greedy: it eats the `/` of a self-closing tag, so the `\/>` branch can never fire. A uniform list still parsed, because the engine backtracks and gives the `/` back when no later `</Component>` exists. A MIXED list did not.
  
  `writeComponent` emits `<Component .../>` for a component with no child elements and the full form for one with them, so an ordinary selection holding one of each produces exactly that mixed list. The pair matched as ONE element spanning both, and the first component silently inherited the second's `AuthoringToolId` and `OriginatingSystem`. Before this change that was data loss; with the field parsing working it is misattribution, which nothing downstream can detect.
  
  Every fixture in the suite held one shape, which is the one shape the defect cannot reach. There is now one splitter instead of two identical copies, in `parseComponentElements`, with fixtures for the mixed selection, the mixed coloring entry, and a uniform control.
  
  **The attribute fallback did not decode entities.** `AuthoringToolId="A &amp; B"` came back as the literal `A &amp; B` while `<AuthoringToolId>A &amp; B</AuthoringToolId>` came back as `A & B`. Which spelling a file happens to use is not supposed to change the value. All three attribute reads now decode the same way `extractElement` does.
  
  **`reader.ts` was split.** The component, visibility and colouring parsers move to `reader-components.ts` and the XML text helpers to `xml-text.ts`. That is what put one splitter where there were two, and it takes `reader.ts` from 1204 lines to 1045. The module-size gate was genuinely RED before it (1204 against a 1190 budget), and the freed budget is banked rather than left as slack: the row drops to 1045 in the same commit that shrank the file. 1045 is still far above the ~400-line house guideline, so this pays a gate, not the rule behind it.
  
  **Two smaller ones in `@ifc-lite/mcp`.** `--help`/`--version` set `process.exitCode` and return instead of calling `process.exit(0)`, which can truncate stdout when it is a pipe. That makes `ifc-lite-mcp` match its sibling binary, `packages/cli/src/index.ts`, which already returns rather than exits. The same write-then-exit shape survives at about ten sites in `@ifc-lite/cli`'s subcommands; widening to those changes control flow (several exit non-zero) in a package this change does not otherwise open, so they are deliberately left. And four user-facing strings advertised the top clashes "by |distance|" while the code sorts by signed distance. The file's own docstring already warned that an absolute-value sort inverts the hard-clash order, so the text contradicted both the implementation and the comment beside it.
  
  **Reviewing the splitter fix turned up four more in the same file, three of them the same shape.** Fixing them here rather than filing them, because they live in the function the split just moved and the remedy is the one already applied.
  
  `<Visibility DefaultVisibility="false"/>` is schema-legal, since `<Exceptions>` and `<ViewSetupHints>` are both optional. Matching only the paired form returned `undefined` for the WHOLE `<Components>` block, dropping the selection and colouring with it. That is the same missing self-closing branch as the component splitter, twenty lines away.
  
  `DefaultVisibility` was matched against the entire `<Components>` string rather than the `<Visibility>` element, so the attribute on any earlier element won. A file whose `<Visibility>` says `true` with a `DefaultVisibility="false"` anywhere ahead of it hid every element: the exact opposite of what it asked for.
  
  Attribute fallbacks were read from the whole element rather than its opening tag, so `<Component IfcGuid="G"><Child OriginatingSystem="x"/></Component>` reported the child's `x` as the component's own. They also lacked the `\b` name anchor that `reader.ts`'s own `extractAttr` has, so `XAuthoringToolId="sneaky"` satisfied a search for `AuthoringToolId`.
  
  And an EMPTY value now reads as absent whichever spelling carries it. `<AuthoringToolId></AuthoringToolId>` returned `''`, which passed the "a component needs some identity" guard with no identity, and `writeComponent` then wrote it back as a bare `<Component/>` that the reader discards. Three spellings of nothing disagreeing is the defect this changeset opens with.
  
  `IfcGuid` is now entity-decoded like every other field, matching `writeComponent`, which already escapes it. A real IFC GUID contains no `&`, which is why nothing reached it.
  
  Each of these is pinned by a fixture that fails without its fix; all six were checked by reverting the fix and watching the fixture go red.
  
  **`unescapeXml` decodes numeric character references**, not only the five named entities `escapeXml` writes. Other authoring tools emit `&[#38](https://github.com/LTplus-AG/ifc-lite/issues/38);` and `&#x26;`, both legal XML, and those stayed encoded in the data.
  
  It is now a single pass rather than a chain of five `replace` calls. The chain had to decode `&amp;` last, or a literal `&lt;` written as `&amp;lt;` was corrupted into `<` by the earlier pass; adding numeric forms to that chain reintroduces the same hazard from a second direction, since `&[#38](https://github.com/LTplus-AG/ifc-lite/issues/38);lt;` decodes to `&lt;` and would be swept again. A single pass never looks at its own output, so the ordering question stops existing. An unrecognised or out-of-range reference is left untouched, because losing a character from someone else's archive is worse than leaving one encoded.
  
  **`clash_review` asked for something the data could not support.** The prompt requested a top-20 list "ordered by severity", but `clash_matrix` selects `sampleClashes` with `sortClashes(clashes, 'distance')` and caps it, so a high-severity clash with a large distance is not in the sample at all. A severity-ranked list built from it would silently omit exactly the items it claims to rank. The prompt now orders by distance and points at `bySeverity` for the severity picture, which is a complete count over every clash. The tool's own description says which half is complete and which is capped, and `clashReview.description` no longer says "prioritize by severity".

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Stop dropping entities from an unfiltered query, and stop reporting their class as `Unknown`, when the curated `IfcTypeEnum` does not carry it.
  
  **`isProductType` now keys on the inheritance chain.** It gated on `IfcTypeEnumFromString(type) !== Unknown`, and `TYPE_STRING_TO_ENUM` is a curated 138-entry subset — the same table PR [#3009](https://github.com/LTplus-AG/ifc-lite/issues/3009) found rejecting standard buildingSMART classes. An unfiltered `bim.query()` walks `store.entityIndex.byType` and keeps only entries this predicate accepts, so every class outside those 138 was absent from the result with nothing to say so. On a 176k-entity MEP model that was every `IfcAirTerminal` (139), every `IfcDuctFitting` (383) and every `IfcDistributionPort` (2,053): 2,575 real elements, reported as not present rather than as unclassified.
  
  The gate is now `isQueryableObjectType` in `@ifc-lite/parser`: `getInheritanceChain(type).includes('IfcObjectDefinition')`, minus `IfcTypeObject` descendants. It lives in the parser rather than in each backend because `isProductType` was a verbatim copy in `packages/cli` and `packages/mcp` and only the CLI copy had tests — a predicate that had just diverged once should not be left in two places to diverge again. Both backends now alias the single implementation and keep publishing it under the old name. That is the exact line the four prefix tests were approximating: `IfcObjectDefinition` covers products, type objects, groups, systems and `IfcContext`, and excludes the other two `IfcRoot` branches, `IfcPropertyDefinition` and `IfcRelationship`. The chain resolves across the bundled schema union, so it answers for classes the pin omits. `IFC_ENTITY_NAMES` alone would not work here: it carries all ~880 classes, so keying on "is a known IFC name" floods the same query with that model's 42,024 `IfcCartesianPoint`.
  
  The MCP `dataQuality` audit counts the same set, so its score moves for an unchanged file: ports, groups, systems and annotations now enter the naming denominator that the 138-entry table kept out, and most of them are unnamed.
  
  **Behaviour change worth planning for:** on that model an unfiltered `bim.query()` returns 3,090 entities where it returned 515. The growth is real elements that were missing, and it is dominated by ports on MEP models. Callers that want the narrower set should filter with `byType`.
  
  **`EntityNode.type` no longer answers `Unknown` for an entity the product table does not index.** `store.entities` indexes products, so `getTypeName` has no row for `IfcPropertySet`, `IfcElementQuantity`, `IfcRelDefinesByProperties` or `IfcRelAssociatesMaterial` and answered `'Unknown'` for all four, while `entityIndex.byId` carried the class the whole time as the raw uppercase STEP token. `type` is what callers key passes on, so iterating a model's classes by it skipped 8,928 entities on that same model. It now falls back to the index and canonicalises through `normalizeIfcTypeName`, which resolves against the bundled schema union. `IFC_ENTITY_NAMES` would have been the same curated-subset trap one file over: it is ~880 hand-maintained entries whose generator script no longer exists, so an `IfcMove` on an IFC2X3 model came back as the raw `IFCMOVE` token — a second wrong answer.
  
  `QueryResultEntity.type`, which is what `EntityQuery.execute()` returns, carried the identical getter and is fixed with it. Both now call one `resolveEntityTypeName`; fixing only `EntityNode` would have left the two disagreeing on the same entity.
  
  Verified against the real columnar parser, not only against the query package's mock store. With both changes reverted, 3 of the 5 new CLI tests fail and 1 of the 4 new query tests fails; the two CLI tests that still pass are the ones asserting what stays excluded.

- [#2967](https://github.com/LTplus-AG/ifc-lite/pull/2967) [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327) Thanks [@louistrue](https://github.com/louistrue)! - Bound symbolic extraction by output size, and report every truncation with the reason it happened.
  
  `extract_symbolic_data` accumulated into one `SymbolicData` across every product, so the per-item recursion bounds left the file-level total unbounded: a crafted 1.13 MB upload produced 20,002,500 primitives and 2.74 GB RSS on a path the server calls with raw uploaded bytes. Separately, well-formed drawings lost content to the per-item bounds with no way for a consumer to tell a clipped result from a complete one.
  
  Extraction now stops at 2,000,000 primitives or 256 MiB of estimated output, whichever comes first, and `SymbolicData` gains a `truncated` field naming which bound fired: `element-count`, `output-bytes`, `item-depth` or `item-revisits`.
  
  The byte bound is the load-bearing one, and it has to charge **every** variable-length field. A count-only cap is not a memory bound: per-primitive size is attacker-controlled and the fan-out re-emits one leaf up to the cap, cloning it each time. Charging only the obvious field is the same hole one door along — a text leaf with a 4 KB `BoxAlignment` reached 3.45 GB while the accountant thought it had spent 54.9 MB and the bound never fired. Both are now charged and both are pinned by tests.
  
  The per-item reasons matter as much as the extraction ones: a nested block import can lose 60% of its curves to the per-item revisit budget while the whole-file totals sit far below either extraction bound, so a diagnostic reporting only the extraction bounds would have stayed silent on exactly that case. A per-item bound marks the result truncated but does not stop the extraction — one deep item must not abandon the rest of the file.
  
  Marked `minor`: `SymbolicData` gains a public field, so an exhaustive struct literal in a downstream Rust consumer needs `..Default::default()`. The wire shape is unchanged for a complete extraction — `truncated` is `skip_serializing_if`, so cache keys do not move and JSON written before the field existed still deserializes.
  
  The flag is carried through the WASM boundary (`SymbolicRepresentationCollection.truncatedAt`) as well as the HTTP route, and added to the `SymbolicData` TypeScript interface. Geometry is client-side only in the viewer, so a flag surviving only the server route would have left the browser silently truncating.
  
  Not addressed here: `apps/server/src/routes/parse/json.rs` clones the response and serializes it up to three more times after its admission permit scope ends. That amplifies the whole `ParseResponse` (dominated by meshes), is a different mechanism from the structural amplification this fixes, and is deferred rather than closed.

### Patch Changes

- [#3089](https://github.com/LTplus-AG/ifc-lite/pull/3089) [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a foot-based `IfcProjectedCRS.MapUnit` reading back as metres.
  
  `MapUnit` is an `IfcNamedUnit`, which is either an `IfcSIUnit` or an `IfcConversionBasedUnit` — and attribute 2 means something different in each: `Prefix` on the first, `Name` on the second. Both the browser parser and the Rust extractor read slot 2 as an SI prefix unconditionally, so `'FOOT'` matched no prefix and the reader fell through to its METRE/1.0 default. A georeference authored in feet read back 3.28× wrong, with no warning.
  
  That is the exact form ifc-lite's own exporter writes: `packages/export/src/step-georeferencing.ts` emits `IFCCONVERSIONBASEDUNIT(#dim,.LENGTHUNIT.,'FOOT'|'US SURVEY FOOT',#measure)` for a non-metre map unit. It was invisible because no fixture on either side ever set a non-metre `MapUnit`, so the round-trip only ever exercised METRE — where a broken branch and a correct one give the same answer.
  
  Both readers now branch on the unit's entity type: a conversion-based unit resolves through the shared name table first (`FOOT`, `INCH`, `YARD`, `MILE`) and falls back to the file's own declared `ConversionFactor`, applying the `IfcMeasureWithUnit` unit component's SI prefix — 25.4 expressed in millimetres is 0.0254 m, not 25.4 m. The SI-unit arm is unchanged.

- [#3069](https://github.com/LTplus-AG/ifc-lite/pull/3069) [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f) Thanks [@louistrue](https://github.com/louistrue)! - Stop the generated schema registry answering for `Object.prototype` members.
  
  `SCHEMA_REGISTRY.entities` is a plain object literal, so `in` and `obj[key]`
  both reach the prototype chain. `getEntityMetadata('constructor')` returned
  the `Object` constructor. Two exported guards were wrong as a result:
  
  - `isInstantiable('constructor')` was `true`. Its own docblock says it exists
    to stop authoring code writing an abstract class into an exported file.
  - `normalizeIfcTypeName` returned the string `"Object"` for `constructor`, and
    `undefined` for `__proto__` from a signature declaring `string`.
  
  `isKnownType('constructor')` was already `false` and is unchanged. It is worth
  naming, because the guard that reads as looser was the one answering correctly,
  and the guard documented as the strict authoring boundary was the one letting
  it through.
  
  `isKnownEntity` had the same defect and now delegates to `getEntityMetadata`
  rather than repeating the lookup.
  
  The same generator emits a second registry with the same defect, also fixed:
  `getTypeId('constructor')` returned the `Object` constructor from a signature
  declaring `number | undefined`.

- [#2998](https://github.com/LTplus-AG/ifc-lite/pull/2998) [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `WorkerParser.parseColumnar` leaking its spawned worker thread when `postMessage` itself throws.
  
  The worker is spawned, assigned to `this.worker`, and its handlers wired before `worker.postMessage(input)` runs as the Promise executor's last statement, unguarded. A structured-clone failure (e.g. `DataCloneError`) thrown from `postMessage` auto-rejects the returned promise via the executor's implicit catch, but nothing on that path called `settle()`/`terminate()` — the worker thread was left running and `this.worker` left pointing at it. `postMessage` is now wrapped in try/catch and a throw is routed through `settle()` so the worker is always torn down.
- Updated dependencies [[`0ea7167`](https://github.com/LTplus-AG/ifc-lite/commit/0ea7167a6bd96d5b5e12e7e5a8c5615ab0b7c3b2), [`e6caf11`](https://github.com/LTplus-AG/ifc-lite/commit/e6caf11a8f8d9d8634a6811b6705ab3367cd02e0), [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`5781e5c`](https://github.com/LTplus-AG/ifc-lite/commit/5781e5c2998111926683419d27f8efa3519de7c6), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`78d85dc`](https://github.com/LTplus-AG/ifc-lite/commit/78d85dcd4c59ee5b3b3b7857a454113c4911bc36), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`bea50bd`](https://github.com/LTplus-AG/ifc-lite/commit/bea50bd7bca7fdf69f01076ebb96a31b8e797a46), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`e43582b`](https://github.com/LTplus-AG/ifc-lite/commit/e43582b069007c6c2c932f6981743a80630fe217)]:
  - @ifc-lite/wasm@6.0.0
  - @ifc-lite/ifcx@3.0.0
  - @ifc-lite/encoding@2.1.0
  - @ifc-lite/data@3.4.1

## 4.2.0

### Minor Changes

- [#2753](https://github.com/LTplus-AG/ifc-lite/pull/2753) [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2) Thanks [@mpancera](https://github.com/mpancera)! - Index `IfcRelConnectsPortToElement` and `IfcRelConnectsPorts`, so plant topology is traversable.
  
  The ports themselves were always parsed — they are `IfcProduct` subtypes and land in the `EntityTable` like any other product — but neither relationship was in the index, so nothing recorded which element a port belonged to or which port it was joined to. A distribution system therefore read as a set of unrelated parts, and there was no way to answer "what is this pump connected to" from the store.
  
  - `RelationshipType` gains `ConnectsPortToElement = 44` and `ConnectsPorts = 45`, keeping the existing 40-range grouping for connection relationships.
  - Both need their own branch in `extractRelFast`: their two ends are single references at attributes 4 and 5, which neither existing branch reads. The default branch takes attribute 5 as a list, and the `IfcRelConnectsElements` branch skips one attribute first because that entity carries an optional `ConnectionGeometry` ahead of its ends.
  - `IfcRelConnectsPorts.RealizingElement` (the optional element that realises a connection, e.g. a length of duct) is deliberately not read. It is a third party to the connection rather than one of its two ends, and treating it as one would invent an edge between a port and that element.
  
  A plant is walked as element → `ConnectsPortToElement` inverse → its ports → `ConnectsPorts` → the opposite ports → `ConnectsPortToElement` forward → their elements.

### Patch Changes

- [#2887](https://github.com/LTplus-AG/ifc-lite/pull/2887) [`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extractPropertyRelFast` silently dropping `IfcRelDefinesByProperties` relationships whose `RelatingPropertyDefinition` is a grouped `IfcPropertySetDefinitionSet` instead of a single property/quantity set reference.
  
  `RelatingPropertyDefinition` is typed `IfcPropertySetDefinitionSelect`, whose
  second alternative (`IfcPropertySetDefinitionSet`, a `SET [1:?] OF
  IfcPropertySetDefinition`) is schema-legal in both bundled IFC4 and IFC4X3
  schemas and is written as a parenthesised ref list, e.g. `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#21](https://github.com/LTplus-AG/ifc-lite/issues/21))`, not a
  bare `[#20](https://github.com/LTplus-AG/ifc-lite/issues/20)`. The byte-level scanner read this attribute with `readRefId`,
  which only recognises a bare `#id`; on the list form it saw the opening `(`
  instead of `#`, returned `-1`, and the whole relationship was discarded --
  every related object in the `RelatedObjects` set silently lost all
  properties and quantities from that pset group, with no error surfaced.
  
  `extractPropertyRelFast` now reads the attribute with `readRefList`, which
  already accepts both a bare ref and a parenthesised list, and returns
  `relatingDefs: number[]` instead of a single `relatingDef: number`. The two
  other consumers of this shared scanner (`IfcRelAssociatesMaterial` /
  `...Classification` / `...Document`) are unaffected: none of their
  `Relating*` selects admit a SET alternative, so they always see a
  length-1 list.

- [#2740](https://github.com/LTplus-AG/ifc-lite/pull/2740) [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `buildEntityRefsFromIndex` dropping the entity type when a line break
  follows `#id=` directly (`[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=\nIFCWALL($);`).
  
  This is legal STEP — a newline directly after `#id=` appears in real
  fixtures — and the tokenizer's own `scanEntitiesFast` / `scanEntities`
  already handle it. `buildEntityRefsFromIndex` is the fast path taken when
  the streaming geometry pre-pass has already built the entity index; its
  whitespace skip after `=` only recognised space and tab, so a record
  starting with a newline resolved to `type: ''` and the entity was silently
  misclassified. The skip now also recognises `LF` and `CR`, matching the
  type-end scan a few lines below it in the same function.

- [#2813](https://github.com/LTplus-AG/ifc-lite/pull/2813) [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e) Thanks [@louistrue](https://github.com/louistrue)! - An `.ifczip` compressed on macOS is no longer rejected. Finder writes an
  AppleDouble sidecar (`__MACOSX/._<name>`) beside each entry, and it keeps the
  original extension, so `__MACOSX/._model.ifc` was counted as a second model and
  the archive failed with "contains 2 model files — expected exactly one".
  
  Entries whose BASENAME begins with `._` are now excluded from the model-entry
  scan on both the browser and server paths. A genuine second model still fails as
  before, and a real model inside a folder named `__MACOSX` is still found.

- [#2822](https://github.com/LTplus-AG/ifc-lite/pull/2822) [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Two Web Worker resource leaks, same shape as the confirmed `collab`/`collab-server`
  leaks: a `Worker` is spawned, a fallible step runs right after it (a
  `postMessage` structured-clone), and the failure path had no handle to the
  worker it had already created.
  
  `packages/geometry/src/geometry-parallel.ts`: the process-worker pool's
  init loop (spawn, then `postMessage({type:'init', ...})` and five more
  `set-*` messages per worker) ran before the function's own try/finally, so
  a `postMessage` throw partway through the loop (a `wasmModule`
  structured-clone failure is the realistic trigger — the same class of
  error `dispatchJobsChunkInternal` already guards against) left every
  worker spawned so far un-terminated; the finally that owns teardown for
  the rest of the pipeline never saw the throw. The loop now has its own
  try/catch that terminates every worker pushed to `workers` so far before
  rethrowing.
  
  `packages/parser/src/scan-worker-inline.ts`: `scanEntitiesInWorker`
  declared its `Worker` with `const` inside the try that also calls
  `postMessage`, so the catch block — which only had `reject(err)` — could
  not reach it if `postMessage` threw after construction (a detached-buffer
  or memory-pressure clone failure). The `worker` binding now lives outside
  the try so the catch can terminate it before rejecting.

- [#2883](https://github.com/LTplus-AG/ifc-lite/pull/2883) [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Resolve `IfcElectricalDistributionPoint`'s inheritance chain in the TS parser.
  
  `IfcElectricalDistributionPoint` is deprecated IFC2x3 syntax that no bundled
  schema table (`ENTITIES_IFC2X3`/`IFC4`/`IFC4X3`) carries as a class — none has
  an entry for it at all. `rust/core/src/legacy_entities.rs` handles this by
  name ("IFC2x3 names that have no IFC4x3 enum variant") and resolves it to
  `IfcDistributionElement`. `ifc-schema.ts`'s `ENTITY_NAME_ALIASES` table
  carries a comment claiming it "mirrors `rust/core/src/legacy_entities.rs` so
  the two sides stay in lockstep", but only ported the three IFC4.3 stratum
  leaves — this entity, and 16 other Rust-side legacy names, were never added.
  Of those, only this one is a real gap: the other 16 (`IfcBeamStandardCase`,
  `IfcWindowStyle`, `IfcProxy`, ...) already resolve directly, since they exist
  in `ENTITIES_IFC4`.
  
  Before this change, `getInheritanceChain('IfcElectricalDistributionPoint')`
  returned `[]` in the TS parser while the Rust core resolved the same entity
  name to `IfcDistributionElement` with geometry — a real cross-language
  divergence on a legal (if deprecated) STEP entity. `ENTITY_NAME_ALIASES` now
  carries the same mapping, so `getInheritanceChain` includes
  `IfcDistributionElement` for this class, matching the Rust core.
- Updated dependencies [[`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`0ed2582`](https://github.com/LTplus-AG/ifc-lite/commit/0ed2582b71973fa6d16307999ed2ea59f7a2db3f), [`a29b040`](https://github.com/LTplus-AG/ifc-lite/commit/a29b04069fec3c6b726f49fc58054e535c255034), [`cc19a8d`](https://github.com/LTplus-AG/ifc-lite/commit/cc19a8d4a79a5e8563a90ab663b28e1b93ef9c18), [`36e4eca`](https://github.com/LTplus-AG/ifc-lite/commit/36e4eca3b19a2fe02f1679acc9a2a43cd90aa163), [`a7b8a20`](https://github.com/LTplus-AG/ifc-lite/commit/a7b8a201eaecd411a4246421893e887bf55aafd3), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/data@3.4.0
  - @ifc-lite/wasm@5.0.0
  - @ifc-lite/ifcx@2.3.7

## 4.1.0

### Minor Changes

- [#2530](https://github.com/LTplus-AG/ifc-lite/pull/2530) [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - clash: drop IFC type objects from the clash and duplicate candidate set

  An `IfcWallType`/`IfcSpaceType`/`IfcDoorStyle` carries the `RepresentationMaps`
  template that its occurrences instantiate. The mesher turns that template into
  geometry, which lands on top of the very occurrences that use it — so the type
  read as a duplicate of its own occurrence, and clashed against elements it never
  physically touches. On one public sample model this accounted for 114 of 282
  reported clashes and for the model's only reported duplicate.

  Type objects are now filtered out alongside the other non-physical types, which
  also closes the gap the earlier `IfcSpace` exclusion left open: the space was
  excluded by name while `IfcSpaceType` sailed straight through.

  `isIfcTypeLikeEntity` is now exported from `@ifc-lite/parser` so the clash
  adapter uses the same predicate the parser classifies entities with.

- [#2529](https://github.com/LTplus-AG/ifc-lite/pull/2529) [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractAllEntityAttributes` now names attributes across the bundled schema union (IFC2X3 + IFC4 + IFC4X3) instead of through the IFC4 codegen pin alone, so an entity of an IFC4.3 infrastructure class stops reporting no attributes at all.

  The pin answers an **empty** attribute list — not a wrong one — for every class it does not carry, and 251 real classes are outside it: the IFC2X3 ones IFC4 dropped, and the whole IFC4.3 infrastructure vocabulary (`IfcCourse`, `IfcPavement`, `IfcKerb`, `IfcSignal`, `IfcRail`, `IfcRoad`, `IfcBearing`, …). Empty is the damaging shape: a caller looking an attribute up by name finds nothing, and nothing is indistinguishable from an unset slot, so every consumer answered "absent" with no error and no diagnostic. The same pinned-registry family as the membership defects [#2001](https://github.com/LTplus-AG/ifc-lite/issues/2001), [#2003](https://github.com/LTplus-AG/ifc-lite/issues/2003) and the `Tag` defect [#2021](https://github.com/LTplus-AG/ifc-lite/issues/2021), which fixed one lookup this way and left the general one.

  The consumer where it was measurable is the model diff. Both fingerprint adapters (`@ifc-lite/cli`'s and the viewer's) read `PredefinedType` through this function, so on an IFC4.3 element the attribute was absent from the fingerprint on **both** revisions and a cleared or changed `PredefinedType` compared equal to itself. On an infrastructure revision pair whose products were compared against an independent parse of the raw STEP text, a cleared `PredefinedType` was the _only_ edit on 19 of 23 modified products — a comparison blind to it under-reports by roughly a factor of four while looking healthy. `@ifc-lite/ids`' `PredefinedType` facet and the viewer's PredefinedType display read the same function and had the same hole.

  Additive at the parser surface, but a **minor**, not a patch, because downstream behaviour on IFC4X3 models legitimately changes: `getAttributeNamesAcrossSchemas` returns the pinned result unchanged whenever the pin has one, so no IFC2X3 or IFC4 entity's attribute list moves (measured on a real IFC4 revision pair: the added / deleted / modified GlobalId sets are byte-identical before and after) — while on the 251 previously-empty classes every consumer of this function now sees attributes it never saw. That includes `@ifc-lite/ids` (attribute and `PredefinedType` facets can flip a verdict on an infrastructure model), `@ifc-lite/mcp`'s attribute queries, the CLI headless backend, and both diff fingerprint adapters.

  Two sibling lookups in the same file still go through the pin and are deliberately left alone: `getRawNamedAttributes` (the query layer's coercion path) and `getRootAttrIndices`, whose `known` flag gates columnar `EntityTable` membership and so has a materially larger blast radius than an attribute read.

### Patch Changes

- Updated dependencies [[`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f)]:
  - @ifc-lite/wasm@4.6.0
  - @ifc-lite/ifcx@2.3.6

## 4.0.3

### Patch Changes

- [#2539](https://github.com/LTplus-AG/ifc-lite/pull/2539) [`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Forward a geometry/parser worker's wasm panic-location stash to the main thread.

  A follow-up to the wasm-trap source-location attribution: the Rust panic hook stashes
  `{ location, at }` on whichever realm's JS global it runs in, but a panic inside a geometry
  process worker or the parser worker left that stash stranded in the worker's own realm, invisible
  to the main thread's `attachWasmPanicLocation` gate — so "Geometry worker error: unreachable" (and
  the equivalent parser-worker error) still arrived without a location.

  Both workers now read + consume their own realm's stash on the `{type:'error'}` message they post
  back, and the main-thread pools (`geometry-parallel.ts`'s process-worker pool AND its streaming
  pre-pass worker, `worker-parser.ts`) re-plant it on the main realm's global before the load error
  propagates — so the existing consume-once, TTL-guarded attachment gate in the viewer picks a worker
  trap up exactly as it would a main-thread one. The re-plant only happens when the accompanying error
  message itself looks wasm-trap-shaped, so a stash forwarded alongside an ordinary, non-trap worker
  error (the worker always forwards whatever it has, regardless of the error that triggered it) can't
  sit on the main realm's global and mislabel an unrelated later trap. Location only, never the panic
  message, matching the existing privacy contract.

- Updated dependencies [[`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d)]:
  - @ifc-lite/wasm@4.5.1

## 4.0.2

### Patch Changes

- [#2359](https://github.com/LTplus-AG/ifc-lite/pull/2359) [`7ee619f`](https://github.com/LTplus-AG/ifc-lite/commit/7ee619f8c6a7490982136d5677674f4f6355a568) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two corrupted cells in the generated CRC32 lookup table (index 111 and 245), which were hand-typed literals that had silently drifted from the correct reflected CRC-32 (polynomial `0xEDB88320`) values. `packages/codegen` now renders this table from a single `buildCRC32Table()` source of truth in both its TypeScript and Rust templates instead of hand-typing a second copy, so the two cannot diverge again.

  The 256-entry `TYPE_IDS` map shipped for every named entity in the schema was never affected — those ids are computed with the correct table at generation time. The corruption only affected `crc32Hash()` / `crc32_hash()` at runtime for entity keywords that are NOT in the map, i.e. the `IfcType::from_str` `Unknown(crc32_hash(...))` fallback reached for unrecognized/vendor-extension entity keywords, which could get a silently wrong stable id for names whose hash computation happened to touch one of the two corrupted cells.

  `packages/codegen/generated/ifc4/type-ids.ts`, `packages/parser/src/generated/type-ids.ts`, `rust/core/src/generated/schema.rs`, and `packages/codegen/generated/ifc4x3/type-ids.ts` were all regenerated to correct the same two cells; each diff is exactly those two constants. The `ifc4x3` copy (see the companion changeset) is not imported by `packages/parser` or `rust/core`, so it had no runtime reader today, but it is a checked-in generated artifact and now matches the canonical table like the other three.

  `formatCRC32TableLiteral()` now validates `perLine` and throws for a zero, negative, or non-integer value instead of silently producing a broken or extremely slow result. No caller passes a non-default `perLine` today, so this is a hardening of the exported helper's contract rather than a behavioral fix to generated output — with the default (`perLine = 6`), this hardening by itself leaves the four regenerated artifacts above unchanged.

- [#2542](https://github.com/LTplus-AG/ifc-lite/pull/2542) [`1de1696`](https://github.com/LTplus-AG/ifc-lite/commit/1de16969db1c56f4901e4af49da74085bae3b3fe) Thanks [@louistrue](https://github.com/louistrue)! - Skip `/* */` comments when scanning for entities, so a commented-out record stays commented out

  The entity scanners looked for `#` anywhere in the buffer, including inside a
  STEP comment. A record that has been commented out is still a well-formed
  `#id = TYPE(...);`, so every shape check downstream accepted it and it was
  parsed as a live entity. Round-tripped through `StepExporter`, those revived
  records are written into the output as real ones, taking express ids from gaps
  in the source numbering.

  The guard added in [#856](https://github.com/LTplus-AG/ifc-lite/issues/856) cannot catch this. It requires a `#<digits>` to be
  followed by `=`, which rejects a bare `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)` in prose and accepts a commented-out
  record, because that record has its `=`. The comment has to be skipped as a
  region, which is what the Rust `EntityScanner` already does.

  All three copies of the scan loop are fixed, not just the one: `scanEntities`,
  `scanEntitiesFast`, and the string-embedded `WORKER_CODE` in
  `scan-worker-inline.ts`. The worker matters most, because `scanIfcEntities`
  tries it before the wasm scan and before the tokenizer, so in a browser it is
  the copy that runs. Each skips comment regions, counts the newlines it jumps so
  line numbers stay right, stops at an unterminated comment rather than resuming
  inside it, and leaves a lone `/` alone. Comments do not nest, per ISO 10303-21,
  so the first `*/` closes the region.

  The scanners now also consume a string literal whole when they meet one outside
  a record. HEADER records carry no `#`, so the outer loops walk them byte by
  byte, and their string values are the one place those loops reliably meet
  quoted text. A `FILE_DESCRIPTION` reading `'rev /* pending'` would otherwise
  open a comment that never closes and drop the entire DATA section of a legal
  file. The same skip fixes a defect that predates this change: `[#12](https://github.com/LTplus-AG/ifc-lite/issues/12)=IFCWALL(x)`
  inside a HEADER description was read as a record.

  `scanEntities` additionally now advances past a record it has matched. It used
  to leave its cursor at the record's opening parenthesis and re-walk the body
  with no string state, which was harmless while an interior `#` merely failed
  the `=` guard and would not have been once the same loop began reacting to
  `/*`: a slash-star inside a string literal would have opened a comment and
  swallowed the rest of the file. The Rust scanner advances for the same reason.

- Updated dependencies [[`b4b3e0c`](https://github.com/LTplus-AG/ifc-lite/commit/b4b3e0cfa8ffa9185e96dc266dd6fdc3fef34797)]:
  - @ifc-lite/encoding@2.0.0
  - @ifc-lite/data@3.2.4

## 4.0.1

### Patch Changes

- [#2497](https://github.com/LTplus-AG/ifc-lite/pull/2497) [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171) Thanks [@louistrue](https://github.com/louistrue)! - `parseStepValue` decodes ISO 10303-21 backslash directives, and the decoder that does it now lives in one place ([#2490](https://github.com/LTplus-AG/ifc-lite/issues/2490)).

  **What changes for a caller.** `@ifc-lite/data`'s `parseStepValue` un-doubled the two lexical doublings (`''` and `\\`) with a directive-blind pair of regexes and stopped there, so a string literal taken from a real IFC file came back with its directives intact: `'\X2\00FC\X0\'` returned those nine characters where the shared decoder returns `ü`, and `'\X2\00FC\X0\\'` returned `\X2\00FC\X0\` where it should return `ü\`. `\X\HH`, `\S\x` and `\Px\` were equally untouched, and the same gap applied inside a list, since `parseStepList` recurses through the same function. All of those now decode. Values written by this module's own escaper are unaffected — it emits non-ASCII raw and never emits a directive, so every `\\` it produces really is a doubled reverse solidus and the round trip was, and remains, exact. That is why this was invisible from inside the package: the reader was the exact inverse of the writer, and only a literal from somewhere else could tell them apart. `parseStepValue` is a public export, so that is a supported way to reach it.

  **Why the escaper does not move with it.** The pair is still closed. Emitting non-ASCII raw stays valid against the new reader — there are no backslashes to double and nothing to decode — and the directive-precedence rule in the shared scan is what keeps a value that merely LOOKS like a directive round-tripping as literal text: `\X2\00FC\X0\` written out as `\\X2\\00FC\\X0\\` reads back as those characters rather than decoding to `ü`. Switching the writer to emit `\X2\` directives would also round-trip, and is a separate decision about output bytes rather than a correctness fix.

  **One decoder instead of two.** The implementation is now `decodeStepStringLiteral`, exported from `@ifc-lite/encoding` (the additive API, hence the minor there). `packages/parser/src/source-header.ts` had written the same scan privately in [#2486](https://github.com/LTplus-AG/ifc-lite/issues/2486) after its own directive-blind regex corrupted non-ASCII header fields on round trip; that copy is deleted and both readers call the shared one. Its behaviour is unchanged — the code moved verbatim — so header parsing is byte-for-byte what it was. Two independent copies of a decoder this subtle is exactly how the second directive-blind regex survived, and the resolution is genuinely not two passes: a doubling pass run first eats a directive's own terminator whenever an escaped backslash follows it (`\X2\00FC\X0\` + `\\` ends in three backslashes), leaving an unterminated `\X2\` that never decodes.

  **A new dependency edge, `@ifc-lite/data` -> `@ifc-lite/encoding`.** It is acyclic — `@ifc-lite/encoding` has no dependencies of its own and imports nothing from `@ifc-lite/data` — and free in practice: every package that consumes `@ifc-lite/data` (parser, export, sdk, bcf, create, lists) already installs `@ifc-lite/encoding`. Released as a patch for `@ifc-lite/data`: no exported API changes, and the behavioural difference is a decode that was missing.

- Updated dependencies [[`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831), [`eb39b27`](https://github.com/LTplus-AG/ifc-lite/commit/eb39b27f5eba186b23b3a683c25fff2c60084d9c), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/wasm@4.4.0
  - @ifc-lite/encoding@1.16.0
  - @ifc-lite/data@3.2.3

## 4.0.0

### Major Changes

- [#2339](https://github.com/LTplus-AG/ifc-lite/pull/2339) [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking:** `IfcDataStore.source` is now an `IfcSourceBytes` accessor instead of a `Uint8Array` ([#2183](https://github.com/LTplus-AG/ifc-lite/issues/2183)).

  On a 342 MB model the source is 327 MB of the ~671 MB the viewer's main thread holds, and it is resident for the model's whole lifetime because property and attribute reads slice it synchronously during render. The contract "here are all the bytes, contiguous, forever" is what blocks any cheaper representation; the accessor replaces it with "ask for the range you need", which makes every whole-file consumer an explicit `materialize()` call you can see and count.

  This release is behaviour-neutral: the only implementation shipped is the contiguous one, whose `slice` is a `subarray`. STEP export is byte-identical across the default, header-fallback, `visibleOnly`, merged and merged-`visibleOnly` paths (verified against a 44,249-entity model, both new reads mutation-checked). The compressed block-backed implementation lands behind the same interface.

  **Migrating.** Most guards need no change: `byteLength`, `length` and truthiness behave exactly as they did, so the existing `!store.source?.length` shape still compiles and still means the same thing.

  - Reading a range — `store.source.slice(a, b)` and `new TextDecoder().decode(...)` become `store.source.decodeUtf8(a, b)`. `slice` still returns a view.
  - Needing the whole file — `store.source.withMaterialized(bytes => ...)` (or `withMaterializedAsync`), which scopes the buffer so it cannot outlive the call. `materialize()` exists for the cases where scoping is impractical.
  - Constructing a store — wrap with `contiguousSourceBytes(bytes)`, or `EMPTY_SOURCE_BYTES` for stores with no source (server-parsed, synthetic, GLB, point cloud). Helpers that must accept both shapes can normalise with `asSourceBytes`.
  - `parseSourceHeader` now accepts either shape and reads only the first 64 KiB, so exporters no longer materialise a whole file to read its header.
  - `fromTransport` passes an `IfcSourceBytes` argument straight through rather than re-wrapping it. Hydrating several stores from one source (the streaming parser's partial + final pair) should share one accessor, so the memoised `contentKey` is computed once.
  - `toTransferable()` no longer forces the `contentKey` hash. Describing a source for a worker is meant to be cheap; computing the key there would walk the whole file on the sending thread. It now carries the key only when something has already computed it, and `sourceBytesFromTransferable` reads a `null` key as "not computed yet" so the receiver hashes lazily to the same value.

  New exports from `@ifc-lite/parser`: `contiguousSourceBytes`, `EMPTY_SOURCE_BYTES`, `isSourceBytes`, `sourceBytesFromTransferable`, and the `IfcSourceTransfer` type. (`toTransferable` is on the public interface, so its inverse belongs in the same surface -- otherwise a consumer can produce a transfer envelope with no supported way to rehydrate one.) (`asSourceBytes` and the `IfcSourceBytes` type were already exported by the widening step above.)

  `isSourceBytes` is exported because a store built behind an `as unknown as` cast cannot be type-checked on this field, so the contract has to be assertable at runtime -- which is how a producer that kept handing over a raw `Uint8Array` was found.

### Minor Changes

- [#2377](https://github.com/LTplus-AG/ifc-lite/pull/2377) [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `extractClassificationSystemsOnDemand(store)`, a cheap and exact per-model listing of the distinct `IfcClassification` system names present (e.g. Uniclass, OmniClass, a national system) — walks only the `IfcClassification` entities via the `byType` index, not a per-element scan. Used by the viewer's model-level info panel to show all classification systems used in a model, not just the first.

- [#2353](https://github.com/LTplus-AG/ifc-lite/pull/2353) [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32) Thanks [@louistrue](https://github.com/louistrue)! - Add block-compressed storage for `IfcDataStore.source`, and let a source switch to it in place ([#2183](https://github.com/LTplus-AG/ifc-lite/issues/2183)).

  Inert in this release: nothing constructs a compressed source yet. It is the machinery plus its proofs, landing separately from the switch that turns it on so the switch can be reverted on its own.

  The source is the whole IFC file, held resident for the model's lifetime because property and attribute reads slice it synchronously during React render. On a 342 MB model that is 327 MB of the viewer's main-thread heap. Deflating it into fixed-size blocks and inflating on demand trades that for ~67 MB plus a small cache.

  Sized from measurement rather than taste, using fflate on the real 342.7 MB model:

  | block      | stored    | saved      | inflate p50 / p99 / max   |
  | ---------- | --------- | ---------- | ------------------------- |
  | 16 KiB     | 77 MB     | 265 MB     | 0.08 / 0.25 / 1.70 ms     |
  | **64 KiB** | **67 MB** | **275 MB** | **0.18 / 0.35 / 0.40 ms** |
  | 256 KiB    | 64 MB     | 278 MB     | 0.69 / 0.93 / 1.32 ms     |

  64 KiB: 256 KiB buys 3 MB more for 3.8x the per-miss latency and a much worse tail, which is the wrong trade for a synchronous read on the render path.

  The cache is 32 MB. A full per-entity sweep touches 5161 of 5229 blocks — essentially each block once, because expressId order tracks byte offset in STEP — so it is a sequential scan, not a thrash, and capacity is nearly irrelevant to it (32 MB and 256 MB are within 7%). Capacity is therefore sized for the interactive working set, where the worst measured case (a 1000-product selection) touches 500 blocks.

  **The swap is in place, and that is load-bearing rather than stylistic.** `attachDataStoreAccessors` captures the accessor in a `BufferEntitySource` held for the store's lifetime, so `getEntity` reads through that object, while `getProperties` builds a fresh extractor from `store.source` on every call. Replacing the property instead of mutating the object would leave entities served from the old resident buffer and properties from the compressed one — both alive, nothing saved, and the two read paths silently disagreeing.

  Fixed here for the same reason: `parseColumnar` built **two** accessors over the same bytes, one for `source` and one inside `BufferEntitySource`. Harmless while both are resident views; fatal once the source can compress, because the entity path would keep its own resident accessor and the original buffer would never be released. Measured both ways — with two accessors the buffer survives GC after a swap, with one it is collected.

  New exports: `compressSource`, `compressSourceInPlace`, `shouldCompressSource`, `sourceBlockStats`, `COMPRESSION_MIN_BYTES`, `DEFAULT_BLOCK_SIZE`, `DEFAULT_CACHE_BYTES`, and the `CompressedSource`, `BlockedPayload`, `BlockStoreCounters` types. `sourceBytesFromTransferable` now rehydrates the `blocked` arm, so a source crosses a worker boundary as ~67 MB of blocks instead of 343 MB of bytes, with no inflation on either side.

  Adds `fflate` as a dependency of `@ifc-lite/parser`; it was already a viewer dependency.

- [#2291](https://github.com/LTplus-AG/ifc-lite/pull/2291) [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da) Thanks [@louistrue](https://github.com/louistrue)! - Widen the byte-range readers so they accept either the raw source bytes or the `IfcSourceBytes` accessor ([#2183](https://github.com/LTplus-AG/ifc-lite/issues/2183)). Behaviour-neutral groundwork: every widened helper normalises through `asSourceBytes` and reads via `decodeUtf8`/`slice`, and no call site changes shape. (`IfcDataStore.source` still held a `Uint8Array` at this step; the type flip lands in the same release, below.)

  `@ifc-lite/parser` now exports `asSourceBytes` and the `IfcSourceBytes` type. They were internal in the previous step because nothing outside the package consumed them; the widened readers in `@ifc-lite/export`, `@ifc-lite/cli` and the viewer are that consumer, and `IfcDataStore.source` is on its way to the type regardless.

  Widened: `BufferEntitySource`, `extractLengthUnitScale`, `extractProjectUnits`, `SpatialHierarchyBuilder.build`, `buildEntityRefsFromIndex`, `collectReferencedEntityIds`, `collectStyleEntities`, `collectRefsInByteRange`, and the CLI's dangling-reference scan.

### Patch Changes

- Updated dependencies [[`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`273b068`](https://github.com/LTplus-AG/ifc-lite/commit/273b06827ef1469f63c396d204474a9f2400c642), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146), [`c866bee`](https://github.com/LTplus-AG/ifc-lite/commit/c866bee62a7d6e40b15a7de63948354cbbe049a7), [`262b9df`](https://github.com/LTplus-AG/ifc-lite/commit/262b9df485e4bfd3760f73c30d93bb518e599b72), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6)]:
  - @ifc-lite/data@3.2.2
  - @ifc-lite/encoding@1.15.1
  - @ifc-lite/ifcx@2.3.4

## 3.15.1

### Patch Changes

- [#2126](https://github.com/LTplus-AG/ifc-lite/pull/2126) [`3c2ffa6`](https://github.com/LTplus-AG/ifc-lite/commit/3c2ffa6a1bd0a04d3d73e2ea7c0fb1a2233599a9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractLengthUnitScale` now warns, once per model, when it falls back to an unconfirmed `1.0` (meters) instead of resolving the file's declared length unit ([#2104](https://github.com/LTplus-AG/ifc-lite/issues/2104)).

  The function has always returned `1.0` for two different situations that look identical to every caller: a file that genuinely declares meters, and a file whose unit declaration could not be resolved at all (no `IfcProject`, no `UnitsInContext`, a malformed `IfcUnitAssignment`, an unrecognised SI prefix, or no length unit present in the assignment). Only 2 of the 11 `return 1.0` paths warned before this change; the other 9 returned the same plausible-looking value silently, so a model authored in millimetres with a broken unit declaration read as metres with no signal that the value was a guess — a 1000x scale error indistinguishable from a valid file.

  8 of those silent paths now call a warning helper before returning `1.0`; a 9th (an `IfcSIUnit` with no prefix, which is a genuine, confirmed "this file declares meters", not an unknown) intentionally still does not warn. The warning is latched per `entityIndex` (i.e. per parsed model) rather than per call, so callers that re-derive the scale many times for the same store — `extractWallSegmentsForStorey` runs once per storey, `resolveSpatialAnchor` once per generated space — do not flood the console with repeats of the same diagnosis; a different model still gets its own warning.

  No signature or return-value change: `extractLengthUnitScale` still returns a `number`, and every existing caller's fallback-to-`1.0` behaviour is unchanged. This is the "make it visible" remedy, not the "let each caller decide" remedy — the function has 15+ call sites and the large majority (geometry/coordinate scaling: `columnar-parser.ts`, `extract-walls.ts`, `resolve-anchor.ts`, `resolve-source.ts`, `kmz-export.ts`, `lod0-generator.ts`, `demesh-session.ts`, `useIfcCache.ts`, `length-unit-scale.ts`, `effective-georef.ts`) need a plain number to keep scaling coordinates and have no sensible operation to refuse on `null`; a `null`-returning signature change was evaluated and rejected as a placebo for those call sites specifically because they'd all just coalesce it back to `1` immediately. The handful of read/reporting call sites (the MCP `units` tool, the viewer's unit-metadata panels) could act on a distinguishable "unknown", and can still choose to key off the `console.warn` if closer coupling turns out to be worth it later.

- Updated dependencies [[`d85ef9b`](https://github.com/LTplus-AG/ifc-lite/commit/d85ef9bb725843f682463496e7a8f2d2ab9b83f1), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47)]:
  - @ifc-lite/wasm@4.3.1
  - @ifc-lite/data@3.2.1
  - @ifc-lite/ifcx@2.3.3

## 3.15.0

### Minor Changes

- [#1963](https://github.com/LTplus-AG/ifc-lite/pull/1963) [`d008604`](https://github.com/LTplus-AG/ifc-lite/commit/d0086043fa88f488d19942ffe9241d80bab4be6a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `IfcLagTime` exporting a lead time (a negative lag) with the wrong sign. When a sequence carried a negative `timeLagSeconds` and no `timeLagDuration`, the serializer's fallback reconstructed an `IfcLagTime` from the magnitude alone — so a 2-day lead (the successor may start 2 days _before_ its predecessor finishes) exported as a 2-day lag, and a consumer reading the file would schedule the successor 2 days _late_ instead of early: a 4-day swing, silently.

  The fix: `secondsToIso8601Duration` and `parseIso8601Duration` now form a signed codec (both exported from `@ifc-lite/parser`, consolidated out of two previously-separate implementations). A negative `timeLagSeconds` encodes to the ISO 8601-2 signed form (`-P2D`) instead of either losing its sign or being dropped, and the decoder reads that sign back on import, so a lead round-trips through `ifc-lite` losslessly: `-172800` seconds → `-P2D` → `-172800` seconds.

  **Interop caveat, accepted deliberately:** strict ISO 8601 durations have no sign. `-P2D` is ISO 8601-2, which `IfcDuration`'s unconstrained `STRING` type accepts, but some third-party `^P...` IfcDuration parsers reject the leading `-` outright and will drop the lag rather than read it. That is judged the better failure mode than the alternative this replaces (silently exporting the wrong sign) or dropping the lag from every export including our own re-imports — a lead is real scheduling information, and losing it in our own round trip is a worse defect than a third-party parser occasionally rejecting the field. If a consumer's `IfcDuration` parser needs unsigned durations, it will surface as that consumer failing to read the lag, not as a wrong schedule.

  Reachable from the construction-schedule importer, where a CSV predecessor such as `1FS-2 days` yields a negative lag.

  **Also fixed in the same codec:** `secondsToIso8601Duration` rounded its seconds component (`Math.round`), so a sub-second lag degraded to `PT0S` — data loss in the very consolidation meant to make the round trip lossless. A fractional value now survives as a decimal on the seconds component (ISO 8601 permits this), formatted to avoid exponent notation for very small magnitudes, and is pinned with an encode → decode round-trip test.

  **Second-round fixes (same codec, same PR):**

  - `secondsToIso8601Duration` now renders every finite magnitude as plain decimal using the shortest round-trip digit string, instead of a `toFixed(9)` floor. This closes two gaps at once: precision beyond nine fractional digits is no longer truncated, and magnitudes at or above `1e21` no longer fall into JS exponent notation (`"PT1e+21S"`) — a string the codec's own parser rejects as invalid. The full round trip now holds for `NaN`, `±Infinity`, `Math.PI`, `1e21`, `1e-10`, and ordinary values.
  - `secondsToIso8601Duration` now returns `undefined` for non-finite input (`NaN`, `±Infinity`) instead of `PT0S`. `PT0S` is a legitimate zero-lag value, so returning it for broken input fabricated a real-looking answer from a malformed one (a plausible source: a broken MSPDI `LinkLag` producing `NaN` after `Math.round`). Callers already treat `undefined` as "emit no `IFCLAGTIME`", so this refuses rather than invents, with no caller changes needed.
  - `parseIso8601Duration` now rejects a trailing bare `T` with no time component (`"P1DT"`, `"-P1DT"`), consistent with the existing rejection of bare `"P"`/`"PT"`.
  - `schedule-serializer.ts` now emits `IFCLAGTIME` for an explicit `timeLagSeconds: 0`. The prior truthiness check (`seq.timeLagSeconds ? ... : undefined`) treated an explicit zero the same as "absent" and dropped it, while an explicit `timeLagDuration: 'PT0S'` was already emitted through the neighboring `??`. Both spellings of a zero lag now behave the same.

  **Third-round fix (same codec, same PR):** `parseIso8601Duration` now rejects a component large enough to overflow to `±Infinity` (e.g. a 320-digit year component), instead of returning that `Infinity` as though it were a real duration. `secondsToIso8601Duration` already refused non-finite input on encode; the decoder accepting a magnitude its own encoder could never produce was the same asymmetry in the other direction, and `Infinity` seconds would otherwise propagate into `timeLagSeconds` and any downstream arithmetic. Malformed input is refused (`undefined`) rather than accepted, and the round trip continues to hold for every finite, representable value, including the existing table (`NaN`, `±Infinity`, `Math.PI`, `1e21`, `1e-10`, `86400`, `-172800`, `P1DT`, `P1DT1H`).

## 3.14.0

### Minor Changes

- [#2041](https://github.com/LTplus-AG/ifc-lite/pull/2041) [`c65bdbe`](https://github.com/LTplus-AG/ifc-lite/commit/c65bdbe033494e71e35e0222895fa1d017f0fd76) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.store.addEntity` and the MCP `entity_create` tool now reject abstract IFC classes ([#2035](https://github.com/LTplus-AG/ifc-lite/issues/2035)).

  `IfcProduct`, `IfcRoot`, `IfcRelationship` and the other ~123 EXPRESS `ABSTRACT SUPERTYPE`s are real classes, so the existing `isKnownType` guard accepted them — `addEntity('IfcProduct', …)` wrote `#N=IFCPRODUCT(...)` into the overlay and out to the exported file, which is not valid IFC.

  `@ifc-lite/parser` now exports `isInstantiable(type)`, answering `known && !abstract` from the same cross-schema union (2X3 + 4 + 4X3) `isKnownType` already resolves against. `@ifc-lite/sdk` wires it into both the `bim.store.addEntity` guard and the shared entity-type normalizer that `@ifc-lite/mutations`' `StoreEditor.addEntity` consumes — the same choke point the MCP `entity_create` tool goes through via `ensureEditor()`. Passing an abstract type now throws instead of silently authoring an invalid STEP record.

## 3.13.0

### Minor Changes

- [#2001](https://github.com/LTplus-AG/ifc-lite/pull/2001) [`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158) Thanks [@louistrue](https://github.com/louistrue)! - **schema**: export `getInheritanceChainAcrossSchemas(type)` — the inheritance chain resolved against every bundled IFC schema (IFC2X3 + IFC4 + IFC4X3), leaf → root.

  The already-exported `getInheritanceChainForEntity` comes from the generated registry, which is pinned to IFC4*ADD2_TC1, so it answers an empty chain for any class that pin does not carry: 23 `IfcObjectDefinition` classes IFC4 dropped from IFC2X3 (`IfcMove`, `IfcOrderAction`, `IfcScheduleTimeControl`, `IfcSpaceProgram`, …) and 77 IFC4X3 additions (`IfcRoad`, `IfcBridge`, `IfcAlignment`, `IfcCourse`, …). Code that decides \_what kind of thing* an entity is — as `ifc-lite diff` does — reads an empty chain as "unknown" and gets those classes wrong on schemas that are still very common in the wild.

  This is the counterpart of the existing `getAttributeNamesAcrossSchemas`, and is the same function the columnar parser has always used internally to categorize entities. For classes the pin does know, both functions agree on every ancestor that matters; note that the two return their chains in opposite order, so pick the leaf by name rather than by position.

- [#2031](https://github.com/LTplus-AG/ifc-lite/pull/2031) [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275) Thanks [@louistrue](https://github.com/louistrue)! - **schema**: `isKnownType` and `normalizeIfcTypeName` now answer for every bundled IFC schema (IFC2X3 + IFC4 + IFC4X3), not just the IFC4_ADD2_TC1 codegen pin (issue [#2003](https://github.com/LTplus-AG/ifc-lite/issues/2003)).

  Both read `isKnownEntity` / `getEntityMetadata`, which are generated from the pin and answer "unknown" for any class it does not carry. Measured on the bundled tables: 251 real classes, including 100 `IfcObjectDefinition` ones — the IFC2X3 classes IFC4 dropped (`IfcMove`, `IfcScheduleTimeControl`, `IfcSpaceProgram`, `IfcServiceLife`, `IfcOrderAction`, …) and the IFC4X3 infrastructure classes it never had (`IfcRoad`, `IfcSignal`, `IfcAlignment`, `IfcRailway`, `IfcMarineFacility`, …). `normalizeIfcTypeName` had the same blind spot from the other side: it fell through to "preserve as-is", so `'IFCROAD'` stayed `'IFCROAD'` instead of canonicalizing to `'IfcRoad'`.

  Both now resolve against the schema union first and fall back to the pin, the same order `getInheritanceChainAcrossSchemas` uses.

  `isKnownType` is still a guard, not a pass-through. Typos (`IfcWal`, `IfcRoadd`), vendor extensions, and the 138 EXPRESS _defined types_ the upstream SchemaInfo tables carry as entity rows are all still rejected — 132 named by the cross-schema `IFC_DATA_TYPES` table (`IfcLengthMeasure`, `IfcBoolean`, `IfcCountMeasure`, …) and 6 more that only the pin's own `SCHEMA_REGISTRY.types` map names (`IfcBinary`, `IfcArcIndex`, `IfcLineIndex`, `IfcComplexNumber`, `IfcCompoundPlaneAngleMeasure`, `IfcPropertySetDefinitionSet`). None of the 776 pinned classes appears in either table, so no IFC4 answer changes.

  It answers known-ness, not instantiability: abstract supertypes (`IfcProduct`, `IfcRoot`) are real IFC classes and still answer `true`, exactly as they did before. Rejecting those is a separate, pre-existing question — `main` already accepts 123 of them — tracked in [#2035](https://github.com/LTplus-AG/ifc-lite/issues/2035).

  **data**: exports `IFC_DATA_TYPES`, the raw bundled defined-type table, for the same reason the `ENTITIES_*` tables are exported: a synchronous guard deciding "is this a class I may instantiate?" has to subtract the defined types, and the existing `findDataType` is async.

- [#2011](https://github.com/LTplus-AG/ifc-lite/pull/2011) [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841) Thanks [@louistrue](https://github.com/louistrue)! - Export `resolveEntityNameAlias(type)`, which resolves an entity name through the legacy-alias table (`IfcSolidStratum` / `IfcVoidStratum` / `IfcWaterStratum` → `IfcGeotechnicalStratum`) and returns the name unchanged otherwise.

  Consumers that index the bundled schema union themselves — the STEP exporter's enum-slot resolution is the first — have to canonicalize exactly the way `getAttributeNamesAcrossSchemas` does, or their slot indices refer to a different attribute list than the names those indices are meant to index into. The table already has two homes (here and `rust/core/src/legacy_entities.rs`); exporting the resolver keeps a third from appearing. `getAttributeNamesAcrossSchemas` and the union inheritance walk now route through it too, so it is the one code path rather than a copy that can drift.

### Patch Changes

- Updated dependencies [[`59792cc`](https://github.com/LTplus-AG/ifc-lite/commit/59792cc7d15bba68708a88475861f499f7b15647), [`40e9c59`](https://github.com/LTplus-AG/ifc-lite/commit/40e9c5931fab27b0de05655e08804562dd794389), [`af869bd`](https://github.com/LTplus-AG/ifc-lite/commit/af869bd6c8133d8d13c9d62edecf04c37baa0245), [`e4782e8`](https://github.com/LTplus-AG/ifc-lite/commit/e4782e8362c0899d0df1070d5eafb70ef18481b6), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`c868444`](https://github.com/LTplus-AG/ifc-lite/commit/c868444e94348a34cbea2b130968a6c7affc474e), [`8967a03`](https://github.com/LTplus-AG/ifc-lite/commit/8967a033704a7edbb03140291df7a8536d3dd892)]:
  - @ifc-lite/wasm@4.3.0
  - @ifc-lite/data@3.2.0

## 3.12.0

### Minor Changes

- [#1968](https://github.com/LTplus-AG/ifc-lite/pull/1968) [`0571583`](https://github.com/LTplus-AG/ifc-lite/commit/05715834ce94a1f8e5dc20d6a60b7468190c2e88) Thanks [@louistrue](https://github.com/louistrue)! - Fix type-inherited properties disappearing when the occurrence carries a property set of the same name ([#1913](https://github.com/LTplus-AG/ifc-lite/issues/1913)).

  IFC inherits type properties **per property**, not per property set. An occurrence and its `IfcTypeProduct` routinely both carry a set of the same name holding different properties — `Pset_CoveringCommon` with `IsExternal`/`Reference` on an `IfcCovering` and `SurfaceSpreadOfFlame`/`Combustible`/`ThermalTransmittance` on its `IfcCoveringType` is a plain Revit export. Both the IDS bridge and the viewer's Lens adapter treated a name collision as "occurrence replaces type" and dropped the entire inherited set, making every type-only property in it invisible.

  For IDS that meant a property that is present, and that other tools resolve, was reported missing: `Property "SurfaceSpreadOfFlame" not found in "Pset_CoveringCommon". Available: Pset_CoveringCommon.IsExternal, Pset_CoveringCommon.Reference`. For Lens it silently removed those properties from grouping and filtering.

  `@ifc-lite/parser` gains `mergeInheritedPropertySets(ownSets, inheritedSets)`, which unions the two per property with the occurrence winning on a property-name collision (the more specific definition), matching `IfcRelDefinesByType` semantics. Both consumers now use it, so the rule has one home rather than two divergent copies. Neither input is mutated — cached extractor results stay intact.

  Only the collision case changes. A type set whose name the occurrence does not use was already appended and still is; a property defined on both sides still resolves to the occurrence's value; a property on neither side is still absent.

### Patch Changes

- Updated dependencies [[`8793ffd`](https://github.com/LTplus-AG/ifc-lite/commit/8793ffd4948840fbd96bf745d8e9db71e139d350)]:
  - @ifc-lite/wasm@4.2.2

## 3.11.0

### Minor Changes

- [#1844](https://github.com/LTplus-AG/ifc-lite/pull/1844) [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14) Thanks [@louistrue](https://github.com/louistrue)! - Serialize whole numbers on REAL-typed STEP attributes with a decimal point.
  `setPositionalAttribute`, `addEntity`, and the in-store builders' own emitted
  geometry now consult the schema registry, so an integral value in a REAL-backed
  slot (`IfcLengthMeasure` coordinates, profile dimensions, extrusion depth, …)
  exports as `450.` rather than a bare `450` INTEGER literal that strict
  validators (`ifcopenshell.validate`) reject. Integer-typed slots are left
  untouched; the `{ real }` marker still works for genuinely ambiguous selects.
  Positional names resolve across the schema union so IFC4X3-only alignment/civil
  entities are covered too. Exposes `getAttributeNamesAcrossSchemas` from
  `@ifc-lite/parser`.

### Patch Changes

- [#1851](https://github.com/LTplus-AG/ifc-lite/pull/1851) [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282) Thanks [@louistrue](https://github.com/louistrue)! - Parser worker: skip the ~3.9 MB WASM scanner compile on the streaming cold-load
  path where it is never used. When the host promises an entity-index handoff
  (`waitForEntityIndex`, gated on files ≥2 MB), the geometry pre-pass builds the
  index and the entity scanner resolves from it, short-circuiting before the WASM
  scan ever runs — so eager-compiling the engine binary there only stole a core
  from the concurrent pre-pass. The compile is now deferred: eager on the
  no-handoff path, and lazy on the fallback branch if the promised index never
  arrives. Behaviour is unchanged (a new test pins that a pre-scanned index
  resolves with no `wasmApi`).

- [#1857](https://github.com/LTplus-AG/ifc-lite/pull/1857) [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f) Thanks [@louistrue](https://github.com/louistrue)! - Route `getStoreyByElevation` through the shared `findStoreyByElevation` resolver from `@ifc-lite/data` (issue [#1841](https://github.com/LTplus-AG/ifc-lite/issues/1841)).

  Both packages previously shipped their own always-snap-to-nearest implementations: the worker-transport rehydration in `@ifc-lite/parser` (`data-store-transport.ts`) and the IFCX hierarchy builder (`hierarchy-builder.ts`). Both now apply the same 1m tolerance and deterministic tie-break as the fresh-parse path, so a Z resolves to the same storey regardless of entry path or which side of the worker boundary the store was read from.

- [#1921](https://github.com/LTplus-AG/ifc-lite/pull/1921) [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336) Thanks [@louistrue](https://github.com/louistrue)! - The WASM engine binary (`ifc-lite_bg.wasm`) is now downloaded resiliently and identifiably from every entry point.

  `IfcLiteBridge.init()` — the main-thread initialisation, and the only self-fetching `init()` in the codebase that still lacked one — now runs through `initWasmWithRetry`, the same one-shot retry both the geometry and parser workers have used since [#1363](https://github.com/LTplus-AG/ifc-lite/issues/1363). A single blip on the ~1.3 MB engine download no longer fails the whole model load; a first-time visitor pulling the binary cold is the case this protects.

  `initWasmWithRetry` also names the binary when the final failure names nothing. A network-level rejection propagates raw out of wasm-bindgen's loader — WebKit words it `TypeError: Load failed`, Chromium `TypeError: Failed to fetch` — with an empty stack, so neither the user-facing message nor error tracking could tell what had failed to load. Such a failure is now rethrown as `Failed to load the WASM engine binary (ifc-lite_bg.wasm) in <label>: <original>`, with the original preserved as `.cause`. Messages that already identify themselves (any `wasm` / `WebAssembly` phrasing, and failed module imports) are passed through byte-for-byte so the stale-deployment matchers keep working.

  No public API surface changed.

- Updated dependencies [[`0cfb88b`](https://github.com/LTplus-AG/ifc-lite/commit/0cfb88b3ac3e5615c7e125c5076ea75cf2039a09), [`382fa7c`](https://github.com/LTplus-AG/ifc-lite/commit/382fa7cf97c04bad07963e25052cbaeb6c2ba7e3), [`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`35c157d`](https://github.com/LTplus-AG/ifc-lite/commit/35c157d9a0513f368e83c4884465b5ad162c6ba0), [`401ab18`](https://github.com/LTplus-AG/ifc-lite/commit/401ab1842662c4e8ca26eae01b879f0290962b6d), [`8799484`](https://github.com/LTplus-AG/ifc-lite/commit/87994844a5edb66404fa12b0719c89f5ec026c4d), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`b716fd7`](https://github.com/LTplus-AG/ifc-lite/commit/b716fd7b045c918dc1bd2ecc1da6fed21e59f110)]:
  - @ifc-lite/wasm@4.2.0
  - @ifc-lite/encoding@1.15.0
  - @ifc-lite/data@3.0.0
  - @ifc-lite/ifcx@2.3.2

## 3.10.1

### Patch Changes

- [#1800](https://github.com/LTplus-AG/ifc-lite/pull/1800) [`3441fb9`](https://github.com/LTplus-AG/ifc-lite/commit/3441fb9e902daea8ed7d6f1a692e75618bbecb7e) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the STEP token kind (Enum vs quoted String) through the columnar parser ([#1799](https://github.com/LTplus-AG/ifc-lite/issues/1799)). `EntityExtractor` now records which top-level attributes were bare enumeration tokens (`.USERDEFINED.`) in a new optional `IfcEntity.enumAttrIndices` side channel — the value representation is unchanged (enums are still stored as dotted strings), so existing consumers are unaffected. `extractRootAttributesFromEntity` rejects enum tokens on the unknown-type fixed-index fallback by token KIND instead of the [#1779](https://github.com/LTplus-AG/ifc-lite/issues/1779) dotted-string shape heuristic: a quoted string that merely looks like an enum (`'.USERDEFINED.'`) now survives, exactly matching the Rust server path's `AttributeValue::String` / `AttributeValue::Enum` split, while a bare `PredefinedType` enum landing on a fallback slot (e.g. IFC4X3 `IfcAlignment` attr 7) is still blanked.

- Updated dependencies [[`3441fb9`](https://github.com/LTplus-AG/ifc-lite/commit/3441fb9e902daea8ed7d6f1a692e75618bbecb7e), [`eb414a4`](https://github.com/LTplus-AG/ifc-lite/commit/eb414a4aa62f81434911df41a7b1d6ccf6f054c3)]:
  - @ifc-lite/data@2.8.0
  - @ifc-lite/wasm@4.1.1

## 3.10.0

### Minor Changes

- [#1793](https://github.com/LTplus-AG/ifc-lite/pull/1793) [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72) Thanks [@louistrue](https://github.com/louistrue)! - Render IFC4 `IfcImageTexture` surface textures from `.ifcZIP` containers ([#1781](https://github.com/LTplus-AG/ifc-lite/issues/1781)).

  - parser: new `unwrapIfcZipWithResources` surfaces sibling raster images (the files `IfcImageTexture.URLReference` points at) alongside the model entry, keyed by lowercased basename; `unwrapIfcZip` is unchanged.
  - geometry/wasm: `IfcImageTexture` now resolves to a lightweight reference (`textureId` = the `IfcSurfaceTexture` express id, URL, repeat flags) instead of being dropped — the host decodes the image once per id, so a 4096² JPEG shared by dozens of face sets is decoded and uploaded exactly once. `IfcIndexedTriangleTextureMap` with a null `TexCoordIndex` (the SketchUp IFC Manager export shape) now maps UVs 1:1 with the face set's coordinates per spec. Textured face sets on ORDINARY occurrences (direct `Body` items, not just type-product representation maps) now carry UVs + texture through the sub-mesh path, and blob/pixel texture decodes are Arc-shared instead of cloned per face set.
  - renderer: textured meshes with an external image reference render through the existing WebGPU textured pipeline via a refcounted shared-texture registry (one GPU texture per `textureId`, uploaded from the viewer-decoded `ImageBitmap`); per-mesh [#961](https://github.com/LTplus-AG/ifc-lite/issues/961) blob/pixel uploads are unchanged.
  - viewer: `.ifcZIP` loads decode sibling images with `createImageBitmap` and attach them to arriving meshes; textured models skip the binary geometry cache (which cannot persist textures yet) instead of silently losing textures on the second open.

- [#1762](https://github.com/LTplus-AG/ifc-lite/pull/1762) [`05c8bdf`](https://github.com/LTplus-AG/ifc-lite/commit/05c8bdf348c5afae8978293cd324d45104e24940) Thanks [@louistrue](https://github.com/louistrue)! - Material association hardening (follow-up to [#1755](https://github.com/LTplus-AG/ifc-lite/issues/1755)):

  - **Multiple `IfcRelAssociatesMaterial` per element** are no longer lost. New `resolveAllMaterialDefIds` / `extractAllMaterialsOnDemand` surface every association (relationship-graph backed, ordered by rel express id). The single-entry `onDemandMaterialMap` "primary" is now deterministic — the association with the LOWEST rel express id wins — and the viewer cache rebuild applies the same rule, so a cache load can no longer disagree with a fresh parse. Models where the old last-wins rule picked a later association may report a different primary material in single-value surfaces (MCP/CLI/SDK).
  - `buildMaterialUsageIndex` lists elements under EVERY associated material, so the By Material tab and per-material totals include secondary associations.
  - `extractMaterialPropertiesOnDemand` aggregates `Pset_Material*` across all associations instead of only the primary.
  - **IDS**: material facets now check every association — a requirement satisfied only by an element's second association no longer false-fails.
  - **Constituent-set fractions**: constituents without an authored `Fraction` receive an equal share of the unallocated remainder instead of weight 0, so they contribute to per-material quantity totals.

### Patch Changes

- [#1797](https://github.com/LTplus-AG/ifc-lite/pull/1797) [`6102a22`](https://github.com/LTplus-AG/ifc-lite/commit/6102a222a6a71afcdab89855f1dcfa9437d3994f) Thanks [@louistrue](https://github.com/louistrue)! - Fix `extractRootAttributesFromEntity` leaking STEP bare-enum tokens into string display attributes for types the schema registry doesn't recognise ([#1779](https://github.com/LTplus-AG/ifc-lite/issues/1779)). On the unknown-type fixed-index fallback, a PredefinedType enum landing on attribute 7 (e.g. IFC4X3 `IfcAlignment`) is stored by the extractor as a dotted string (`.USERDEFINED.`) and used to surface as the element's `Tag`. It's now rejected (rendered blank), mirroring the Rust server path — so the `Tag`, `Description`, and `ObjectType` list columns match across parse paths. Known types are unaffected (their schema indices point at genuine string slots).

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72), [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90)]:
  - @ifc-lite/wasm@4.1.0
  - @ifc-lite/data@2.7.0
  - @ifc-lite/ifcx@2.3.1

## 3.9.1

### Patch Changes

- [#1757](https://github.com/LTplus-AG/ifc-lite/pull/1757) [`7ef3622`](https://github.com/LTplus-AG/ifc-lite/commit/7ef36225d863ec64dfb254cf0767d4ab9d034849) Thanks [@louistrue](https://github.com/louistrue)! - Fix By Material tab / material totals missing materials associated to TYPE entities ([#1755](https://github.com/LTplus-AG/ifc-lite/issues/1755)). `buildMaterialUsageIndex` now expands `IfcRelAssociatesMaterial` targets that are type entities (e.g. `IfcDoorType`) to their occurrences via forward `IfcRelDefinesByType` edges, with occurrence-level associations taking precedence (IFC semantics) and no double counting. Previously the usage index keyed such materials to the type entity itself, which the viewer's By Material tree dropped via its geometry filter and the totals panel mis-attributed.

- [#1772](https://github.com/LTplus-AG/ifc-lite/pull/1772) [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7) Thanks [@louistrue](https://github.com/louistrue)! - Fix deterministic GlobalId first character and STEP header escape round-trip.

  `deterministicGlobalId` masked its first output character with the full 6-bit alphabet, but a valid 22-char IFC GlobalId encodes only 2 bits in its first character (128 = 2 + 21\*6). The id is now stamped from the hash's 128-bit state MSB-first exactly like `uuidToIfcGuid`'s compression, so it always decodes to a well-formed 128-bit UUID and re-encodes bit-exactly. This also fixes a severe entropy loss in the previous stamping: it read each state word's LOW 6 bits while evolving it with a 32-bit multiply (which never propagates high bits downward), leaving ~24 bits of effective entropy and real collisions at ~10k seeds; the full-state stamping is collision-free across 100k adversarial seeds.

  Header string round-trip no longer corrupts ISO-10303-21 escapes: `parseSourceHeader` now decodes `\X2\`, `\X\`, `\S\` and `\Px\` directives to real Unicode (via the canonical `decodeIfcString`) instead of leaving them for the writer's backslash-doubling escaper to mangle (`Tr\X2\00FC\X0\mpler` no longer becomes `Tr\\X2\\00FC\\X0\\mpler`), and collapses the `\\` escape to a single literal backslash first, so `C:\temp` is byte-stable across repeated write/read cycles instead of growing backslashes. The shared STEP string escaper (data) also collapses control characters to a space so a header/attribute value can never inject a physical line break.

- [#1773](https://github.com/LTplus-AG/ifc-lite/pull/1773) [`0d400ed`](https://github.com/LTplus-AG/ifc-lite/commit/0d400edd61a71108c2affd0923fb561affbfe9fe) Thanks [@louistrue](https://github.com/louistrue)! - Harden IFC string decoding, material-usage resolution, the worker scanner, and the binary cache.

  - encoding: `decodeIfcString` no longer throws a `RangeError` on a `\X4\` sequence whose 8-hex value exceeds the Unicode maximum (`0x10FFFF`); it now emits U+FFFD instead. The previous throw propagated uncaught through the columnar batch-name path and aborted the entire model load. Surrogate values in `\X4\` and lone surrogates in `\X2\` also decode to U+FFFD now (surrogate pairs split across `\X2\` groups still combine), matching the Rust decoder (`char::from_u32` / `String::from_utf16_lossy`) so both parse paths yield identical strings.
  - parser: `onDemandMaterialMap` is now list-valued, so a second `IfcRelAssociatesMaterial` targeting the same element is preserved instead of last-wins overwritten. `buildMaterialUsageIndex` gains a relationship-graph fallback for server-loaded stores: it works on the real server store shape (empty `source` buffer, facade relationship graph with closure-only accessors), with `collectMaterialLeaves` surfacing each definition as one opaque full-weight leaf when no source is available. An empty index built from a store with no material inputs at all is no longer memoised (so a later-populated store can rebuild). `IfcMaterialConstituent` weights now always sum to 1: siblings without an explicit `Fraction` share the remainder instead of collapsing to weight 0, sets where explicit fractions already fill the whole are renormalised (`{1.0, unset}` -> 2/3, 1/3 rather than 1.5x totals), and non-finite or non-positive fractions/layer thicknesses are treated as unset.
  - parser: the inline worker scanner's type-name cache now byte-verifies on a hit (matching `tokenizer.ts`), so a 32-bit hash collision can no longer alias two distinct type names on the default scan path.
  - parser: batch GlobalId+Name extraction now collapses STEP doubled single-quotes (`''` -> `'`), matching `EntityExtractor`, so names like `John''s Wall` render correctly.
  - cache: the writer no longer sets the dead `HasSpatial` header flag (no Spatial section is written or read), and the string-table read path preserves positions via `StringTable.fromArray` instead of re-interning (which deduped, shifting later indices when a duplicate was present). On-disk format is unchanged.

- Updated dependencies [[`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`0d400ed`](https://github.com/LTplus-AG/ifc-lite/commit/0d400edd61a71108c2affd0923fb561affbfe9fe), [`2d2a2fb`](https://github.com/LTplus-AG/ifc-lite/commit/2d2a2fb672bba182bc57e3f59c2da4909583fa49), [`564a800`](https://github.com/LTplus-AG/ifc-lite/commit/564a800e997322d863aac84127497ef4f8310ac3), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`2cd5f43`](https://github.com/LTplus-AG/ifc-lite/commit/2cd5f439d202894fde34961cc4b3bfbe9ad2d140)]:
  - @ifc-lite/data@2.6.0
  - @ifc-lite/encoding@1.14.11
  - @ifc-lite/wasm@4.0.1

## 3.9.0

### Minor Changes

- [#1748](https://github.com/LTplus-AG/ifc-lite/pull/1748) [`ae6079f`](https://github.com/LTplus-AG/ifc-lite/commit/ae6079f0d2d8a3dbc923dfd468817c7f3e2f9b4a) Thanks [@louistrue](https://github.com/louistrue)! - Lists/Schedules now resolve Type-level properties and quantities on instance rows ([#1745](https://github.com/LTplus-AG/ifc-lite/issues/1745)). A column mapped to a pset/qto that lives on an element's `IfcTypeProduct` (via `IfcRelDefinesByType`) — e.g. `Pset_WallCommon.FireRating` or `Qto_WallBaseQuantities.Width` defined once on `IfcWallType` — now falls back to the type when the instance has no local value, so it no longer renders a blank cell. Instance-level values still take precedence, and the same fallback applies to list filter conditions.

  `@ifc-lite/parser` gains `extractTypeQuantitiesOnDemand` (and the `extractQsetsFromIds` helper) mirroring the existing `extractTypePropertiesOnDemand`. `@ifc-lite/lists` gains optional `getTypePropertySets` / `getTypeQuantitySets` accessors on `ListDataProvider`; providers that don't implement them keep their previous behaviour (no fallback).

## 3.8.5

### Patch Changes

- Updated dependencies [[`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`8f3fafd`](https://github.com/LTplus-AG/ifc-lite/commit/8f3fafd7cc777e60cdc006956f8336680723c440), [`a2c31a1`](https://github.com/LTplus-AG/ifc-lite/commit/a2c31a185e868d15183df8360badb001789bd978), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486)]:
  - @ifc-lite/ifcx@2.3.0
  - @ifc-lite/wasm@4.0.0

## 3.8.4

### Patch Changes

- [#1700](https://github.com/LTplus-AG/ifc-lite/pull/1700) [`422d47d`](https://github.com/LTplus-AG/ifc-lite/commit/422d47dde37c7168ce4a547fc0a4f966649c1762) Thanks [@louistrue](https://github.com/louistrue)! - Harden the immediate-Container spatial level ([#1591](https://github.com/LTplus-AG/ifc-lite/issues/1591) follow-up):

  - The spatial hierarchy now records an aggregated-descendant containment walk for ANY spatial container node, not just storeys, via a new optional `SpatialHierarchy.elementToContainer` map (also carried across data-store transport). A part nested through an IfcElementAssembly under an IfcBridgePart / IfcRoadPart / IfcSpatialZone now resolves that container instead of a blank cell. Storey-only `elementToStorey` semantics are unchanged.
  - The list engine matches the spatial level string case-insensitively, so a hand-edited / imported list carrying `container` resolves the Container level rather than silently falling back to the storey name. An empty or unrecognised level still defaults to Storey.

- Updated dependencies [[`422d47d`](https://github.com/LTplus-AG/ifc-lite/commit/422d47dde37c7168ce4a547fc0a4f966649c1762)]:
  - @ifc-lite/data@2.5.3

## 3.8.3

### Patch Changes

- [#1699](https://github.com/LTplus-AG/ifc-lite/pull/1699) [`ec53138`](https://github.com/LTplus-AG/ifc-lite/commit/ec53138f252578253b55e1caf28a23dc9cc61de9) Thanks [@louistrue](https://github.com/louistrue)! - IFC5 system membership reaches the viewer's Groups tab: the ifcx composer now
  emits AssignsToGroup relationship edges from the `bsi::ifc::system::partofsystem`
  attribute (group -> member, matching STEP direction), and the on-demand group
  member/relationship extractors fall back to the EntityTable when a store has no
  STEP byte-span index (IFCX stores ingest with an empty entityIndex.byId).
- Updated dependencies [[`c953b98`](https://github.com/LTplus-AG/ifc-lite/commit/c953b9835bdcd59398d57f800721ab8c9b09753a), [`ec53138`](https://github.com/LTplus-AG/ifc-lite/commit/ec53138f252578253b55e1caf28a23dc9cc61de9)]:
  - @ifc-lite/wasm@3.0.15
  - @ifc-lite/ifcx@2.2.3

## 3.8.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- [#1680](https://github.com/LTplus-AG/ifc-lite/pull/1680) [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243) Thanks [@louistrue](https://github.com/louistrue)! - Harden huge-file loads against stale deployments and the wasm32 ceiling. (1) A geometry or pre-pass worker whose SCRIPT fails to load (a redeploy rotated the hashed asset; the 404 is served as text/plain and the browser blocks the worker with an empty-message onerror) now dispatches the existing version-skew recovery event so the viewer reloads once onto the current deployment, instead of dying with "Pre-pass worker failed: undefined". (2) The parser skips the byte-level WASM entity scan for sources over 2.5GB: the buffer copy plus entity index cannot fit in wasm32's 4GB address space, so the scan always trapped with `unreachable executed` before the JS tokeniser fallback ran anyway.

- Updated dependencies [[`41794cd`](https://github.com/LTplus-AG/ifc-lite/commit/41794cde27d31904773bf2042eb0a0331aadf770), [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`633882f`](https://github.com/LTplus-AG/ifc-lite/commit/633882fa15940f5faddb9dcb32031fcf3f38e287), [`40ac0a8`](https://github.com/LTplus-AG/ifc-lite/commit/40ac0a85d5aaac1b6fed9ad96b3e2f9d0378d65b), [`47bf759`](https://github.com/LTplus-AG/ifc-lite/commit/47bf759b1b801d44f6a0ba7408f65d368096cb04)]:
  - @ifc-lite/wasm@3.0.14
  - @ifc-lite/data@2.5.2
  - @ifc-lite/encoding@1.14.10
  - @ifc-lite/ifcx@2.2.2

## 3.8.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39), [`84cd5aa`](https://github.com/LTplus-AG/ifc-lite/commit/84cd5aa3b59bfb5cb5599423f22406f56f3c0e6c), [`2c52076`](https://github.com/LTplus-AG/ifc-lite/commit/2c5207631c3dbc164ffde0147a3cd71104006d36), [`a90182b`](https://github.com/LTplus-AG/ifc-lite/commit/a90182bac110fdd4c15b8b51866e31deefc0378e)]:
  - @ifc-lite/data@2.5.1
  - @ifc-lite/encoding@1.14.9
  - @ifc-lite/ifcx@2.2.1
  - @ifc-lite/wasm@3.0.13

## 3.8.0

### Minor Changes

- [#1642](https://github.com/LTplus-AG/ifc-lite/pull/1642) [`d758460`](https://github.com/LTplus-AG/ifc-lite/commit/d758460dce1a564286a9af5579b0a2ba72dfa81d) Thanks [@louistrue](https://github.com/louistrue)! - Carry a spatial node's IFC `LongName` through the hierarchy so the spatial structure can show both the short code and the descriptive label, e.g. "01" + "Main Residence" (issue [#1634](https://github.com/LTplus-AG/ifc-lite/issues/1634)):

  - `@ifc-lite/data`: `SpatialNode` gains an optional `longName?: string` (the descriptive name, kept only when present and distinct from `name`). Additive and optional; existing consumers are unaffected.
  - `@ifc-lite/parser`: `SpatialHierarchyBuilder` now reads `LongName` off the source record by schema attribute _name_ and populates `SpatialNode.longName`. Resolving by name (not a fixed index) keeps it correct across the IfcRoot family, since `IfcProject` carries `LongName` at a different index than the `IfcSpatialStructureElement` subtypes; the lookup spans the bundled schema union (2X3 + 4 + 4X3) via the new `getAttributeNamesAcrossSchemas`, so IFC4.3 facility/infra containers (`IfcFacility`, `IfcBridge`, `IfcRoad`, …) outside the parser's IFC4 codegen pin resolve too. When `Name` is empty it falls back to `LongName` for the primary label. The source-less `buildFromCache` path leaves it undefined, exactly like storey elevation. `data-store-transport` serializes the new field so the worker→main transfer preserves it.
  - `@ifc-lite/ifcx`: the IFCX/IFC5 hierarchy builder populates `SpatialNode.longName` from `bsi::ifc::prop::LongName` for parity.

### Patch Changes

- Updated dependencies [[`729ea8b`](https://github.com/LTplus-AG/ifc-lite/commit/729ea8b75e60677d152c07438c29ede1b2d60a9d), [`a1748d1`](https://github.com/LTplus-AG/ifc-lite/commit/a1748d120fe3d33035db268131678a3a0ef74dde), [`d758460`](https://github.com/LTplus-AG/ifc-lite/commit/d758460dce1a564286a9af5579b0a2ba72dfa81d)]:
  - @ifc-lite/wasm@3.0.10
  - @ifc-lite/data@2.5.0
  - @ifc-lite/ifcx@2.2.0

## 3.7.0

### Minor Changes

- [#1580](https://github.com/LTplus-AG/ifc-lite/pull/1580) [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47) Thanks [@louistrue](https://github.com/louistrue)! - New `@ifc-lite/parser` exports resolve a file's declared `IfcUnitAssignment` into per-unit-type display symbols + SI scale factors, and map a property's IFC measure value type onto the unit it's shown in (issue [#1573](https://github.com/LTplus-AG/ifc-lite/issues/1573)):

  - `extractProjectUnits(source, entityIndex) -> ProjectUnits` — reads `IfcSIUnit` (with prefixes), `IfcDerivedUnit` (composed, e.g. `m³/s`), `IfcConversionBasedUnit` (°, ft, ...) and `IfcMonetaryUnit` from `IFCPROJECT.UnitsInContext`. Never throws: an absent/malformed assignment yields an empty `ProjectUnits` (every measure falls back to its SI default symbol).
  - `ProjectUnits.unitForMeasure(measureType)` / `.resolvedForUnitType(unitType)` / `.monetary()` — the per-measure and per-unit-type display resolvers.
  - `measureUnit(measureType) -> MeasureUnit | undefined` — maps an IFC measure value type name (e.g. `"IFCVOLUMETRICFLOWRATEMEASURE"`) to its unit-type token, or `{kind: 'monetary'}` / `{kind: 'dimensionless'}` for currency and unit-less measures.
  - `ResolvedUnit` (`{symbol, siScale}`) and `MeasureUnit` types.

  The viewer uses this to show property/quantity values with the file's actual declared unit instead of always assuming SI, and (issue [#1573](https://github.com/LTplus-AG/ifc-lite/issues/1573) proposal 2) to power a non-destructive per-unit-type display-unit converter. The implementation is pinned to shared parity test vectors against the Rust mirror in `rust/core/src/project_units/` (`packages/parser/src/project-units.parity.test.ts`), so the two can't drift.

### Patch Changes

- Updated dependencies [[`1d53646`](https://github.com/LTplus-AG/ifc-lite/commit/1d536460663b8ce607fb648ab2e996ac445ff651), [`fcbb667`](https://github.com/LTplus-AG/ifc-lite/commit/fcbb6679dd752f5b8be670c6a9e2d3fdc0b57e3d), [`7c65f23`](https://github.com/LTplus-AG/ifc-lite/commit/7c65f232952dcf0c1f7f6ebee3605fd556323035), [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47)]:
  - @ifc-lite/wasm@3.0.5
  - @ifc-lite/data@2.4.0

## 3.6.0

### Minor Changes

- [#1497](https://github.com/LTplus-AG/ifc-lite/pull/1497) [`d7a3205`](https://github.com/LTplus-AG/ifc-lite/commit/d7a3205524e023f936b29ee1bc113d1d10e3b0b1) Thanks [@Blogbotana](https://github.com/Blogbotana)! - feat(parser): support opening `.ifcZIP` containers (issue [#1494](https://github.com/LTplus-AG/ifc-lite/issues/1494))

  The buildingSMART IFC container format — a zip archive wrapping a single
  `.ifc`/`.ifcxml` file — is now unwrapped transparently. New `@ifc-lite/parser`
  exports:

  - `isZipBuffer(buffer)` — cheap magic-byte check.
  - `unwrapIfcZip(buffer)` — returns the model file's bytes if `buffer` is a
    zip container, or `buffer` unchanged otherwise (safe to call
    unconditionally on every load). Throws if the archive has zero or more
    than one `.ifc`/`.ifcxml` entry rather than guessing which to load, or if
    the entry's declared uncompressed size exceeds 4 GiB (a zip-bomb guard,
    checked from the zip central directory — no decompression needed to check).
  - `unwrapIfcZipView(view)` — same contract for a Node `Buffer`/`Uint8Array`.

  `parseAuto` calls it automatically. The CLI and MCP loaders (`loadIfcFile`,
  `loadIfcModel`) unwrap before their STEP-signature check, so `ifc-lite info
model.ifcZIP` and MCP's `model_load` just work. The viewer's file picker and
  drag-and-drop now accept `.ifczip` alongside `.ifc`/`.ifcx`/`.glb`.

  The hosted Rust parsing server (`apps/server`) unwraps `.ifcZIP` too, in its
  multipart `extract_file` path (alongside the existing gzip handling), so an
  uploaded container is decompressed server-side before parsing and the viewer's
  multi-core server fast-path works for zipped uploads. It applies the same
  single-`.ifc`/`.ifcxml`-entry rule and bounds the decompressed size against the
  server's max-file-size ceiling (zip-bomb guard).

  Referenced resources inside the container (textures, documents) are not
  extracted in this pass — only the model file's bytes.

### Patch Changes

- Updated dependencies [[`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db)]:
  - @ifc-lite/wasm@3.0.4

## 3.5.2

### Patch Changes

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`796f50a`](https://github.com/LTplus-AG/ifc-lite/commit/796f50a3b0072dd2c07b60ef84e3f1d2996444e2), [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229), [`a46dcdf`](https://github.com/LTplus-AG/ifc-lite/commit/a46dcdf68d05e8cdec4199167647f2dfa3c62cb6), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`66f31ac`](https://github.com/LTplus-AG/ifc-lite/commit/66f31acb761209f7cf78e83ef01c02a1ec3dc13a), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`6a515ba`](https://github.com/LTplus-AG/ifc-lite/commit/6a515ba31bbe31bb6f018f7476cc9616e4691448), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/wasm@3.0.0
  - @ifc-lite/ifcx@2.1.6
  - @ifc-lite/data@2.3.0
  - @ifc-lite/encoding@1.14.8

## 3.5.1

### Patch Changes

- [#1423](https://github.com/LTplus-AG/ifc-lite/pull/1423) [`d567c4e`](https://github.com/LTplus-AG/ifc-lite/commit/d567c4eb55edf7f2e68f67709c3716cda0bf5360) Thanks [@louistrue](https://github.com/louistrue)! - perf(georef): memoize `extractGeoreferencingOnDemand` per store

  On models without an `IfcMapConversion`, the on-demand georeferencing extractor
  scans and decodes every `IfcPropertySet` from the source buffer to find
  `ePset_MapConversion` / `ePset_ProjectedCRS`. On property-set-heavy models that
  is tens of thousands of entity decodes per call, and the viewer invokes it on
  the render path (once per streamed geometry batch), so the cost compounded to
  O(batches x propertySets) and could stall large-model loads by an order of
  magnitude. The result is a pure function of the immutable source + entityIndex
  (georef edits are layered on top later in `getEffectiveGeoreference`), so the
  extraction is now memoized per store via a `WeakMap`, collapsing it to a single
  scan per model. Not-yet-loaded stores (missing source/entityIndex) are not
  cached, so a store that fills in later still recomputes.

## 3.5.0

### Minor Changes

- [#1388](https://github.com/LTplus-AG/ifc-lite/pull/1388) [`8a4ce69`](https://github.com/LTplus-AG/ifc-lite/commit/8a4ce694ea1d8c1b0f25310f8a1addb3ff649f14) Thanks [@mehmet-ylcnky](https://github.com/mehmet-ylcnky)! - Re-export EntityTable and SpatialHierarchy types from @ifc-lite/data, allowing consumers to import store types directly from @ifc-lite/parser.

## 3.4.1

### Patch Changes

- [#1404](https://github.com/LTplus-AG/ifc-lite/pull/1404) [`f746659`](https://github.com/LTplus-AG/ifc-lite/commit/f746659ada2c918d88ea8458240e5d91b3f348f4) Thanks [@louistrue](https://github.com/louistrue)! - Fix IFC2X3 `ePset_MapConversion` / `ePset_ProjectedCRS` georeferencing so the authored EPSG code is read (not a fallback `EPSG:4326`), and route those models into the Cesium / federation pipeline.

  IFC2X3 has no native `IfcMapConversion`/`IfcProjectedCRS`, so tools like `ifc-georeferencer` store georeferencing in property sets per the buildingSMART guide. Three bugs dropped these models to the legacy `IfcSite` lat/long (`EPSG:4326`), so two files differing only by CRS (`EPSG:7415` RD+NAP vs `EPSG:28992` RD) both displayed the same wrong CRS:

  - The pset-name match was case-sensitive (`ePSet_`/`EPset_`) and missed the real-world `ePset_` casing — now matched case-insensitively in both the TS (`extractGeoreferencing`) and Rust (`GeoRefExtractor`) extractors.
  - The ePSet path never read `ePset_ProjectedCRS.Name` (nor `MapConversion.TargetCRS`), so the EPSG code was discarded — now surfaced, with typed `IFCLABEL(...)`/`IFCLENGTHMEASURE(...)` values unwrapped.
  - The viewer's on-demand extractor never loaded the property sets at all — now pulls in the georef ePSets + their values (only when no `IfcMapConversion` exists, deferred-atom safe).

  The viewer's Cesium/federation gate accepts the `ePSetMapConversion` source, and ePSet offsets are scaled by the project length unit (millimetres for these files) so the model reprojects to the correct location instead of ~1000× out of range. The offline reproject fallback for the compound `EPSG:7415` (datum reported as `RD`) now carries the Kadaster `+towgs84` shift.

- Updated dependencies [[`f746659`](https://github.com/LTplus-AG/ifc-lite/commit/f746659ada2c918d88ea8458240e5d91b3f348f4)]:
  - @ifc-lite/wasm@2.13.4

## 3.4.0

### Minor Changes

- [#1347](https://github.com/LTplus-AG/ifc-lite/pull/1347) [`297ae7b`](https://github.com/LTplus-AG/ifc-lite/commit/297ae7bc232519fe06a25d6ea20f39290e8a7ed2) Thanks [@louistrue](https://github.com/louistrue)! - `SpatialHierarchyBuilder` is now the single source for spatial-hierarchy construction. Added `buildFromCache(entities, relationships)` for cache restores (no source buffer, so storey elevations stay empty and `getStoreyByElevation` returns null), alongside the existing `build(...)` for fresh parses. Both entry points share one `buildNode`, so they can no longer drift: the fresh path now also applies the aggregate-descendant storey mapping (an `IfcBuildingElementPart` under an `IfcWall` resolves to that wall's storey), and the cache path now also has the cyclic-`IfcRelAggregates` guard. The viewer's duplicate `rebuildSpatialHierarchy` becomes a thin wrapper over `buildFromCache`.

### Patch Changes

- Updated dependencies [[`c7c58c0`](https://github.com/LTplus-AG/ifc-lite/commit/c7c58c09e40fe40be5cc14cadf95beac18130ea5), [`18187fa`](https://github.com/LTplus-AG/ifc-lite/commit/18187facd6fa6fec15a23ef5e3263353730c5d8b)]:
  - @ifc-lite/wasm@2.13.2

## 3.3.2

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

- Updated dependencies [[`df607ef`](https://github.com/LTplus-AG/ifc-lite/commit/df607effd3a4cf2e0fb2898e14cb385df6d8e8d0)]:
  - @ifc-lite/wasm@2.11.1

## 3.3.1

### Patch Changes

- [#1190](https://github.com/LTplus-AG/ifc-lite/pull/1190) [`d5aa38d`](https://github.com/LTplus-AG/ifc-lite/commit/d5aa38db57e90ecd69512cfad426a902a0eccebf) Thanks [@louistrue](https://github.com/louistrue)! - Recover from transient WASM engine-load failures and humanise the error.

  When the `ifc-lite_bg.wasm` binary fails to download (non-OK HTTP status, a cold
  CDN edge, a mid-deploy race, or a blocking proxy/antivirus), wasm-bindgen's
  streaming loader rethrows a cryptic `Failed to execute 'compile' on
'WebAssembly': HTTP status code is not ok`. The geometry and parser workers now
  retry `init()` once on such fetch/HTTP-shaped failures, and the viewer maps the
  failure to actionable guidance ("reload the page") instead of surfacing the raw
  TypeError. Captured exceptions are tagged with a stable `error_kind` for triage.

## 3.3.0

### Minor Changes

- [#1143](https://github.com/LTplus-AG/ifc-lite/pull/1143) [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278) Thanks [@louistrue](https://github.com/louistrue)! - Preserve source IFC HEADER fields on round-trip export. Re-exporting an
  imported file previously regenerated a fresh ifc-lite header, silently dropping
  the source `FILE_DESCRIPTION` items (any `ViewDefinition [...]` label and vendor
  identifier / coordinate-reference strings) and flattening the exact
  `FILE_SCHEMA` token (e.g. `IFC4X3_ADD2` → `IFC4X3`, which some toolchains
  reject).

  The parser now captures the verbatim HEADER onto a new
  `IfcDataStore.sourceHeader` (`IfcSourceHeader`, exported from `@ifc-lite/data`;
  parser also exports `parseSourceHeader`), threaded through the worker transport.
  `StepExporter` reproduces the source `FILE_DESCRIPTION` items and the exact
  `FILE_SCHEMA` token when not converting schemas, falling back to parsing the
  source bytes for cache-restored stores. Provenance stays honest:
  `preprocessor_version` is set to `ifc-lite` while the source authoring tool is
  kept as `originating_system`, and when mutations exist exactly one
  `Re-exported by ifc-lite, N modification(s)` item is appended without removing
  the source items. `generateHeader` now accepts description/author/organization
  arrays plus a free-form schema token and STEP-escapes all fields; it also emits
  a properly parenthesised `FILE_DESCRIPTION` list (the prior single-string form
  was malformed STEP). Created-from-scratch (`IfcCreator`) and federated/merged
  exports are unaffected — they keep their own provenance headers by design.

### Patch Changes

- [#1151](https://github.com/LTplus-AG/ifc-lite/pull/1151) [`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d) Thanks [@louistrue](https://github.com/louistrue)! - De-duplicate the STEP serializer into a single source of truth. The
  schema-agnostic STEP serialization logic (`serializeValue`, `generateHeader`,
  `parseStepValue`, `ref`/`enumVal`/`isEntityRef`/`isEnumValue`, and the
  registry-injected `toStepLineWithRegistry` / `generateStepFileWithRegistry`)
  previously existed as four hand-synced copies — the codegen template plus three
  generated `serializers.ts` files — which had already silently drifted (the
  runtime copy carried a `?? []` hardening the template lacked). It now lives once
  in `@ifc-lite/data`; the per-schema bundles (parser runtime + codegen outputs)
  are thin re-exports that only bind their own `SCHEMA_REGISTRY` to the
  registry-coupled helpers, so the copies can never diverge again. A codegen test
  asserts the generated bundle stays a thin re-export rather than re-inlining
  logic.

  Also fixes the broken `generate:ifc4` script (it pointed at a non-existent
  `schemas/IFC4.exp`; the real file is `schemas/IFC4_ADD2_TC1.exp`). No public
  behaviour change: `@ifc-lite/parser` re-exports the same serializer symbols as
  before; `@ifc-lite/data` gains the shared primitives; `@ifc-lite/codegen` now
  declares `@ifc-lite/data` as a dependency since the generated bundle imports it.

- [#1145](https://github.com/LTplus-AG/ifc-lite/pull/1145) [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3) Thanks [@louistrue](https://github.com/louistrue)! - Resolve names for IfcGroup-family entities and make zones/systems listable ([#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075) follow-up).

  `IfcZone`, `IfcGroup`, `IfcSystem` and `IfcDistributionSystem` are not `IfcProduct` subtypes, so the columnar parser categorised them as `CAT_SKIP` and never added them to the `EntityTable`. As a result `getName()` returned `''` (the UI showed "Group #<id>"), `getByType()` could not find them (so they were absent from lists), and the "By Zone" lens fell back to an arbitrary first group because `getTypeName()` returned `Unknown`. `IfcSpatialZone` was in the table but its `Name` was never extracted.

  This routes the group family into the `EntityTable` with `Name` (falling back to `LongName` for systems/zones that leave `Name` empty) plus `Description` and `ObjectType` (the system designation), and extracts names for the previously-unnamed "other relevant" products (including `IfcSpatialZone`). New `IfcSystem` / `IfcDistributionSystem` `IfcTypeEnum` entries make systems addressable by `getByType`. Zones, spatial zones and systems are now selectable in the list builder and ship a "Zones & Systems" preset, the relationship card and "By Zone" lens legend show real names (with an `ObjectType` fallback for unnamed systems), and selecting a group surfaces its attributes.

  The cache `FORMAT_VERSION` is bumped (6 → 7) so models cached before the fix re-parse and pick up the resolved names.

- Updated dependencies [[`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d), [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278), [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3)]:
  - @ifc-lite/data@2.1.0

## 3.2.0

### Minor Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing TS↔Rust parity (alignment audit phase 1):

  - `@ifc-lite/parser`: `extractGeoreferencing` gains the IFC2x3 `ePSet_MapConversion` fallback with the same precedence as the Rust extractor (`IfcMapConversion` → ePSet → legacy `IfcSite` lat/long); `GeoreferenceInfo.source` union widens to include `'ePSetMapConversion'`.
  - `@ifc-lite/server-client`: `Georeferencing` gains optional `crs_description`, `map_zone`, `map_unit`, `map_unit_scale`, and `source` fields — the server now reports MapUnit-scaled conversions (e.g. 0.001 for millimetre-based files), picks the FIRST authored `IfcMapConversion` like the browser parser, normalises non-unit X-axis directions so `transform_matrix` agrees with `rotation_degrees`, and recognises site-only models via the `IfcSite.RefLatitude/RefLongitude` fallback.

- [#1076](https://github.com/LTplus-AG/ifc-lite/pull/1076) [`da1999f`](https://github.com/LTplus-AG/ifc-lite/commit/da1999fc6e482fa3d668b9aa98a840d2bb838112) Thanks [@louistrue](https://github.com/louistrue)! - Add `createSyntheticDataStore()` — a typed factory for building a fully-typed
  `IfcDataStore` for synthetic / non-STEP models (GLB meshes, point-cloud scans).
  It assembles real `@ifc-lite/data` tables (empty, or a single synthetic entity
  row) and wires the lazy `getEntity` / `getEntitiesByType` / `getProperties` /
  `getQuantities` accessors through `attachDataStoreAccessors`, the same single
  source of truth the columnar parse / worker transport / cache restore use.

  The viewer's GLB (`createMinimalGlbDataStore`) and LAS/LAZ point-cloud
  (`emptyDataStore`) ingest paths now build their synthetic stores through this
  factory instead of whole-object `as unknown as IfcDataStore` casts. Those casts
  silently dropped the `IfcStoreBase` accessors, so a future required
  `IfcDataStore` member stayed green at the cast site and threw
  `TypeError: store.getProperties is not a function` at runtime on the
  GLB / point-cloud ingest flow (same crash class as [#950](https://github.com/LTplus-AG/ifc-lite/issues/950)). The contract is now
  compiler-enforced for these synthetic stores.

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Client/server alignment fixes:

  - `@ifc-lite/create`: `IfcCreator` now generates spec-valid 128-bit GlobalIds via the canonical `@ifc-lite/encoding` encoder (previously ~94% of generated ids failed `isValidIfcGuid` and silently changed identity on guid→uuid→guid round-trips, e.g. in BCF).
  - `@ifc-lite/export`: schema-downgrade `IFCPROXY` placeholders now carry spec-valid GlobalIds instead of synthetic `PROXY_…` markers.
  - `@ifc-lite/parser`: `extractLengthUnitScale` now mirrors the canonical Rust extractor when an `IfcMeasureWithUnit` ValueComponent is unreadable — defaults the value to 1.0 and still applies the UnitComponent SI-prefix instead of falling through to metres (property scaling can no longer desync from geometry scaling).
  - `@ifc-lite/geometry`: removed the dead legacy worker protocol (`process`/`prepass`/`prepass-fast` messages) — the streaming protocol (`stream-start`/`stream-chunk`/`stream-end` + `prepass-streaming`) is the only path; the wasm `buildPrePassFast` export is gone. Streaming pre-pass loads now apply aggregate void propagation (window/door cuts on aggregated parts) in parity with one-shot loads and the server.
  - `@ifc-lite/server-client`: `ProcessingStats` gains optional `total_csg_failures` / `products_with_failures` fields — the server now reports the same CSG failure diagnostics the browser console shows.

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Client surface alignment (audit follow-ups):

  - `@ifc-lite/server-client`: `ServerConfig.token` sends `Authorization: Bearer` on every request (servers running `IFC_SERVER_API_TOKEN` were unreachable from the TS client); the `ParseResponse` / `ProcessingStats` / `MeshData` mirrors gain the optional fields the Rust server actually serves (`mesh_coordinate_space`, transforms, scan/lookup/preprocess timings, mesh metadata).
  - `@ifc-lite/geometry`: the worker-pool converter now carries `shadingColor` across the worker boundary — GLB "Shading" export no longer degrades on the default (parallel) load path; dead legacy wasm bindings removed (`IfcAPI.parse`, `parseStreaming`, `scanRelevantEntitiesFastBytes`, `MeshCollection.localToWorld`).
  - `@ifc-lite/export`: `assembleStepBytes` deduplicated into `step-serialization` (was copied byte-for-byte in the STEP and merged exporters).

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe)]:
  - @ifc-lite/data@2.0.3

## 3.1.3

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

## 3.1.2

### Patch Changes

- [#1048](https://github.com/LTplus-AG/ifc-lite/pull/1048) [`f4ad10f`](https://github.com/LTplus-AG/ifc-lite/commit/f4ad10f2fef12e720b0966060a928d0a4e2b32b1) Thanks [@louistrue](https://github.com/louistrue)! - fix(georef): apply IfcMapConversion.Scale to the height axis. Per IFC4x3,
  the map conversion scale applies equally to x, y and z, but
  computeTransformMatrix and transformToLocal left z unscaled — models whose
  source and map coordinate systems use different units placed geometry at
  the wrong elevation. (Same fix applied to the Rust GeoReference
  local_to_map/map_to_local/to_matrix, released with the crates.)
- Updated dependencies [[`71c3e92`](https://github.com/LTplus-AG/ifc-lite/commit/71c3e92bae778fe7e5c34d9fcce5abfbd4f3ede5), [`c003017`](https://github.com/LTplus-AG/ifc-lite/commit/c0030175e82f194183b60492c1de34eca6b5d691)]:
  - @ifc-lite/ifcx@2.1.5
  - @ifc-lite/wasm@2.6.0

## 3.1.1

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/data@2.0.2
  - @ifc-lite/encoding@1.14.7
  - @ifc-lite/ifcx@2.1.4
  - @ifc-lite/wasm@2.5.1

## 3.1.0

### Minor Changes

- [#980](https://github.com/LTplus-AG/ifc-lite/pull/980) [`b33e1f7`](https://github.com/LTplus-AG/ifc-lite/commit/b33e1f7c4706fe4b0d850d3da782ea84267dd525) Thanks [@louistrue](https://github.com/louistrue)! - Add `attachDataStoreAccessors(store)`, the single home for wiring an `IfcDataStore`'s lazy `getEntity` / `getEntitiesByType` / `getProperties` / `getQuantities` accessors. The fresh-parse worker→main transport path now uses it instead of duplicating the wiring inline.

  This fixes a crash when querying a model loaded from the on-disk cache: the cache format only serialises data, so a restored store was missing these accessor methods, and opening the Properties panel for a cached entity threw `store.getEntity is not a function` (the viewer's cache-restore path now calls `attachDataStoreAccessors`).

- [#982](https://github.com/LTplus-AG/ifc-lite/pull/982) [`ca293ed`](https://github.com/LTplus-AG/ifc-lite/commit/ca293ed7080495b29dd555b191ae0095ff267e4b) Thanks [@louistrue](https://github.com/louistrue)! - feat(materials): expose material property sets and a Materials inspector tab

  Material property sets attached to an `IfcMaterial` via `IfcMaterialProperties`
  (e.g. `Pset_MaterialConcrete`) are now resolved and shown:

  - **On the selected object** — a "Material Properties" group in the inspector,
    resolved through the element's material association (fanning a layer / profile /
    constituent set out to each member material), mirroring how type psets surface
    on an occurrence.
  - **A new "Materials" hierarchy tab** — lists every base material; selecting one
    isolates its elements and shows the material's own psets plus quantities
    (volume / area / weight) aggregated across all using elements, apportioned by
    each element's material share (layer thickness / constituent fraction).

  New parser exports: `extractMaterialPropertiesOnDemand`,
  `extractMaterialPropertiesForMaterialId`, `buildMaterialUsageIndex`,
  `collectMaterialLeaves`, `resolveMaterialDefId`, `getMaterialDisplay`, and the
  `MaterialPsetGroup` / `MaterialLeaf` / `MaterialUsage` types.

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

- Updated dependencies [[`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`90060b7`](https://github.com/LTplus-AG/ifc-lite/commit/90060b7eaad7a07bdab13907c1b52bb24fbc8597)]:
  - @ifc-lite/data@2.0.1
  - @ifc-lite/ifcx@2.1.3
  - @ifc-lite/wasm@2.3.0

## 3.0.0

### Major Changes

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Remove unused public exports that had zero consumers anywhere in the monorepo (coordinated breaking change). Each was verified against internal code, the other apps, the examples, the scaffolding templates, and the docs before removal.

  - **@ifc-lite/geometry**: drop `LODGenerator` / `LODConfig` / `LODMesh` (`lod.ts`), `DEFAULT_MATERIALS` / `getDefaultColor` / `getDefaultMaterialColor` / `MaterialColor` (`default-materials.ts`), and `calculateDynamicBatchSize`.
  - **@ifc-lite/parser**: drop `StyleExtractor` (and its `IFCMaterial` / `StyleMapping` types) and `OpfsSourceBuffer`.
  - **@ifc-lite/data**: drop `isBuildingLikeSpatialTypeName` — the enum-based `isBuildingLikeSpatialType` and the other spatial-type predicates stay.
  - **@ifc-lite/extensions**: drop `slugify` and `suggestedExtensionId`; the sibling id helpers (`suggestedCommandId`, `flavorImportedId`, `flavorMergedId`, `DEFAULT_FLAVOR_ID`) are retained.
  - **@ifc-lite/wasm**: drop the debug-only `debugProcessEntity953` / `debugProcessFirstWall` methods and the never-wired `scanEntityIndexShard` (Path C sharded-scan) export.

  Also removes the dead `ifc-lite-engine` crate (no workspace dependents) and the no-op `serde` feature on `ifc-lite-core` (it gated no code).

### Patch Changes

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Centralize IFC STEP entity scan selection behind a typed scanner helper, remove the unused duplicate `parseEntityOnDemand` implementation, keep the legacy `parse()` adapter on the shared scan path, route LOD exports through shared/adaptive ingestion paths, persist cache entity-index columns to avoid cache reload rescans, and update public docs away from legacy sync parse/geometry paths.

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/wasm@2.0.0
  - @ifc-lite/data@2.0.0
  - @ifc-lite/ifcx@2.1.2

## 2.4.2

### Patch Changes

- [#834](https://github.com/LTplus-AG/ifc-lite/pull/834) [`bdb9978`](https://github.com/LTplus-AG/ifc-lite/commit/bdb997842fe38627fefbcddf250fc0136289bc84) Thanks [@louistrue](https://github.com/louistrue)! - Three IFC geometry fixes plus a Dutch / metric-export properties-panel fix.

  - **[#820](https://github.com/LTplus-AG/ifc-lite/issues/820) — `IfcTrimmedCurve` parameter values now respect `PLANEANGLEUNIT`.**
    `process_trimmed_conic` previously called `.to_radians()` unconditionally,
    silently shrinking a 240° arc to ~4° on files that declare
    `IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)` (e.g. the Renga-exported
    `RadianValuesOverPI.ifc` wall whose trim values are `5.7596`/`9.9484`
    radians). Added `extract_plane_angle_to_radians` to `ifc_lite_core::units`
    and a lazy lookup on `EntityDecoder` so the right scale (1.0 for RADIAN
    files, π/180 for DEGREE conversion-based units) is applied without
    per-call IFC scanning.

  - **[#821](https://github.com/LTplus-AG/ifc-lite/issues/821) — `IfcBooleanResult.DIFFERENCE` falls back to the un-cut host when
    the subtract emits an empty mesh from a non-empty host.** Revit IFC2x3
    exports (e.g. `TallBuilding.ifc`) sometimes author top-trim
    `IfcPolygonalBoundedHalfSpace` planes that land exactly on the wall's top
    with `AgreementFlag = .T.`, making the spec-strict half-space material
    region exactly cover the wall body — the strict subtract returns nothing
    and the wall vanishes. Production viewers (BIMVision, IfcOpenShell) revert
    to the host in this case; the processor now does the same and records the
    loss as `BoolFailureReason::DifferenceEmptiedHost` so it surfaces in CSG
    diagnostics rather than disappearing silently.

  - **[#819](https://github.com/LTplus-AG/ifc-lite/issues/819) — `IfcTriangulatedFaceSet` flat-shades by default.** Without
    per-vertex `Normals` the downstream normal accumulator was smooth-averaging
    face normals across every shared vertex, smearing crisp facet edges into
    muddy gradients on faceted geometry (visible on the
    `IFC4TessellationComplex.ifc` dome compared to BIMVision's flat-shaded
    render). The processor now duplicates vertices per-triangle and writes
    per-face normals, matching what `IfcPolygonalFaceSet` already does and
    the IfcOpenShell / web-ifc default.

  - **Layer thickness display in the properties panel** (`MaterialCard`)
    showed "60.0 m" for a 60 mm prefab slab on `LENGTHUNIT=MILLI.METRE`
    files. `material-resolver` now multiplies the raw `IfcMaterialLayer.LayerThickness`
    by `store.lengthUnitScale` before storing it, so `formatThickness` sees a
    proper metres value and reports "60.0 mm".

  Adds three regression tests pinned to fixtures under `tests/models/issues/`:

  - `issue_819_triangulated_normals.rs`
  - `issue_820_trimmed_curve_planeangleunit.rs`
  - `issue_821_difference_emptied_host.rs`

  Catalogue updated; fixtures will be uploaded to the `fixtures-v1` release.

- Updated dependencies [[`bdb9978`](https://github.com/LTplus-AG/ifc-lite/commit/bdb997842fe38627fefbcddf250fc0136289bc84), [`ee6dbae`](https://github.com/LTplus-AG/ifc-lite/commit/ee6dbaedcc205b08728fa3e235bc3028d32b65e3)]:
  - @ifc-lite/wasm@1.19.1

## 2.4.1

### Patch Changes

- [#658](https://github.com/louistrue/ifc-lite/pull/658) [`bfb5e1b`](https://github.com/louistrue/ifc-lite/commit/bfb5e1bdc917ab771de4540b6c5686b9fb0e5fa7) Thanks [@louistrue](https://github.com/louistrue)! - Restore IFC2X3 georeferencing extraction from legacy site locations and standard map conversion data so Cesium placement and inspector metadata stay available for older models.

## 2.4.0

### Minor Changes

- [#629](https://github.com/louistrue/ifc-lite/pull/629) [`2ab0e4c`](https://github.com/louistrue/ifc-lite/commit/2ab0e4c0eafc21feb22bfc7cd96c467b8b9ff599) Thanks [@louistrue](https://github.com/louistrue)! - **Parse IFC off the main thread.** The browser viewer now runs `IfcParser.parseColumnar`
  inside a dedicated `WorkerParser` worker that shares the source bytes via
  `SharedArrayBuffer` with the existing geometry workers. Parse and geometry
  streaming run in parallel without contending for main-thread time, cutting
  upload-to-interactive wall-clock by roughly 2× on medium-to-large files.

  New public APIs:

  - `@ifc-lite/parser`

    - `WorkerParser` (browser-only, exported from `@ifc-lite/parser/browser`)
    - `data-store-transport`: `toTransport(store)` / `fromTransport(payload, source)`
      plus the `DataStoreTransport` payload type. Lets any consumer ship a
      fully-typed `IfcDataStore` across a `postMessage` boundary with the
      typed-array buffers in the transfer list and closures rebuilt on receipt.

  - `@ifc-lite/data`

    - `entityTableFromColumns` / `entityTableToColumns`
    - `propertyTableFromColumns` / `propertyTableToColumns`
    - `quantityTableFromColumns` / `quantityTableToColumns`
    - `relationshipGraphFromColumns` / `relationshipGraphToColumns`
    - `relationshipEdgesFromColumns`, `relationshipGraphFromEdges`, `buildCSR`
    - `StringTable.fromArray(strings)`
    - `EntityTable.rawTypeName` is now exposed (optional column) so the
      unknown-type display fallback round-trips through column transports.

  - `@ifc-lite/geometry`

    - `processParallel(buffer, coordinator, sharedRtcOffset?, existingSab?, options?)`:
      `existingSab` lets the geometry workers reuse a SAB the caller already
      populated. The new fifth argument is `ProcessParallelOptions` with:
      - `onEntityIndex(ids, starts, lengths)`: invoked once the streaming
        pre-pass has built the entity index. Hosts forward the SAB-shared
        columns to `WorkerParser.setEntityIndex(...)` so the parser skips
        its own ~10 s WASM scan.
      - `useSingleController`: opt-in (off by default) to the experimental
        single-controller + wasm-bindgen-rayon path. See
        `docs/architecture/single-controller-rayon-design.md` §12 for the
        post-mortem on when this helps and when it regresses.
    - `GeometryProcessor.processParallel` and `processAdaptive` accept the
      same options to plumb them through.
    - `StreamingGeometryEvent` gains a `workerMemory` variant carrying
      per-worker WASM heap + mesh-byte counts for memory accounting.

  - `@ifc-lite/parser` (additions on top of the worker entry above)
    - `WorkerParser.setEntityIndex(ids, starts, lengths)`: hand a pre-built
      entity index to the worker's `IfcAPI`. Pairs with the geometry
      pre-pass's `onEntityIndex` callback above.
    - `WorkerParserOptions.waitForEntityIndex`: when true, the worker blocks
      its WASM scan until `setEntityIndex` arrives (60 s watchdog falls
      back to the regular scan if it never does).
    - `IfcParser.parseColumnar`: signature widened to accept
      `ArrayBuffer | SharedArrayBuffer` (was `ArrayBuffer`); the SAB-backed
      parser worker no longer needs an `as unknown as ArrayBuffer` cast.

  The viewer auto-falls back to the in-process `IfcParser` when
  `crossOriginIsolated` is `false` or the worker spawn throws, so behavior is
  unchanged in environments without SAB.

### Patch Changes

- Updated dependencies [[`8408c88`](https://github.com/louistrue/ifc-lite/commit/8408c88c4c0a1e848fade6c60474952eca1a4149), [`ba7553a`](https://github.com/louistrue/ifc-lite/commit/ba7553af693939896a840074999b5f6806a94815), [`2ab0e4c`](https://github.com/louistrue/ifc-lite/commit/2ab0e4c0eafc21feb22bfc7cd96c467b8b9ff599)]:
  - @ifc-lite/wasm@1.16.9
  - @ifc-lite/data@1.17.0
  - @ifc-lite/ifcx@2.1.1

## 2.3.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [[`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1), [`0b8c860`](https://github.com/louistrue/ifc-lite/commit/0b8c860d3e13c8b498c515854db74e0850ce59f1)]:
  - @ifc-lite/ifcx@2.1.0

## 2.2.0

### Minor Changes

- [#576](https://github.com/louistrue/ifc-lite/pull/576) [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742) Thanks [@louistrue](https://github.com/louistrue)! - Add IFC 4D / construction scheduling extractor (`extractScheduleOnDemand`).
  Parses `IfcTask`, `IfcTaskTime`, `IfcRelSequence`, `IfcRelAssignsToProcess`,
  `IfcRelAssignsToControl`, `IfcRelNests`, `IfcWorkSchedule`, `IfcWorkPlan`, and
  `IfcLagTime` from the source buffer and returns a normalized
  `ScheduleExtraction` — hierarchy, assigned products, typed dependency edges
  (FS/SS/FF/SF with `IfcLagTime` resolved to seconds), and work-schedule
  grouping — that UIs can drive a Gantt view and 4D animation from.

- [#576](https://github.com/louistrue/ifc-lite/pull/576) [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742) Thanks [@louistrue](https://github.com/louistrue)! - Add schedule-serializer + deterministic-GlobalId helpers.

  **`serializeScheduleToStep(extraction, options)`** emits a `ScheduleExtraction`
  back into IFC-STEP lines (`IfcWorkSchedule`, `IfcWorkPlan`, `IfcTask`,
  `IfcTaskTime`, `IfcRelNests`, `IfcRelSequence`, `IfcLagTime`,
  `IfcRelAssignsToControl`, `IfcRelAssignsToProcess`), resolving cross-entity
  references by expressId and reporting per-type line counts in `stats`.
  Pairs with the existing `extractScheduleOnDemand` to make schedule data
  fully round-trippable through a STEP export.

  **`deterministicGlobalId(seed)`** — 128-bit double-FNV-1a hash encoded as a
  22-char IFC GlobalId. Deterministic (same seed ⇒ same id), collision-safe
  across schedule-generation seeds, and exposed as a single source of truth
  for every caller that previously kept a private copy of the algorithm.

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

- [#578](https://github.com/louistrue/ifc-lite/pull/578) [`16d7a63`](https://github.com/louistrue/ifc-lite/commit/16d7a6361a78bb39a2bd61bba6990db5d3df0c04) Thanks [@louistrue](https://github.com/louistrue)! - Surface on-demand properties and quantities through the query API.

  `parseColumnar` intentionally leaves the pre-parsed `store.properties` / `store.quantities` tables empty and populates `onDemandPropertyMap` / `onDemandQuantityMap` instead, but `QueryResultEntity` only read from the empty pre-parsed tables. As a result `query.ofType(...).includeProperties().includeQuantities().execute()` always returned elements with empty `properties` / `quantities`, even when the IFC file contained them (issue #577).

  `loadPropertiesFromStore` / `loadQuantitiesFromStore` in `query-result-entity.ts` now fall back to `extractPropertiesOnDemand` / `extractQuantitiesOnDemand` when the pre-parsed tables are empty and the on-demand maps are present. This applies to the `properties` / `quantities` getters, the `loadProperties` / `loadQuantities` eager loaders, and the `getProperty()` accessor.

  Also normalizes untagged STEP enumeration tokens (`.T.` / `.F.` / `.U.` / `.X.`) emitted by some authoring tools in the `NominalValue` slot of `IfcPropertySingleValue`: `.T.` / `.F.` now decode to real JS booleans and `.U.` / `.X.` to a Logical `null`, matching the behavior of the conformant `IFCBOOLEAN(...)` / `IFCLOGICAL(...)` typed form.

## 2.1.9

### Patch Changes

- [#552](https://github.com/louistrue/ifc-lite/pull/552) [`aeb5edf`](https://github.com/louistrue/ifc-lite/commit/aeb5edf89605d103582f68866c92d69ef6cb4635) Thanks [@louistrue](https://github.com/louistrue)! - Fix `ERR_MODULE_NOT_FOUND` when the published packages are loaded by Node's native ESM resolver (SSR, serverless, Vitest Node mode, CI test runners, etc.).

  Several relative imports in the source omitted the `.js` extension. Under the old workspace `moduleResolution: "bundler"` TypeScript tolerated them and emitted the specifiers verbatim, so `dist/*.js` shipped extensionless relative imports. Bundlers (Vite/webpack/esbuild) resolved them transparently, but Node's native ESM resolver strictly requires the file extension and threw `ERR_MODULE_NOT_FOUND` — most visibly in `@ifc-lite/renderer`'s `dist/snap-detector.js` importing `./raycaster`.

  All offending relative imports have been rewritten to include explicit `.js` (or `/index.js` for directory imports), and every publishable package's TypeScript config now uses `module: "nodenext"` + `moduleResolution: "nodenext"` so the TypeScript compiler rejects extensionless relative imports at build time, preventing regressions. Every published package has been smoke-imported via `node --input-type=module` to verify the fix end-to-end.

## 2.1.8

### Patch Changes

- [#526](https://github.com/louistrue/ifc-lite/pull/526) [`cb59771`](https://github.com/louistrue/ifc-lite/commit/cb59771997e3837a511f584842bce98cd710864e) Thanks [@louistrue](https://github.com/louistrue)! - Fix parser entity index regression and remove debug console statements from production code.

## 2.1.7

### Patch Changes

- [#513](https://github.com/louistrue/ifc-lite/pull/513) [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162) Thanks [@louistrue](https://github.com/louistrue)! - Optimize memory usage by adding `CompactEntityIndexBuilder` for streaming entity index construction and `EntityTable.getTypeEnum()` for lightweight type lookups without full attribute extraction.

- Updated dependencies [[`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162)]:
  - @ifc-lite/data@1.15.2

## 2.1.6

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/data@1.15.1
  - @ifc-lite/encoding@1.14.6
  - @ifc-lite/ifcx@2.0.2

## 2.1.5

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7), [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/data@1.15.0
  - @ifc-lite/encoding@1.14.5

## 2.1.4

### Patch Changes

- [#432](https://github.com/louistrue/ifc-lite/pull/432) [`113bafc`](https://github.com/louistrue/ifc-lite/commit/113bafc07436c809a8cb24d8682cf63ae5ed99e9) Thanks [@louistrue](https://github.com/louistrue)! - Recognize IFC4.3 facility and facility-part spatial containers when building parser hierarchies so infrastructure models render a usable spatial tree.

- Updated dependencies [[`113bafc`](https://github.com/louistrue/ifc-lite/commit/113bafc07436c809a8cb24d8682cf63ae5ed99e9)]:
  - @ifc-lite/data@1.14.6

## 2.1.3

### Patch Changes

- [#411](https://github.com/louistrue/ifc-lite/pull/411) [`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515) Thanks [@louistrue](https://github.com/louistrue)! - Fix large model loading with streaming columnar parser, inline scan worker, and improved geometry bridge. Refactor relationship graph for better memory efficiency and add spatial index builder utilities.

- Updated dependencies [[`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515)]:
  - @ifc-lite/data@1.14.5

## 2.1.2

### Patch Changes

- [#372](https://github.com/louistrue/ifc-lite/pull/372) [`d2ebb34`](https://github.com/louistrue/ifc-lite/commit/d2ebb3457e261934df41c8f7f647531de6198078) Thanks [@louistrue](https://github.com/louistrue)! - Fix multiple CLI bugs and add new query features:

  **Bug fixes:**

  - **info/diff**: Resolve "Unknown" entity type spam by using IFC_ENTITY_NAMES map for UPPERCASE→PascalCase conversion
  - **loader**: Reject non-IFC files (missing ISO-10303-21 header) and empty files with clear error messages
  - **props**: Return proper error for nonexistent entity IDs instead of empty JSON structure
  - **bcf list**: Fix empty topics by adding Map serialization support to JSON output
  - **query --where**: Fix boolean property matching (IsExternal=true now works); error on malformed syntax instead of silently returning all results
  - **query --relationships**: Add structural relationship types (VoidsElement, FillsElement, ConnectsPathElements, AssignsToGroup, etc.) to parser; handle 1-to-1 relationships
  - **query --spatial**: Fall back to IfcBuilding containment when no IfcBuildingStorey exists
  - **eval**: Support const/let/var and multi-statement expressions (auto-wraps in async IIFE)
  - **model.active().schema**: Add `schema` alias so scripts can access schema version

  **New features:**

  - **query --where operators**: Support `!=`, `>`, `<`, `>=`, `<=`, `~` (contains) in addition to `=`
  - **query --sum**: Aggregate a quantity across matched entities with disambiguation warnings when similar quantities exist (e.g., `--sum GrossSideArea`)
  - **query --storey**: Filter entities by storey name (e.g., `--storey Erdgeschoss`)
  - **query --quantity-names**: List all available quantities per entity type with qset context, sample values, and ambiguity warnings — critical for LLM-driven quantity analysis
  - **query --group-by**: Pivot table grouped by type, material, or any property (e.g., `--group-by material`)
  - **query --spatial --summary**: Show element type counts per storey instead of listing every element
  - **eval**: Auto-return last expression value in multi-statement mode (no explicit `return` needed)
  - **validate**: Check quantity completeness — warns when building elements lack quantity sets
  - **--version**: Show version number in help output

- Updated dependencies [[`d2ebb34`](https://github.com/louistrue/ifc-lite/commit/d2ebb3457e261934df41c8f7f647531de6198078)]:
  - @ifc-lite/data@1.14.4

## 2.1.1

### Patch Changes

- [#368](https://github.com/louistrue/ifc-lite/pull/368) [`0f9d20c`](https://github.com/louistrue/ifc-lite/commit/0f9d20c3b1d3cd88abffc27a2b88a234ef8c74c8) Thanks [@louistrue](https://github.com/louistrue)! - Refactor internals across parser, renderer, export, and viewer packages

## 2.1.0

### Minor Changes

- [#354](https://github.com/louistrue/ifc-lite/pull/354) [`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f) Thanks [@louistrue](https://github.com/louistrue)! - Replace hardcoded IFC schema with codegen from EXPRESS schema, adding full type entity support (776 entities)

### Patch Changes

- [#354](https://github.com/louistrue/ifc-lite/pull/354) [`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f) Thanks [@louistrue](https://github.com/louistrue)! - Add dynamic IFCX schema import detection for IFC5 export

- Updated dependencies [[`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f), [`40bf3d0`](https://github.com/louistrue/ifc-lite/commit/40bf3d00cb5d5ef3512b96cd5e066442adcaab87)]:
  - @ifc-lite/ifcx@2.0.1
  - @ifc-lite/encoding@1.14.4

## 2.0.0

### Major Changes

- [#336](https://github.com/louistrue/ifc-lite/pull/336) [`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5) Thanks [@louistrue](https://github.com/louistrue)! - Remove the legacy single-parent `ComposedNode.parent` field and `getPathToRoot()` export from the IFCX composition API. IFCX extraction now relies on explicit traversal frames instead of mutable parent pointers, and the build now verifies built `dist` output against the Hello Wall IFCX fixtures.

### Patch Changes

- Updated dependencies [[`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5), [`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5)]:
  - @ifc-lite/ifcx@2.0.0

## 1.14.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.3
  - @ifc-lite/ifcx@1.14.3

## 1.14.2

### Patch Changes

- [#316](https://github.com/louistrue/ifc-lite/pull/316) [`740f7a7`](https://github.com/louistrue/ifc-lite/commit/740f7a7228413657d13014565d9e457f0e00e8a3) Thanks [@louistrue](https://github.com/louistrue)! - Improve IFC type detection for style-based IFC2X3 entities and keep type-owned property extraction consistent with mixed-source type metadata.

- Updated dependencies []:
  - @ifc-lite/data@1.14.2
  - @ifc-lite/ifcx@1.14.2

## 1.14.1

### Patch Changes

- [#283](https://github.com/louistrue/ifc-lite/pull/283) [`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607) Thanks [@louistrue](https://github.com/louistrue)! - fix: support large IFC files (700MB+) in geometry streaming

  - Add error handling to `collectInstancedGeometryStreaming()` to prevent infinite hang when WASM fails
  - Add adaptive batch sizing for large files in `processInstancedStreaming()`
  - Add 0-result detection warnings when WASM returns no geometry
  - Replace `content.clone()` with `Option::take()` in all async WASM methods to halve peak memory usage

- Updated dependencies []:
  - @ifc-lite/data@1.14.1
  - @ifc-lite/ifcx@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.0
  - @ifc-lite/ifcx@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.13.0
  - @ifc-lite/ifcx@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.12.0
  - @ifc-lite/ifcx@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.3
  - @ifc-lite/ifcx@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.1
  - @ifc-lite/ifcx@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.0
  - @ifc-lite/ifcx@1.11.0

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
  - @ifc-lite/data@1.10.0
  - @ifc-lite/ifcx@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.9.0
  - @ifc-lite/ifcx@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.8.0
  - @ifc-lite/ifcx@1.8.0

## 1.7.0

### Minor Changes

- [#200](https://github.com/louistrue/ifc-lite/pull/200) [`6c43c70`](https://github.com/louistrue/ifc-lite/commit/6c43c707ead13fc482ec367cb08d847b444a484a) Thanks [@louistrue](https://github.com/louistrue)! - Add schema-aware property editing, full property panel display, and document/relationship support

  - Property editor validates against IFC4 standard (ISO 16739-1:2018): walls get wall psets, doors get door psets, etc.
  - Schema-version-aware property editing: detects IFC2X3/IFC4/IFC4X3 from FILE_SCHEMA header
  - New dialogs for adding classifications (12 standard systems), materials, and quantities in edit mode
  - Quantity set definitions (Qto\_) with schema-aware dialog for standard IFC4 base quantities
  - On-demand classification extraction from IfcRelAssociatesClassification with chain walking
  - On-demand material extraction supporting all IFC material types: IfcMaterial, IfcMaterialLayerSet, IfcMaterialProfileSet, IfcMaterialConstituentSet, IfcMaterialList, and \*Usage wrappers
  - On-demand document extraction from IfcRelAssociatesDocument with DocumentReference→DocumentInformation chain
  - Type-level property merging: properties from IfcTypeObject HasPropertySets merged with instance properties
  - Structural relationship display: openings, fills, groups, and connections
  - Advanced property type parsing: IfcPropertyEnumeratedValue, BoundedValue, ListValue, TableValue, ReferenceValue
  - Georeferencing display (IfcMapConversion + IfcProjectedCRS) in model metadata panel
  - Length unit display in model metadata panel
  - Classifications, materials, documents displayed with dedicated card components
  - Type-level material/classification inheritance via IfcRelDefinesByType
  - Relationship graph fallback for server-loaded models without on-demand maps
  - Cycle detection in material resolution and classification chain walking
  - Removed `any` types from parser production code in favor of proper `PropertyValue` union type

### Patch Changes

- [#202](https://github.com/louistrue/ifc-lite/pull/202) [`e0af898`](https://github.com/louistrue/ifc-lite/commit/e0af898608c2f706dc2d82154c612c64e2de010c) Thanks [@louistrue](https://github.com/louistrue)! - Fix empty Description, ObjectType, and Tag columns in lists and show all IFC attributes in property panel

  - Lists: add on-demand attribute extraction fallback with per-provider caching for Description, ObjectType, and Tag columns that were previously always empty
  - Property panel: show ALL string/enum IFC attributes dynamically using the schema registry (Name, Description, ObjectType, Tag, PredefinedType, etc.) instead of hardcoding only Name/Description/ObjectType
  - Parser: add `extractAllEntityAttributes()` for schema-aware full attribute extraction, extend `extractEntityAttributesOnDemand()` to include Tag (IfcElement index 7)
  - Query: add `EntityNode.tag` getter and `EntityNode.allAttributes()` method for comprehensive attribute access
  - Performance: cache `getAttributeNames()` inheritance walks, hoist module-level constants
  - Fix type name casing bug where multi-word UPPERCASE STEP types (e.g., IFCWALLSTANDARDCASE) failed schema lookup

- Updated dependencies [[`6c43c70`](https://github.com/louistrue/ifc-lite/commit/6c43c707ead13fc482ec367cb08d847b444a484a)]:
  - @ifc-lite/data@1.7.0
  - @ifc-lite/ifcx@1.7.0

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

## 1.3.0

### Minor Changes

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

### Patch Changes

- [#119](https://github.com/louistrue/ifc-lite/pull/119) [`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3) Thanks [@louistrue](https://github.com/louistrue)! - Fix WASM safety, improve DX, and add test infrastructure

  - Replace 60+ unsafe unwrap() calls with safe JS interop helpers in WASM bindings
  - Clean console output with single summary line per file load
  - Pure client-side by default (no CORS errors in production)
  - Add unit tests for StringTable, GLTFExporter, store slices
  - Add WASM contract tests and integration pipeline tests
  - Fix TypeScript any types and data corruption bugs

- Updated dependencies [[`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3), [`cc4d3a9`](https://github.com/louistrue/ifc-lite/commit/cc4d3a922869be5d4f8cafd4ab1b84e6bd254302)]:
  - @ifc-lite/data@1.3.0
  - @ifc-lite/ifcx@1.3.0

## 1.2.1

### Patch Changes

- 8cb195d: Fix Ubuntu setup issues and monorepo resolution.
  - Fix `@ifc-lite/parser` worker resolution for Node.js/tsx compatibility
  - Fix `create-ifc-lite` to properly replace `workspace:` protocol in templates

## 1.2.0

### Minor Changes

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

### Patch Changes

- ed8f77b: ### Bug Fixes

  - **Fixed Color Parsing**: Fixed TypedValue wrapper handling in color parsing
  - **Fixed Storey Visibility**: Fixed storey visibility toggle functionality
  - **Fixed Background Property Parsing**: Added background property parsing support
  - **Fixed Geometry Support**: Added IfcSpace/Opening/Site geometry support
  - **Fixed TypeScript Generation**: Fixed TypeScript generation from EXPRESS schema types
  - **Fixed Renderer Safeguards**: Added renderer safeguards for proper IFC type names

- ### Bug Fixes

  - **Fixed IFC elevation units**: IFC files store elevation values in the file's native units (e.g., mm), but they were being displayed as meters without conversion. Now properly extracts and applies length unit scale from IFCPROJECT -> IFCUNITASSIGNMENT -> IFCSIUNIT/IFCCONVERSIONBASEDUNIT, supporting SI prefixes (MILLI, CENTI, etc.) and imperial units (FOOT, INCH).
  - **Fixed IFCMEASUREWITHUNIT scale**: When extracting conversion factors from IFCMEASUREWITHUNIT, the ValueComponent is now correctly multiplied by the UnitComponent's scale factor (e.g., INCH defined as 25.4mm = 0.0254m).
  - **Fixed missing IFCUNITASSIGNMENT handling**: Added guards against missing IFCUNITASSIGNMENT attributes to prevent parsing errors.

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

- Updated dependencies [ed8f77b]
  - @ifc-lite/ifcx@1.2.0

## 1.2.0

### Minor Changes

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

### Patch Changes

- [#66](https://github.com/louistrue/ifc-lite/pull/66) [`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5) Thanks [@louistrue](https://github.com/louistrue)! - ### Bug Fixes

  - **Fixed Color Parsing**: Fixed TypedValue wrapper handling in color parsing
  - **Fixed Storey Visibility**: Fixed storey visibility toggle functionality
  - **Fixed Background Property Parsing**: Added background property parsing support
  - **Fixed Geometry Support**: Added IfcSpace/Opening/Site geometry support
  - **Fixed TypeScript Generation**: Fixed TypeScript generation from EXPRESS schema types
  - **Fixed Renderer Safeguards**: Added renderer safeguards for proper IFC type names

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

- Updated dependencies [[`ed8f77b`](https://github.com/louistrue/ifc-lite/commit/ed8f77b6eaa16ff93593bb946135c92db587d0f5)]:
  - @ifc-lite/ifcx@1.2.0
