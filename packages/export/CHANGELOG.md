# @ifc-lite/export

## 13.0.1

### Patch Changes

- [#16232](https://github.com/LTplus-AG/ifc-lite/pull/16232) [`7e600c7`](https://github.com/LTplus-AG/ifc-lite/commit/7e600c7e4d67e57b628afa44131efac38f79e0e9) Thanks [@louistrue](https://github.com/louistrue)! - LOD1 no longer writes boxes at a guessed size when no project has a usable length unit. Correct the length unit in the IFC file and try again. If some projects have usable units, LOD1 and DemeshSession keep their geometry and report the omission.
  
  Browser exports no longer drop repeated parts. If you pass DemeshSession a processor with instancing enabled, it meshes on the main thread for that export. To keep browser workers available, omit the processor or initialize `new GeometryProcessor({ enableInstancing: false, gpuParametric: false })`. If the processor still sends packed geometry, the session stops before writing an incomplete file.

- [#16215](https://github.com/LTplus-AG/ifc-lite/pull/16215) [`c2a17f4`](https://github.com/LTplus-AG/ifc-lite/commit/c2a17f4048db8e46c511d3e836a6dec72e4d8c9a) Thanks [@louistrue](https://github.com/louistrue)! - Validate `entity_create` entity classes and positional STEP attributes against the loaded model's active IFC schema before mutating the overlay, and serialize schema-declared STEP `BINARY` slots as ISO 10303-21 binary literals.
  
  **Behavior changes:**
  - `entity_create` now refuses invalid inputs that it previously accepted (plain un-dotted enum strings such as `"DIFFERENCE"` or `"AREA"`, surplus positional arguments, omitted mandatory attributes, `"*"` on non-derived attributes, non-positive lengths/radii, malformed or unbalanced-quote `BINARY` literals, wrong 1D/2D list shapes such as non-3D rows in `IfcCartesianPointList3D`, unresolved or wrong-type `#N` references and `SELECT` members, ambiguous bare scalars, and unsupported aggregate-valued `SELECT` members such as `IfcComplexNumber`).
  - Unknown IFC classes (e.g. `IfcWallx`), classes absent from the active model schema, and abstract supertypes in that schema now return `INVALID_INPUT` instead of `INTERNAL_ERROR`.
  - Validated `[typeName, value]` tuples and explicit `IFCTYPE(...)` tokens in `SELECT` slots are normalized to `{ typed: { type, value } }` before staging (preserving exact integer digits beyond `Number.MAX_SAFE_INTEGER`) so accepted values survive `model_save` intact instead of exporting as `$`.
  - `@ifc-lite/export` now serializes `BINARY` / `IfcBinary` attribute slots (such as `IfcPixelTexture.Pixel` and `IfcBlobTexture.RasterCode`) and typed `IfcBinary` markers as ISO 10303-21 double-quoted binary literals (`"0FF"`) rather than single-quoted STEP strings.
  - `@ifc-lite/create`'s STEP record reader now preserves ISO 10303-21 `BINARY` literals (bare, in lists, and typed `IFCBINARY(...)`) when copying records.

- [#16200](https://github.com/LTplus-AG/ifc-lite/pull/16200) [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8) Thanks [@louistrue](https://github.com/louistrue)! - Correct the README: examples and commands that didn't work as written, missing installation steps and links that led nowhere on npm.

- [#16223](https://github.com/LTplus-AG/ifc-lite/pull/16223) [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb) Thanks [@louistrue](https://github.com/louistrue)! - In the plain case (a property keeping its name in the only set with that name on the element, or a wholly new property), leave out unsupported STEP property list edits (empty lists in IFC2X3, `null`/`undefined` members, sparse array gaps, nested lists, and non-null non-array values such as `'a, b'` with `PropertyValueType.List`; `null` still clears) with a warning naming object, set, property, and reason while saving all other edits. Existing properties keep their exact old values, new bad properties leave no empty set or dangling reference behind, and the edit stays pending for correction. When the property or set was renamed or moved, the element has multiple sets with the same name, or the list in the file has no members and the target is IFC2X3 (which does not allow that), the exporter keeps writing the existing fallback output with a warning that says so.
  
  Keep literal `'null'` and `'undefined'` string members when reading property lists, enumerations, and tables by checking the raw member instead of its stringified text (saving and reading back is covered for lists).

- [#16253](https://github.com/LTplus-AG/ifc-lite/pull/16253) [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6) Thanks [@louistrue](https://github.com/louistrue)! - Stop reading two-element STEP lists as typed values in attribute, property, unit, and elevation extraction. Lists of two items (such as a two-element reference list or a pair of reinforcement values) were previously flattened into their second item instead of being left out like lists of other lengths. Typed values under an IFC type name keep returning their underlying value, including through overlays and edited stores. `EntityNode.allAttributes()` no longer returns text, boolean or logical values under type names outside the IFC naming convention, such as `LABEL('A')`.

- [#16192](https://github.com/LTplus-AG/ifc-lite/pull/16192) [`10e2113`](https://github.com/LTplus-AG/ifc-lite/commit/10e2113c512d6184c9a0e282568fa182b28ced54) Thanks [@louistrue](https://github.com/louistrue)! - For flat lists of strings, numbers, and booleans, the TypeScript STEP exporter now keeps homogeneous compatible numeric and boolean property lists typed. Without an explicit `dataType`, an existing list keeps its compatible declared type from the file (such as `IfcLengthMeasure` with its unit or `IfcInteger`); only when neither an explicit nor a compatible source declaration exists do numbers become `IfcReal` (and booleans `IfcBoolean`). If a source list's unit is uncertain (for example after renaming or moving a list without naming a unit), or if a flat list mixes value kinds or names a declared type unavailable in or incompatible with the target schema (such as fractional numbers declared `IfcInteger`), the exporter falls back to strings rather than silently changing scale. In IFC4 and IFC4X3 `IfcLabel` has a 255-character limit (in IFC2X3 `IfcLabel` is unbounded, so an explicit `IfcLabel` over 255 characters stays `IfcLabel`, and valid unbounded declarations stay intact); undeclared string lists and string fallbacks use `IfcText` for the whole list when any member exceeds 255 characters. In a single direct `StepExporter` pass, the new fallback warnings are grouped by set name and property name together (`SetName.PropertyName`) in `stats.warnings` and stay linked to each generated property record in `stats.recordWarnings`.
- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`1634b9a`](https://github.com/LTplus-AG/ifc-lite/commit/1634b9accf2300f4a035e1a3e8c029a0b7f29106), [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`9750176`](https://github.com/LTplus-AG/ifc-lite/commit/975017682cb7959580816970a2b4cfcb60fb6e65), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1
  - @ifc-lite/geometry@12.2.0
  - @ifc-lite/ifcx@8.0.2
  - @ifc-lite/mutations@8.0.1

## 13.0.0

### Major Changes

- [#15986](https://github.com/LTplus-AG/ifc-lite/pull/15986) [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87) Thanks [@louistrue](https://github.com/louistrue)! - Edited STEP and IFCX exports now refuse negative lengths, areas, volumes, counts, weights and times: negative additions are omitted and negative edits keep the original file value, while untouched file values stay as they were and IFC4X3 `IfcQuantityNumber` remains signed.
  
  Warning format: `Element #<id>, set 'BaseQuantities': Quantity 'NetVolume': -1 is negative, and IfcQuantityVolume must be at least 0` (for set edits, in STEP `stats.warnings` and IFCX `stats.quantitiesLeftOut[].warning`) or `entity #<id>: attribute CountValue not written - -1 is negative, and IfcQuantityCount must be at least 0` (for direct STEP attribute edits).
  
  Migration (`@ifc-lite/export` 12 → 13): validate physical quantities are `>= 0` before editing (omit unknown values instead of `-1`) and inspect export warnings for rejected edits:
  
  ```ts
  if (value >= 0) view.setQuantity(wallId, 'BaseQuantities', 'NetVolume', value, QuantityType.Volume);
  const exported = new StepExporter(store, view).export({ schema: 'IFC4' });
  if (exported.stats.warnings.length > 0) console.warn(exported.stats.warnings);
  ```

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

- [#16066](https://github.com/LTplus-AG/ifc-lite/pull/16066) [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09) Thanks [@louistrue](https://github.com/louistrue)! - Temperatures in degrees Celsius are now compared in kelvin with their zero point. 20 °C and 293.15 K count as the same temperature in the model comparison of the viewer, the CLI and the MCP server, and 20 °C no longer counts as 20 K. The same holds for rules that compare in SI, for rules that compare two temperatures, and for a temperature limit written to IDS, also in degrees Fahrenheit. Degrees Celsius with an SI prefix get their zero point too, also in IDS checks, in the IFC5 export and in the display units of the viewer. Values per degree, such as a thermal transmittance, are unchanged.

- [#16058](https://github.com/LTplus-AG/ifc-lite/pull/16058) [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units are read in each project's own units outside the 3D view too: section and floor plan lines, mapped plan symbols, door and window frames in drawings, grid lines and annotations of files opened out of core, alignment sampling, extrusion definitions, authored quantities, costs, structural glyphs and derivation, storey levels, walls and rooms read by the authoring tools, the site elevation used for sun position, section, LOD0, simplified-mesh, Honeybee, Dragonfly, Rhino and Radiance exports, the rebar schedule, and the placements, storey heights and material layer thicknesses in data rows. Before, a later project in millimetres after a first one in metres came out 1000 times too large. Drawing annotations are written in the unit of the project that has the storey. Merging another model into such a file no longer puts its elements on a storey of a project with other units. A material layer set or type is assigned only to elements whose project has the same length unit. Appearance editing leaves out elements of a later project with other units and says so, and the flood check refuses a file with different length units (`mixed-length-units`). Files with one project are unchanged.
  
  For files with projects in different length units only, these calls now refuse where they returned a value:
  
  - `@ifc-lite/sdk`: assigning a type or a material layer set, and adding a layer set usage, throws `ProjectUnitRefusalError` when the thicknesses are in another unit than the element.
  - `@ifc-lite/create`: fitting a wall or column to a storey throws when the length unit of that storey cannot be read, and window sizes and stair dimensions of an element in another unit are not returned.
  - `@ifc-lite/flood-check`: the check throws `mixed-length-units`.

- [#16075](https://github.com/LTplus-AG/ifc-lite/pull/16075) [`2c9236a`](https://github.com/LTplus-AG/ifc-lite/commit/2c9236a9a81a3866e8e0a0634fc73dc5d718544a) Thanks [@louistrue](https://github.com/louistrue)! - Changing one property in an IFC file with `preserveSource` now also repairs empty header lists. If the source has `()` for the author, the organization or the file description, the saved file has `('')` there, because the STEP standard asks for at least one entry. Each repaired list adds two bytes (`''`), so up to six bytes in the header differ from the source in addition to the new time stamp. Until now these exports kept the empty lists. Everything else stays byte for byte as it was, and an export without a change is still an exact copy.

- [#16059](https://github.com/LTplus-AG/ifc-lite/pull/16059) [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf) Thanks [@louistrue](https://github.com/louistrue)! - Exported IFC files keep a valid header when the source file had an empty author or organization list. The list is now written as `('')` instead of `()`, which the STEP standard does not allow. The Rust exporter also no longer writes an empty time stamp when the source has none or when models are merged; it writes `1970-01-01T00:00:00`, the value the exports from IFCX already use for an unknown time. Exports that keep the source text (`preserveSource`) still keep its header lists.
- Updated dependencies [[`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`e486338`](https://github.com/LTplus-AG/ifc-lite/commit/e4863383b6c854a309ab99531a9daad582258282), [`4276efe`](https://github.com/LTplus-AG/ifc-lite/commit/4276efe2c494131734a7b36cc440b2d6c57fede2), [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323), [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/geometry@12.1.4
  - @ifc-lite/parser@11.10.0
  - @ifc-lite/ifcx@8.0.1
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0

## 12.0.1

### Patch Changes

- [#15938](https://github.com/LTplus-AG/ifc-lite/pull/15938) [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f) Thanks [@louistrue](https://github.com/louistrue)! - Pending property and quantity edits now follow a set when its `Name` changes, including shared and type-owned sets. STEP export keeps edits with their original set when a sibling reuses the old name.
  
  **Breaking change in `@ifc-lite/mutations` and `@ifc-lite/sdk`**. Local calls to `MutablePropertyView.setAttribute`, `MutablePropertyView.setPositionalAttribute`, `bim.store.setPositionalAttribute` and `bim.mutate.setAttribute` now throw `SetRenameConflictError` before changing the name if a pending edit or deletion could land on another set. Catch this error and choose another name or undo the conflicting edit. Undo, redo, journal import and remote room changes still apply the rename and warn about conflicts.
  
  Migrating `@ifc-lite/sdk` scripts: a script that edits or deletes properties and then renames their set (`Name`, positional index 2) must catch the error. The call throws before it writes, so the set keeps its name and the pending edits stay as they were. Import `SetRenameConflictError` from `@ifc-lite/mutations` for `instanceof`; it names the element (`entityId`), the set (`setId`), `memberName`, `oldName`, `newName` and `kind`. A context connected through a transport receives a plain `Error` whose message begins with `Cannot rename property set` or `Cannot rename quantity set`. A rename with no pending edit to a member of the set, or to a name that no other set of the element uses, works as before.
- Updated dependencies [[`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186), [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f)]:
  - @ifc-lite/ifcx@8.0.0
  - @ifc-lite/mutations@8.0.0
  - @ifc-lite/parser@11.9.1
  - @ifc-lite/geometry@12.1.3

## 12.0.0

### Major Changes

- [#15409](https://github.com/LTplus-AG/ifc-lite/pull/15409) [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9) Thanks [@louistrue](https://github.com/louistrue)! - An export no longer drops properties when the edit session has no property reader. With `new MutablePropertyView(null, id)`, or with the empty `store.properties` table of a parsed file, a STEP export wrote an edited set with the edited property alone and lost the type that property has in the file. An IFCX export left out the properties of every element. The exporters now read them from the store they export, so an edit keeps the other members and their types. `IfcxWriter` does the same with the `properties` table it is given, which it used to ignore beside such a view. A reader set by the caller is never replaced, and the view is not changed by an export.
  
  STEP, IFCX and Parquet exports refuse edits made without a reader when they would change a predefined set or rename a set or property ambiguously. An export can also refuse a safe edit, for example when replacing an ordinary set twice beside a predefined set of the same name, or combining edits with detaches and renames. Undo the affected edits and repeat them with the reader connected.
  
  In a view without a reader, an explicit property or quantity deletion made before a reader is attached is now kept as a deletion (unless the whole set is already masked), so connecting a reader later or exporting keeps the member deleted instead of showing the file's value again — also after undo and redo, after the session was saved and opened again, and from an imported journal. `getEffectiveChanges()` lists such a deletion. `deleteProperty` still returns `null` for a property such a view cannot see. `MutablePropertyView.hasPropertyBase()` is now `false` for a property table without rows. `MutablePropertyView.refuseBlindEdits()` is new: an exporter of your own can call it with the sets of the file to refuse the same edits.
  
  Copying or splitting an element without a reader keeps the other properties and quantities when one member was deleted. After restoring a session, edits to members of an ordinary set created explicitly beside a predefined set of the same name can still be exported.

- [#15224](https://github.com/LTplus-AG/ifc-lite/pull/15224) [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2) Thanks [@louistrue](https://github.com/louistrue)! - Adding a CRS to a file whose `IfcMapConversion` has none links that conversion to the new `IfcProjectedCRS`. Before, the conversion stayed without a CRS, and an edit of both added a second conversion ([#14602](https://github.com/LTplus-AG/ifc-lite/issues/14602)).
  
  **Breaking change.** `StepExporter.export` now throws for a CRS edit when the file's `IfcMapConversion` already targets an `IfcGeographicCRS`. Before, it returned a file with an `IfcProjectedCRS` that nothing referenced or with a change to an unrelated one, and a new position went to the conversion onto the geographic CRS. An edit of the position alone is still written.
  
  Handle the error with `isGeorefRefusal(error)`; its message starts with `Georeferencing was not exported:`. To get a file, export without the CRS edit. The mutation-log STEP writer of the Rust crate `ifc-lite-export` refuses the same case.

- [#15224](https://github.com/LTplus-AG/ifc-lite/pull/15224) [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2) Thanks [@louistrue](https://github.com/louistrue)! - A georeference edit in a file with several `IfcProjectedCRS` records changes the one its `IfcMapConversion` targets, not the first in the file ([#14602](https://github.com/LTplus-AG/ifc-lite/issues/14602)). When the `IfcMapConversion` has no `TargetCRS`, or one that is not in the file, it is linked to the file's only `IfcProjectedCRS`. The viewer's export review does not count edits that the export refuses.
  
  **Breaking change.** `StepExporter.export` now throws for a CRS edit in two more cases where it used to return a file with the edit on the wrong record or without effect:
  
  - The `IfcMapConversion` has no `TargetCRS` that exists, and the file has several `IfcProjectedCRS`.
  - The session itself cleared `TargetCRS`, or pointed it at a missing record, with `setPositionalAttribute`. That edit would replace the link.
  
  Handle the error with `isGeorefRefusal(error)`; its message starts with `Georeferencing was not exported:`. To get a file, point `TargetCRS` at an existing `IfcProjectedCRS`, or export without the CRS edit. The mutation-log STEP writer of the Rust crate `ifc-lite-export` refuses the same two cases.

- [#15852](https://github.com/LTplus-AG/ifc-lite/pull/15852) [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21) Thanks [@louistrue](https://github.com/louistrue)! - IFCX files with ifcx-param data are checked against the limits of ifcx-param before they are parsed, and so is every file that is composed with one. Raw bytes must be valid UTF-8 without a leading byte order mark. The limits include 500 MB, 1,000,000 entries, 10,000,000 attributes, 64 levels of nesting, 1,000,000 points in one mesh and 50,000,000 in all, 4 MiB in one embedded document and 64 MiB in all, and no two members of the same name in one object. A file that breaks a rule is refused with an `IfcxIntakeError`, whose `code` and `reason` say which, and the viewer shows the reason. Files without such data are read as before, unless they are composed with one that has it. In the CLI, a ref is not moved to layers that break these limits together. `readIfcxStack` applies the rules to files that are parsed in another way.

- [#15906](https://github.com/LTplus-AG/ifc-lite/pull/15906) [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d) Thanks [@louistrue](https://github.com/louistrue)! - Breaking change for STEP export. When a renamed scalar property came from a detached set and its recorded source cannot be verified, `StepExporter` now throws `Cannot recover source record for "<set>.<prop>"` instead of writing a file with a potentially incorrect value. Replay the journal against its original model or correct the missing source record before retrying.
  
  The parser and mutation fixes restore the existing rule that a deletion applies only to the original attachment. A property set attached to an element or a type after a set of the same name was deleted there now shows in the edit view, with all its properties. Before, the deletion hid it, so its properties could not be edited or deleted. Editing, adding, renaming or deleting a property of that name now reaches the attached set, is recorded, and can be undone and redone. The set deleted before stays deleted. Sessions saved earlier show the attached set as well.
  
  STEP export writes the same: an edit joins the attached set instead of leaving a second set of that name beside it. Where several sets of the name were attached again, a new property joins the first. The TypeScript and Rust writers agree on these cases. The Rust writer preserves each same-named set’s description when it can match the set to its source by name and `GlobalId`. Malformed IDs or duplicate saved IDs can prevent a match. Without a match, the writer uses a shared description if the eligible sources agree and writes `$` otherwise.

### Minor Changes

- [#15639](https://github.com/LTplus-AG/ifc-lite/pull/15639) [`2b54c6c`](https://github.com/LTplus-AG/ifc-lite/commit/2b54c6cb5e3fcbeaf1eefae313691c6f9def0538) Thanks [@louistrue](https://github.com/louistrue)! - Most warnings about a schema conversion are now shown in the chosen language, such as enum values, dates, face sets or material properties that the target schema cannot hold. So are the warnings about storeys, shapes, containers and relationships that a merge combined, and about repeated records, relationships and openings left out of the file. `stats.warningDetails` has an entry for each of them, with the values in the line. The lines in `stats.warnings` do not change.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Large asynchronous IFC exports give the page time to respond while writing records. Use `StepExporter.exportSnapshotAsync` to save the edits present at confirmation, even if editing continues during the upload.
  
  Use `MutablePropertyView.onExportSnapshot` to keep reader settings consistent throughout an asynchronous STEP export. The viewer now keeps the same quantity refresh setting for every element in a save.

- [#15549](https://github.com/LTplus-AG/ifc-lite/pull/15549) [`1e2476c`](https://github.com/LTplus-AG/ifc-lite/commit/1e2476cbc44ca41971d0c0ea72745fe476b04dcc) Thanks [@louistrue](https://github.com/louistrue)! - Use `DemeshSession.getSimplifiedGeometry()` to include simplified geometry alongside other edits in one IFC export. The read-only snapshot works directly with `applySimplifiedGeometry()` without repeating simplification, and subgraph pruning now preserves replaced geometry still referenced by pending overlay entities or attribute edits. Simplifying a wall keeps pending edits to its openings, including changes to their host, placement or dimensions, and warns when the mesh may still contain the original cut.

- [#15654](https://github.com/LTplus-AG/ifc-lite/pull/15654) [`0c5640e`](https://github.com/LTplus-AG/ifc-lite/commit/0c5640e3641873eebe9e8e18f28646b567a4386b) Thanks [@louistrue](https://github.com/louistrue)! - More export warnings are shown in the chosen language: values written as another whole number or left out, IFC2X3 schedule and order data that IFC4 has no place for, relationships changed by a retype or for IFC2X3, and names, GlobalIds or positions that an anonymized export could not change. `stats.warningDetails` has entries for them, also in `exportAnonymizedSubset` and for edits a `deltaOnly` export could not carry. The lines in `stats.warnings` stay the same.

- [#15656](https://github.com/LTplus-AG/ifc-lite/pull/15656) [`94702e2`](https://github.com/LTplus-AG/ifc-lite/commit/94702e2e45b50a632e91a8cf81521d27f28adc7d) Thanks [@louistrue](https://github.com/louistrue)! - Show LandXML surface states and IFC export warnings in the selected viewer language. Exporters now include translation details for omitted quantities, unwritten units, type property sets, structural conversions and merged schedule fields while preserving the English warning lines for scripts.

- [#15773](https://github.com/LTplus-AG/ifc-lite/pull/15773) [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb) Thanks [@louistrue](https://github.com/louistrue)! - Eliminate the first-edit reverse-reference scan stall on large IFC models by indexing per-block reference Bloom filters during off-thread block compression, carrying them through SharedArrayBuffer and OPFS snapshots, resolving reverse references on demand with early exit on shared leaves, keeping placement-dependent lookups scoped, and switching to one full scan once lookups by ID have cost as much, so deleting a storey or retiring a shape never reads the file once per record.

- [#15621](https://github.com/LTplus-AG/ifc-lite/pull/15621) [`d3fd6cf`](https://github.com/LTplus-AG/ifc-lite/commit/d3fd6cf8a171b6e632011b9f9b8448aaa3128264) Thanks [@louistrue](https://github.com/louistrue)! - Shorten the pause on the first move or rotation of an element in a large model. Checking who else uses its placement now reads only the STEP records whose class can refer to a placement, in one pass. `sourceReferencers` and `effectiveReferencers` also accept a function that selects the classes to read.

- [#15762](https://github.com/LTplus-AG/ifc-lite/pull/15762) [`6c4fe46`](https://github.com/LTplus-AG/ifc-lite/commit/6c4fe46f301ec2f471a2971c93c62f56c1f5b84d) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export of an IFCX file with ifcx-param data keeps that data (`ifcxparam::*`) for the elements you did not change: their inputs, stamps, types, stored shapes and definitions. The exported file can be read again as parametric.
  
  An element you edited or moved, or whose stored shape does not fit its inputs, is written without this data, because its stamps would no longer be true. `stats.parametricDataLeftOut` of `Ifc5Exporter` names each such element, and the export dialog says so, as before.

- [#15564](https://github.com/LTplus-AG/ifc-lite/pull/15564) [`c9fe4ec`](https://github.com/LTplus-AG/ifc-lite/commit/c9fe4ec0d0d5634a9a9994cd8bfcc2a0cfd533b4) Thanks [@louistrue](https://github.com/louistrue)! - The optional `onOmittedRecord` callback on `resolveIfc5Georeference` reports omitted coordinate operations, coordinate reference systems and well-known text records. The IFCX review keeps unit and property edits in the export count and shows both unused records and omitted CRS metadata.

- [#15638](https://github.com/LTplus-AG/ifc-lite/pull/15638) [`112aa12`](https://github.com/LTplus-AG/ifc-lite/commit/112aa12e48555b55c2a87f6ffd7a3569634ff7bb) Thanks [@louistrue](https://github.com/louistrue)! - The warnings that merged models have different units are now shown in the chosen language, both when a model is kept as its own project and when a unit such as that of mass is not converted. They name the choices of the export dialog instead of the options of the package. `stats.warningDetails` of a merged export has an entry for each of them, with the number of models and the units. The lines in `stats.warnings` do not change.

- [#15705](https://github.com/LTplus-AG/ifc-lite/pull/15705) [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d) Thanks [@louistrue](https://github.com/louistrue)! - `ParquetExporter` now writes the property and quantity sets that a type names in `HasPropertySets`. They were missing from `Properties.parquet` and `Quantities.parquet` unless a relationship also named the type or an edit touched it.
  
  `Quantities.parquet` has two new columns, `Unit` and `UnitSiScale`. `Value` is still the number the model states, so 3 m and 3 mm both read 3; `Value * UnitSiScale` is the size in SI units. Both columns are null for a unit that cannot be read. A count or a plain number has no `Unit` and the scale 1.
  
  `exportBOS` reads one copy of the `MutablePropertyView`, taken when it is called. Edits made while the archive is written no longer reach some of its tables and not others.
  
  `MutablePropertyView` keeps its own copy of a `List` value given to `setProperty` or `createPropertySet`, and its readers return copies. Changing such an array used to change the session without a revision or a journal entry.

- [#15468](https://github.com/LTplus-AG/ifc-lite/pull/15468) [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf) Thanks [@louistrue](https://github.com/louistrue)! - Add Radiance daylight simulation export (`.rad` materials and geometry, CIE clear/overcast/uniform `sky.rad`, per-`IfcSpace` `.pts` workplane sensor grids, and `scene.rif` bundled as a ZIP or directory) across `@ifc-lite/export`, `@ifc-lite/sdk` (`bim.export.radiance`), `@ifc-lite/cli` (`--format radiance`), `@ifc-lite/mcp` (`export_radiance`), and the viewer Energy Model export dialog. Also log in-app edit-baking warnings for HBJSON and DFJSON exports on the CLI backend.

### Patch Changes

- [#15720](https://github.com/LTplus-AG/ifc-lite/pull/15720) [`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1) Thanks [@louistrue](https://github.com/louistrue)! - Read each project of a merged IFC file in its own length and angle units in more places. An edited element that is meshed again now carries the project it belongs to, `ifc-lite diff --geometry` and the `ifc-lite view` page mesh each project in its own units when the engine reports them, and unsaved changes to openings, fillings and project declarations count when the owning project of an element is looked up. Files with one project are read as before.

- [#15928](https://github.com/LTplus-AG/ifc-lite/pull/15928) [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c) Thanks [@louistrue](https://github.com/louistrue)! - Bind name-wide property and quantity set deletions to their native source record IDs so a deleted set stays deleted after its record is renamed and another set renamed to the deleted set's name keeps all of its members in both the session and STEP exports.

- [#15796](https://github.com/LTplus-AG/ifc-lite/pull/15796) [`3a74eed`](https://github.com/LTplus-AG/ifc-lite/commit/3a74eedb44e682aa5f5d335bcae23379701eecc7) Thanks [@louistrue](https://github.com/louistrue)! - Extend the existing entity subgraph reference closure in place when adding inverse material appearances, presentation maps, and owning grids instead of restarting a full closure walk for each root. This avoids repeatedly re-scanning already-visited geometry and shared resources during authoring remeshes while keeping exported STEP bytes identical.

- [#15726](https://github.com/LTplus-AG/ifc-lite/pull/15726) [`458fe95`](https://github.com/LTplus-AG/ifc-lite/commit/458fe95c42743ddaf71d7fcf8088d82fe3c1a374) Thanks [@louistrue](https://github.com/louistrue)! - IFCX exports keep properties and quantities apart when a set name ends in a colon. Before, `Rate` in the set `Cost:` was written like `:Rate` in the set `Cost`, so one property replaced the other, and such quantities were left out. Editing or deleting such a set in a model that came from IFCX now changes that set only. All other names are written as before.

- [#15748](https://github.com/LTplus-AG/ifc-lite/pull/15748) [`6695389`](https://github.com/LTplus-AG/ifc-lite/commit/6695389e7baae81c10979dbb6303bf947c4ecefd) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the measure type and unit of a length edited to a whole number in STEP and IFCX with `preserveStep`. When a property changes from length to mass, text or boolean, omit the old length unit reference. Text, booleans and logical values take over no unit from the file, also not from a property that was empty. A property that is cleared stays in its unit.
  
  Blank text set by name in a required measure, such as `SegmentLength` of `IfcCurveSegment`, is refused with a warning instead of written as `$`. Blank text still clears an optional measure.

- [#15706](https://github.com/LTplus-AG/ifc-lite/pull/15706) [`740dce5`](https://github.com/LTplus-AG/ifc-lite/commit/740dce51780374d24c180c9386a598a46f1fe9b6) Thanks [@louistrue](https://github.com/louistrue)! - Compose ancestor and local glTF node transforms in `parseGLBToMeshData` (preserving double-precision `origin`, transforming normals, and reversing winding on mirrored matrices) and convert `generateLod1` fallback boxes from IFC Z-up bounds to viewer Y-up with a double-precision origin.

- [#15722](https://github.com/LTplus-AG/ifc-lite/pull/15722) [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c) Thanks [@louistrue](https://github.com/louistrue)! - Support inch, yard, mile, kilometre, and the EPSG survey length units (such as Clarke's link, Gold Coast foot, Indian yard, and German legal metre) across the TypeScript and Rust georeferencing readers, STEP exporters, SDK validation, and viewer authoring. Synchronize existing `ePSet_MapConversion` and `ePSet_ProjectedCRS` property sets beside written `IfcMapConversion` and `IfcProjectedCRS` records in both STEP exporters, preserving set identities, descriptions, and unrelated properties, and emitting explicit warnings when legacy sets cannot safely follow. A property that a written `IfcComplexProperty` still lists is now kept in the exported file.

- [#15224](https://github.com/LTplus-AG/ifc-lite/pull/15224) [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2) Thanks [@louistrue](https://github.com/louistrue)! - A STEP export writes a single changed `FactorX`, `FactorY` or `FactorZ` onto an `IfcMapConversionScaled` the file already has and keeps the other two ([#14852](https://github.com/LTplus-AG/ifc-lite/issues/14852)). Before, it wrote none of them and warned that all three were required. A new `IfcMapConversionScaled` still needs all three. The viewer's export review counts such a change and no longer says it cannot be written.

- [#15865](https://github.com/LTplus-AG/ifc-lite/pull/15865) [`58ef165`](https://github.com/LTplus-AG/ifc-lite/commit/58ef16544f60e9087c0c0f8f6816e83a175c0176) Thanks [@louistrue](https://github.com/louistrue)! - Harden `@ifc-lite/cache` and `@ifc-lite/export` against malformed inputs, decompression/amplification bombs, infinite loops, stack overflows, and non-finite geometry or metadata corruption.

- [#15667](https://github.com/LTplus-AG/ifc-lite/pull/15667) [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7) Thanks [@louistrue](https://github.com/louistrue)! - Converting to IFC2X3 no longer loses property sets that one `IfcRelDefinesByProperties` names together. The Rust STEP export, the Rust merge and `MergedExporter` wrote `$` for the typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))`, so every element lost its sets, and copied a bare list `(#a,#b)` that IFC2X3 does not allow. Each now splits multi-set relations into one relation per set (unwrapping a list of one to a plain reference) and settles shared sets to one relation per set (`PropertyDefinitionOf SET [0:1]`), using the same settlement and derived `GlobalId` rule as the mutation-log writers.

- [#15543](https://github.com/LTplus-AG/ifc-lite/pull/15543) [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549) Thanks [@louistrue](https://github.com/louistrue)! - IFC5 export and live filters now use the model's attribute order for text
  edits, drop absent fields after entity retypes, and trim padded enumeration
  tokens to match STEP serialization. Names and descriptions keep literal
  punctuation, and clearing an attribute removes its previous value from filter
  results.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep federated IFCX exports aligned with the layers that produced the model, even when progress callbacks add overlays. With all layers off, the viewer can still write newly created rows to JSON and IFCX. Exports that need STEP bytes refuse the retained IFCX base. Full and changes-only exports also honor clearing an already-empty IFCX `Description`, `ObjectType`, `Tag`, or `LongName`.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve `Description`, `ObjectType`, `Tag`, and `LongName` from STEP models (including session edits and `changesOnly` removals) in IFC5 (IFCX) export, write an empty `Name` when the session clears it and keep that empty Name on a later export, keep a flat root value that is not text as a property without overwriting an edited Name, apply a later `IFC Properties` set write over an earlier attribute edit, and export property sets owned by `IfcTypeObject` via `HasPropertySets` when type objects are included.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - When a STEP file declares IFC5 or IFC5_DEV, IFCX export now reports direct edits to georeferencing records as `recordEdits` and omits stale coordinates. Use `georefMutations` to write the edited coordinates.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep IfcPresentationLayerWithStyle in STEP exports when its last style is removed and assigned items remain.

- [#15738](https://github.com/LTplus-AG/ifc-lite/pull/15738) [`ec70aef`](https://github.com/LTplus-AG/ifc-lite/commit/ec70aef9636596560556aaedd080d3356950f459) Thanks [@louistrue](https://github.com/louistrue)! - `Quantities.parquet` and IFCX files now give the right sizes for a later project that declares no length unit. Its numbers are in the first project's units, as the 3D view draws them, and so are the other kinds of unit that it leaves out. Before, they were taken as metres, so a file in millimetres came out 1000 times too large. If the first project was deleted in the session, such values have no known unit.

- [#15529](https://github.com/LTplus-AG/ifc-lite/pull/15529) [`f3244ee`](https://github.com/LTplus-AG/ifc-lite/commit/f3244eef1d3800999cfe5e9100f47f40bc48bb73) Thanks [@louistrue](https://github.com/louistrue)! - STEP export now warns when a positional edit or a new entity supplies a number that could represent more than one IFC measure type. An edit keeps the previous value. A new entity leaves the affected attribute unset. Supply a typed value to choose the intended measure. Blank text for a required measure is refused in the same way and no longer clears the attribute without a warning.
  
  When a later positional edit is refused, STEP export keeps the last writable measure or explicit clear recorded in the edit history. It also checks boolean tokens, lists and typed members against the measure choices allowed by the attribute.

- [#15778](https://github.com/LTplus-AG/ifc-lite/pull/15778) [`957453a`](https://github.com/LTplus-AG/ifc-lite/commit/957453a1779d2bc1db82e68cc3f283a79943fd44) Thanks [@louistrue](https://github.com/louistrue)! - Remove double type casts in georeferencing doctor planning and application, STEP text edit serialization, and modeling command registration without changing runtime behavior or public APIs.

- [#15919](https://github.com/LTplus-AG/ifc-lite/pull/15919) [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b) Thanks [@louistrue](https://github.com/louistrue)! - STEP exports (both native Rust and TypeScript) now traverse nested `IfcComplexProperty` and `IfcPhysicalComplexQuantity` containers transitively in `retainSharedAtoms` so withheld property and quantity members that remain reachable through a kept or reused complex container are preserved without dangling references, while unreachable members continue to be dropped.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - When an editor unlinks the last child of an IfcRelAggregates or IfcRelNests relationship, a saved IFC file now omits that relationship and keeps the child. The room retains the relationship so later edits can restore its members.

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - When you pass a mutation view to `ParquetExporter`, the entities table now
  reflects edits to `GlobalId`, `Name`, `Description` and `ObjectType` on file
  elements and newly created elements. Literal text keeps its leading hash
  signs and apostrophes.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep exact IfcNumericMeasure digits alongside finite rounded values in Parquet and BOS, including after edits. Preserve bounded display text through property tables and cache reads. Bounded displays and numbers outside the finite double range leave ValueReal null.

- [#15509](https://github.com/LTplus-AG/ifc-lite/pull/15509) [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255) Thanks [@louistrue](https://github.com/louistrue)! - Read an `IfcTypeObject`'s own `HasPropertySets` (and `IfcRelDefinesByProperties` sets) in viewless on-demand STEP property readers (`store.getProperties`, `extractPropertiesOnDemand`, `attachDataStoreAccessors`, and `createNamedSetReader`), matching what an untouched `MutablePropertyView` already returns.
  
  Affected readers and downstream packages:
  - **`@ifc-lite/parser`**: `store.getProperties`, `extractPropertiesOnDemand`, `attachDataStoreAccessors`, and `createNamedSetReader` now return an `IfcTypeObject`'s own `HasPropertySets` and `IfcRelDefinesByProperties` sets without a `MutablePropertyView`. For related sets on a type, source `IfcRelDefinesByProperties` relationship order now determines which same-named set appears first (matching the mutation-view path rather than ordering ordinary sets ahead of predefined sets).
  - **`@ifc-lite/sdk`, `@ifc-lite/cli`, and `@ifc-lite/mcp`**: `bim.properties`, typed `bim.query().byType('<TypeClass>').where(...)` queries, and MCP model-diff fingerprints (`diff-fingerprints`) now include an `IfcTypeObject`'s own property sets on unmodified STEP models instead of an empty list. Untyped `bim.query().where(...)` continues to exclude `IfcTypeObject` via `isQueryableObjectType`.
  - **`@ifc-lite/viewer`**: model comparison still takes a type's authored key only from sets related to it, and sharing a STEP model to a room sends the record of its type-owned sets in the same update as its elements. The room keeps explicit property units. Set or member names containing `::` cannot be shared as IFCX keys. STEP export preserves these properties and reports the omission.
  - `IfcQuery.all().whereProperty(...)` still searches all entities, including type definitions with related or table-backed properties. It now also finds their own on-demand sets.
  - STEP export retains each generated type property set when names repeat. Shared room exports report distinct skipped edits even for dotted names and suppress writes that depend on a skipped rename.
  - **Known limits**: Parquet property export (`@ifc-lite/export`) enumerates property owners from `onDemandPropertyMap` keys, so a type object carrying only `HasPropertySets` is still omitted there while one carrying both related and own sets exports both. When exporting a shared room seeded by an older viewer before this change, missing `HasPropertySets` on type objects (and any same-named set on that type) are kept rather than deleted because the older room cannot distinguish an unseeded set from a deleted one, and skipped deletes or renames are reported in export warnings. Properties without a value (`null`) are not seeded into shared rooms and remain in the exported STEP file (a set that also has seeded properties is still removed when all its seeded properties are deleted). Edits or deletions targeting an ambiguous duplicate property name across same-named property sets in a shared room (including deleting a duplicated set and re-adding one of its duplicated property names in the same session) are omitted from STEP export and reported in export warnings instead of modifying the wrong set. For integers exceeding `2^53`, a real edit in a shared room to the exact IEEE-754 rounded value cannot be distinguished from an untouched room seeded before exact integer support and is neither written nor reported.

- [#15637](https://github.com/LTplus-AG/ifc-lite/pull/15637) [`e09e13c`](https://github.com/LTplus-AG/ifc-lite/commit/e09e13cc410ed58fcf11538dc2c42e5ec1b0f552) Thanks [@louistrue](https://github.com/louistrue)! - Saving an IFC4 or IFC4X3 model as IFC2X3 avoids repeated parsing of common geometry records that already match the target schema.

- [#15751](https://github.com/LTplus-AG/ifc-lite/pull/15751) [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7) Thanks [@louistrue](https://github.com/louistrue)! - STEP exports keep a property set that was deleted by name and explicitly attached again later in the edit history. This works when the type's `HasPropertySets` or an existing relationship is written again, by position or by name, and when a new relationship attaches the set. Other attachments deleted at the same time stay deleted. Properties written under the same name join the restored set. The TypeScript and Rust writers now agree on these cases. In the TypeScript writer, a property that was renamed into another set also keeps its source record there when the set it came from was deleted and attached again. The Rust writer still refuses renames.
  
  A created entity restored from an older payload without a `creationId` now takes its place in the edit history from its only creation record. A payload whose token does not match, whose class differs, or which has several creation records is treated as existing before the history.

- [#15709](https://github.com/LTplus-AG/ifc-lite/pull/15709) [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9) Thanks [@louistrue](https://github.com/louistrue)! - After `createPropertySet` or `createQuantitySet` over a set added in the session, `getPropertyValue` and `getQuantityMutation` no longer find the members that the new set replaced, also in a view without a file reader. Lookup and list now agree. The replaced edits are kept, so undo brings them back, and they count again if a reader that is attached later finds the set in the file. In a view without a property reader, `getPropertyMutation` still returns such an edit.
  
  Code that reads the sets of the file itself can pass `{ includeReplaced: true }` to `getQuantityMutation` to find these edits. The quantity readers of the parser, the update of wall quantities after a height change, copies of elements and the STEP and Parquet exports do so. If you call `getQuantityMutation` for quantities you read from the file with a view without a quantity reader, pass it too.

- [#15826](https://github.com/LTplus-AG/ifc-lite/pull/15826) [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce) Thanks [@louistrue](https://github.com/louistrue)! - When a STEP file repeats an express ID, the last record wins. Columnar parsing reports discarded records through `onDiagnostic` and `console.warn`. IDS applicability checks, SDK queries and relationship lookups, and MCP GlobalId lookups now use only the surviving records.
  
  STEP export skips raw source passthrough for repeated IDs, writes each ID once and warns about dropped records. EXPRESS validation checks the last record and still reports `duplicate-id`.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Shared rooms and STEP export keep the latest writable list or explicit clear through Undo, Redo and snapshot restore. A refused edit reports a warning. Visible-only exports use the same list references as full exports.

- [#15532](https://github.com/LTplus-AG/ifc-lite/pull/15532) [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log writer now handles edits to an `IfcRelDefinesByProperties` that connects objects to several property or quantity sets. The edited object keeps the unaffected sets and other objects keep their original sets. IFC4 and IFC4X3 exports write edited relations with several sets as `IFCPROPERTYSETDEFINITIONSET`. Conversion to IFC2X3 writes one set per relation.
  
  IFC2X3 exports now join new relations in write order and warn when a merge discards edits to `GlobalId` or `OwnerHistory`.

- [#15767](https://github.com/LTplus-AG/ifc-lite/pull/15767) [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps every property set of an element or a type that has several sets of one name. After an edit in one of them, a type could lose the other set, and the sets lost their GlobalIds, their descriptions and the value types of properties nobody had edited. Each set is now written with its own, wherever valid and distinct GlobalIds tell the sets apart.
  
  A copy of an element with an edited property now keeps the other properties of that set as the file has them, also where the edit view reads the file only. Values with bounds came back empty, and lists, tables and nested properties came back as text.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve signed integer properties in standalone Parquet tables and BOS archives. Large counts such as 4,294,967,297 now keep their value in both populated and on-demand property tables. Exact digits that exceed Int64 remain available in ValueString.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - The new piece of a split element carries the current name, including one changed in the session, and now also the description, object type and tag (the long name for a space). Previously it got the name from the file and none of the others.
  
  Newly created walls, slabs, beams, columns, members, plates, roofs, doors, windows, openings and spaces, split pieces included, now keep a name, description, object type, tag or long name that looks like a STEP reference (number sign and 12), an enumeration (`.A.`), a derived marker (`*`), or null (`$`), including in export warnings and tabular/IFCX exports. Previously such a text was saved as a reference, an enumeration, a derived value or nothing.
  
  `@ifc-lite/parser` now exports `SKIP_DISPLAY_ATTRS` so overlay attribute synthesis omits the same non-display slots as loaded entities.

- [#15556](https://github.com/LTplus-AG/ifc-lite/pull/15556) [`e0df3cc`](https://github.com/LTplus-AG/ifc-lite/commit/e0df3cc5f359b877100fc4d32dc06ac7d7325ce4) Thanks [@louistrue](https://github.com/louistrue)! - Splitting a room now carries all non-area properties of the original room's `Pset_SpaceCommon` (such as `PubliclyAccessible`, a custom `Reference`, or `IsExternal = true` when `PredefinedType` is unset) onto the new room. When a room has one saved `Pset_SpaceCommon` record, the new room's set reuses its non-area property records so list, enumerated, bounded, table, reference and complex properties keep their IFC class and values on export (if a room has multiple distinct saved sets both named `Pset_SpaceCommon`, structured properties fall back to flattened values as the exporter already does for duplicate set names). `@ifc-lite/export` also reads overlay-created `IfcPropertySet` base records on copy-on-write so editing one property on such a set keeps its untouched members. When the room's `PredefinedType` is `.EXTERNAL.`, `IsExternal` stays `true` on the new room; `GrossPlannedArea` and `NetPlannedArea` continue to be recalculated in the project's own area unit for the new room's footprint.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - STEP export now keeps an empty property set explicitly reattached after deletion through a type's property set list or an existing property relationship. Other attachments stay deleted, even when their sets have the same name.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - STEP export writes a named reference to a list attribute as a list, including when the element type is a mixed SELECT. It warns when a named value cannot represent the list and keeps the original slot. Use a positional array to edit text, numeric or nested lists.

- [#15752](https://github.com/LTplus-AG/ifc-lite/pull/15752) [`b90f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/b90f3d3448760e41691335a10a5c21aab4c3688a) Thanks [@louistrue](https://github.com/louistrue)! - Editing a quantity of a type in STEP export no longer leaves a reference to a unit that was deleted in the same session. The type's quantities that had this unit are now written without one, and the export warns about them, as it already did for the quantities of an element.

- [#15703](https://github.com/LTplus-AG/ifc-lite/pull/15703) [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459) Thanks [@louistrue](https://github.com/louistrue)! - Properties written by `IfcxWriter` no longer replace each other when a set or property name contains `::`. A set name that contains `::`, ends in `:` or is empty is written in an escaped form, `user::::A%3A%3AB::C` for property `C` of `A::B`; every other key stays as it was. The new `parseUserKey` splits such keys.
  
  Reading a `user::` key now ends the set name at the first `::` and keeps its spelling: `user::A::B::C` is property `B::C` of `User A`, where it was `C` of `User A B`, and `user::custom::X` belongs to `User custom`, where it was `User Custom`.

- [#15394](https://github.com/LTplus-AG/ifc-lite/pull/15394) [`1e519b7`](https://github.com/LTplus-AG/ifc-lite/commit/1e519b73eb04006549e034437aab601a177d3be4) Thanks [@louistrue](https://github.com/louistrue)! - Typed position edits and drag handles carry parts placed relative to the edited IFC element, including windows, doors and nested parts. Undo, redo and moves received in a shared room follow the same placement chain as the saved IFC file ([#14992](https://github.com/LTplus-AG/ifc-lite/issues/14992)).

- [#15662](https://github.com/LTplus-AG/ifc-lite/pull/15662) [`e1d7173`](https://github.com/LTplus-AG/ifc-lite/commit/e1d71734ab2f5475c0ce0406df3c90fecd466803) Thanks [@louistrue](https://github.com/louistrue)! - STEP exports and merges now remove references to styles and relationships withheld after edits. Lists keep their surviving members. If a required reference is lost, the export omits the dependent record and warns about it.
- Updated dependencies [[`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163), [`3222c2a`](https://github.com/LTplus-AG/ifc-lite/commit/3222c2a076db2041915779b52419671b237cef69), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f), [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0), [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306), [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`394e82e`](https://github.com/LTplus-AG/ifc-lite/commit/394e82e93dfbd7f851adf6cffc993754a5034b28), [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/mutations@7.0.0
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/ifcx@7.0.0
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/codegen@1.21.7
  - @ifc-lite/encoding@2.6.1

## 11.1.0

### Minor Changes

- [#15389](https://github.com/LTplus-AG/ifc-lite/pull/15389) [`6ef634e`](https://github.com/LTplus-AG/ifc-lite/commit/6ef634eae6d44c1caa7d9b2e8cef741e9223cad1) Thanks [@louistrue](https://github.com/louistrue)! - Warnings about georeferencing and map units after an export are now shown in the chosen language. So are the notes about the schema and the georeferencing of merged models that were converted to one length unit. `stats.warningDetails` of a STEP or merged export says which warning a line is, with the values in it, so that other applications can translate it too. The lines in `stats.warnings` stay English. Still in English are the warnings that merged models have different units, whether a model was kept as its own project or a unit such as that of mass was not converted, and the reason why the geometry of a model could not be moved to its map conversion, as in an upload to Cesium ion ([#14777](https://github.com/LTplus-AG/ifc-lite/issues/14777)).

- [#15435](https://github.com/LTplus-AG/ifc-lite/pull/15435) [`db36709`](https://github.com/LTplus-AG/ifc-lite/commit/db3670920185eef734be2366c3db340698a3f1f8) Thanks [@louistrue](https://github.com/louistrue)! - Enter edit mode faster with a selected element. Looking up a wall join or hosted opening now reads only the relevant STEP relationships. Reverse reference readers accept an optional source class.

- [#15333](https://github.com/LTplus-AG/ifc-lite/pull/15333) [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07) Thanks [@louistrue](https://github.com/louistrue)! - Add phone-ready USDZ (`.usdz`) export across `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`, `@ifc-lite/mcp`, and the viewer's USD export dialog: uncompressed 64-byte-aligned OpenUSD archives with Y-up / centimetres or metres conversion, origin centering (including instanced prototypes while excluding guide meshes), and embedded PNG/JPEG surface textures.

### Patch Changes

- [#15393](https://github.com/LTplus-AG/ifc-lite/pull/15393) [`5680b61`](https://github.com/LTplus-AG/ifc-lite/commit/5680b61237effa2792d59e8c5a05fa7e665b3f02) Thanks [@louistrue](https://github.com/louistrue)! - Name the model in TypeScript and Rust merge warnings for omitted `IfcQuantityNumber` records. Each omitted quantity gets its own warning. For a blank model name, TypeScript uses the ID or the input index if the ID is also blank ([#15066](https://github.com/LTplus-AG/ifc-lite/issues/15066)).

- [#15414](https://github.com/LTplus-AG/ifc-lite/pull/15414) [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff) Thanks [@louistrue](https://github.com/louistrue)! - **Note for existing files:** If a file declares a length unit (such as millimetres) without declaring an area or volume unit, any area or volume quantities written into it by an earlier version of ifc-lite were stored in `m²` and `m³` and will now appear far too small (for example, `38.7 m²` read as `38.7 mm²`). Write those quantities again so they are saved in the derived unit.
  
  When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare ([#14995](https://github.com/LTplus-AG/ifc-lite/issues/14995)).
  
  In copy, Duplicate, array, copy to storeys, and assistant preview, refusing an element in a file whose declared length unit cannot be read (or a shared model with unknown units) now reports the unit refusal instead of claiming the element has no placement to copy from.

- [#15343](https://github.com/LTplus-AG/ifc-lite/pull/15343) [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps an empty source property or occurrence quantity set when editing a populated namesake. Filling the only source set reuses its identity when ownership permits. A name-wide property-set deletion removes the empty definitions that owner named when the edit was made. The Rust writer also skips undone journal rows. Editing quantities directly owned by a type through Rust is tracked separately in [#15104](https://github.com/LTplus-AG/ifc-lite/issues/15104).
  
  Importing a journal after restoring an entity with its original creation token now keeps the creation in journal order. STEP export uses that order when a relationship is created after a property-set deletion.

- [#15418](https://github.com/LTplus-AG/ifc-lite/pull/15418) [`084ad84`](https://github.com/LTplus-AG/ifc-lite/commit/084ad844fcf94142d7bd1db7fb1278f5df629553) Thanks [@louistrue](https://github.com/louistrue)! - Remove old property and quantity members that were retained only for a hidden edited element during visible-only STEP export. Members still referenced by the exported file are preserved.
- Updated dependencies [[`e3b2404`](https://github.com/LTplus-AG/ifc-lite/commit/e3b2404639d113f366da3576e90c21ace5626cbf), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d)]:
  - @ifc-lite/ifcx@6.2.1
  - @ifc-lite/data@7.5.1
  - @ifc-lite/mutations@6.1.0
  - @ifc-lite/parser@11.8.1
  - @ifc-lite/geometry@12.1.1

## 11.0.0

### Major Changes

- [#15326](https://github.com/LTplus-AG/ifc-lite/pull/15326) [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2) Thanks [@louistrue](https://github.com/louistrue)! - - `@ifc-lite/parser`: add optional `lengthUnitUnknown?: true` on `IfcDataStore` so sourceless tabular stores can explicitly mark an unknown, refused, absent (including older servers omitting `length_unit_scale`), or multi-project length unit without conflating it with an absent scale on synthetic stores.
  - `@ifc-lite/export`: leave out file quantities with `reason: 'unknown-unit'` in IFC5 export when `lengthUnitUnknown` is set, when a sourceless tabular store has more than one `IfcProject`, or when a sourceless tabular store has `lengthUnitScale !== 1` and a file area/volume quantity has no explicit unit; emit `stats.serverLengthUnitNote` once per IFC5 export when lengths are converted with a non-1 project scale on a sourceless tabular store.
  - `@ifc-lite/ids`: keep area and volume values unconverted (`1`) for sourceless tabular stores instead of squaring/cubing `lengthUnitScale`, and ignore `lengthUnitScale` when `lengthUnitUnknown` is set or a sourceless tabular store has more than one `IfcProject`.
  
  **Breaking for `@ifc-lite/export`:** `StepExporter`, `exportToStep` and `MergedExporter` now throw for a model without STEP records (`sourceKind: 'tabular'`), for example one opened from an IFCX file or through the server. Before, they wrote an IFC file without the content of that model, and gave no warning.
  
  - A merge that includes such a model now stops as a whole. Before, the file held the other models and left this one out without a warning. Remove such models from the list before you merge.
  - Elements created in the session on top of such a model can no longer be written to STEP. Before, the file held only those elements.
  
  To export such a model with its content, use `Ifc5Exporter`, which writes IFCX.

### Minor Changes

- [#15285](https://github.com/LTplus-AG/ifc-lite/pull/15285) [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite export` without a filter to GLB, glTF, OBJ, OpenUSD, CityJSON, CityJSONSeq, GeoParquet, Rhino 3DM, HBJSON, DFJSON, IFCX, STEP or JSON-LD is up to twice as fast and uses about half the memory. It no longer reads a sound model into the TypeScript tables before it gives the file to the exporter. Output, messages and exit codes stay the same. A model the parser has something to say about is still parsed first.
  
  - `@ifc-lite/parser` adds the small entry point `@ifc-lite/parser/step-input` with `validateStepInput`, `assertParsedEntities` and `plainStepModelBytes`, which returns the bytes of a model that needs no parse to be checked.
  - `@ifc-lite/export` adds the small entry point `@ifc-lite/export/artifact-content` with the functions that count what an exported file holds.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an element now also deletes the projections and surface features attached to it.
  
  An opening already went with its wall, but a projection (`IfcRelProjectsElement`) and a surface feature such as a road marking (`IfcRelAdheresToElement`) stayed in the model without the host that IFC requires. They now go with it, with their own shape and placement, and undo brings them all back. A feature that another element also has stays, which is new for openings too. In a file older than IFC4X3, whose schema has no `IfcRelAdheresToElement`, surface features stay. This covers `bim.store.removeEntity`, the MCP `entity_delete` tool, the CLI and the delete in the viewer, where they also leave the 3D view and the tree ([#14626](https://github.com/LTplus-AG/ifc-lite/issues/14626)).
  
  `@ifc-lite/export/step-records` exports `HOST_FEATURE_RELATIONS`, the relationships that tie such a feature to its host.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - An export to IFC2X3 or IFC4 leaves out `IfcQuantityNumber`, which exists from IFC4X3 on, and says so.
  
  Such a record made the file invalid. This covers quantities added or changed in the session and the conversion of an IFC4X3 file, for elements and types, alone and in a merge. The warning names the set, the quantity, the element and the value. A set that has nothing else in it is left out too. Export to IFC4X3 to keep these quantities.
  
  The warnings of an export now reach the person who runs it: `ifc-lite export` prints them, the viewer shows a notice for scripts that export, and the SDK passes them to the new option `onWarnings` of `bim.export.ifc`, or prints them if it is not set.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - Say which whole numbers a STEP export changed.
  
  A value with a fraction in a property that holds whole numbers only is still written rounded (`2.5` as `IFCINTEGER(3)`), and `stats.warnings` now lists every such value with its element and property. Halves go up: `2.5` becomes `3` and `-2.5` becomes `-2`. A property value that cannot be written as a whole number at all (from 1e21, or text that is no number) is written without a value, as before, and is now listed too.
  
  Values set directly on a record follow the same rule, and the line names the record and the attribute:
  
  - A whole number given with its type (`setPositionalAttribute` or `createEntity` with `{ typed: { type: 'IfcInteger', value: 2.5 } }`) is now rounded to `3`. The fraction used to be cut off to `2` without a message.
  - A fraction in an attribute that holds whole numbers only, such as `setAttribute(60, 'CreationDate', '2.5')`, is now rounded. It used to be written as `2.5`, which is not valid there. Lists count too (`RefLatitude` of `IfcSite`, `CoordIndex`). Whole numbers given as text keep all their digits.
  - A type given with the value is read in the schema of the file: `IfcCountMeasure` holds whole numbers only in an IFC4X3 file, so `2.5` is written as `3` there. IFC2X3 and IFC4 files keep the fraction.
  
  `stats.changedValues` holds these changes on their own: `entityId` is the element or type for a property, and the record itself for a value set directly on one. `recordId`, `attribute` and `written` say where the value is and what was written. A merged export lists its changes in `stats.warnings` only, has no `changedValues`, names the model, and leaves out values that are not in the merged file. `ifc-lite mutate` prints the export's warnings.

- [#15324](https://github.com/LTplus-AG/ifc-lite/pull/15324) [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e) Thanks [@louistrue](https://github.com/louistrue)! - Re-export `stepArgumentListOpenInBytes` from `@ifc-lite/export/step-records` so schema-only consumers can scan STEP record argument lists without loading the full export package.

- [#15077](https://github.com/LTplus-AG/ifc-lite/pull/15077) [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128) Thanks [@louistrue](https://github.com/louistrue)! - STEP export keeps the unit of a value it writes again ([#14672](https://github.com/LTplus-AG/ifc-lite/issues/14672)). In a metre project, 30 mm could be saved as `30.` without a unit and read as 30 m.
  
  - Editing one quantity no longer drops the units of the other quantities in its set. A copy or a split piece of an element with an edited set keeps its units too.
  - A unit named in `setProperty`, `setQuantity` or a new set is written, by symbol (`mm`), by name (`MILLIMETRE`) or by its record in the file (`#` and the record number). A unit of the file with that kind and size is reused, otherwise one is added.
  - Quantities of a type object follow the same rules. Before, the export stopped when it could not resolve a unit in such a set. Now such a unit is left out with a warning, so check `stats.warnings` if you relied on the error. One case, in the export guide, still stops it.
  - A value still loses a unit that is unknown, ambiguous, deleted or of another kind, and a quantity its unit when it changes its kind, but the export now says so.
  
  The warnings are in `stats.warnings`, alone in the new `stats.unitWarnings`, and in the warnings of a merged export. `bim.export.ifc()` in `@ifc-lite/sdk` hands them to `onWarnings` too. A sandboxed script finds every export warning in its log, and its host can receive them through the new `onExportWarnings` option of `createSandbox`. The MCP tools that write a file return them as `warnings`. The viewer shows them after an export.
  
  `@ifc-lite/parser` adds `standardUnit`, `readFileUnits`, `findFileUnit` and `unitNameStatesScale`. `extractTypeEntityOwnQuantities` with a view no longer throws for a unit it cannot read; that quantity has `explicitUnitUnresolved`, as in the other readers.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - The IFCX export writes every element of the model, wherever it hangs, except openings; type objects are not written either. It left out, without a word, what hangs directly on the project or on a bridge of an IFCX file, and in any file what has no container or parent: walls without relations, doors that only fill an opening, groups, and the parts of an assembly outside the building. Such an element is now written at the top of the file, next to the project, and gets no storey or building it does not have. What the file says bounds a space is written as such, and no longer moves a wall out of its storey. Elements in a loop of relations and elements that share a GlobalId are written too.
  
  `Ifc5Exporter` names what it does not write: `stats.leftOutElements` lists the openings and the type objects that the session changed. `stats.parametricDataLeftOut` lists the elements that lose the parametric data of their IFCX source. `ifc-lite convert --schema IFC5` prints the openings as a warning.
  
  The new option `changesOnly` writes a file that is laid over its source: it changes the place of an element in the tree only if the session created or moved it. An element of the source keeps its GlobalId there, and `stats.globalIdsLeftOut` names those whose edited GlobalId is not in the file. `changesOnly` cannot be combined with `preserveStep`.
  
  An element below an IFCX node without a class, such as a plain transform, now has a parent in the relationships of the parsed file. `DerivedEntities.parametric` lists the entities of an IFCX file that have parametric data, their own or their type's.
  
  `MutablePropertyView.getEditedEntityIds()` lists the entities that a session's edits name.

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#15075](https://github.com/LTplus-AG/ifc-lite/pull/15075) [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the georeferencing of the model, with the edits of the session over it. Before, neither was in the file. The offsets and the scale are converted to metres, the unit of IFCX geometry. A changes-only file holds an edited georeferencing, also when that is the only edit.
  
  `Ifc5Exporter` takes the edits as `georefMutations`. What the format cannot hold, such as a reference system without an EPSG code or an incomplete map conversion, is left out and named with the reason in `stats.georeferencingLeftOut`. The viewer and `ifc-lite convert --schema IFC5` show it. `resolveIfc5Georeference` gives the same answer before an export. A georeferencing that a shared room cleared stays out of the file, and a changes-only file takes it away from its source.
  
  `@ifc-lite/ifcx` exports `checkIfcxGeoreference`, the rule of its reader, for writers, and `parseIfcx` returns the paths of the nodes that carry the value as `georeferencePaths`. In `@ifc-lite/parser`, `MapConversion.unstated` names the coordinates the file does not state, which are still read as 0, `MapConversion.zeroFactors` names factors the file states as 0, `IfcDataStore.sourceGeoreferencing` keeps what the file states where a shared room replaced `georeferencing`, and `GeoreferenceInfo.ifcxPaths` holds those paths.

- [#15217](https://github.com/LTplus-AG/ifc-lite/pull/15217) [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes measures in properties in SI units with their type and unit, as it does for quantities. Before, a length property of 3000 in a millimetre file stayed 3000 without a unit, and readers of IFCX take lengths as metres. Lists and ranges are converted number by number, and a range of lengths in metres is written under an official name such as `Height` too. Temperatures become kelvin, and a count keeps its fraction. In a file with several projects the properties of an element are converted with the units of its own project. Units changed in the session count. A value whose unit was named in an edit keeps that unit, and values of an IFCX source keep their type and unit.
  
  `Ifc5ExportResult.stats.propertiesLeftOut` lists each property left out because of its unit or value and why: a measure whose unit is not known, a table, a range or group that would lose a bound or a unit, or a value under an official name that stands for something else, such as a plain number called `Height`. That includes a number without a type or unit that is added to an IFCX model under an official name; such values already in the file stay as they are. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. A property read from an IFCX file in the SI unit of its measure now has the size of that unit (`unitSiScale`).
  
  A `changesOnly` export removes the old value of an edited property from its source if the new one is not in the file under the same key.
  
  The parser reads the unit of an enumerated value from its `IfcPropertyEnumeration`. Before, the value counted as one in the unit of the project. `readCurrentProjectUnits` can be asked for the currency alone (`MONETARYUNIT`), so that a unit of another kind that cannot be read does not hide it.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export contains the quantities of the elements. They were left out before, and the export did not say so. With `onlyKnownProperties: false` (also used by "Export modified IFC" and `ifc-lite convert`) every quantity is written with its set, type and unit, and is the same after the file is opened again. By default only the quantities the official IFC5 schema has a name for are written, as for properties. Values from a STEP file are written in SI units, since IFCX has no project units: 3000 mm become 3 m.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` lists each quantity that is not in the file and why. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. IFCX files read a value of type `IfcQuantityLength`, `IfcQuantityArea` and so on as a quantity of that type, in any set.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export says which elements belong to a system or zone. The members were lost before, from an IFC file as well as from an IFCX one. A `changesOnly` file holds the systems of an element when the session changed them.
  
  IFCX has no way to state the members of other groups, such as an `IfcGroup` or `IfcAsset`. `stats.groupMembersLeftOut` lists those groups, and the viewer and `ifc-lite convert --schema IFC5` name them.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Keep a host element and what it hosts together in two more partial exports.
  
  - The visible-only IFCX export now treats openings, projections and surface features as the IFC export does. An isolated element brings them into the file unless they are hidden themselves, and a hidden element no longer leaves them behind. An opening is still not written itself but named in `stats.leftOutElements`, also when it was selected without its host. A changes-only file is not affected: it has the edited elements and nothing of their hosts or features.
  - The anonymized extract now includes the projections (`IfcRelProjectsElement`) and surface features (`IfcRelAdheresToElement`, IFC4X3) of the selected elements, and the host of a selected feature. Switch them off with `IfcRelProjectsElement: false` and `IfcRelAdheresToElement: false` in `collectRelatedEntities`, with `--no-rel-projects-element` and `--no-rel-adheres-to-element` in `ifc-lite anonymize`, or with `exclude_relationships` in the MCP tool `model_anonymize`. The anonymized export dialog has a switch for each.

- [#15082](https://github.com/LTplus-AG/ifc-lite/pull/15082) [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e) Thanks [@louistrue](https://github.com/louistrue)! - A shared room keeps the paths of an IFCX file as they are. `wall` and `/wall` of one file were one element in the room, and a file saved from the room had a slash before every path, so laid over the original it added elements and changed none. Rooms created before stay as they were.
  
  `@ifc-lite/collab`: a model slot has an optional `paths: 'verbatim'`, on `ModelSlotRecord` and `ModelSlotRef`. It is written once, with `createModelSlot`, and `prefixPathForSlot` spells paths by it; without it nothing changes.
  
  `@ifc-lite/export`: a `stripPathPrefix` that ends in a slash (`/m1/`) removes that slash as well, which gives the paths of the original file.

- [#15170](https://github.com/LTplus-AG/ifc-lite/pull/15170) [`f0526e8`](https://github.com/LTplus-AG/ifc-lite/commit/f0526e86d4d225a5b19d576fae776b4fec234c8f) Thanks [@louistrue](https://github.com/louistrue)! - A section export no longer warns about elements that the section cut away, for one model and for several. A warning about a property, a set or a relation goes with its element, and stays while a kept element still uses the record. Warnings about the whole file stay. A warning can be about a group of elements, such as those with a unit that was not written, or those whose property sets changed places in IFC2X3: if the section cut away some of them, it says how many it kept and names the first three.
  
  `stats.recordWarnings` of a STEP export says which records a line in `stats.warnings` is about: one entry with `recordId` and `message` for each record. `elementGroup: true` marks the entries of a line about a group of elements. Values written rounded are in `stats.changedValues`, as before.

- [#14830](https://github.com/LTplus-AG/ifc-lite/pull/14830) [`0f48367`](https://github.com/LTplus-AG/ifc-lite/commit/0f48367f2333bb0c291ef5da864375619fb00847) Thanks [@louistrue](https://github.com/louistrue)! - Add a bounded OOXML `.xlsx` workbook reader (`readXlsxWorkbook`, `selectXlsxHeaderRow`, `deduplicateXlsxHeaders`, `XlsxReadError`, and the limits for rows, columns, cells, empty cells, and text) supporting sheet visibility metadata, shared/rich strings, dates, number formats, cell indentation, merged cells, and header-row selection while refusing invalid archives, broken XML, missing parts, contradictory cells, unknown cell and number formats, invalid dates, and files over the configured limits. Rows and cells without content have their own limit (`maxEmptyCells`). `escapeXlsxCellText` keeps text such as `_x0041_` literal in a cell you write.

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

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - The warning about an `IfcQuantityNumber` that an IFC2X3 or IFC4 export leaves out names the quantity, its value, its set and its element also when the file has a comment before them. Before, the name was empty.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Counts set directly on a record follow the IFC version of the exported file.
  
  - An export from IFC4X3 to IFC4 or IFC2X3 keeps the fraction of `CountValue` and of a value typed as `IfcCountMeasure`. Before, `2.5` was written as `3`, and a value from 1e21 on stopped the export.
  - An export from IFC4 or IFC2X3 to IFC4X3 rounds such a value and names it, as it does for a count in a rewritten quantity set. Before, the value was left out, and the quantity was not valid without it. A value from 1e21 on stops the export, because IFC4X3 has no number for it.
  - An edit that was refused is also named when its property was renamed in the same session.

- [#15012](https://github.com/LTplus-AG/ifc-lite/pull/15012) [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3) Thanks [@louistrue](https://github.com/louistrue)! - STEP export and subset export now write the records of the opened file in the order they have in that file ([#14624](https://github.com/LTplus-AG/ifc-lite/issues/14624)).
  
  Before, both sorted them by record number. Only the relations that attach property and quantity sets already kept their place.
  
  `exportStep` with a mutation log, the writer for files too large for `StepExporter`, sorted these relations by number too, and now keeps the file order as well. If a file had them in another order, saving it with this writer changed the order of an element's sets, even without an edit. When an element has two sets with the same name, a later edit by name could then reach the other set.
  
  Property records that were indexed separately on large files are also written at their own place now, not after all other records.
  
  If a file uses one record number twice, once for a property value and once for something else, `StepExporter` could write both. It now writes only the last of them and reports the other.
  
  A conversion from IFC2X3 can need new record numbers for material and profile values. When the free numbers run out, the record that comes first in the file now keeps its value, and `analyzeConversionLoss` reports the ones that lose theirs.
  
  On large files, where property values are indexed separately, `analyzeConversionLoss` missed the records an upgrade leaves out because a required reference is lost. It reports them there too now.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - Write counts as whole numbers in IFC4X3, whose `IfcCountMeasure` is an integer.
  
  A count set in the session was written as `3.` or `2.5`, which is not valid there. It is now `3`, and a fraction is rounded and listed in `stats.warnings` and `stats.changedValues`. This holds for quantity sets of elements and types and for properties of type `IfcCountMeasure`. A count quantity from 1e21 is an error, as IFC4X3 has no way to write it. The same holds for a value set directly in a whole-number attribute, and a number given there as text is now written as a number. IFC2X3 and IFC4 files keep the fraction. In a merge the schema of the merged file decides.
  
  The Rust writer (`exportStep`) does the same, also for an `IfcCountMeasure` set directly on a record. It also rounds a whole number given with its type, such as `IfcInteger`, instead of cutting the fraction off. The warnings are in the result of the Rust crate; `exportStep` returns only the file.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Write a whole number in every length attribute with a decimal point.
  
  A new L or C profile with a width of 100 was written with `100`, which is not valid STEP for a length. It is now `100.`. The same holds for the height of `IfcRectangularPyramid`, `IfcRightCircularCone` and `IfcRightCircularCylinder`, for the width and height of `IfcChamferEdgeFeature` in IFC2X3 and for the height of `IfcRigidOperation` in IFC4X3. If one of these attributes is set by name to text that is not a number, the edit is left out with a warning, as for the other lengths. The Rust writer (`exportStep`) does the same.

- [#15231](https://github.com/LTplus-AG/ifc-lite/pull/15231) [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b) Thanks [@louistrue](https://github.com/louistrue)! - A model whose map conversion states only one of `XAxisAbscissa` and `XAxisOrdinate` is now shown without rotation everywhere ([#14849](https://github.com/LTplus-AG/ifc-lite/issues/14849)).
  
  - IFC gives neither value a default, so one alone says nothing about the rotation. The parser already read it that way; the viewer's map, sun, DXF export, point cloud alignment and placement tools, and the IFCX export, filled in the missing value and turned the model, by up to 180°.
  - Moving a model without turning it no longer writes a rotation the file did not state.
  - `@ifc-lite/parser` exports `mapAxisPair`, the rule itself.
  - The georeferencing check also reports a lone `XAxisAbscissa` of -1, which other software may read as a half turn.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Write plain numbers in IFC2X3 structural boundary-condition attributes as bare STEP REAL literals rather than type-qualified wrappers in both the TypeScript and Rust STEP writers.
  
  In IFC2X3, `IfcBoundaryNodeCondition`, `IfcBoundaryNodeConditionWarping`, `IfcBoundaryEdgeCondition`, and `IfcBoundaryFaceCondition` declare their stiffness attributes as direct REAL measures rather than `SELECT` types. Both `serializeQualifiedSelectSlot` (TypeScript) and `qualified_select` / `SELECT_SLOTS` / `SELECT_LEAVES` (Rust) now resolve `SELECT` slots and their members against the file's schema registry instead of always consulting IFC4, so IFC2X3 exports emit bare REAL literals (`2000.`) while IFC4 and IFC4X3 exports keep auto-qualification (`IFCLINEARSTIFFNESSMEASURE(2000.)`).

- [#15054](https://github.com/LTplus-AG/ifc-lite/pull/15054) [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53) Thanks [@louistrue](https://github.com/louistrue)! - Saving as IFC2X3 keeps the order of property and quantity sets with the same name on an element where the file allows it.
  
  IFC2X3 lets one relation name a set, so relations to one set are joined. The first one in the file took the set, which could move it in front of another set with the same name; an edit by that name then reached a different set. A later relation now takes the set when that keeps the order. Where elements carry two such sets in opposite orders, one of them still changes, and the export still warns about it ([#14834](https://github.com/LTplus-AG/ifc-lite/issues/14834)).

- [#15012](https://github.com/LTplus-AG/ifc-lite/pull/15012) [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3) Thanks [@louistrue](https://github.com/louistrue)! - Saving an IFC4 or IFC4X3 model as IFC2X3 now writes one `IfcRelDefinesByProperties` for each property or quantity set, listing every element that carries it ([#14635](https://github.com/LTplus-AG/ifc-lite/issues/14635)).
  
  Before, a copied, duplicated or mirrored element and its source each kept a relation to the same set, and so did elements of an opened file that already had two relations to one set. IFC2X3 allows only one, so checkers reported the file as invalid. No property values were wrong or missing.
  
  The relation that comes first in the file keeps its number and GlobalId. If it names several sets, it keeps them for the first one that no earlier relation has taken. An element's sets can change places when an earlier relation takes over one of them; no set or value is lost, and a warning names the elements when two sets with the same name swap. Another warning names a relation that is no longer written if its Name or Description was edited in the session. An element listed twice in a relation is now listed once. IFC4 and IFC4X3 output does not change, and neither do relations nobody edited when an IFC2X3 file is saved as IFC2X3.

- [#15182](https://github.com/LTplus-AG/ifc-lite/pull/15182) [`0847da9`](https://github.com/LTplus-AG/ifc-lite/commit/0847da9ac2c863aea6dc478c1e1a784b986daab7) Thanks [@louistrue](https://github.com/louistrue)! - Keep the range of a bounded numeric property in the IFCX export.
  
  `Ifc5Exporter` wrote `null` for an `IfcPropertyBoundedValue` with a lower and an upper bound. It now writes the range as text, for example `9 [1 – 9]`, as it does for list and enumerated values. Other text in a numeric property is kept as text too, and blank text is written as `null` instead of `0`. A bounded value with a single bound is still a number.

- [#14999](https://github.com/LTplus-AG/ifc-lite/pull/14999) [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41) Thanks [@louistrue](https://github.com/louistrue)! - A changes-only IFCX file gives an element whose storey or other parent was deleted the place it has in a full export. With `isolatedEntityIds`, it holds the move of an element only if the selection names the element, a relation that places it, or the parent whose removal moved it. An element whose new parent is not in the file and not in its source goes below the closest parent that is, so nothing disappears from the tree.
  
  The messages of the viewer and of `ifc-lite convert` about openings that an IFCX file does not hold as elements no longer claim that the shapes in the file have the holes. For an IFC model, the "Export modified IFC" button explains with the right reason why its georeferencing edits cannot be exported.

- [#15239](https://github.com/LTplus-AG/ifc-lite/pull/15239) [`d6a0144`](https://github.com/LTplus-AG/ifc-lite/commit/d6a01442799d73da299dafa02b6319a0c0690f11) Thanks [@louistrue](https://github.com/louistrue)! - Allow IFCX georeference export to accept explicitly confirmed map-conversion coordinates even when their numeric value matches the source file (for example, confirming a geographic height in a renamed projected CRS).

- [#15075](https://github.com/LTplus-AG/ifc-lite/pull/15075) [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export keeps every colour and opacity of an element that is drawn in several pieces. It gave the whole element those of its first piece, so a wall with a fully transparent piece could end up invisible. Such an element now has one child mesh node per colour; an element in one colour is written as before. The file no longer depends on the order of the pieces, so a model that is reopened from the browser's stored copy gives the same data as on its first opening.
  
  `stats.meshCount` of `Ifc5Exporter` now counts the mesh nodes in the file. Before, it counted an element without textures once, however many pieces it had. An element in several colours now counts once per colour, so the number can be higher than before.
  
  `changesOnly` of `Ifc5Exporter` is refused together with geometry: laid over its source, the file would draw the element twice. Set `includeGeometry` to `false`, as the viewer does.

- [#15078](https://github.com/LTplus-AG/ifc-lite/pull/15078) [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. This also holds for the quantity sets a type names itself, and for a session that reads only the file.
  
  What cannot be written is named, and nothing else is lost with it. A quantity without a value is left out and named; before, the file said 0. An unreadable quantity set costs only its own quantities. After an edit of a project unit, only the quantities that depend on this unit can be left out. `readCurrentProjectUnits`, asked for some unit types only, no longer fails because a unit of another type was deleted.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.
  
  A quantity that the session measured again after an edit of the shape keeps its size, also where its number equals the one of the file or the user typed over it. `QuantityBaseRevision` therefore has two new optional fields, which `refreshedBaseQuantitySets` fills: `globalId` of the set, and `measured`, the names of the quantities measured from the shape. Where it stays open which values were measured, a quantity is named instead of written with a guessed size.
  
  SDK, CLI and MCP sessions read an edited quantity record too, for elements and types. `bim.quantities()` returned the value of the file before.

- [#15325](https://github.com/LTplus-AG/ifc-lite/pull/15325) [`b057848`](https://github.com/LTplus-AG/ifc-lite/commit/b05784870eef53ddbab4a827e88f6f35e98717c7) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export of a file with several projects writes each quantity in the units of the project its element belongs to. Before, the units of the first project counted for all of them, so a length of 3000 in a second project in millimetres was written as 3000 m and not as 3 m. A quantity of an element without a project is left out and named in `stats.quantitiesLeftOut` where the projects have different units.
  
  For a model without its source text, areas, volumes, weights and times are left out and named too, unless its units were stated. Before, areas and volumes were worked out from the length unit, although the file may have declared another unit for them. A model that a server opened in metres keeps its areas and volumes. Its weights and times are left out and named like those of any other server model, because the server does not state their unit.
  
  A `changesOnly` export now removes the old properties and quantities of an element that left its project where their units are no longer known. Before, laying it over its source kept them.

- [#15159](https://github.com/LTplus-AG/ifc-lite/pull/15159) [`3203f2c`](https://github.com/LTplus-AG/ifc-lite/commit/3203f2c14a696aba24b4a766f2cd384c53b336d7) Thanks [@louistrue](https://github.com/louistrue)! - A changes-only IFCX file states what was removed from an element. A deleted property, a deleted quantity and a cleared description are written as `null`, which removes the value when the file is laid over its source. A cleared name is written as an empty text, because without a name a reader shows the old one from the tree. Before, the old value came back without a word.

- [#15166](https://github.com/LTplus-AG/ifc-lite/pull/15166) [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be) Thanks [@louistrue](https://github.com/louistrue)! - Verify deferred quantity file-unit constraints (unreadable units and non-standard SI scales) atomically when `setQuantityExtractor` connects a source or when a base provider is passed to `getQuantitiesForEntity`, preventing a journal loaded before the file from silently inheriting another file's unit. Adds optional `pendingUnit` and `unitSiScale` fields to `QuantityMutation` to track deferred unit checks and retain recorded SI scales across settlement, export/re-import, and undo.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - A merged export now names everything that is missing from it because a model was edited.
  
  - A relationship or style that is missing because an edit deleted what it refers to now has a line in `stats.warnings`, with the name of the model in front. So does a type assignment that ended because an element got another class. A single export already listed them; a merge left them out without a message.
  - An edited model with two records under one id is named too: only the last one is written.
  - The lines about records left out now always write the class in the IFC spelling, such as `IfcRelAggregates`, also for relationships and styles created in the session.

- [#15061](https://github.com/LTplus-AG/ifc-lite/pull/15061) [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744) Thanks [@louistrue](https://github.com/louistrue)! - Name the edits a merge did not write.
  
  - A merge now says which edits of a model it refused, such as `LongDescription` on an `IfcTask` in an IFC2X3 file. Before, such an edit was missing from the merged file without a message.
  - The types for viewer scripts no longer offer `onWarnings` in `bim.export.ifc`. A script could not receive the call. The viewer still shows a notice and prints the messages to the console.

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - A merged export no longer writes two records under one id when a source file repeats an express id.
  
  - Only the last record of such an id is written, as in a single export and in the Rust merge. `export`, `exportAsync` and `exportBlobAsync` all wrote both before, which made the merged file invalid.
  - `stats.warnings` names each such id, with the name of the model in front.
  - The earlier record no longer counts for anything else in the merge, such as a second project or an empty storey it seemed to fill.
  
  A number that is not finite (`Infinity` or `NaN`) leaves an attribute or property without a value. The export now names it in `stats.warnings`; before, only whole-number properties were named.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - Write an attribute set by name to the attribute of that name in the schema of the file.
  
  In an IFC2X3 file, `setAttribute` on a record created in the session could overwrite another attribute, as the place was looked up in IFC4. IFC2X3 orders 19 classes differently, among them `IfcTask`, `IfcApproval`, `IfcCostSchedule` and `IfcPixelTexture`: setting `Status` of a created `IfcTask` changed its `WorkMethod`. In IFC4X3, `IfcGridPlacement` had the same problem.
  
  Also fixed:
  
  - Attributes that only IFC2X3 or IFC4X3 has under that name (`TaskId` of `IfcTask`, `PredefinedType` of `IfcAnnotation`) are now written in a created record too. The edit used to be dropped without a message.
  - Text, enumerations, numbers and references are written in the form the schema of the file asks for. In IFC2X3, a reference to a date, such as `CreationDate` of `IfcWorkSchedule`, was written as text.
  - A created record that is filled up to its full length gets the number of attributes its class has in that schema: 8 for an IFC2X3 `IfcBeam`, not 9.
  - `Coordinates` of `IfcTriangulatedFaceSet` and `IfcPolygonalFaceSet` can be set to another point list by name. The edit used to be refused as "not a number".
  - If the class has no attribute of that name in the schema of the file, `stats.warnings` now says so, and `effectiveSourceRecord` and `effectiveCreatedRecord` list the edit in `notWritten`.

- [#15263](https://github.com/LTplus-AG/ifc-lite/pull/15263) [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5) Thanks [@louistrue](https://github.com/louistrue)! - Text that is not a number is no longer written into numeric attributes by positional edits or on entity creation.
  
  Setting a whole-number, decimal or count attribute by position to a non-numeric value (including empty text) now keeps its previous value and reports a warning. When a created entity carries such a value, the attribute is written as `$` and reported in the warnings, both alone and in a merge. Numeric text (`'3'`), `$` and `*` continue to work as before.

- [#15079](https://github.com/LTplus-AG/ifc-lite/pull/15079) [`43dd4c7`](https://github.com/LTplus-AG/ifc-lite/commit/43dd4c70c4b735f1d8003a3031737a51a24acc29) Thanks [@louistrue](https://github.com/louistrue)! - Keep the declared STEP type when an edited whole-number property can still be written under that type after rounding. An IfcPositiveInteger that rounds to zero is written as an IfcInteger.

- [#15148](https://github.com/LTplus-AG/ifc-lite/pull/15148) [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9) Thanks [@louistrue](https://github.com/louistrue)! - Editing one quantity in the STEP export no longer changes the rest of the model's quantities ([#15056](https://github.com/LTplus-AG/ifc-lite/issues/15056)).
  
  - The other quantities of the set stay the records of the file, with their unit, Description and Formula. Complex quantities (`IfcPhysicalComplexQuantity`) were dropped from the set and now stay in it.
  - When an element has two quantity sets with the same name, the edit changes one of them and the other stays as it is. Both used to get a new GlobalId and lose their Description and MethodOfMeasurement.
  
  The Rust writer (`exportStep` with a mutation log) does the same, and there too a renamed and edited quantity set is saved once ([#14842](https://github.com/LTplus-AG/ifc-lite/issues/14842)).

- [#15011](https://github.com/LTplus-AG/ifc-lite/pull/15011) [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72) Thanks [@louistrue](https://github.com/louistrue)! - Relations naming several property sets: carrying an element's sets over to its copy a second time no longer adds a second relation for a quantity set the copy already has, and a relation the STEP export adds never takes the GlobalId of another record in the file, whatever its class, also when that GlobalId was edited in the session.

- [#15005](https://github.com/LTplus-AG/ifc-lite/pull/15005) [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79) Thanks [@louistrue](https://github.com/louistrue)! - An element with colours per triangle or a texture keeps them after an edit. Moving it, copying it or undoing a door in it drew it in one colour without its texture until the model was opened again. The saved file was not affected.

- [#15148](https://github.com/LTplus-AG/ifc-lite/pull/15148) [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9) Thanks [@louistrue](https://github.com/louistrue)! - A quantity set that was renamed and then edited in a session is saved once, not twice.
  
  The STEP export looked for the original set under the name it has in the file, so it left it in the file with the old value and wrote a second set with the same new name beside it. It now goes by the current name: the file has one set with the new name, the new value and every quantity nobody changed ([#14842](https://github.com/LTplus-AG/ifc-lite/issues/14842)).

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - A number that an attribute cannot hold no longer stops the export when a later edit of the same record replaced it.
  
  A whole-number attribute has no STEP spelling from 1e21 on. When such a value was set and then cleared or corrected, the export still stopped with an error. It now stops only if the value is still there once all edits of the record are applied.

- [#15292](https://github.com/LTplus-AG/ifc-lite/pull/15292) [`ba91ba6`](https://github.com/LTplus-AG/ifc-lite/commit/ba91ba6033565a2fe85ba10b574324039de414b8) Thanks [@louistrue](https://github.com/louistrue)! - A colour or texture map whose class was changed during a session (for example from `IfcIndexedColourMap` to `IfcIndexedTriangleTextureMap`, or back) now stays with the shape it names when the viewer re-meshes an element and when saving a partial STEP file ([#15017](https://github.com/LTplus-AG/ifc-lite/issues/15017)).
  
  - `presentationMapTarget` resolves `MappedTo` using the record's post-retype class and attribute slot (via `effectiveAttributeRef`) instead of reading the pre-retype class from the source index or indexing a compacted reference-group list.
  - Retyping a source or overlay-created map carries `MappedTo` over by name using the STEP writer's layout lookup (`lookupEntityInfo`), so unmapped attributes and zero-attribute classes like `IfcVertex` are dropped instead of read positionally.
  - `collectStyleEntities` walks the effective post-edit references of mutated and retyped source style/map records iteratively (avoiding call-stack spread limits on large layers) so a partial save pulls in the map's new colour or texture resources instead of scanning pre-edit source bytes.

- [#15281](https://github.com/LTplus-AG/ifc-lite/pull/15281) [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de) Thanks [@louistrue](https://github.com/louistrue)! - Converting an IFC2X3 file to IFC4 or IFC4X3 now warns when populated schedule or order attributes cannot be carried over into the new file. This covers populated dates, durations, criticality, and progress on `IfcScheduleTimeControl`, and populated own attributes on `IfcMove`, `IfcOrderAction`, `IfcTimeSeriesSchedule`, and `IfcProjectOrderRecord` (unset slots are not reported). The warning appears in the export dialog of the viewer, in `ifc-lite convert`, `ifc-lite export --format ifc`, and `ifc-lite merge`, in `bim.export.ifc` via `onWarnings`, and in the MCP tools `model_convert` and `model_merge`.

- [#15197](https://github.com/LTplus-AG/ifc-lite/pull/15197) [`2c264ea`](https://github.com/LTplus-AG/ifc-lite/commit/2c264ea4ebc57f12c15b1fc6516b239c5767a10e) Thanks [@louistrue](https://github.com/louistrue)! - STEP export no longer writes a bare number when an attribute whose schema type is a SELECT of measures (such as `IfcFixedReferenceSweptAreaSolid.StartParam` in IFC4X3) is edited by name ([#14985](https://github.com/LTplus-AG/ifc-lite/issues/14985)). Unambiguous single-measure SELECTs are type-qualified automatically; ambiguous or invalid values leave the slot unchanged and report a warning.

- [#15054](https://github.com/LTplus-AG/ifc-lite/pull/15054) [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53) Thanks [@louistrue](https://github.com/louistrue)! - A record number inside a comment (`/* ... */`) in the list of a property set, such as a note of which property stood there before, no longer counts as a property of the set when the set is saved again after an edit. A comment also no longer hides the properties that are in the list ([#14842](https://github.com/LTplus-AG/ifc-lite/issues/14842)).

- [#15046](https://github.com/LTplus-AG/ifc-lite/pull/15046) [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf) Thanks [@louistrue](https://github.com/louistrue)! - Renaming an element to `*` saves the name as text; it was written as the STEP token for a derived value. A created element whose name is marked as text with `{ literal: ... }`, such as a name that looks like a record reference (`#` and a number), now reads back with that name before the export too.

- [#15201](https://github.com/LTplus-AG/ifc-lite/pull/15201) [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e) Thanks [@louistrue](https://github.com/louistrue)! - Write blank text in a numeric property as no value in the STEP export.
  
  An edited Real or Integer property holding empty or blank text was exported as `IFCREAL(0.)` or `IFCINTEGER(0)`, a value nobody entered. It is now `$`, as text that is no number already was. A stated zero, also as the text `'0'`, is still written.

- [#15046](https://github.com/LTplus-AG/ifc-lite/pull/15046) [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf) Thanks [@louistrue](https://github.com/louistrue)! - A file that uses one record number twice no longer selects the wrong element by GlobalId. The GlobalId of the replaced record is reported as not found, instead of giving the record that took its number.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Extracting part of a damaged IFC file (`extract-entities`, `model_extract`) no longer writes relations with references to records that the file does not have. An assembly keeps the parts, and an element the openings, projections and surface features, that are there. An `OwnerHistory` that is missing in the file is written as `$`. IFC2X3 requires one: there the relation gets the `OwnerHistory` of its host, or keeps `$` if the host has none, and a warning says so (`Subset.warnings`, stderr of the CLI, `warnings` of `model_extract`).

- [#15015](https://github.com/LTplus-AG/ifc-lite/pull/15015) [`f088688`](https://github.com/LTplus-AG/ifc-lite/commit/f088688ca67967c17b632277ecb579c844c01c42) Thanks [@louistrue](https://github.com/louistrue)! - Keep surface features with their host in partial exports. A visible-only IFC export and a subset (`ifc-lite extract-entities`, the MCP `model_extract` tool) did not know `IfcRelAdheresToElement` of IFC4X3. An isolated or selected element now brings its surface features into the file, unless a feature is hidden itself, and a hidden element no longer leaves its features behind.
  
  A subset leaves out a relation between a host and its features when none of the features it names is in the file, and selecting a storey stays fast for long chains of hosted elements.

- [#15113](https://github.com/LTplus-AG/ifc-lite/pull/15113) [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5) Thanks [@louistrue](https://github.com/louistrue)! - Text that is not a number is no longer written into an attribute that holds whole numbers.
  
  Setting such an attribute by name to a text like `many` wrote the quoted text into the file, which is not valid. The edit is now refused, as it already was for decimal attributes: the attribute keeps its old value and a warning names the edit. Numbers, `$`, `*` and an empty value are written as before.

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

- [#15220](https://github.com/LTplus-AG/ifc-lite/pull/15220) [`442f74c`](https://github.com/LTplus-AG/ifc-lite/commit/442f74cf0671a6285ba8a90ca183f2cf5382f350) Thanks [@louistrue](https://github.com/louistrue)! - `StepExporter` saves the property and quantity sets that only an undone edit names as the file has them, with their GlobalIds and relations ([#15105](https://github.com/LTplus-AG/ifc-lite/issues/15105)). Before, deleting a property set and undoing it lost an empty set of the same name and gave the other a new GlobalId.

- [#15184](https://github.com/LTplus-AG/ifc-lite/pull/15184) [`f661f4c`](https://github.com/LTplus-AG/ifc-lite/commit/f661f4c856a08bdde513de960e1bd40855b639c5) Thanks [@louistrue](https://github.com/louistrue)! - Report selected openings, projections, and surface features omitted from visible-only IFC and IFCX exports when their host element is excluded.
  
  `StepExporter` and `MergedExporter` now add a warning for each selected, non-hidden hosted feature left out with its host, and `Ifc5Exporter` reports it in `stats.leftOutElements` with reason `'host-excluded'` so the viewer export notice names it.
- Updated dependencies [[`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1), [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/mutations@6.0.0
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/geometry@12.1.0
  - @ifc-lite/codegen@1.21.6
  - @ifc-lite/ifcx@6.2.0

## 10.0.1

### Patch Changes

- [#14693](https://github.com/LTplus-AG/ifc-lite/pull/14693) [`a8a673c`](https://github.com/LTplus-AG/ifc-lite/commit/a8a673cb53dd0650ff84532d005e98ad7e90729b) Thanks [@louistrue](https://github.com/louistrue)! - A copied, mirrored or split element or room that shares several property sets through one `IfcRelDefinesByProperties` now saves them as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` in IFC4 and IFC4X3. Before, STEP export wrote the bare list `(#a,#b)`, which the schema does not allow and strict readers reject. This holds for every such relation created or edited in a session, whichever form the opened file used.
  
  STEP export to IFC2X3, which has no such list, now writes one relation per set. Before, converting an IFC4 file dropped the sets of a typed list and left a bare one in place.
  
  A rewritten relation that repeats a set now names it once, and one that comes down to a single set names it as a plain reference.
  
  Saving an opened file again and `serializeSubset` now keep its `IfcRelDefinesByProperties` in the order the file has them. Both sorted them by number before, so a relation that an earlier save split could change places with a later one, and the next edit by name would reach the wrong one of two sets with the same name.
- Updated dependencies [[`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`b851dac`](https://github.com/LTplus-AG/ifc-lite/commit/b851dac810a39147b296e44e4494057799ebd0b1), [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff), [`72406e2`](https://github.com/LTplus-AG/ifc-lite/commit/72406e20ced15ef280a66a0f99b562ca656c6237), [`c7e8937`](https://github.com/LTplus-AG/ifc-lite/commit/c7e8937f3d954f5d0f9db2a9b6603bf7fb7e9eb0), [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950), [`050c929`](https://github.com/LTplus-AG/ifc-lite/commit/050c929e7366487f6e65f4e73194ffe37eab2b8f)]:
  - @ifc-lite/data@7.4.2
  - @ifc-lite/geometry@12.0.1
  - @ifc-lite/mutations@5.4.0
  - @ifc-lite/parser@11.7.0

## 10.0.0

### Major Changes

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models no longer misreads the angles, areas and volumes of a model whose units differ from the first model's. Only the length unit was compared, so a model in radians merged into one in degrees kept its numbers and its bends and arcs collapsed, without a warning. By default a model that holds values in another plane angle, area or volume unit now stays its own `IfcProject`, as one in another length unit already did, and the warning names the units that differ. A model without such values still merges into one project, since nothing in it can be misread; in doubt a unit counts as used. An already merged model now merges only if every one of its projects fits, and `normalize` rescales it only if its projects share their units. A unit whose definition leads back to itself is unreadable instead of blocking the merge. Rounded conversion factors, such as a degree written as `1.745E-2`, count as the same unit. `unitReconciliation: 'normalize'` does not convert angles, so it also keeps a model with values in another plane angle unit apart. The merged file then has more than one `IfcProject`, which strict validators reject, and is correct for software that applies each project's own units; ifc-lite's own geometry still reads the whole file in the first project's units. Other units, such as mass, flow, pressure or currency, still do not keep a model apart and their values are still not converted, but the merge now warns and names the units that differ. A repeated GlobalId no longer unifies onto a copy in such a separate project.
  
  Breaking: by default, a later model in the first model's length unit that holds values in another plane angle, area or volume unit is no longer merged into the first model's `IfcProject` but kept as its own, and `normalize` now keeps any model with values in another plane angle unit apart. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. If all models share one length unit, `unitReconciliation: 'assume-shared'` (`--unit-reconciliation assume-shared` in the CLI, `unit_reconciliation` in the MCP tool `model_merge`) still merges them into one project as before, without a conversion or a unit warning. `exportMerged` in `@ifc-lite/wasm` and `@ifc-lite/geometry` has no option for that.

- [#14485](https://github.com/LTplus-AG/ifc-lite/pull/14485) [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f) Thanks [@louistrue](https://github.com/louistrue)! - Merging models puts fewer elements on the wrong floor or in the wrong building. A storey of a later model is matched to one of the first model only inside the building its own building was matched to, so two buildings that both have an "EG" keep their storeys apart. All storey names are matched before any elevation. Where a building repeats a name, equally close storeys pair up from the lowest, not in file order. By elevation, a storey goes to the nearest one, at most 0.5 m away in any length unit, instead of the first one within 0.5 model units or 1 % of its elevation, which was a floor too low at absolute heights. Where the storey names of the later model are shifted, such as "Level 0" to "Level 2" against "Level 1" to "Level 3", elevations decide if they match more storeys than the names do, whatever order the storeys and files are listed in. Names and elevations alone cannot always tell a shifted name from another height zero, so the merge now warns about storeys that joined one at another height and names them. A site, building or storey that repeats a GlobalId of the first model is matched to it, unless one model uses the GlobalId twice, or the GlobalId contradicts a storey's name and height and another storey fits both (with `by-name`, the name alone); such a container is now written on its own with a new GlobalId, unless its name or height matches it. Buildings that share a name are matched in file order; before, the first of them went to the last one of the first model. Storeys in IFC4X3 facilities stay in their own facility. The TypeScript merge reads elevations with the shared STEP number reader, so `1.E400` is no height instead of one that matches every storey. A storey whose building is kept apart, or with two equally near storeys, is now written on its own.
  
  Breaking: storeys of a later model can now join a different storey of the first model than before, or be written on their own. Unless a repeated GlobalId matches it, a storey only matches inside its own building and, by elevation, only the nearest storey at most 0.5 m away. `ifc-lite merge` in `@ifc-lite/cli` and `GeometryProcessor.exportMerged` in `@ifc-lite/geometry` therefore give different results by default as well. `mergeStoreys` (`--merge-storeys` in the CLI, `merge_storeys` in the MCP tool `model_merge`) still chooses between names and elevations, but every mode follows the new rules, and no option in any package restores the old matching.

- [#14619](https://github.com/LTplus-AG/ifc-lite/pull/14619) [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5) Thanks [@louistrue](https://github.com/louistrue)! - Breaking: a section export now throws for some files that used to return a result. This affects `GeometryProcessor.planSectionExport` in `@ifc-lite/geometry` and `exportSectionedStep` in `@ifc-lite/export`, which pass on the error from `@ifc-lite/wasm`. `@ifc-lite/wasm` 19 refuses more elements and records, and one refused element or record stops the section export of the whole file. These cases are known:
  
  - a cylindrical face with a zero, negative or missing radius, or a missing or unresolved position ([#14118](https://github.com/LTplus-AG/ifc-lite/issues/14118))
  - an extruded solid with a zero, negative or non-finite `Depth`, or a tapered solid whose two composite profiles together exceed 4,096 areas or 65,536 outline points ([#14107](https://github.com/LTplus-AG/ifc-lite/issues/14107))
  - a placement coordinate, or a colour component of a surface style, beyond about 3.4e38, such as `1.E39` ([#14498](https://github.com/LTplus-AG/ifc-lite/issues/14498))
  - a STEP record with more than 256 attributes, or more than 16,777,216 values ([#13610](https://github.com/LTplus-AG/ifc-lite/issues/13610))
  
  Handle the error where you call either function. `exportSectionedStep` without planes still returns the file unchanged.

### Minor Changes

- [#13912](https://github.com/LTplus-AG/ifc-lite/pull/13912) [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Update exhaustive `MutationType` handlers for `DETACH_PROPERTY_SET` and `DETACH_QUANTITY_SET` before upgrading. Pass `{ globalId }` to `deletePropertySet` or `deleteQuantitySet` to detach one source set. STEP export preserves other same-named sets and the original references of other owners.
  Detaching the derived `IfcxParam_Values` set by its GlobalId is refused, like its other edits.

### Patch Changes

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - A copied shape or quantity record keeps typed integers beyond 2^53 exactly. `IFCINTEGER(1234567890123456789)` was written back as `IFCINTEGER(1234567890123456800)`. A `{ typed }` attribute value can now carry such an integer as text, and its digits are written unchanged.

- [#14556](https://github.com/LTplus-AG/ifc-lite/pull/14556) [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c) Thanks [@louistrue](https://github.com/louistrue)! - Refuse to detach the derived `IfcxParam_Values` set by its GlobalId even before the property extractor is installed. A stored journal or snapshot that contains such a detach still loads, and the set stays visible and read-only. Restoring IFCX from STEP no longer removes a same-named property set when a replayed detach matches no set. The error for a detach that matches nothing now says that the set must have properties.

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - Splitting or copying an element whose property set was edited in the session keeps the integers beyond 2^53 in that set. An untouched `IFCINTEGER(1234567890123456789)` was written to the new element as `IFCINTEGER(1234567890123456800)`. An integer property value set as text, such as `'1234567890123456789'`, is now written with exactly those digits.

- [#14620](https://github.com/LTplus-AG/ifc-lite/pull/14620) [`9034a2f`](https://github.com/LTplus-AG/ifc-lite/commit/9034a2f172ec5024d21ff11839d1eb26d0c29c4f) Thanks [@louistrue](https://github.com/louistrue)! - Keep every property set when one `IfcRelDefinesByProperties` names several ([#14583](https://github.com/LTplus-AG/ifc-lite/issues/14583)).
  
  In an IFC4 file one relation can attach several sets at once, as `IFCPROPERTYSETDEFINITIONSET((#a,#b))` or a bare list. STEP export in `@ifc-lite/export` did not index such relations. An edited set was written beside its old version, a deleted property or set stayed in the file, and an element that shared the relation could lose a set and be left with a reference to a record that was never written.
  
  The export now reads every set of a relation, in both spellings. When an element leaves only some of the sets, it gets a relation of its own for the ones it keeps. All other elements stay on the original relation, with every set in its place. Deleting a set, or hiding elements in a visible-only export, also no longer leaves a typed list naming a record that is not in the file.
  
  Splitting a wall, slab, column, beam or room in `@ifc-lite/create` no longer gives the new piece a set that was deleted on the source, or a second set of a name it already has, when the relation names several sets.

- [#14527](https://github.com/LTplus-AG/ifc-lite/pull/14527) [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820) Thanks [@louistrue](https://github.com/louistrue)! - Keep an element's type in an edit view when the file writes the type of its `IfcRelDefinesByType` row as a one-item list, such as `([#20](https://github.com/LTplus-AG/ifc-lite/issues/20))`. The type's properties and quantities now match a read without a view. Assigning another type moves the element out of such a row, a copied element keeps its type, and a mirrored door gets a mirrored type. Mirroring a door also saves its new type and relationship with entity references instead of plain numbers, so the door keeps a type in every file. Assigning a classification extends a row that lists it this way, and an export after a retype removes the assignments that no longer fit.
  
  The parser exports `relatingValue`, which returns the reference inside such a list.
- Updated dependencies [[`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29), [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631)]:
  - @ifc-lite/mutations@5.3.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/ifcx@6.1.0
  - @ifc-lite/geometry@12.0.0
  - @ifc-lite/encoding@2.6.0

## 9.0.0

### Major Changes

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

- [#14410](https://github.com/LTplus-AG/ifc-lite/pull/14410) [`ddf580f`](https://github.com/LTplus-AG/ifc-lite/commit/ddf580f8b078e59756252315902bd0f9a4479b61) Thanks [@louistrue](https://github.com/louistrue)! - Keep materials, property and quantity sets, types and related metadata when extracting IFC subsets. Shared relationships list only retained objects. Extracts can contain identifying data on spatial ancestors, hosted elements and shared definitions. Review them before sharing.

### Patch Changes

- [#14334](https://github.com/LTplus-AG/ifc-lite/pull/14334) [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 downgrade now fills OwnerHistory even when a STEP comment contains punctuation around the record header. When the export has no owner history to reuse, the warning counts those records too.

- [#14363](https://github.com/LTplus-AG/ifc-lite/pull/14363) [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879) Thanks [@louistrue](https://github.com/louistrue)! - Include type-owned `IfcTypeObject.HasPropertySets` property definitions (within `WORK_BUDGET`) when `collectRelatedEntities` is called with `IfcRelDefinesByProperties: true`, and narrow omitted `HasPropertySets` references in `StepExporter` across source, rewritten, and overlay-created type records (collapsing empty lists to `$`). Selected STEP exports (`StepExporter` `subsetEntityIds` and `exportAnonymizedSubset`) no longer emit dangling references for retained, omitted, or truncated type-owned property definitions, while redaction when property retention is off stays unchanged.
  
  The WASM STEP mutation-log writer also removes references to deleted type property sets while preserving STEP comments and unrelated representation maps.

- [#14172](https://github.com/LTplus-AG/ifc-lite/pull/14172) [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion now treats STEP comments as whitespace in more readers. A comment before a record's `=` no longer stops enum reconciliation or the IFC2X3/IFC4 required-slot fill and count from finding the record. A comment around an enum member no longer lets a member the target lacks pass through. The IFC2X3 one-product-per-placement pass and the IFC4X3 grid frame read commented references, lists, numbers and `SameSense`. An edit that names the axes of an intersection that had none now gives it its owning grid. The IFC2X3 georeference downgrade now reads a commented `ConversionFactor` value instead of refusing the file, including when the value spans a line break. The TypeScript required-slot count now reads `$` with the shared linear trivia reader: a literal between comments is no longer taken for `$`, and long runs of comments no longer backtrack exponentially. Both writers agree that `#/*c*/5` is no reference and that a list holding only comments is empty. No export that used to succeed now throws.

- [#14370](https://github.com/LTplus-AG/ifc-lite/pull/14370) [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82) Thanks [@louistrue](https://github.com/louistrue)! - Downgrading IFC4X3 concrete facilities (`IfcBridge`, `IfcRoad`, `IfcRailway`, `IfcMarineFacility`) to IFC4 or IFC2X3 now reconciles attributes by name into the 12-attribute `IfcBuilding` layout instead of leaving the source `PredefinedType` enum in `ElevationOfRefHeight` and omitting `ElevationOfTerrain` and `BuildingAddress`. Shared `GlobalId`–`CompositionType` attributes (preserving `ObjectType` unchanged) and relationships survive, target-only elevation and address slots are written `$` (allowing IFC2X3 required-slot fills such as `CompositionType` to run on the full record), and populated dropped `PredefinedType` values are reported through export warnings, Rust `attribute_values_dropped`, and `analyzeConversionLoss`.

- [#14327](https://github.com/LTplus-AG/ifc-lite/pull/14327) [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930) Thanks [@louistrue](https://github.com/louistrue)! - When exporting IFC2X3 georeferencing, both writers now require an IfcMeasureWithUnit record when deriving a scale from a conversion factor. They refuse the conversion if the reference points to an unrelated record with similar fields.

- [#14254](https://github.com/LTplus-AG/ifc-lite/pull/14254) [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2) Thanks [@louistrue](https://github.com/louistrue)! - IFCX type nodes of every class the IFC schema gives a type class, MEP included, are read as types (`IfcValveType`, `IfcPipeFittingType`), related to their occurrences by `IfcRelDefinesByType` and kept out of the spatial tree. The stored input values of a parametric object show as one `IfcxParam_Values` property set on the type and on each occurrence, with the IFC measure type where the file embeds the pinned definition; other `ifcxparam::` keys no longer show as properties. The set is read-only: `MutablePropertyView` refuses to change it, and `draftApplyOps` now rejects `set_property`/`set_attribute` on `IfcxParam_Values`. An IFCX export writes it as an ordinary `User IfcxParam_Values` set. `PropertyTable` rows can carry an IFC measure type. The `IfcxParam_Values` set is new, so existing callers that never wrote that name are not broken.

- [#14102](https://github.com/LTplus-AG/ifc-lite/pull/14102) [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771) Thanks [@louistrue](https://github.com/louistrue)! - Map-conversion normalization (the Cesium ion compatibility export) now refuses more inputs it cannot carry exactly. Before, these were normalized silently. Both the rigid and the scaled path refuse structural analysis models and structural loads or reactions (`IfcStructuralAnalysisModel`, `IfcStructuralActivity`), as they already refused `IfcStructuralItem`. The rigid path also refuses an entity that references a placement under the edited root when no product places that placement, because such a placement moves with the root. A leftover placement that nothing references is still accepted. The scaled path now does what the rigid path already did: it refuses a map whose SourceCRS is not in `IfcProject.RepresentationContexts`, a represented product with no `ObjectPlacement`, and a model with no placed product and no type geometry. It also leaves an unplaced, unrepresented product (such as an unplaced `IfcSite`) without a placement instead of creating one. An uninstantiated type `IfcRepresentationMap` must have an `IfcAxis2Placement` `MappingOrigin`. Every refusal is still atomic, with a warning and no patches.

- [#14376](https://github.com/LTplus-AG/ifc-lite/pull/14376) [`e4d7904`](https://github.com/LTplus-AG/ifc-lite/commit/e4d790488a9511dcc218608f64c2a40963a8a1f9) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC4X1 and IFC4X2 FILE_SCHEMA identifiers when exporting STEP through IFCX and back.

- [#14436](https://github.com/LTplus-AG/ifc-lite/pull/14436) [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373) Thanks [@louistrue](https://github.com/louistrue)! - Replace double type casts in the entity index, parser worker, structural geometry and georeferencing update code with checked types. Behaviour is unchanged.

- [#14411](https://github.com/LTplus-AG/ifc-lite/pull/14411) [`099359d`](https://github.com/LTplus-AG/ifc-lite/commit/099359d4f316d93b56b61a7a5b45de5a141d4dd7) Thanks [@louistrue](https://github.com/louistrue)! - Keep openings and projections when isolating their hosts in IFC exports, and leave them out when their hosts are hidden. Explicitly hidden features stay excluded.
  
  A malformed relationship that holds a list where one host or feature belongs can hide a feature but never adds one to the export.
- Updated dependencies [[`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`b4492f3`](https://github.com/LTplus-AG/ifc-lite/commit/b4492f381a94978b819f58e82362807f8fb9788a), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`afb9c14`](https://github.com/LTplus-AG/ifc-lite/commit/afb9c146532c42aa0b8be830def74f3623642773), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4)]:
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/data@7.4.0
  - @ifc-lite/ifcx@6.0.0
  - @ifc-lite/mutations@5.2.0

## 8.0.2

### Patch Changes

- [#13859](https://github.com/LTplus-AG/ifc-lite/pull/13859) [`2d56233`](https://github.com/LTplus-AG/ifc-lite/commit/2d5623321da7b4437befe49852b1bf760f8244e8) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC2X3 image texture URLs during appearance cleanup by reading the URL from the source schema. The cleanup regression in `authored-resource-cleanup.test.ts` covers IFC2X3, IFC4 and IFC4X3 ([#13807](https://github.com/LTplus-AG/ifc-lite/issues/13807)).
- Updated dependencies [[`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1), [`93970b8`](https://github.com/LTplus-AG/ifc-lite/commit/93970b8b55702b387bee30f41d8b62ab68a8f580), [`59b92d3`](https://github.com/LTplus-AG/ifc-lite/commit/59b92d3e9870a5889f7e6454e3c9c9d986b720f7), [`ecc7967`](https://github.com/LTplus-AG/ifc-lite/commit/ecc7967c39e8bc8336c742e607111994ac4cec40)]:
  - @ifc-lite/data@7.3.1
  - @ifc-lite/geometry@11.2.0
  - @ifc-lite/codegen@1.21.5

## 8.0.1

### Patch Changes

- [#13733](https://github.com/LTplus-AG/ifc-lite/pull/13733) [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses, and delete parser, renderer and viewer-embed helpers that became unreferenced. The public API surface is unchanged.

- [#13823](https://github.com/LTplus-AG/ifc-lite/pull/13823) [`0804524`](https://github.com/LTplus-AG/ifc-lite/commit/0804524a72ff76be829c9be1c32aeb86b8f4b369) Thanks [@louistrue](https://github.com/louistrue)! - Move visible-only export classification (`getVisibleEntityIds` and the opening-exclusion pass) out of `reference-collector.ts` into its own module. No behaviour or API change: `getVisibleEntityIds` is still exported from the same entry points.

- [#13822](https://github.com/LTplus-AG/ifc-lite/pull/13822) [`68fef86`](https://github.com/LTplus-AG/ifc-lite/commit/68fef86f208f46b5391bbff38e84986e78e23d14) Thanks [@louistrue](https://github.com/louistrue)! - Initialize the IFC2X3 MEP lookup on first use so opening the MCP playground directly can load the bundled schema converter without an initialization error.
- Updated dependencies [[`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`9909b64`](https://github.com/LTplus-AG/ifc-lite/commit/9909b64a78ce9b71c4f3299271644f170ad527b1), [`7287b5f`](https://github.com/LTplus-AG/ifc-lite/commit/7287b5ff6b1aa2e70e63e62f6d2e0e5bb178a998), [`2771e2f`](https://github.com/LTplus-AG/ifc-lite/commit/2771e2f6eb9a186fc637ef5e415a693cea3bfb20), [`d88d301`](https://github.com/LTplus-AG/ifc-lite/commit/d88d3018e8290a3287d09df2d214dd7cac3471e3), [`8c2f4c0`](https://github.com/LTplus-AG/ifc-lite/commit/8c2f4c046f38de478e5c902d2f0e2189e4767e40), [`4b8be1f`](https://github.com/LTplus-AG/ifc-lite/commit/4b8be1f7df24d0f0f596f5597b1e9379ae48f4b1)]:
  - @ifc-lite/geometry@11.1.0
  - @ifc-lite/parser@11.5.1
  - @ifc-lite/data@7.3.0
  - @ifc-lite/mutations@5.1.0
  - @ifc-lite/codegen@1.21.4

## 8.0.0

### Major Changes

- [#12992](https://github.com/LTplus-AG/ifc-lite/pull/12992) [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa) Thanks [@louistrue](https://github.com/louistrue)! - Split non-cold-load WASM subsystems (exporters, LandXML, clash, scan, PDF vector, appearance, and on-demand 2D/topology/room tools) into a lazy secondary bundle (`@ifc-lite/wasm/extras` / `pkg-extras/ifc-lite-extras_bg.wasm`), remove `serde`/`serde-wasm-bindgen` from the core WASM bundle via exhaustive direct `js_sys::Object` diagnostics serializers, and stitch a transparent lazy bridge into `pkg/ifc-lite.{js,d.ts}` so cold IFC loads never fetch or compile `pkg-extras`.
  
  **Breaking change (browsers):** Browser callers invoking extras-backed exports (`export*`, `exportRustArtifact`, `diagnoseGeometry`, `doorTopology`, `ClashSession`, `SpacePlateHandle`, `meshOutline2d`, `splitMeshByZones`, `Contours2D`, LandXML/scan/PDF/appearance helpers) must call `await initExtras()` (or `await processor.ensureExtras()` / `await ensureWasmExtras()` from `@ifc-lite/geometry`) before first use. Calling them before `initExtras()` now throws an actionable error. Node.js 20.19+/22.12+ can initialize extras synchronously on first call when `require(esm)` is enabled and the package files are installed on disk. The `@ifc-lite/cli` / `@ifc-lite/mcp` / `@ifc-lite/sdk` / async `@ifc-lite/export` helpers / `GeometryProcessor.ensureExtras()` work on Node `>=20.0.0`.
  
  The default initializer's `InitOutput` now contains only the core WASM exports. Callers that consume raw extras exports must initialize `@ifc-lite/wasm/extras` directly and use its returned `InitOutput`.
  
  **Breaking change for `@ifc-lite/clash`**
  
  In browsers, `initClashWasm(coreBytes)` now loads the extras WASM from its default asset URL. If your app does not serve the extras asset there, call `await initClashWasm(coreBytes, extrasBytes)` to supply both binaries directly.
  
  **Breaking changes for SDK, CLI, and MCP**
  
  Keep the matching `pkg-extras` files alongside the core runtime when packaging or deploying these tools. The SDK's `analyzeDoorTopology`, `findDoorTopologyRoute`, `analyzeSpatialTopology`, and `findSpatialTopologyRoute` now reject if extras cannot load. CLI exports backed by Rust and MCP export and native room tools also require extras and report a failure if the runtime is unavailable.

### Minor Changes

- [#13362](https://github.com/LTplus-AG/ifc-lite/pull/13362) [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321) Thanks [@louistrue](https://github.com/louistrue)! - Grid extraction and wall-join ordering no longer load `MutablePropertyView` at runtime, so the viewer keeps the mutation runtime out of its startup bundle. Grid extraction now accepts any overlay exposing the named-edit readers, and wall-join lookups without a view still use the bounded source-inverse path. `@ifc-lite/export` adds `sourceReferencers(store)` for that source-only lookup.

- [#13360](https://github.com/LTplus-AG/ifc-lite/pull/13360) [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6) Thanks [@louistrue](https://github.com/louistrue)! - Add `setMaterialColorInStore` to change the surface colour of an existing `IfcMaterial` for all elements that use it. Created material attributes keep ordinary text as strings and use literal markers for STEP tokens such as `[#9](https://github.com/LTplus-AG/ifc-lite/issues/9)`. The edit survives STEP export and preserves other materials that share the original style. In `@ifc-lite/mutations`, `createEntity` (`StoreEditor.addEntity`) and `setPositionalAttribute` snapshot nested arrays and plain-object markers on write so later caller edits to retained arrays or markers cannot alias stored overlay records or bypass the attribute exposure barrier. The new `@ifc-lite/export/step-records` entry point provides `serializeStepValue`, `effectiveSourceRecord`, `effectiveCreatedRecord` and `effectiveReferencers` without loading WASM. `@ifc-lite/parser` exposes `namedMetadataValue` and `positionalMetadataValue` to decode edits.
  
  `EffectiveSourceRecord` adds an optional `unreadable?: boolean` field that is `true` when pending edits on a source record were dropped because its argument list does not scan.

- [#12989](https://github.com/LTplus-AG/ifc-lite/pull/12989) [`ab84a86`](https://github.com/LTplus-AG/ifc-lite/commit/ab84a867f3dbdb1d57765ae40ee956bc9309e95b) Thanks [@louistrue](https://github.com/louistrue)! - Add lossless `IFC4 -> IFCX -> IFC4` round-trip support via `Ifc5Exporter` (`preserveStep: true`) and `exportIfcxToStep`, and update `ifc-lite convert` to emit real IFCX documents for `--schema IFC5` and convert STEP-backed `.ifcx` inputs back to STEP schemas.

- [#13001](https://github.com/LTplus-AG/ifc-lite/pull/13001) [`003cc62`](https://github.com/LTplus-AG/ifc-lite/commit/003cc6221ad8c72d6bfaa9067f278b70a9cbf60b) Thanks [@louistrue](https://github.com/louistrue)! - Support native IFCX -> IFC4 STEP -> IFCX semantically lossless round-trip in `exportIfcxToStep` and `Ifc5Exporter({ preserveStep: true })`, writing schema-valid IFC4 STEP entities and native `IfcTriangulatedFaceSet` geometry referenced by `IfcLite_IfcxDocument` without duplicating mesh coordinates.

- [#13725](https://github.com/LTplus-AG/ifc-lite/pull/13725) [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50) Thanks [@louistrue](https://github.com/louistrue)! - Read past comments in a record head (`[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) /* ( */ = IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = /* c */ IFCX(...)`, `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8) = IFCX /* ( */ (...)`) in six more readers that took the first `(` or the bytes after `=` ([#13707](https://github.com/LTplus-AG/ifc-lite/issues/13707)): the parser's pre-pass type reader (`buildEntityRefsFromIndex`), the SDK's dangling-reference check, the export's opening propagation for hidden walls, `findOuterArgs` (unit rescaling), `parseStepAttributeToken` (merge), and the Rust leading-GlobalId readers. Before, a comment in the head could type a record as `/*`, report a `#N` inside the comment as a dangling reference, drop the openings of a hidden wall, or read a GlobalId-shaped string in the comment as the record's GlobalId. `@ifc-lite/export` now exports `stepArgumentListOpenInBytes`.

- [#13602](https://github.com/LTplus-AG/ifc-lite/pull/13602) [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61) Thanks [@louistrue](https://github.com/louistrue)! - Accept STEP comments on either side of an entity's `=` ([#13370](https://github.com/LTplus-AG/ifc-lite/issues/13370)). `EntityExtractor` accepts them, the export passes that read record heads (map units, vertical datum, style flattening, structural axes and diagnostics, internal property-set ids) now read heads through `step-record-frame`, `stepRecordFrame`, `frameArgs`, `literalClosedCleanly` and `skipStepTrivia` are exported so the viewer shares the same STEP record framing rules, and the viewer's schedule splice uses the shared ASCII-only `STEP_TRIVIA`, so a commented record such as `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5) /* c */=IFCWALL(...)` is no longer skipped. Rust and TypeScript share accept and reject vectors for these cases.

- [#13357](https://github.com/LTplus-AG/ifc-lite/pull/13357) [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f) Thanks [@louistrue](https://github.com/louistrue)! - Add `addRelConnectsElementsToStore`, which writes an `IfcRelConnectsElements` between two existing elements and refuses when the pair is already connected in either direction (including by `IfcRelConnectsPathElements` or `IfcRelConnectsWithRealizingElements`). `@ifc-lite/export` exposes `serializeStepValue`, `StoreEditor.isForStore` checks that a store belongs to an editor, and overlay snapshots now restore literal STEP strings in entity attributes.
  
  `EntityExtractor` accepts STEP comments on either side of `=` in an entity record.

- [#12931](https://github.com/LTplus-AG/ifc-lite/pull/12931) [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858) Thanks [@louistrue](https://github.com/louistrue)! - Add `preserveSource` (`boolean | 'prefer'`) to STEP export options. Whole-file saves to the loaded schema keep the original STEP bytes when there are no edits. A single edit to a privately owned `IfcPropertySingleValue` can keep the original property, set and relationship IDs and change only the `FILE_NAME` timestamp and `NominalValue`. The CLI uses this behavior for unfiltered IFC export, same-schema conversion and eligible property edits. In the viewer, whole-model STEP exports to the source schema use `preserveSource: 'prefer'` (keeping source bytes when eligible and preserving fallback `description`/`application` headers on any regular-writer fallback) and skip schedule splicing when `applyMutations` is `false`.

### Patch Changes

- [#13255](https://github.com/LTplus-AG/ifc-lite/pull/13255) [`c3a7141`](https://github.com/LTplus-AG/ifc-lite/commit/c3a7141436100f8f65964314bee2727ac4c6c5ad) Thanks [@louistrue](https://github.com/louistrue)! - Extract spatial unification and single-entity rendering stages from `MergedExporter` into dedicated `merged-spatial-unify` and `merged-entity-render` modules, bringing `merged-exporter.ts` under the 400-line module limit with no public API change.

- [#13251](https://github.com/LTplus-AG/ifc-lite/pull/13251) [`22f29a5`](https://github.com/LTplus-AG/ifc-lite/commit/22f29a5990c5902ce99e149e397603dd41bb0d12) Thanks [@louistrue](https://github.com/louistrue)! - Extract public/internal merge types and model-planning helpers from `MergedExporter` into dedicated `merged-exporter-types` and `merged-model-plan` modules with no public API change.

- [#13269](https://github.com/LTplus-AG/ifc-lite/pull/13269) [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f) Thanks [@louistrue](https://github.com/louistrue)! - Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document an intentional catch swallow in `sdk`, and remove unused imports/locals across the touched packages.

- [#13437](https://github.com/LTplus-AG/ifc-lite/pull/13437) [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#12587](https://github.com/LTplus-AG/ifc-lite/pull/12587) [`8934d5c`](https://github.com/LTplus-AG/ifc-lite/commit/8934d5c0cb84518e68749503e4ba9f7f1be9405f) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Converting an IFC4 model to IFC2X3 now connects each distribution port nested under an element to it with an IfcRelConnectsPortToElement, removes converted ports from the source IfcRelNests (preserving any remaining IFC2X3-valid members), and omits emptied nestings.

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#12585](https://github.com/LTplus-AG/ifc-lite/pull/12585) [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Keep an edited `IfcPropertyEnumeratedValue` an enumerated value on export, with its `EnumerationReference`, when its source enumeration holds string members and the new value is one of the enumeration's values (or joins several unambiguously), in both the TypeScript exporter and the Rust mutation-log writer. A non-string enumeration or a value outside the enumeration is still written as a single value. Only the enumeration as the source wrote it is trusted: when the same session edited that enumeration's `EnumerationValues` (or retyped or deleted it), the value is written as a single value. A member the session retyped or deleted itself is likewise written as a single value, and a value longer than 4096 characters is written as a single value rather than split. An enumeration of `IfcDescriptiveMeasure`, `IfcDate`, `IfcDateTime`, `IfcTime` or `IfcDuration` members is carried like one of labels. A string two members spell with different wrappers (`IfcLabel('ON')` and `IfcText('ON')`) is written as a single value, and a value naming any other member of that enumeration still keeps it. `MutablePropertyView.createPropertySet`, `setProperty`, and `applyMutationsBatch` now preserve optional `dataType` declarations on `CREATE_PROPERTY`, `UPDATE_PROPERTY`, and `CREATE_PROPERTY_SET` mutations so both writers agree on explicit `dataType` overrides. A property member the session renamed (its `Name`, by name or by position) is exported under its new name: an edit under its old name is a separate property and no longer replaces it, and an edit under its new name keeps its enumeration. When a renamed member and an edited property share a name, each keeps its own source unit. A regenerated set lists its rows by member, each read as the export writes it: a member the session deleted leaves it, one it named or renamed keeps its row under its new name, one it attached through `HasProperties` (an existing or a created property) stays in it, and an edited member keeps its edited class, value type and unit. A member left with no Name is no property and leaves the set. A renamed member with another edit the writer cannot spell keeps its new name in the set, so the export fails where it writes that member instead of silently leaving it out. The Rust writer now refuses an unwritable edit of a regenerated set's membership, as the TypeScript exporter does. `@ifc-lite/parser` now exports `extractPsetMemberRows`, which reads the rows of property records the caller already holds, and `ComplexPropertyBudget` so callers rebuilding property-set rows across multiple edited hosts can share one model-scoped budget. An `UPDATE_PROPERTY` mutation now records `oldDataType`, so undoing an edit restores the explicit `dataType` it replaced, in the viewer and in MCP `mutation_undo`. `MutablePropertyView.getBasePropertiesForEntity` is now public.

- [#12681](https://github.com/LTplus-AG/ifc-lite/pull/12681) [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad) Thanks [@louistrue](https://github.com/louistrue)! - An edited quantity set of an element keeps the GlobalIds of the `IfcElementQuantity` and `IfcRelDefinesByProperties` it replaces, as an edited property set already does ([#12656](https://github.com/LTplus-AG/ifc-lite/issues/12656)). A set regenerated for an element created in the session, such as a copy, gets new GlobalIds. A set still written for another element keeps its own, and a merge bake still writes fresh ones. A type object's own quantity set is copied as before, with a new GlobalId. The TypeScript exporter and the Rust step-log writer do the same.

- [#12512](https://github.com/LTplus-AG/ifc-lite/pull/12512) [`3476a41`](https://github.com/LTplus-AG/ifc-lite/commit/3476a414a16f8cd9c801f0b52d61f8e2404db254) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Editing a value in a property or quantity set no longer blanks what the set says about itself. The rewritten `IfcPropertySet` keeps its `Description`, and the rewritten `IfcElementQuantity` keeps its `Description` and `MethodOfMeasurement` (`'BaseQuantities'` in the common authoring-tool exports), copied from the source set as written. A set created in the session still has none, and two same-named source sets on one element that disagree leave the rewritten set without either.

- [#12655](https://github.com/LTplus-AG/ifc-lite/pull/12655) [`4d80942`](https://github.com/LTplus-AG/ifc-lite/commit/4d80942c2cd40bb6654bb3ebe172caf6950827e7) Thanks [@louistrue](https://github.com/louistrue)! - Editing, adding or deleting one property of a property set from the file no longer gives the exported set and its `IfcRelDefinesByProperties` new GlobalIds. A regenerated set that wholly replaces a source set keeps that set's GlobalId, and its relation keeps the GlobalId of a source relation no element is left on. A set or relation still written for another element keeps its own GlobalId and the copy gets a new one, so no GlobalId appears twice; when two elements copy one set, the element edited first keeps it. An element created in the session, such as a copy, is a new object: the sets regenerated for it always get new GlobalIds. Merging bakes edited models with new GlobalIds as before, so an edited set cannot unify onto another model's unedited copy. Both writers apply the retention rule to the source records they keep. With overlapping relationships, Rust can replace a source set that TypeScript still writes, so the regenerated sets can receive different GlobalIds.

- [#13018](https://github.com/LTplus-AG/ifc-lite/pull/13018) [`d9f0893`](https://github.com/LTplus-AG/ifc-lite/commit/d9f089396cfe4429172d852789546bc51b6203d1) Thanks [@louistrue](https://github.com/louistrue)! - Skip `/* ... */` STEP comments (including apostrophes and `=` inside comments) in the merged empty-container reference scanners so `dropEmptyContainers` keeps containers referenced past commented trivia, matching the Rust writer.

- [#12712](https://github.com/LTplus-AG/ifc-lite/pull/12712) [`c159e98`](https://github.com/LTplus-AG/ifc-lite/commit/c159e989eaea900f98b67dc88604f8f41b673c86) Thanks [@louistrue](https://github.com/louistrue)! - `analyzeConversionLoss(..., { sourcePrePasses: false })` now also skips the tessellation, structural-carrier and document-link pre-passes for merged, partial or edited exports, so face sets preview as blocked and carrier/document-link values preview as lost, matching what the export does. MCP `model_merge` passes it, so a merge into IFC2X3 with an IfcTriangulatedFaceSet is refused by its pre-check with the type named, instead of failing inside the export. `ifc-lite merge` now runs the same pre-check for each model in another schema and refuses before writing anything. Its `--schema` is read case-insensitively, as `convert` reads it, and a missing or unsupported value other than IFC2X3, IFC4, IFC4X3 or IFC5 is refused.

- [#12604](https://github.com/LTplus-AG/ifc-lite/pull/12604) [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Convert an IFC4 or IFC4X3 model with an IfcProjectedCRS and an IfcMapConversion to IFC2X3 instead of refusing the file, on an unedited full export: the two records are written as the buildingSMART ePSet_ProjectedCRS and ePSet_MapConversion property sets on the IfcProject (ePSet_MapConversionScaled for an IfcMapConversionScaled), which the georeference reader reads back as the same placement, and the export warnings name them. A file with more than one CRS or conversion, a record something else names, a conversion whose SourceCRS is not the project's only 3D representation context, a source that already has a georeferencing property set the reader reads (on any object, however its name is escaped), a map unit that is not a length unit, or a conversion based unit whose name the readers would scale differently from its ConversionFactor still refuses as before, as does an edited or partial export. The property sets' GlobalIds derive from the IfcProject's GlobalId. The merged export is unchanged.

- [#12949](https://github.com/LTplus-AG/ifc-lite/pull/12949) [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432) Thanks [@louistrue](https://github.com/louistrue)! - Use the same IFC2X3 georeferencing rules for edited sessions and reopened files. Preserve the site fallback for an unnamed zero conversion, read TargetCRS when the projected CRS name is absent, and refuse overflowing coordinates even when a later duplicate is finite.
  
  Preserve each untouched property record when exporting an edited set with repeated property names.
  
  An IFC2X3 update or replacement can preserve an existing unnamed CRS. Updating or replacing it with all offsets set to zero still requires a CRS name.

- [#13162](https://github.com/LTplus-AG/ifc-lite/pull/13162) [`40d6d7a`](https://github.com/LTplus-AG/ifc-lite/commit/40d6d7a9291243f26df6c872a881752ae8890420) Thanks [@louistrue](https://github.com/louistrue)! - Merged STEP export now updates a kept product's tracked placement and representation slots when it adopts a repeat's shape ([#12265](https://github.com/LTplus-AG/ifc-lite/issues/12265)), so later copies compare against the adopted shape instead of the original unset `$` slot ([#13132](https://github.com/LTplus-AG/ifc-lite/issues/13132)). Both the emit pass and the empty-container drop planner share the updated shape slots across TypeScript and Rust.

- [#12982](https://github.com/LTplus-AG/ifc-lite/pull/12982) [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e) Thanks [@louistrue](https://github.com/louistrue)! - Merging models keeps an edit to a non-container record that a later model repeats under an earlier model's GlobalId. When both models have the same source schema and length unit, the repeat is merged only if its content matches the earlier record or a copy already written with a new GlobalId; otherwise it is written with a new GlobalId and the merge warns, naming up to three of the GlobalIds. A property or quantity set compares its member properties (including nested complex properties and quantities, plus explicit unit and enumeration references on simple properties and quantities — keeping unverified references such as non-`$` `IfcPropertyReferenceValue` targets separate) — in any order for unordered sets, preserving order for ordered lists — while ordinary references on non-property records (such as `ObjectPlacement`, `Representation` or `OwnerHistory`) remain positional only. A type compares its own property sets, so a type whose property set was edited is written anew along with it. A type whose property sets only got new GlobalIds is merged, and when its sets were verified to match (same source schema and length unit), the later model's redundant copies of those sets are no longer written with nothing naming them. When keeping an edited property set apart leaves an element with two property sets of the same name from different models, both are kept and the merge names the element and the models. An element typed in two models keeps the first model's type, unless a later model typed it by an edited type: then the edited type types it, and the merge names the element, the edited type and that model ([#12741](https://github.com/LTplus-AG/ifc-lite/issues/12741)). Projects and spatial containers (site, building, storey, space and the like) still merge by GlobalId alone, and so does any repeat between models whose source schema differs. A model whose length unit differs from the first model's is still federated by default: it keeps its own project, and a repeated GlobalId is written with a new one. With `unitReconciliation: 'normalize'` or `'assume-shared'` such a model is merged, and its repeats merge by GlobalId alone; the native writer still federates under `normalize` and reports that a rescale is required.

- [#13133](https://github.com/LTplus-AG/ifc-lite/pull/13133) [`c0778da`](https://github.com/LTplus-AG/ifc-lite/commit/c0778da4bb37fa54a3f001441a2d7bc3323fb223) Thanks [@louistrue](https://github.com/louistrue)! - Merged STEP export now compares a repeated product's `ObjectPlacement` and `Representation`, and a repeated type product's `RepresentationMaps`, by the records they reach before unifying it by GlobalId. A later copy whose only edit is a moved placement or a changed shape is kept apart with a new GlobalId and reported, instead of being unified and losing the edit ([#13040](https://github.com/LTplus-AG/ifc-lite/issues/13040)). An unset slot on either side still matches, so shape adoption ([#12265](https://github.com/LTplus-AG/ifc-lite/issues/12265)) is unchanged.

- [#13034](https://github.com/LTplus-AG/ifc-lite/pull/13034) [`41d3089`](https://github.com/LTplus-AG/ifc-lite/commit/41d30898e8fb35dbfc0cd88ca89afdf33f3e0afb) Thanks [@louistrue](https://github.com/louistrue)! - Compare repeated GlobalId records across source schemas in TypeScript and Rust merged STEP exports. TypeScript `normalize` also compares records after conversion to the primary project's dimensional units and keeps a separate project when inherited area, volume, or profile units cannot be resolved. Under `Normalize`, native Rust keeps differing length units in separate projects and reports `unit_rescale_required`. The comparison recognizes equivalent fixed work-control durations and resolves IFC2X3 calendar references for either target schema.
  
  When normalizing IFC2X3 input, use its source dimensional slots, including the areas of `IfcSpaceProgram` and the thicknesses of `IfcStructuralSurfaceMemberVarying`.

- [#13130](https://github.com/LTplus-AG/ifc-lite/pull/13130) [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47) Thanks [@louistrue](https://github.com/louistrue)! - When two merged models type the same occurrence and the later model's type was edited (written apart with a new GlobalId, [#12648](https://github.com/LTplus-AG/ifc-lite/issues/12648)), the later model's typing now wins in both `MergedExporter` and the Rust merge. The earlier model's `IfcRelDefinesByType` loses that occurrence and is not written if left with none, so the edited type no longer ends up typing nothing. The merge warning now names each occurrence that took a later model's edited type ([#12741](https://github.com/LTplus-AG/ifc-lite/issues/12741)).

- [#13023](https://github.com/LTplus-AG/ifc-lite/pull/13023) [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609) Thanks [@louistrue](https://github.com/louistrue)! - Order local GlobalId reconciliation by source byte offset rather than ascending express ID in `MergedExporter` so intra-model duplicate GlobalIds follow the same `first_local` rule as the Rust exporter, and mark newly introduced repeated GlobalIds as unknown in `PlannerGuids` to match Rust's drop planner. When a model writes one new GlobalId on several non-relationship records, the first in source order now keeps it and the others are re-stamped, as in Rust, so a later model's matching copy unifies onto that record ([#12719](https://github.com/LTplus-AG/ifc-lite/issues/12719)). A re-stamp no longer takes a GlobalId that a later record of the same model still writes, in both the TypeScript and Rust writers and in the drop planner. The TypeScript writer now emits each model in source order, as Rust does, so every written copy of a repeated GlobalId, relationships included, gets the same re-stamped GlobalId in both writers, and the drop planner replays minting in that order.

- [#13028](https://github.com/LTplus-AG/ifc-lite/pull/13028) [`dead1c5`](https://github.com/LTplus-AG/ifc-lite/commit/dead1c51bec3382da8d0d4a8600645cb8dcfca6b) Thanks [@louistrue](https://github.com/louistrue)! - Report spatial containers (`IfcProject`, `IfcSite`, `IfcBuilding`, `IfcBuildingStorey`, `IfcSpace`, and other shared spatial containers) that unify by GlobalId while their own attributes differ (references compared as positions only) without splitting them, identically in both TypeScript and Rust merged export ([#12661](https://github.com/LTplus-AG/ifc-lite/issues/12661)). The warning names every such container and compares the same content keys as other repeated GlobalIds, so containers merged across schemas or length units are checked after conversion into the target schema and primary units ([#12720](https://github.com/LTplus-AG/ifc-lite/issues/12720)).

- [#12422](https://github.com/LTplus-AG/ifc-lite/pull/12422) [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213) Thanks [@louistrue](https://github.com/louistrue)! - Merging files exported by the same authoring tool no longer writes their shared `IfcApplication` twice. When a later file's application has the same identifier, full name and version as one an earlier file wrote, compared as raw STEP text, it is dropped and its owner histories point at the earlier one. Two identical applications inside one input file stay separate, and so do applications whose raw text differs. The Rust merged writer in `@ifc-lite/wasm` does the same.

- [#13036](https://github.com/LTplus-AG/ifc-lite/pull/13036) [`5b2721a`](https://github.com/LTplus-AG/ifc-lite/commit/5b2721a0287ebaff6e58e1c2680eefef8beefc83) Thanks [@louistrue](https://github.com/louistrue)! - fix(export): withhold members of unified property/quantity sets in merged STEP export ([#12718](https://github.com/LTplus-AG/ifc-lite/issues/12718))
  
  When a later file's property or quantity set unifies onto an earlier one by GlobalId and content, its properties, complex properties and quantities are no longer written with nothing naming them. A member another written set still names stays, and so does one the export selected. Cycles of complex properties that nothing written names are dropped too. A shape the kept product adopts from the repeat is never withheld, even when the later set reaches it through a shape aspect.

- [#13559](https://github.com/LTplus-AG/ifc-lite/pull/13559) [`ebe76c2`](https://github.com/LTplus-AG/ifc-lite/commit/ebe76c291781b8a194642c0c01bcecc9edf13b50) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `effective-index.ts` and `schema-converter.ts` below the 400-line ceiling (`effective-index-refs.ts`, `effective-index-overlay.ts`, `schema-converter-record.ts`) with zero public API or behavior change.

- [#13594](https://github.com/LTplus-AG/ifc-lite/pull/13594) [`33f57c0`](https://github.com/LTplus-AG/ifc-lite/commit/33f57c0f139f4e03473e979ecb78a29652f2ccb5) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `ifc5-exporter` into focused sibling modules under the 400-line ceiling.

- [#13562](https://github.com/LTplus-AG/ifc-lite/pull/13562) [`d9e1d84`](https://github.com/LTplus-AG/ifc-lite/commit/d9e1d84bf650e4637d96a87ddb4b11e7f3d88813) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `parquet-exporter.ts` below the 400-line ceiling (`parquet-geometry-tables.ts`, `parquet-metadata.ts`, and `parquet-spatial-rows.ts`) with zero public API or behavior change.

- [#13634](https://github.com/LTplus-AG/ifc-lite/pull/13634) [`07a4ae0`](https://github.com/LTplus-AG/ifc-lite/commit/07a4ae010216a8692680e1864097926adabf87dd) Thanks [@louistrue](https://github.com/louistrue)! - Decompose STEP byte-range reference scanning and relationship line filtering out of `reference-collector.ts` (Part 1/2).

- [#12594](https://github.com/LTplus-AG/ifc-lite/pull/12594) [`a2e0f9d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e0f9d1076cda1c6d1f4c19a7e040bee942a051) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Converting IFC2X3 to IFC4 or IFC4X3 now writes an IfcRelConnectsPortToElement whose element is not an IfcDistributionElement (an IfcBuildingElementProxy, say) as an IfcRelNests from the element to its ports, one per element, with a GlobalId derived from the connection's. IFC4 types that attribute as IfcDistributionElement, so the connection was invalid there. Connections to distribution elements are unchanged. The nesting lists the ports in connection-id order and keeps the lowest-id connection's OwnerHistory, Name and Description; a later connection of the element whose values differ, including one whose port was already claimed by this or another element, is reported as a loss. STEP comments and whitespace outside string literals do not count as a difference.

- [#13362](https://github.com/LTplus-AG/ifc-lite/pull/13362) [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321) Thanks [@louistrue](https://github.com/louistrue)! - Rename property sets and properties or move properties between sets with `MutablePropertyView.renameProperty` and `ifc-lite mutate --rename`. Use `MutablePropertyView.propertyPathStatus` to check which owners have the source before renaming. Each selection can be undone in one step. The TypeScript `StepExporter` preserves source property records for renames and leaves unselected owners of shared sets unchanged, while the native Rust `step_log` writer refuses logs with rename history as `Unsupported`.

- [#13136](https://github.com/LTplus-AG/ifc-lite/pull/13136) [`109a856`](https://github.com/LTplus-AG/ifc-lite/commit/109a85609c9d8d04f195f10d735c30e9594ffd3f) Thanks [@louistrue](https://github.com/louistrue)! - An IFC4 or IFC4X3 face set that a Boolean result names as an operand, and that the IFC2X3 conversion would write as a surface model (an open set, or a closed one split into separate solids or that lost a face), is now refused instead of written as an operand IFC2X3 does not accept. The loss preview reports it blocked ([#12742](https://github.com/LTplus-AG/ifc-lite/issues/12742)).

- [#13137](https://github.com/LTplus-AG/ifc-lite/pull/13137) [`7406b3f`](https://github.com/LTplus-AG/ifc-lite/commit/7406b3fa6a29cb55f2a7842025690e14b0d33bdb) Thanks [@louistrue](https://github.com/louistrue)! - IFC2X3 tessellation conversion: a face set declared closed is written as an `IfcFacetedBrep` only when every edge is met once in each direction, with each loop read the way it is written. A closed set with a face wound against its neighbours is now written as an `IfcFaceBasedSurfaceModel`, as an open one already is. A closed set whose edges pass that directed-edge check but whose parts touch at a single point without sharing an edge there is refused, naming the set, since an `IfcClosedShell` must be a 2-manifold; the loss preview reports it blocked.

- [#13134](https://github.com/LTplus-AG/ifc-lite/pull/13134) [`ca1572f`](https://github.com/LTplus-AG/ifc-lite/commit/ca1572ffbfa47a59b67b29e8d7f0385d6fa9639a) Thanks [@louistrue](https://github.com/louistrue)! - Correct IFC2X3 tessellation conversion. Use `IfcFaceBound.Orientation` to reverse a hole whose loop winds the same way as its outer loop. Remove redundant closing vertices even when the same coordinates appear at different indices. Write face sets declared closed as `IfcFaceBasedSurfaceModel` when their edges do not each occur exactly twice. Report lossless face-set rewrites in the conversion loss preview's converted list without setting hasLoss.

- [#12610](https://github.com/LTplus-AG/ifc-lite/pull/12610) [`24135e8`](https://github.com/LTplus-AG/ifc-lite/commit/24135e882b7790c3a27b38027ddfa4cdbf722307) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Convert tessellated face sets when exporting an IFC4 or IFC4X3 model to IFC2X3 from its source bytes with no edit overlay applied (MCP `model_convert` bakes edits first). Visible-only, delta, subset and merged exports, and exports that apply an edit overlay, skip this conversion and are still refused for their tessellation records; leaving relationships out does not. A geometry-free export also skips it: it leaves IfcTriangulatedFaceSet, IfcPolygonalFaceSet and IfcIndexedPolygonalFace out before conversion, so they are not refused, but other tessellation records, such as IfcCartesianPointList3D or IfcIndexedPolygonalFaceWithVoids, still are. A closed IfcTriangulatedFaceSet or IfcPolygonalFaceSet is written as an IfcFacetedBrep and an open one (or one whose Closed is unset) as an IfcFaceBasedSurfaceModel, with one shared IfcCartesianPoint per point used and a Brep or SurfaceModel RepresentationType, or SolidModel when a closed set shares the representation with another solid such as an IfcExtrudedAreaSolid (a Tessellation or SurfaceOrSolidModel representation is retyped only when every item converts and all converted items admit a common IFC2X3 RepresentationType; otherwise it is refused, as when an open face set shares a representation with an IfcExtrudedAreaSolid). A representation that mixes closed and open sets is typed SurfaceModel, and its closed sets stay IfcFacetedBrep. A closed set is written as a surface model when it loses a face or hole naming three or more distinct points (a dropped face takes its holes), or keeps faces that do not meet every edge exactly twice, since its shell is then open, or when its faces fall into patches that share no point (separate solids), since an IfcClosedShell is one connected shell. Normals, a point list's TagList and colour and texture maps (with the lists and texture coordinate records only those maps name) have no IFC2X3 equivalent and are dropped and reported, unless another record still names a map, which then stays and is refused; a point repeated back to back in a loop is collapsed, and a face (or an inner loop) whose loop repeats a point any other way, or has fewer than three distinct points, is left out and counted. An open set is written with one IfcConnectedFaceSet per patch of faces that share a point. This removes the tessellation refusal only: a model can still be refused for other IFC4 content IFC2X3 lacks, such as IfcCartesianPointList2D or IfcIndexedPolyCurve.
- Updated dependencies [[`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28), [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035), [`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`4415ced`](https://github.com/LTplus-AG/ifc-lite/commit/4415ced1bed8ee0fd73cbe34d22e787f5e9a13cd), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`f5e4ccc`](https://github.com/LTplus-AG/ifc-lite/commit/f5e4ccc449ec74332cd4cd05e29979882dab5982), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`b07cdb6`](https://github.com/LTplus-AG/ifc-lite/commit/b07cdb68e0ea7be791f494e572e38e04e37f947e), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`08ca21d`](https://github.com/LTplus-AG/ifc-lite/commit/08ca21d119cb93d26516d854367f03f339f8ce04), [`5d0dac3`](https://github.com/LTplus-AG/ifc-lite/commit/5d0dac3c6fb74b97c873fe82a1ef522e1c61d040), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a), [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07)]:
  - @ifc-lite/mutations@5.0.0
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/ifcx@5.0.0
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/codegen@1.21.3
  - @ifc-lite/data@7.2.1
  - @ifc-lite/encoding@2.5.1

## 7.2.0

### Minor Changes

- [#12646](https://github.com/LTplus-AG/ifc-lite/pull/12646) [`14b59ed`](https://github.com/LTplus-AG/ifc-lite/commit/14b59ed48d274cf0bffa54f4e56fe3ef909d10ad) Thanks [@louistrue](https://github.com/louistrue)! - Unedited full exports from IFC4 or IFC4X3 to IFC2X3 convert straight indexed poly curves to polylines. Exports with `visibleOnly: true`, applied edits, a subset of entities, or geometry excluded skip the indexed-curve source pre-pass, as do delta-only and merge exports. An IfcIndexedPolyCurve whose Segments are absent or only IfcLineIndex is written as an IfcPolyline of IfcCartesianPoint, 2D or 3D as its point list is, with one shared point per index used and the point list omitted once nothing else names it. A curve with an IfcArcIndex segment has no exact IFC2X3 polyline and is refused with that reason. The export warnings, and the conversion loss preview that `ifc-lite convert` and the MCP tools check first, say how many curves became polylines and name any `SelfIntersect` flag or point-list `TagList` dropped. The loss report lists curves written with nothing lost in a new `converted` field, which `hasLoss` ignores; MCP `model_convert` returns them in a `converted` field beside `lossReport`. `analyzeConversionLoss` takes `{ sourcePrePasses: false }` for an export that runs no source pre-pass; MCP `model_merge` passes it, so a merge still refuses these curves up front rather than partway through.

### Patch Changes

- Updated dependencies [[`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded), [`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419), [`dbad45b`](https://github.com/LTplus-AG/ifc-lite/commit/dbad45bbd8fdbb873722ddfc760528a5655ebc32), [`94d4861`](https://github.com/LTplus-AG/ifc-lite/commit/94d48617f9f29998f77c783cba8f48d812dbb603), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a), [`2ae7138`](https://github.com/LTplus-AG/ifc-lite/commit/2ae71385c834ecd399d72a5e1fad4ffc5b1618c6)]:
  - @ifc-lite/geometry@10.1.0
  - @ifc-lite/parser@11.4.3
  - @ifc-lite/ifcx@4.8.1
  - @ifc-lite/mutations@4.2.3

## 7.1.2

### Patch Changes

- [#12367](https://github.com/LTplus-AG/ifc-lite/pull/12367) [`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02) Thanks [@petruconduraru](https://github.com/petruconduraru)! - An IFC2X3 `IfcDiscreteAccessoryType`, `IfcFastenerType` or `IfcMechanicalFastenerType` converted to IFC4 or IFC4X3 now gets `.NOTDEFINED.` in `PredefinedType`, which those schemas require, instead of `$`. The slot did not exist in IFC2X3, so the source offers no value, and `ElementType` and every other carried value are unchanged. The TypeScript and Rust converters read one generated table of required slots whose enum has `NOTDEFINED`, so no other type changes.

- [#12584](https://github.com/LTplus-AG/ifc-lite/pull/12584) [`0fd9dc4`](https://github.com/LTplus-AG/ifc-lite/commit/0fd9dc43e7be1bc0c9f1cbbf99d105b1e7bef543) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Keep a property's own Unit when its property set is edited and exported: an edited property whose edit names no unit now keeps its source Unit reference instead of losing every non-length unit to `$`.

- [#12523](https://github.com/LTplus-AG/ifc-lite/pull/12523) [`fa1fd8a`](https://github.com/LTplus-AG/ifc-lite/commit/fa1fd8ab4678ee426fecb15ee6ec151e810cebee) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Merging files that hold the same product no longer writes the shape and placement of the copy that was dropped. They had no owner, so the merged file was invalid. Records another written record still uses are kept, and styled items, layer assignments and shape aspects that pointed at a removed record are removed or shortened.
- Updated dependencies [[`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632), [`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515)]:
  - @ifc-lite/parser@11.4.1
  - @ifc-lite/geometry@10.0.0
  - @ifc-lite/ifcx@4.8.0
  - @ifc-lite/mutations@4.2.2

## 7.1.1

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

## 7.1.0

### Minor Changes

- [#12199](https://github.com/LTplus-AG/ifc-lite/pull/12199) [`587149c`](https://github.com/LTplus-AG/ifc-lite/commit/587149c4c155dfdad56a14fa4798e2a001bf0b41) Thanks [@louistrue](https://github.com/louistrue)! - GeoParquet footprints (`export_bos_with_footprints` in the `ifc-lite-export` crate): the `Footprint` column is now always a WKB MultiPolygon. An element with one outline becomes a MultiPolygon with one member, and the `geo` metadata lists `geometry_types: ["MultiPolygon"]`. Readers see a single geometry type: GDAL converts the table to GeoPackage without `-nlt PROMOTE_TO_MULTI` and without warnings. The shapes, `FootprintBbox` and the other columns are unchanged.

### Patch Changes

- [#12275](https://github.com/LTplus-AG/ifc-lite/pull/12275) [`501e0b5`](https://github.com/LTplus-AG/ifc-lite/commit/501e0b5589a73a4959063da2fabc1fedbb0a44e8) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `anonymize` no longer writes `$` into `IfcApplication.Version`, which is
  mandatory in IFC2X3, IFC4 and IFC4X3 and made the anonymized file fail schema
  validation ("Attribute not optional"). The original build string is still
  dropped; each application now gets its own `Anonymous-<n>` value, so two
  applications of one tool keep a unique (ApplicationFullName, Version) pair
  (UNIQUE rule UR2).

- [#12291](https://github.com/LTplus-AG/ifc-lite/pull/12291) [`1080897`](https://github.com/LTplus-AG/ifc-lite/commit/10808974b893aa570c5934b9fb445ac279a8eb0c) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Merging two files that hold the same product no longer loses the second file's shape when the first has none. The kept product takes the second file's shape, and its placement too when it has none, as long as the shape cannot move: the placements must resolve to the same position, and the shape must sit in the merged file's own context. When a repeated product's shape or placement differs and is not used, the merge reports it once in its warnings, with the count and the first GlobalIds.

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
- Updated dependencies [[`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314), [`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1), [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44)]:
  - @ifc-lite/ifcx@4.7.2
  - @ifc-lite/geometry@9.1.0
  - @ifc-lite/data@7.2.0
  - @ifc-lite/parser@11.3.0
  - @ifc-lite/mutations@4.2.1

## 7.0.1

### Patch Changes

- [#12080](https://github.com/LTplus-AG/ifc-lite/pull/12080) [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242) Thanks [@louistrue](https://github.com/louistrue)! - Files declaring an IFC 4.4 draft schema (`IFC4X4_DEV_*`, `IFC4X4_PREVIEW_*`)
  now read as IFC4X3, the family 4.4 extends, instead of IFC4. TS and Rust share
  the rule and its parity vectors. The parser reports a `schema:` diagnostic for
  such files (a warning in the CLI), and re-export without conversion keeps the
  original `FILE_SCHEMA` token. An IDS `ifcVersion` spelled that way maps the
  same way. `schemaFromIdentifier` is now exported from `@ifc-lite/parser`.
- Updated dependencies [[`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242)]:
  - @ifc-lite/encoding@2.5.0
  - @ifc-lite/parser@11.2.0

## 7.0.0

### Major Changes

- [#11421](https://github.com/LTplus-AG/ifc-lite/pull/11421) [`19390b0`](https://github.com/LTplus-AG/ifc-lite/commit/19390b0bc5754707cf303bfbfbfe467c6933bcb6) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A full IFC2X3 to IFC4 export now writes an incomplete varying structural action as an IfcStructuralCurveAction or IfcStructuralSurfaceAction with PredefinedType CONST, as the subset export does. It keeps a usable initial load, links the retained reaction through an IfcRelAssignsToProduct named Causes, and reports the omitted varying locations and subsequent loads.
  
  **Breaking change.** When the constant fallback has no usable initial AppliedLoad, TypeScript `StepExporter.export` throws and the Rust single-model STEP writers return an error identifying the action. Previously a full export returned STEP output for this input. Merged-writer conversion is tracked separately in [#11698](https://github.com/LTplus-AG/ifc-lite/issues/11698).

### Minor Changes

- [#11623](https://github.com/LTplus-AG/ifc-lite/pull/11623) [`96e3cbb`](https://github.com/LTplus-AG/ifc-lite/commit/96e3cbbdc96250426966346a278f75596fcce309) Thanks [@louistrue](https://github.com/louistrue)! - Expose CityJSON, CityJSONSeq, Honeybee, Dragonfly, JSON-LD and binary glTF exports in MCP. Apply storey, property and limit filters on isolating exports. Share Rust export calls between the CLI and MCP.

- [#11622](https://github.com/LTplus-AG/ifc-lite/pull/11622) [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56) Thanks [@louistrue](https://github.com/louistrue)! - Expose model statistics, geometry diagnostics and delivery recipes through MCP. Share the calculation and recipe evaluation with the CLI.

- [#11583](https://github.com/LTplus-AG/ifc-lite/pull/11583) [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f) Thanks [@louistrue](https://github.com/louistrue)! - MCP: add `model_merge`, `model_convert`, `model_extract`, `model_anonymize`, `model_simplify` and `model_lod`, the CLI's model transforms. Each writes to `file_path` (replacing a file already there, never a loaded model's source) and declares a title, annotations and an `outputSchema`; tools can now declare `outputSchema` in `tools/list`.
  
  `@ifc-lite/export` now holds the raw STEP subset engine behind `ifc-lite extract-entities` (`parseStep`, `selectSubsetSeeds`, `buildSubset`, `serializeSubset`, and `SubsetSelectionError` for selectors that match nothing), so the CLI and MCP share one implementation.
  
  `ifc-lite extract-entities --storey` now matches the storey's decoded Name exactly, then its LongName (doubled quotes, `\X2\` escapes and raw UTF-8 included), instead of any quoted text in the record, refuses a name two storeys share, reads a bare number that is no storey id as a name, and selects the storey plus its elements by spatial ownership: contained in it or in a space it aggregates (openings and assembly parts follow their host), with the placement chain deciding only for elements no storey owns. Elements assigned to one storey stay with that storey even if another storey shares its placement. Unassigned elements can match both.
  
  The subset parser treats `/* */` comments as trivia (between records, inside records and around references), finds `DATA;` outside header strings, and reads a record that follows `DATA;` on the same line. Void, fill and projection relations are kept with their host.
  
  The parser exports `detectSchemaVersion` for header-based schema resolution without a full parse. CLI extraction uses this resolver for subtype and placement selection.

- [#11565](https://github.com/LTplus-AG/ifc-lite/pull/11565) [`a3c9e30`](https://github.com/LTplus-AG/ifc-lite/commit/a3c9e30b544db1fb3958615077b3da550d56a9ce) Thanks [@louistrue](https://github.com/louistrue)! - XLSX exports sanitize worksheet names and cap them at 31 UTF-16 units. Text cells over 32,767 UTF-16 units end in a visible ellipsis, including headers and list titles.

### Patch Changes

- [#11572](https://github.com/LTplus-AG/ifc-lite/pull/11572) [`85303b7`](https://github.com/LTplus-AG/ifc-lite/commit/85303b7953440b66b43aaa5653aa8dcb0181121a) Thanks [@louistrue](https://github.com/louistrue)! - The conversion loss report no longer names an attribute as lost when the source record leaves it unset, for every type-wide drop in either direction, as the Rust exporter counts. For example, an IFC2X3 `IfcRelAssignsTasks` with `TimeForTask` unset, an `IfcWorkPlan` with `UserDefinedControlType` unset, or an IFC4 `IfcWall` downgraded with `PredefinedType` unset. A populated slot, including `''` and `()`, is still reported, and so is a record the target schema cannot hold at all.

- [#11685](https://github.com/LTplus-AG/ifc-lite/pull/11685) [`7899ace`](https://github.com/LTplus-AG/ifc-lite/commit/7899ace0390b09956df2c52086d71793d24b1bbe) Thanks [@louistrue](https://github.com/louistrue)! - Clear facility usage when converting a direct IfcFacilityPart to a storey, and name the original classification when an IFC2X3 proxy loses it.

- [#11678](https://github.com/LTplus-AG/ifc-lite/pull/11678) [`52b0440`](https://github.com/LTplus-AG/ifc-lite/commit/52b0440a96cb8af6b0430456e4770d45e4737c8c) Thanks [@louistrue](https://github.com/louistrue)! - Upgrade IFC2X3 door and window styles to their IFC4 type entities. Typed doors and windows keep their assignments, and conversion reports the construction type and sizeability fields it drops.

- [#11603](https://github.com/LTplus-AG/ifc-lite/pull/11603) [`99ef479`](https://github.com/LTplus-AG/ifc-lite/commit/99ef479bfd922dd2257357a1b59def1c42c5057c) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 → IFC4X3 export now reports a required slot left `$` in a record an attribute map wrote, as an IFC2X3 → IFC4 export already did. An IFC2X3 `IfcMechanicalMaterialProperties` or `IfcGeneralProfileProperties` with no measure to carry becomes `IfcMaterialProperties`/`IfcProfileProperties` with `Properties` unset, which IFC4X3 requires. The count uses IFC4X3's own required slots, so a slot IFC4X3 made optional is not reported. Rust's `StepStats::ifc4_required_slots_unfilled` still counts IFC4 slots only; the IFC4X3 count is in the warnings, as in TypeScript.

- [#11139](https://github.com/LTplus-AG/ifc-lite/pull/11139) [`b0e48c5`](https://github.com/LTplus-AG/ifc-lite/commit/b0e48c55aecb80f7680ce78064cb4f01c77635e1) Thanks [@louistrue](https://github.com/louistrue)! - Omit IfcMaterialProperties when downgrading IFC5 to IFC2X3 and report the affected record IDs. The exporter has no IFC5 attribute registry to safely reorder the record.

- [#11142](https://github.com/LTplus-AG/ifc-lite/pull/11142) [`88a28fe`](https://github.com/LTplus-AG/ifc-lite/commit/88a28fee98fa5b78f127834e8eda952f70b841a3) Thanks [@louistrue](https://github.com/louistrue)! - Keep a later compatible occurrence of a GlobalId in merged exports when schema pruning removes the earlier occurrence. The later model's references to it resolve to the surviving record. Relationships to the survivor can reclaim a single-valued inverse when pruning removes its earlier relationship.

- [#11584](https://github.com/LTplus-AG/ifc-lite/pull/11584) [`8465f08`](https://github.com/LTplus-AG/ifc-lite/commit/8465f086e3510e903440dbbf6e17acacbfbacd60) Thanks [@louistrue](https://github.com/louistrue)! - An IFC4 → IFC2X3 export with edits now resolves an `IfcMaterialProperties` whose material set lost a member that was created and then deleted in the same session. The deleted member is left out of the set, as the writer leaves it out of the list, so the record names the surviving layer's `IfcMaterial` instead of being dropped.

- [#11701](https://github.com/LTplus-AG/ifc-lite/pull/11701) [`fe3af00`](https://github.com/LTplus-AG/ifc-lite/commit/fe3af00f03370c5e979ab68a7f0e256d46776eae) Thanks [@louistrue](https://github.com/louistrue)! - Convert retained IFC2X3 varying structural actions using the surviving loads and representations when merging into IFC4.

- [#11333](https://github.com/LTplus-AG/ifc-lite/pull/11333) [`0f03408`](https://github.com/LTplus-AG/ifc-lite/commit/0f0340808f474c498d462889a4d5b8874622638b) Thanks [@louistrue](https://github.com/louistrue)! - Normalize mass per length, moment of inertia, section modulus, and warping constant when merging IFC models with different length units. Use the projects' declared derived units and scale IFC2X3 profile lengths and areas alongside their derived measures. Values that carry their own units stay in those units, including table cells with an explicit unit on their matching column and samples with an explicit unit on their owning time series.

- [#11610](https://github.com/LTplus-AG/ifc-lite/pull/11610) [`2d8aea8`](https://github.com/LTplus-AG/ifc-lite/commit/2d8aea843a38cc7c9f6e3aeab7926c3e9f92725d) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 → IFC4 or IFC4X3 export now leaves out a legacy date record (`IfcCalendarDate`, `IfcLocalTime`, `IfcDateAndTime`, `IfcCoordinatedUniversalTimeOffset`) that nothing references, even when no slot converts a date. Before, such a record was written verbatim against the new header with a "readers may reject" warning. Each omitted record is named in the export warnings (`[#2](https://github.com/LTplus-AG/ifc-lite/issues/2) (IFCCALENDARDATE) was omitted because nothing references it …`) and in the conversion loss report. A date record still referenced by an unconverted slot is kept and reported, as before. A clock whose minute or second the source left unset is still written with `00`, and the export now names each such slot in a warning.

- [#11486](https://github.com/LTplus-AG/ifc-lite/pull/11486) [`44a4c34`](https://github.com/LTplus-AG/ifc-lite/commit/44a4c34bb16d90c54cfa4d2fb445e3e02abe9d24) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Editing a property or quantity of a source set whose name is written with a STEP escape (`\X2\…`), an apostrophe or a backslash no longer leaves the source set on the element beside a regenerated copy: the exporter now compares the decoded set name, not the raw STEP text.

- [#11661](https://github.com/LTplus-AG/ifc-lite/pull/11661) [`650d7ab`](https://github.com/LTplus-AG/ifc-lite/commit/650d7abe64d9726670ecbf882332b69f7a02a01f) Thanks [@louistrue](https://github.com/louistrue)! - Preserve electrical circuit assignments and report omitted retired property definitions and their dependent relationships when upgrading IFC2X3 to IFC4 or IFC4X3.

- [#11696](https://github.com/LTplus-AG/ifc-lite/pull/11696) [`d5f0c37`](https://github.com/LTplus-AG/ifc-lite/commit/d5f0c3780bf12d2f85b6b8c561bd6d35cb73bd0c) Thanks [@louistrue](https://github.com/louistrue)! - When an element is retyped in IFC2X3, IFC4 or IFC4X3 STEP, export removes its newly incompatible type assignment and reports the removal. Other members of the relationship and compatible assignments are preserved.

- [#11690](https://github.com/LTplus-AG/ifc-lite/pull/11690) [`907fdea`](https://github.com/LTplus-AG/ifc-lite/commit/907fdea1aac6bef209635d7dee2ba0cb8c283dad) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 to IFC4 or IFC4X3 export no longer writes an IfcRelSpaceBoundary that names no RelatedBuildingElement, which IFC2X3 allowed to be unset (the usual VIRTUAL boundary) and IFC4 requires, with an IfcVirtualElement behind a VIRTUAL one. The converter invents no element, so the boundary is left out, counted in the export warnings and listed in the conversion loss report; a boundary that names an element is unchanged. Records that name a left-out boundary drop the reference. A boundary edited in the same export is still written by the single-model exporters; the merged exporter leaves it out too.

- [#11595](https://github.com/LTplus-AG/ifc-lite/pull/11595) [`b87ec15`](https://github.com/LTplus-AG/ifc-lite/commit/b87ec15fc30de65d3802e2f02ef94a4d21f75839) Thanks [@louistrue](https://github.com/louistrue)! - IFC2X3 ↔ IFC4X3 conversion maps the slots of `IfcStructuralLinearAction` and `IfcStructuralPlanarAction` by attribute name, as IFC2X3 ↔ IFC4 already did. The two layouts have the same length, so before this a positional copy wrote `CausedBy` into `ProjectedOrTrue` and `ProjectedOrTrue` into `PredefinedType`. An upgrade now writes `ProjectedOrTrue` in its slot with `PredefinedType` `.CONST.`, and names the omitted `CausedBy` in the export warnings. Carrying `CausedBy` as a relationship stays IFC4-only.

- [#11664](https://github.com/LTplus-AG/ifc-lite/pull/11664) [`b36e49c`](https://github.com/LTplus-AG/ifc-lite/commit/b36e49c3ec69dc6d5fda3be3624fc6e456eb0909) Thanks [@louistrue](https://github.com/louistrue)! - Scale work-plan and work-schedule durations and total float by the applicable project time unit during IFC2X3 schema conversion.
- Updated dependencies [[`88804a7`](https://github.com/LTplus-AG/ifc-lite/commit/88804a7468612e15a47c0febe09faccc3761742b), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`a141685`](https://github.com/LTplus-AG/ifc-lite/commit/a141685c39b2a21131d0fcb6a118dede637b64d5), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595), [`2ee738e`](https://github.com/LTplus-AG/ifc-lite/commit/2ee738e50b0d37eed044b680811520349b110cc6), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`1e418d8`](https://github.com/LTplus-AG/ifc-lite/commit/1e418d89a56aec65a0b771266de9c30133fbebeb), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90)]:
  - @ifc-lite/codegen@1.21.0
  - @ifc-lite/geometry@9.0.0
  - @ifc-lite/mutations@4.2.0
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0

## 6.0.0

### Major Changes

- [#10911](https://github.com/LTplus-AG/ifc-lite/pull/10911) [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking:** `convertStepLine` now returns `null` for an IFC4/IFC4X3 `IfcMaterialProperties` converted to IFC2X3 when it is called without the export's checks (the `enums` argument). It used to return the record unmapped. Without the export's records, its `Material` cannot be checked to be an `IfcMaterial`, so the record is left out. A caller that never handled `null` for this type must now.
  
  On a downgrade to IFC2X3, IFC4/IFC4X3 `IfcMaterialProperties` is written as `IfcExtendedMaterialProperties`, because its IFC2X3 namesake is abstract ([#10763](https://github.com/LTplus-AG/ifc-lite/issues/10763)). IFC2X3 takes only an `IfcMaterial` in `Material`, so the referent is resolved against the records the export writes, with edits, created records, retypes and deletions applied. An `IfcMaterial` is kept. A layer, set or member that names exactly one `IfcMaterial` points at that material. Any other record is left out and named in the export warnings and the loss report. This applies to single, subset, log and merged exports in both writers.

### Minor Changes

- [#11264](https://github.com/LTplus-AG/ifc-lite/pull/11264) [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a) Thanks [@louistrue](https://github.com/louistrue)! - Reject unplanned STEP georeferencing edits that request an IfcMapConversion without an existing or requested IfcProjectedCRS. Both STEP writers return a missing TargetCRS error so the viewer can report the failed export ([#11259](https://github.com/LTplus-AG/ifc-lite/issues/11259)).
  
  Callers that previously handled this diagnostic as a warning must now handle the export error.

### Patch Changes

- [#11218](https://github.com/LTplus-AG/ifc-lite/pull/11218) [`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c) Thanks [@louistrue](https://github.com/louistrue)! - Reject IFC2X3 conversion of an IfcPropertyBoundedValue when neither bound can be carried, and identify the affected record and WR22 rule in the error. Keep a supported bound if its counterpart is dropped ([#11117](https://github.com/LTplus-AG/ifc-lite/issues/11117)).
  
  Rust callers can use `ifc_lite_export::try_export_merged` to receive the refusal as an error while retaining the existing string-returning merge API.

- [#11224](https://github.com/LTplus-AG/ifc-lite/pull/11224) [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa) Thanks [@louistrue](https://github.com/louistrue)! - Treat STEP comments beside unset slots as trivia during schema conversion, grid placement rewriting, map-unit normalization, anonymization and export planning ([#11149](https://github.com/LTplus-AG/ifc-lite/issues/11149)).

- [#10988](https://github.com/LTplus-AG/ifc-lite/pull/10988) [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 -> IFC4 or IFC4X3 upgrade no longer writes the IFC2X3 subtypes IFC4 deleted under their IFC2X3 names, which IFC4 readers drop:
  
  - `IfcMove` and `IfcOrderAction` are written as `IfcTask`, `TaskId` as `Identification`. `MoveFrom`, `MoveTo`, `PunchList` and `ActionID` have no slot there and are reported lost.
  - `IfcRelOccupiesSpaces`, `IfcRelAssignsTasks`, `IfcRelAssignsToProjectOrder` and `IfcRelSchedulesCostItems` are written as their IFC4 supertype. `TimeForTask` is reported lost. `IfcRelOverridesProperties` is not: as `IfcRelDefinesByProperties` it would attach the values it overrides.
  
  An IFC2X3 -> IFC4 upgrade also stops writing the other IFC2X3-only rooted types (`IfcServiceLife`, `IfcElectricalElement`, ...) under their IFC2X3 names. They become `IFCPROXY`, as on a downgrade. The remaining types on the verbatim list, including dates and annotation occurrences, keep their source records and are named in conversion diagnostics ([#10970](https://github.com/LTplus-AG/ifc-lite/issues/10970), [#10879](https://github.com/LTplus-AG/ifc-lite/issues/10879)). The attribute maps from [#10802](https://github.com/LTplus-AG/ifc-lite/issues/10802) upgrade the deleted material and profile property subtypes to `IfcMaterialProperties` and `IfcProfileProperties`, respectively.
  
  The loss report names each one. It now also lists as lossy, on any pair, a type written under a name the target does not declare (on IFC4X3 targets, [#10971](https://github.com/LTplus-AG/ifc-lite/issues/10971)). The Rust writer's warnings name proxied and verbatim records by type, downgrades included. A registry check fails when a source-only type has no route.

- [#11422](https://github.com/LTplus-AG/ifc-lite/pull/11422) [`4d5c3c6`](https://github.com/LTplus-AG/ifc-lite/commit/4d5c3c652634dfb32ec4bd32bcf878a26fa6b119) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The conversion loss report no longer names `MoveFrom`, `MoveTo`, `PunchList` or `ActionID` as lost when an IFC2X3 `IfcMove` or `IfcOrderAction` upgraded to `IfcTask` leaves that slot unset. A slot the record populated is still reported.

- [#10802](https://github.com/LTplus-AG/ifc-lite/pull/10802) [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 -> IFC4/IFC4X3 conversion writes the property subtypes IFC4 deleted as their IFC4 supertype ([#10777](https://github.com/LTplus-AG/ifc-lite/issues/10777)): `IfcExtendedMaterialProperties` and the typed material properties (mechanical, thermal, hygroscopic, general, optical, water, fuel, products of combustion) as `IfcMaterialProperties`, and `IfcGeneralProfileProperties`, `IfcStructuralProfileProperties`, `IfcStructuralSteelProfileProperties` and `IfcRibPlateProfileProperties` as `IfcProfileProperties`. Before, they kept their IFC2X3 names, which IFC4 readers cannot read. The typed subtypes keep only `Material` or `ProfileDefinition`; every measure is reported dropped by name, and the required `Properties` left `$` is counted.

- [#11128](https://github.com/LTplus-AG/ifc-lite/pull/11128) [`f21465f`](https://github.com/LTplus-AG/ifc-lite/commit/f21465fa926def147ec1019be816d4620c9028bc) Thanks [@louistrue](https://github.com/louistrue)! - Convert varying structural actions from the records retained in subset and edited IFC4 exports. Preserve complete load configurations and report any varying data that could not be carried across.

- [#11126](https://github.com/LTplus-AG/ifc-lite/pull/11126) [`7e86803`](https://github.com/LTplus-AG/ifc-lite/commit/7e86803e82b335f308e101e8d14151de3139fc57) Thanks [@louistrue](https://github.com/louistrue)! - Preserve calendar dates, fixed-length durations and typed strings across IFC2X3 schema conversions. When exporting IFC2X3, wrap direct presentation styles in the required style assignments.

- [#11121](https://github.com/LTplus-AG/ifc-lite/pull/11121) [`36885cd`](https://github.com/LTplus-AG/ifc-lite/commit/36885cd9d173483553b88a1c5588b165eedc37f9) Thanks [@louistrue](https://github.com/louistrue)! - Convert retired IFC4 case entities, door and window styles, and IfcProxy to declared IFC4X3 types. Omit obsolete records without a mapping and clear references that the IFC4X3 output can no longer resolve.

- [#11325](https://github.com/LTplus-AG/ifc-lite/pull/11325) [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11) Thanks [@louistrue](https://github.com/louistrue)! - Preserve GlobalId and Name when schema conversion writes an unrepresented entity as an IfcProxy. The TypeScript and Rust writers now use the same deterministic fallback when the source GlobalId is missing or invalid.
  
  Merged exports keep conversion-created proxies distinct when a GUID is shared. If a model repeats a GUID, its first emitted record retains that GUID.

- [#11119](https://github.com/LTplus-AG/ifc-lite/pull/11119) [`5b6ff10`](https://github.com/LTplus-AG/ifc-lite/commit/5b6ff10e17a202e3212a511f6a1285d010ab3b81) Thanks [@louistrue](https://github.com/louistrue)! - Omit unsupported non-property IFC2X3 resource records during IFC4 export and clear references to them according to IFC4 attribute cardinalities. Report omitted records and any dependent records that lose a required reference.

- [#11125](https://github.com/LTplus-AG/ifc-lite/pull/11125) [`356ece7`](https://github.com/LTplus-AG/ifc-lite/commit/356ece76880b114fa7bc3a8f85779c927bea1885) Thanks [@louistrue](https://github.com/louistrue)! - Preserve scalar values from typed IFC2X3 material and profile properties as property single values when exporting IFC4 or IFC4X3.
- Updated dependencies [[`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104), [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9), [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011), [`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708)]:
  - @ifc-lite/geometry@8.4.0
  - @ifc-lite/parser@11.0.1

## 5.0.0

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

- [#10844](https://github.com/LTplus-AG/ifc-lite/pull/10844) [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5) Thanks [@louistrue](https://github.com/louistrue)! - `MergedExporter` is also published as `@ifc-lite/export/merged-exporter`, and the package declares `sideEffects` as the list of its modules with load-time work, so a bundler can leave the merged STEP export out of a startup bundle. The viewer loads it only when a merged export runs, which takes it off the viewer's eager JavaScript.

- [#10800](https://github.com/LTplus-AG/ifc-lite/pull/10800) [`073de01`](https://github.com/LTplus-AG/ifc-lite/commit/073de014d989c750e5930b205cc35d87d8570a0c) Thanks [@louistrue](https://github.com/louistrue)! - `MergeModelInput` takes an optional `georefMutations`, and `MergedExporter.exportAsync` bakes it like single-model export does, so a merged STEP export keeps a model's IfcProjectedCRS and IfcMapConversion edits. An edit the exporter refuses, or that an IFC2X3 target cannot hold, is left out and named in `stats.warnings`. New `isGeorefRefusal(error)` tells that refusal apart from a real export failure. New `mergeWarningLabel(model, models)` is the name a merge warning gives a model, unique among the merged models: its name, or `name (id)` when another model has that name or that name is another model's `name (id)`; an id holding `(`, `)` or `"` is written as a JSON string. The viewer's merged export and the `exports.mergedStep` agent operation now pass the edits.

- [#10551](https://github.com/LTplus-AG/ifc-lite/pull/10551) [`b0639bb`](https://github.com/LTplus-AG/ifc-lite/commit/b0639bba6b01401b222f70bbec54f006a732ab4e) Thanks [@louistrue](https://github.com/louistrue)! - Structural IFC2X3 <-> IFC4 conversion keeps four more values ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). An IFC2X3 action's `CausedBy` becomes the IFC4 `IfcRelAssignsToProduct` named `Causes`, and the downgrade fills `CausedBy` from it. An `IfcStructuralLoadCase` downgrades to an `IfcStructuralLoadGroup` with an `IFC4 IfcStructuralLoadCase` property set holding `SelfWeightCoefficients`, which the upgrade turns back into the load case. The upgrade writes `IfcStructuralAnalysisModel.SharedPlacement` when the grouped items share one placement or equal copies of one, and places those items by it. IFC2X3 varying surface member thicknesses become `Pset_StructuralSurfaceMemberVaryingThickness`, and back.

### Patch Changes

- [#10764](https://github.com/LTplus-AG/ifc-lite/pull/10764) [`3b2e398`](https://github.com/LTplus-AG/ifc-lite/commit/3b2e3985a97d3d21b44337a33cc8fe7aef477c91) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion writes IfcAsymmetricIShapeProfileDef and IfcTransportElement at the target schema's arity between IFC2X3 and IFC4/IFC4X3 ([#10758](https://github.com/LTplus-AG/ifc-lite/issues/10758)). Both kept their source layout before, because IFC4 renamed attributes in place and neither attribute list was a prefix of the other. The bottom-flange values carry over under their IFC4 names, and OperationType carries as PredefinedType. Slot 11 of the profile is not carried: CentreOfGravityInY (IFC2X3) and BottomFlangeEdgeRadius (IFC4) are different quantities, so it is written `$` and the conversion loss report names the source attribute.

- [#11127](https://github.com/LTplus-AG/ifc-lite/pull/11127) [`73a0edd`](https://github.com/LTplus-AG/ifc-lite/commit/73a0eddfae97a8376a7cb706010b43479c99be0e) Thanks [@louistrue](https://github.com/louistrue)! - Preserve IFC4X3 distribution board functions when exporting IFC2X3. Keep known enum members and carry custom or newer names in `UserDefinedFunction` where needed.

- [#10862](https://github.com/LTplus-AG/ifc-lite/pull/10862) [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c) Thanks [@louistrue](https://github.com/louistrue)! - The Rust exporter reconciles enum members in the slots of a renamed type, as the TypeScript one already did ([#10856](https://github.com/LTplus-AG/ifc-lite/issues/10856)). An IfcElectricDistributionPoint function the IFC4 board enum lacks (`.ALARMPANEL.`) becomes `.USERDEFINED.` with its name in `ObjectType`, and on the way down a board member outside IFC2X3's point enum becomes `.USERDEFINED.` with its name in `UserDefinedFunction`. No valid IFC4 or IFC4X3 board member is outside it, so this covers a member the source enum does not define either, such as IfcDistributionBoard's `.DISPATCHINGBOARD.` written on an IfcElectricDistributionBoard. In both exporters the enum policy now finds a label IFC2X3 names by the end of the enum attribute, so IFC4 `IfcDerivedUnit` and `IfcObjective` members IFC2X3 lacks keep their names in `UserDefinedType` and `UserDefinedQualifier` instead of being refused or written as `.NOTDEFINED.`.

- [#10872](https://github.com/LTplus-AG/ifc-lite/pull/10872) [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion between IFC2X3 and IFC4/IFC4X3 keeps the link between a document and its references ([#10846](https://github.com/LTplus-AG/ifc-lite/issues/10846)). An upgrade writes each reference listed in IFC2X3 `IfcDocumentInformation.DocumentReferences` into the reference's IFC4 `ReferencedDocument`, so a valid IFC2X3 source gives output that passes `IfcDocumentReference.WR1`. WR1 allows a Name or a ReferencedDocument, not both, in IFC2X3 too, so a listed reference with a Name comes only from an invalid source: its upgrade drops the Name. A reference identified only by its Name keeps it and is not linked, since IFC4 needs a Location, Identification or Name. Both cases are reported, and the loss preview lists the dropped Names. A downgrade collects the references back into `DocumentReferences`. A reference listed by two documents keeps the first, and the second listing is reported. The conversion loss report no longer lists a link the export moves. Like the structural prepasses, this needs an unedited full single-model export. A merged export does not arm it.

- [#10789](https://github.com/LTplus-AG/ifc-lite/pull/10789) [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion no longer reads a slot that holds only a comment and `$` (or `*`) as a value ([#10779](https://github.com/LTplus-AG/ifc-lite/issues/10779)). The Rust exporter stops counting such a slot in `attribute_values_dropped`, and both converters write `$` when an attribute map would have carried it.

- [#10420](https://github.com/LTplus-AG/ifc-lite/pull/10420) [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2) Thanks [@louistrue](https://github.com/louistrue)! - Reduce per-record attribute observer allocations and remove replaced authored geometry from the mutation journal without scanning unrelated session history. Bound the frozen entity snapshot memo while preserving held snapshots, exported mutations, detached drafts and compound undo order.
  
  Enumerate created IDs without materializing attribute snapshots during export index and collision checks.
  
  Add a constant-time relative creation-order query so bounded relationship lookups preserve canonical order after retargeting and inside nested drafts.
  
  Index requested positional reference slots with an unresolved bucket, and narrow opening host/fill reads while preserving conservative malformed-host refusals.
  
  Maintain ID-only storey planning inventories across geometry edits and unchanged atomic drafts. Plan exceptional placements and unequal-delta attachment groups in detail while retaining the complete moved product list, refusal and undo contracts. Expose a bounded, disposable entity-change cursor for derived inventories.
  
  Keep read-only derived inventories request-scoped so hierarchy dependency tracking stays correct without retaining mutation subscriptions for temporary views.
  
  Read attachment metadata GUIDs through borrowed snapshots during export so a save does not make later transactions copy every authored product as a mutable alias.
  
  Invalidate planning classifications when product GUIDs or placement classes change, preserving unresolved attachment notices and unreadable-placement refusals.
  
  Avoid cold reference-projection allocations for small relationship classes while bounding direct lookup work.
  
  Release completed transaction indexes and collect evicted read snapshots during synchronous sessions, while preserving retained draft views and already exposed mutable aliases.
  
  Keep borrow and exposure state in the shared attribute barrier to avoid duplicate weak-collection lookups and cache metadata allocations.
  
  Keep attribute barriers on their owning records as non-enumerable metadata, avoiding a session-wide weak-table insertion during a bounded edit. Metadata stays out of cloned and exported records.
  
  Clone appended mutation-journal rows as one detached batch instead of invoking serialization separately for each new mutation.
  
  Avoid typed-map work when both override indexes are empty and reuse the sparse draft's known map kind for positional reference queries.
  
  Classify sparse source opening candidates through canonical effective entity metadata before resolving their payloads, preserving unresolved candidates, retypes and refusal behavior.

- [#10670](https://github.com/LTplus-AG/ifc-lite/pull/10670) [`f3e347e`](https://github.com/LTplus-AG/ifc-lite/commit/f3e347ead2176f7120d5a2e0ffc572c141bfa7ad) Thanks [@louistrue](https://github.com/louistrue)! - `analyzeConversionLoss` now follows the export in three more structural cases ([#10597](https://github.com/LTplus-AG/ifc-lite/issues/10597)). It names the CausedBy of an IFC2X3 varying action that the upgrade reports, under the type the export writes the action as, one record group per type. It counts nothing as carried for a record split over lines, which the writer passes through unconverted. It reports a curve member's Axis lost when the association the export would fill is split over lines.

- [#10885](https://github.com/LTplus-AG/ifc-lite/pull/10885) [`5669c62`](https://github.com/LTplus-AG/ifc-lite/commit/5669c625b64fb2b9c5f58f006e9197ff4e363c1d) Thanks [@louistrue](https://github.com/louistrue)! - A merged STEP export writes one coordinate operation per representation context. Two models' operations and CRSs merge onto one shared context only when they are equal in every attribute, WKT included. Otherwise the later model keeps its own context and operation, so nothing is dropped. That includes two spellings of one georeference, such as an explicit metre MapUnit and `$`. The shared context used to keep each model's copy, which `HasCoordinateOperation SET [0:1]` forbids.

- [#10844](https://github.com/LTplus-AG/ifc-lite/pull/10844) [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5) Thanks [@louistrue](https://github.com/louistrue)! - A merged STEP export keeps a later model's representation context separate when its georeference differs from the one already on the shared context: a different map conversion or rigid operation, target CRS, or map unit. It used to unify the two contexts whenever their coordinate frames matched, so one frame carried two georeferences. Models where only one is georeferenced still share one context, as do models whose operations and CRSs are equal in every attribute. A context kept apart, for a different georeference or coordinate frame, is now listed in the merged IfcProject's RepresentationContexts; before, it belonged to no project.

- [#10993](https://github.com/LTplus-AG/ifc-lite/pull/10993) [`d17f7cc`](https://github.com/LTplus-AG/ifc-lite/commit/d17f7cc862444e00c5bd6e9e060a19e32200e57e) Thanks [@louistrue](https://github.com/louistrue)! - A merged STEP export remaps every reference after a STEP comment. An apostrophe inside a `/* ... */` comment was read as the start of a string, so the `#id` references after it kept their source ids and pointed at the wrong entities. Comments are now copied as they are.

- [#10806](https://github.com/LTplus-AG/ifc-lite/pull/10806) [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion writes `IfcMonetaryUnit.Currency` in the target's type ([#10778](https://github.com/LTplus-AG/ifc-lite/issues/10778)). IFC2X3 declares it an `IfcCurrencyEnum` (`.EUR.`), IFC4 and IFC4X3 an `IfcLabel` (`'EUR'`), and the value used to pass through unchanged, invalid in either direction. IFC5 is treated as IFC4X3. An upgrade writes the member as a label; a downgrade writes a label that names an IFC2X3 member as that member and anything else as `$`, which the IFC2X3 required-slot warning reports and the Rust exporter counts as dropped.

- [#10938](https://github.com/LTplus-AG/ifc-lite/pull/10938) [`25de928`](https://github.com/LTplus-AG/ifc-lite/commit/25de928d55302ac75b40d2d241a13e819b0aea51) Thanks [@louistrue](https://github.com/louistrue)! - A merged STEP export with `normalize` keeps an IFC2X3 model's `ePSet_MapConversion` georeference where the viewer put it alone. Its Eastings, Northings and OrthogonalHeight are no longer rescaled. An `ePSet_ProjectedCRS` without a MapUnit gets a `METRE` one, as the viewer reads a missing MapUnit. The Scale property follows the same rule as `IfcMapConversion.Scale`.

- [#10913](https://github.com/LTplus-AG/ifc-lite/pull/10913) [`57b3409`](https://github.com/LTplus-AG/ifc-lite/commit/57b34097c81a8819715065bfaef71078d3478806) Thanks [@louistrue](https://github.com/louistrue)! - A merged STEP export with `normalize` keeps every model's georeference where the viewer put it alone, at the same scale. Coordinate operation offsets stay in the CRS unit; rigid operations used to be rescaled. A map conversion's Scale is divided by the length factor unless keeping it as written is what keeps the viewer's scale. When neither does, the IFC-spec Scale is written and the normalize warnings name the conversion. A CRS without a MapUnit (or HeightUnit) is read as metres, as the viewer reads it, and a normalized model's own CRS is written with an explicit metre unit. Unifying two models' contexts reads a missing MapUnit the same way and compares the scale the viewer gives each model.

- [#10849](https://github.com/LTplus-AG/ifc-lite/pull/10849) [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion between IFC2X3 and IFC4/IFC4X3 writes IfcProcedure, IfcObjective and IfcDocumentInformation in the target's layout ([#10807](https://github.com/LTplus-AG/ifc-lite/issues/10807)). Their attribute lists have the same length in both schemas, so they passed through by position: an IFC2X3 `ProcedureType` landed in IFC4's `LongDescription`. Each now has a reviewed attribute map (`ProcedureType` -> `PredefinedType`, `DocumentId` -> `Identification`, an IfcMetric `BenchmarkValues` wrapped into IFC4's list); values with no target slot are reported dropped.

- [#11124](https://github.com/LTplus-AG/ifc-lite/pull/11124) [`4e1436b`](https://github.com/LTplus-AG/ifc-lite/commit/4e1436bb25b66d68cd63916a4c6211f82b65c61b) Thanks [@louistrue](https://github.com/louistrue)! - Read each structural and document conversion record once, using the last record for a repeated STEP id at its source position.

- [#10781](https://github.com/LTplus-AG/ifc-lite/pull/10781) [`c535b22`](https://github.com/LTplus-AG/ifc-lite/commit/c535b221a0c0ed237e7ec83637df5fb308c0138b) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion between IFC2X3 and IFC4/IFC4X3 now writes 20 same-named entity types whose attributes IFC4 inserted, reordered or retyped mid-list (IfcApproval, IfcTask, the construction resources, IfcCostSchedule, the textures, IfcLibraryInformation and others) in the target's layout, from a reviewed per-type attribute map. Before, they kept the source layout, so values landed in the wrong slots. Values with no target slot are reported as dropped. On a downgrade, IFC4 `IfcProfileProperties` is written as `IfcGeneralProfileProperties`, since its IFC2X3 namesake is abstract; the upgrade of that IFC2X3 subtype is unchanged.

- [#10680](https://github.com/LTplus-AG/ifc-lite/pull/10680) [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967) Thanks [@louistrue](https://github.com/louistrue)! - For unedited, full-model exports, the Rust STEP exporter now carries IfcStructuralAction.CausedBy between IFC2X3 and IFC4 as the TypeScript one does: the upgrade writes an IfcRelAssignsToProduct named 'Causes', and the downgrade fills CausedBy from one such relationship naming one point reaction ([#10597](https://github.com/LTplus-AG/ifc-lite/issues/10597)).
  
  Both exporters now reject a Causes relationship as evidence for CausedBy when RelatedObjects contains a non-reference item.

- [#10717](https://github.com/LTplus-AG/ifc-lite/pull/10717) [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81) Thanks [@louistrue](https://github.com/louistrue)! - Both STEP exporters now leave IfcStructuralAnalysisModel.SharedPlacement unset on an IFC2X3 to IFC4 export when any IfcRelAssignsToGroup grouping items into that model lists a non-reference item, since the model's items are then not fully known. The readable items of such a grouping still count as grouped by that model, so another model grouping one of them gets no SharedPlacement either ([#10597](https://github.com/LTplus-AG/ifc-lite/issues/10597)).
  
  The TypeScript loss report for IFC4 to IFC2X3 follows the same rule: it no longer lists SharedPlacement as restored for such a model.

- [#10721](https://github.com/LTplus-AG/ifc-lite/pull/10721) [`60f75bf`](https://github.com/LTplus-AG/ifc-lite/commit/60f75bf1f8418cf4f1598c8cc570de55209ee268) Thanks [@louistrue](https://github.com/louistrue)! - Convert STEP entity records that span multiple lines. IFC4 to IFC2X3 export now converts split-line varying actions and their load configurations without leaving dangling references. The conversion loss preview accounts for the values carried by those actions ([#10715](https://github.com/LTplus-AG/ifc-lite/issues/10715)).

- [#11122](https://github.com/LTplus-AG/ifc-lite/pull/11122) [`70568d4`](https://github.com/LTplus-AG/ifc-lite/commit/70568d4e0ea03c785bc0ed7d3338f354a361b347) Thanks [@louistrue](https://github.com/louistrue)! - Treat STEP comments as trivia when diagnosing unset structural loads and intrinsic constant actions, and normalize commented unset slots in by-name schema conversion.

- [#10725](https://github.com/LTplus-AG/ifc-lite/pull/10725) [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864) Thanks [@louistrue](https://github.com/louistrue)! - Both STEP exporters now read a structural carrier property set ('IFC4 IfcStructuralLoadCase', Pset_StructuralSurfaceMemberVaryingThickness) in full or not at all ([#10597](https://github.com/LTplus-AG/ifc-lite/issues/10597)). A set whose relationship lists a non-reference, or that lists a property it cannot read, gives no value. It still counts as present for the objects it names, so on an IFC2X3 to IFC4 export the Rust writer no longer adds a second thickness set beside it, and a load group named by two such sets stays a load group. Property names beside a STEP comment, and a relationship or set with extra trailing slots, now read the same in both.

- [#10694](https://github.com/LTplus-AG/ifc-lite/pull/10694) [`1264e71`](https://github.com/LTplus-AG/ifc-lite/commit/1264e71f714ef36e347b658b897e09a22294b3d2) Thanks [@louistrue](https://github.com/louistrue)! - IFC4 -> IFC2X3 conversion keeps a structural curve member's `Axis` as `IfcRelAssociatesProfileProperties.ProfileOrientation`, turned into the analysis model frame, and IFC2X3 -> IFC4 reads it back for placed members too, so a round trip gives back the source records ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)).

- [#10692](https://github.com/LTplus-AG/ifc-lite/pull/10692) [`d96b53a`](https://github.com/LTplus-AG/ifc-lite/commit/d96b53a32480683d51c6137f586385e123c93421) Thanks [@louistrue](https://github.com/louistrue)! - The IFC2X3 <-> IFC4 conversion loss report no longer lists an attribute a structural carrier brings back on the round trip: CausedBy, Axis, varying thicknesses, SelfWeightCoefficients, SharedPlacement, and a load configuration's Values with a NOTDEFINED curve or surface action PredefinedType. The report runs the export's own carrier decisions per record, so a record the carrier does not cover still reports the loss.
  
  The report keeps one entry per source type. When records of that type lose different attributes, the entry also lists the record groups and their exact losses.

- [#11123](https://github.com/LTplus-AG/ifc-lite/pull/11123) [`306b41c`](https://github.com/LTplus-AG/ifc-lite/commit/306b41cb17c43557c416b1d498a68de727fe125c) Thanks [@louistrue](https://github.com/louistrue)! - Report missing labels on IFC2X3 user-defined procedures, work controls, and electrical distribution points. Treat unset markers consistently and carry unrecognized enum names into the corresponding IFC2X3 label where the schema allows it.

- [#10857](https://github.com/LTplus-AG/ifc-lite/pull/10857) [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion keeps the label of a `.USERDEFINED.` type across IFC2X3 and IFC4/IFC4X3 ([#10824](https://github.com/LTplus-AG/ifc-lite/issues/10824)). IFC2X3 holds it in `UserDefinedControlType` (IfcWorkPlan, IfcWorkSchedule), `UserDefinedProcedureType` (IfcProcedure) or `UserDefinedFunction` (IfcElectricDistributionPoint); IFC4 holds it in `ObjectType`. An upgrade writes it into an unset `ObjectType` instead of dropping it; a downgrade writes `ObjectType` into the unset IFC2X3 attribute, which IFC2X3's WHERE rule requires. A set `ObjectType` is kept and the IFC2X3 label is dropped. The Rust exporter counts the label as dropped only then; the per-type loss report still names it, since it cannot see which records carried it. IfcElectricDistributionPoint also converts in IfcElectricDistributionBoard's layout now, both ways (it kept ten attributes under the nine-attribute IFC4 type).

- [#10825](https://github.com/LTplus-AG/ifc-lite/pull/10825) [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion reports a record written with PredefinedType `.USERDEFINED.` and its label attribute (`ObjectType`, `ElementType`, `ProcessType` or `ResourceType`) unset, which the target schema's USERDEFINED rule rejects ([#10780](https://github.com/LTplus-AG/ifc-lite/issues/10780)): for example an IFC2X3 IfcWorkPlan upgraded to IFC4. The converter does not invent a label. Both exporters add a warning ("N record(s) say PredefinedType .USERDEFINED. without the label their rule needs") naming the types; the Rust exporter counts the records in `enum_values_refused`. The rule set is derived from the EXPRESS WHERE rules of IFC2X3, IFC4 and IFC4X3.

- [#10878](https://github.com/LTplus-AG/ifc-lite/pull/10878) [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion no longer writes a value the target slot's type cannot hold ([#10847](https://github.com/LTplus-AG/ifc-lite/issues/10847)). An attribute that keeps its name across IFC2X3, IFC4 and IFC4X3 can change type. An IFC2X3 `IfcCalendarDate` reference in IFC4 `IfcClassification.EditionDate`, an `IfcTimeMeasure` number in an `IfcDuration` slot, or an IFC4 `IFCDATE(...)` property value in IFC2X3 is now written as `$`, counted as dropped and named in the export warnings. Values that convert without loss are converted: an IFC4 `IfcParameterValue` is wrapped for IFC4X3's `IfcCurveMeasureSelect` and unwrapped back, and an integral count becomes an IFC4X3 INTEGER, typed (`IFCCOUNTMEASURE(3.)`) or not; a fractional typed count is dropped, and in a positional aggregate (a table row, a time series value) that empties the whole aggregate. A one-member IFC4 `IfcPropertySetDefinitionSet` becomes its member in IFC2X3. Positional aggregates (a table's cells, a time series' values, IfcPropertyTableValue's paired lists) are dropped whole rather than member by member, and a required aggregate that may be empty becomes `()` when every member is dropped. `docs/architecture/schema-value-forms.md` lists every affected slot.

- [#10803](https://github.com/LTplus-AG/ifc-lite/pull/10803) [`d706d3b`](https://github.com/LTplus-AG/ifc-lite/commit/d706d3b345155c06028a372bc27533fe7e492267) Thanks [@louistrue](https://github.com/louistrue)! - Visible-only IFCX export leaves out a hidden entity even when an isolation includes it, as STEP export does. Viewer exports now write the right model's data: KMZ leaves out an overlapping-id model's instanced geometry, a legacy model's pending edits reach its LandXML terrain export, and the agent export operations refuse a composed IFCX layer, export a legacy single model, and discard a visible-only STEP export when the view changes.
- Updated dependencies [[`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20), [`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192), [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3), [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`90889b7`](https://github.com/LTplus-AG/ifc-lite/commit/90889b75e6e7063c2a120ee1eacdcb9a5aa863cd), [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef)]:
  - @ifc-lite/geometry@8.3.0
  - @ifc-lite/mutations@4.1.0
  - @ifc-lite/parser@11.0.0
  - @ifc-lite/ifcx@4.7.1

## 4.14.0

### Minor Changes

- [#9307](https://github.com/LTplus-AG/ifc-lite/pull/9307) [`41a22de`](https://github.com/LTplus-AG/ifc-lite/commit/41a22de54b9e0a44340b7de08cfe878511bc7acd) Thanks [@louistrue](https://github.com/louistrue)! - New `renumberStepIds(text, { random, reorder? })`: gives every entity instance of a STEP file a new `#id` from a seeded permutation and rewrites every reference to match, using the merged exporter's string-literal-aware `remapEntityText` rule (so `'Room [#205](https://github.com/LTplus-AG/ifc-lite/issues/205)'` and `\S\'` PAGE operands survive). Statements are split outside string literals and comments; the HEADER and non-record statements are copied verbatim. New ids skip any id used by a dangling reference, so a dangling reference never starts pointing at a real instance. Returns `{ text, idMap, danglingReferences }`.

- [#9461](https://github.com/LTplus-AG/ifc-lite/pull/9461) [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c) Thanks [@louistrue](https://github.com/louistrue)! - Typed STEP attribute markers also accept positive integer arrays for `IfcLineIndex` and `IfcArcIndex`, preserving IFC4 indexed-polycurve segments when copying a file element with its own shape. Invalid segment aggregates refuse export.
  
  Breaking type change: code reading `value.typed.value` must now narrow arrays before treating the payload as a scalar. For scalar-only consumers, use `!Array.isArray(value.typed.value)` before reading it as `string | number | boolean`.

- [#9035](https://github.com/LTplus-AG/ifc-lite/pull/9035) [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c) Thanks [@louistrue](https://github.com/louistrue)! - Storey authoring in a loaded model ([#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). `@ifc-lite/create` can now add, rename, re-level (by elevation or floor-to-floor height) and delete `IfcBuildingStorey` in a parsed model, with geometry following the storey. Contents move through real placement writes. Contents placed outside the storey's placement chain get their own lift, and other storeys' products are held in place. Every invalid outcome is refused before anything is written, including a duplicate `GlobalId` (relationships included) and a reviewed plan the model has moved on from (`editStorey` / `deleteStorey` take it as `expected`; refused with code `stale`). A storey beyond the 50,000-product planning limit is refused with code `tooLarge`, and deleted products no longer count as a storey's contents. `bim.store` exposes the same operations (`listStoreyLevels`, `addStorey`, `renameStorey`, `planStoreyEdit`, `editStorey`, `planStoreyDelete`, `deleteStorey`). `@ifc-lite/export` exports `effectiveReferencers`, the live reverse-reference lookup `editOwnershipRefusal` already used; it now also rescans edited deferred property atoms.

- [#9284](https://github.com/LTplus-AG/ifc-lite/pull/9284) [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f) Thanks [@louistrue](https://github.com/louistrue)! - New opt-in viewer setting, "Update quantities of edited elements" ([#9026](https://github.com/LTplus-AG/ifc-lite/issues/9026)). It is off by default and saved in the browser. You can turn it on in Settings → General or on the Quantities tab. When it is on, changing the shape of a loaded wall, slab, roof, column or beam recomputes that element's base quantity set from its new geometry. The same derivation that authored elements use does the work. The Properties and Measure panels show the new values, the STEP export writes them, and the refreshed set is labelled "Updated from geometry". When it is off, loaded files read and export as before.
  
  A refresh only replaces a `Qto_*BaseQuantities` (or IFC2X3 `BaseQuantities`) set the file already has. It never adds one. If you edit or delete a quantity yourself, your edit still wins, and undo takes back the refresh along with the edit.
  
  New API:
  - `@ifc-lite/create` exports `withRefreshedBaseQuantities`, `refreshedBaseQuantitySet`, `refreshedBaseQuantitySets` and `hasRefreshableBaseQuantities`.
  - `@ifc-lite/mutations` adds `MutablePropertyView.setQuantityBaseRevisions` / `getQuantityBaseRevisions` and the `QuantityBaseRevision` type. A view's quantity base uses them to name the sets it reads differently from the file.
  - `@ifc-lite/export` writes the named sets the same way it writes an edited set.

### Patch Changes

- [#9216](https://github.com/LTplus-AG/ifc-lite/pull/9216) [`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7) Thanks [@louistrue](https://github.com/louistrue)! - Walls, slabs, roofs, columns and beams authored in the Model workspace now carry base quantities ([#9026](https://github.com/LTplus-AG/ifc-lite/issues/9026)). `deriveAuthoredBaseQuantities` reads `Qto_WallBaseQuantities`, `Qto_SlabBaseQuantities`, `Qto_RoofBaseQuantities`, `Qto_ColumnBaseQuantities` and `Qto_BeamBaseQuantities` off an overlay-created element's live geometry, so they follow every resize, split, door cut and undo with nothing to refresh, and net values subtract openings. Installed as the mutation view's quantity base, they reach the Properties and Measure panels and the STEP export alike. A derived set's GlobalId, and its relationship's, are named from the element, so exporting the same model twice writes the same file. A loaded file's elements are unchanged. `QuantityExtractor` now also receives the asking view and the entity id before aliasing.

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - In a bundle, loading `@ifc-lite/export` no longer decodes the schema tables (In a bundle; an unbundled Node import still evaluates the exported table constants when their modules load.) The retype, subset, attribute-slot, STEP-serialization, STEP-token-to-registry-name and non-relationship reference-list lookups built their per-schema maps from the table constants when their modules loaded, and every reference to a table constant kept it decoded at load in a bundle. They now build on first use from the tables' getters and the parser's `getSchemaRegistryForVersion`, with the same contents. `isMaterialDefinition` reads the parser's IFC4 and IFC4X3 registries instead of `@ifc-lite/codegen`'s identical copies, so a bundle decodes each schema once.

- [#9897](https://github.com/LTplus-AG/ifc-lite/pull/9897) [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c) Thanks [@louistrue](https://github.com/louistrue)! - Carry effective material appearances into remesh subgraphs and refresh their colour wire after material assignment.

- [#10105](https://github.com/LTplus-AG/ifc-lite/pull/10105) [`3a8747b`](https://github.com/LTplus-AG/ifc-lite/commit/3a8747b6f6fa9eeef5941c27acae0024cc700b40) Thanks [@louistrue](https://github.com/louistrue)! - Preserve explicit curtain-wall V-grid offsets during height edits and export modelling layout and storey attachment records with deterministic GlobalIds.

- [#10131](https://github.com/LTplus-AG/ifc-lite/pull/10131) [`74c9c09`](https://github.com/LTplus-AG/ifc-lite/commit/74c9c09a7f98abb8fdc87755d26e2c469d04781a) Thanks [@louistrue](https://github.com/louistrue)! - Add standard roof-plane slab quantities and typed pitch properties on geometric slabs aggregated under the roof. Keep the roof area quantities and measure its geometry through the aggregate. Keep measurements coherent through edits, sharing and history.
  
  Footprint roofs no longer place geometry on `IfcRoof.Representation`. Traverse their aggregated slab parts to measure the whole roof; `RoofBuildResult.shapeRepId` and `productShapeId` identify the first plane. Opening anchors resolved for a roof plane include its owning `roofId`, so a cut immediately withholds unmeasured net quantities.
  
  Unequal roof pitches meet on shared mitred faces without a thickness step. Clipped plane quantities, perpendicular thickness, plumb eaves and per-edge styles are preserved through editing, copying and export/reopen.

- [#10414](https://github.com/LTplus-AG/ifc-lite/pull/10414) [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49) Thanks [@louistrue](https://github.com/louistrue)! - Preserve explicit literal STEP strings, including dollar and asterisk labels, when copying structural thickness aspects. Existing omitted and derived marker inputs keep their meanings.

- [#9411](https://github.com/LTplus-AG/ifc-lite/pull/9411) [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4) Thanks [@louistrue](https://github.com/louistrue)! - Publish synchronous authoring transactions and compound undo from touched overlay entries instead of copying the entire session. Index authored references for copy source resolution, add entity-scoped effective changes, and reuse schema name snapshots in relationship reads.

- [#10127](https://github.com/LTplus-AG/ifc-lite/pull/10127) [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167) Thanks [@louistrue](https://github.com/louistrue)! - Read raw authored property sets and current members through the session view, including type-owned sets and atomic drafts. Preserve empty type names and replace raw sets when high-level property edits are exported.

- [#9132](https://github.com/LTplus-AG/ifc-lite/pull/9132) [`fc03027`](https://github.com/LTplus-AG/ifc-lite/commit/fc0302759de14482ad4cfa1a4c6d68666d296b49) Thanks [@louistrue](https://github.com/louistrue)! - Exporting across IFC4X3 now writes `IfcGridPlacement` in the target schema's layout. An IFC2X3 or IFC4 model exported as IFC4X3 kept the two-attribute list, so grid-placed elements failed `ifcopenshell.validate` and had their location in the wrong slot. The upgrade names the owning grid's placement as `PlacementRelTo`, so elements stay where they are, and a downgrade drops it.

- [#9243](https://github.com/LTplus-AG/ifc-lite/pull/9243) [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85) Thanks [@louistrue](https://github.com/louistrue)! - An IFC2X3 export now validates where a placement places no product or several. IFC2X3 requires exactly one, IFC4 allows any number, and ifc-lite writes both cases: a column on a grid sits under a local placement below its `IfcGridPlacement`, and a blank model's site and building share one placement. On IFC2X3 export, a column with no heading and no offset in plan keeps its grid binding, folded into a single `IfcGridPlacement` that carries its height as the intersection's third offset. A column with a heading or an offset gets a plain `IfcLocalPlacement` in the grid's frame at the same position. A shared placement is copied for each further product. IFC4 and IFC4X3 exports are unchanged.

- [#9556](https://github.com/LTplus-AG/ifc-lite/pull/9556) [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8) Thanks [@louistrue](https://github.com/louistrue)! - Keep per-operation authoring cost independent of session size. Read-only borrows (`readNewEntity`, `readNewEntities`, `readNewEntitiesOfType`, `getNewEntitiesReferencing`) now return frozen copies, so a write through one throws instead of silently bypassing the reference index. Inside a transaction they read unmodified rows without copying them into the draft. New `hasNewEntity` and `getNewEntityCount` answer without reading payloads. The express-id watermark is computed once per store. The effective entity index reads created rows on demand. Re-mesh context roots find created relationships through the reference index. Copy batches resolve each source's storey once. Effective metadata reads borrow rows and use one schema-name snapshot per overlay revision.

- [#10435](https://github.com/LTplus-AG/ifc-lite/pull/10435) [`5af1f4b`](https://github.com/LTplus-AG/ifc-lite/commit/5af1f4bd53d22d354bc5a01fcae14231c83b83a5) Thanks [@louistrue](https://github.com/louistrue)! - Re-mesh subgraphs (`serializeEntitySubgraph`, `remeshContextRoots`) now carry the model's `IfcSite` records, written without their representation, so the mesher can recognise a host's site placement and cut it in the same frame as on load ([#10435](https://github.com/LTplus-AG/ifc-lite/issues/10435)). A site carried this way is context, not an element to re-mesh: `expandAffectedSet` skips it like the project.

- [#9460](https://github.com/LTplus-AG/ifc-lite/pull/9460) [`235d679`](https://github.com/LTplus-AG/ifc-lite/commit/235d67987352f8aeceea1fb4eefebca0aec2bca5) Thanks [@louistrue](https://github.com/louistrue)! - Preserve shared property definitions when copying saved elements to another storey and copying the pasted elements again.

- [#9845](https://github.com/LTplus-AG/ifc-lite/pull/9845) [`f549c19`](https://github.com/LTplus-AG/ifc-lite/commit/f549c1931835922b866b9a32f095f10af8376b9a) Thanks [@louistrue](https://github.com/louistrue)! - Convert structural boundary stiffness and constant-action slots correctly between IFC2X3 and IFC4. Retain physical-to-analytical links using IFC4 assignments, reuse explicit section directions where the frames agree, and report structural attributes or entity kinds the target schema cannot preserve.

- [#10159](https://github.com/LTplus-AG/ifc-lite/pull/10159) [`46c2836`](https://github.com/LTplus-AG/ifc-lite/commit/46c2836224d8bcbaec3080fd06cb34a1208b1d4a) Thanks [@louistrue](https://github.com/louistrue)! - Converting IFC4 to IFC2X3 now writes an IfcRelAssignsToProduct that links one structural member to its physical element as IfcRelConnectsStructuralElement, IFC2X3's physical-to-analytical link, and reports it as a structural conversion warning. This applies to any IFC4 source in an unedited full export, so the link from an IFC2X3 model round trips through IFC4.

- [#10362](https://github.com/LTplus-AG/ifc-lite/pull/10362) [`8ac4b63`](https://github.com/LTplus-AG/ifc-lite/commit/8ac4b630e17e53b892c144d27f1da9a7c93f70e1) Thanks [@louistrue](https://github.com/louistrue)! - The IFC4 to IFC2X3 structural link conversion recognises its slots when they contain STEP comments.

- [#10182](https://github.com/LTplus-AG/ifc-lite/pull/10182) [`99340ce`](https://github.com/LTplus-AG/ifc-lite/commit/99340cef8f61ef400c62437d51c7c78bd5507799) Thanks [@louistrue](https://github.com/louistrue)! - Converting IFC2X3 to IFC4 now writes IfcStructuralLinearActionVarying and IfcStructuralPlanarActionVarying as an IfcStructuralCurveAction or IfcStructuralSurfaceAction with PredefinedType NOTDEFINED and a new IfcStructuralLoadConfiguration holding their loads. Converting IFC4 to IFC2X3 writes such an action back as the varying action. Both directions convert only an action the other direction converts back (its representation has exactly one IfcShapeAspect for the load locations, its loads share one type the IFC2X3 action admits, and an IFC4 PredefinedType is linear between the values), apply to an unedited full export, and are reported as structural conversion warnings.
- Updated dependencies [[`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331), [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/mutations@4.0.0
  - @ifc-lite/codegen@1.20.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/ifcx@4.7.0
  - @ifc-lite/parser@10.0.0
  - @ifc-lite/geometry@8.2.0

## 4.13.3

### Patch Changes

- [#8455](https://github.com/LTplus-AG/ifc-lite/pull/8455) [`5943cc2`](https://github.com/LTplus-AG/ifc-lite/commit/5943cc28d1b3725ca84dd4d9e7f3e60e867f9fac) Thanks [@ionuting](https://github.com/ionuting)! - `editOwnershipRefusal` decodes an edited source record through `source.decodeUtf8` instead of `TextDecoder` over `source.slice()`. A resident source's slice is a view over its buffer, usually a `SharedArrayBuffer`, which browsers' `TextDecoder` rejects, so every in-place edit that re-read a changed source record threw.

- [#8349](https://github.com/LTplus-AG/ifc-lite/pull/8349) [`54ae125`](https://github.com/LTplus-AG/ifc-lite/commit/54ae125d1664c97dbd3f75c24be2b1b0a604c243) Thanks [@louistrue](https://github.com/louistrue)! - Scaled map-conversion normalization (the Cesium ion compatibility export) now accepts a bare `IfcTypeProduct.RepresentationMaps` reference (`#n`) and wraps that map exactly as the list form `(#n)`, matching how geometry and EntityRows already read it. It used to refuse the whole normalization with "type RepresentationMaps is not a list". Typed wrappers such as `IFCREPRESENTATIONMAP(#n)` and lists with non-reference members are still refused atomically, with no patches.
- Updated dependencies [[`58442c2`](https://github.com/LTplus-AG/ifc-lite/commit/58442c2da84df10227f79d7b2d2c08a7327bebd2), [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31), [`377aad0`](https://github.com/LTplus-AG/ifc-lite/commit/377aad056d5bcaeec5f760d07d9b1afbc2574ca0), [`f7330db`](https://github.com/LTplus-AG/ifc-lite/commit/f7330db71ccf3b3bce6cf690fe17b2660827c650)]:
  - @ifc-lite/geometry@8.1.0
  - @ifc-lite/parser@9.9.0

## 4.13.2

### Patch Changes

- [#8300](https://github.com/LTplus-AG/ifc-lite/pull/8300) [`d3eb48a`](https://github.com/LTplus-AG/ifc-lite/commit/d3eb48a12d3b5982603e023961e0709c5933429d) Thanks [@louistrue](https://github.com/louistrue)! - Accept bare `IfcTypeProduct.RepresentationMaps` references in browser geometry discovery and in exported EntityRows, matching native geometry. Typed wrappers remain refused. Tabular and semantic exports now include orphan type rows for bare map references.

- [#8343](https://github.com/LTplus-AG/ifc-lite/pull/8343) [`68c8f8f`](https://github.com/LTplus-AG/ifc-lite/commit/68c8f8fed82fb903b26d45f059e8e1b0a09f0eaf) Thanks [@louistrue](https://github.com/louistrue)! - A `{ typed: { type, value } }` attribute value now takes its inner encoding from the defined type's EXPRESS base however the type name is spelled: `IFCLENGTHMEASURE`, `LengthMeasure` and `IfcLengthMeasure` all write `IFCLENGTHMEASURE(3.)`. Upper-case and prefix-less names used to fall back to the JSON value's shape, writing e.g. `IFCLENGTHMEASURE(3)`. Both STEP writers (TS and Rust) agree.
- Updated dependencies [[`7d391e2`](https://github.com/LTplus-AG/ifc-lite/commit/7d391e2ad2e449c9713a02113c0a81a8381673af)]:
  - @ifc-lite/geometry@8.0.2

## 4.13.1

### Patch Changes

- [#8195](https://github.com/LTplus-AG/ifc-lite/pull/8195) [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The IFC5 exporter writes the classes the source IFCX file states: a window type the reader derived keeps the file's `IfcWindow`, and the `IfcMaterial` rows the reader added from class-less nodes are not written.

- [#8307](https://github.com/LTplus-AG/ifc-lite/pull/8307) [`e07f142`](https://github.com/LTplus-AG/ifc-lite/commit/e07f142fb7bd9c0f389048d40ffde3eaa140f429) Thanks [@louistrue](https://github.com/louistrue)! - Security: a `{ typed: { type, value } }` attribute value whose type name is not an IFC identifier is now refused instead of being written bare into the STEP output, where it could break out of the attribute list and inject records (GHSA-hw42-92fr-x9vc).
- Updated dependencies [[`1764bb8`](https://github.com/LTplus-AG/ifc-lite/commit/1764bb8a4658d3f7f00db1f651f6fb248aa53135), [`87f917e`](https://github.com/LTplus-AG/ifc-lite/commit/87f917e646ee7b9769dfab8b236cfe27432a6196), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622)]:
  - @ifc-lite/codegen@1.19.1
  - @ifc-lite/geometry@8.0.1
  - @ifc-lite/data@6.4.0
  - @ifc-lite/parser@9.8.0
  - @ifc-lite/ifcx@4.6.0

## 4.13.0

### Minor Changes

- [#8006](https://github.com/LTplus-AG/ifc-lite/pull/8006) [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d) Thanks [@louistrue](https://github.com/louistrue)! - Add section-clipped IFC export using the canonical Rust geometry pipeline and exact kernel. Preserve product identity and semantic relationships, support multiple half-spaces and whole-element mode, and expose the clipping planner through WASM.

### Patch Changes

- [#8006](https://github.com/LTplus-AG/ifc-lite/pull/8006) [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d) Thanks [@louistrue](https://github.com/louistrue)! - Refuse section crops with incomplete product geometry or unsupported textured replacements, and preserve separate mapped-occurrence origins while clipping open surfaces.
  
  Refuse crossing axis-based alignments in the canonical planner until clipped Axis geometry can be preserved; retain whole-element and outside-exclusion support.
  
  Match presentation attachment keywords case-insensitively when refusing unsupported textured section crops.

- [#8006](https://github.com/LTplus-AG/ifc-lite/pull/8006) [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d) Thanks [@louistrue](https://github.com/louistrue)! - Detach superseded opening cutter bodies in cropped IFC exports while retaining opening metadata referenced by fills.
- Updated dependencies [[`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/data@6.3.1
  - @ifc-lite/geometry@8.0.0
  - @ifc-lite/parser@9.7.0
  - @ifc-lite/ifcx@4.5.1

## 4.12.0

### Minor Changes

- [#7760](https://github.com/LTplus-AG/ifc-lite/pull/7760) [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235) Thanks [@louistrue](https://github.com/louistrue)! - OBJ and USD exports of a model with nothing to draw now fail instead of writing an empty file. This is how GLB export already behaved.
  
  A model with no render geometry, or one whose filters hide every mesh, used to export as a header-only OBJ or a USD stage with no meshes. Both were reported as successful. `exportObj` and `exportUsd` now throw an `Error` whose message starts with `NO_RENDER_GEOMETRY`, the same error `exportGlb` throws, so `isNoRenderGeometryError` matches all three. The rest of the stack handles the error:
  
  - **CLI:** `ifc-lite export --format obj|usd` exits with "produced 0 vertices" or "produced 0 meshes" and writes no file.
  - **MCP:** the `export_obj` and `export_usd` tools return that message as a tool error.
  - **Viewer:** the USD dialog shows that message instead of the raw engine error.
  
  Data formats are unchanged. CSV, JSON, JSON-LD, IFCX, STEP, HBJSON and DFJSON still export a model without geometry, because an empty table or graph is still a valid document.
  
  `@ifc-lite/export` adds `countUsdMeshes`, the USD counterpart of `countObjVertices` and `countGlbMeshes`.
  
  In the Rust crate, `export_gltf_streaming`, `export_gltf_streaming_with_index`, `export_obj`, `export_obj_with_stats` and `export_usd` now return `Result<_, ExportError>`.

- [#7895](https://github.com/LTplus-AG/ifc-lite/pull/7895) [`b0b670f`](https://github.com/LTplus-AG/ifc-lite/commit/b0b670f0cfd704ceb7c78a622f5730d0cd9510de) Thanks [@louistrue](https://github.com/louistrue)! - The flat data exports (CSV, JSON, JSON-LD, IFCX, USD, Parquet BOS and the Python `entity_data`) now write every property kind. Enumerated, list, bounded, table, reference and complex properties used to be dropped without a warning, so a property set could arrive with only its single values. Each one is now written as the display string the viewer shows, typed as text, with its value type set to the members' shared type tag or else the property class. Single values are unchanged.

### Patch Changes

- [#7603](https://github.com/LTplus-AG/ifc-lite/pull/7603) [`2143db2`](https://github.com/LTplus-AG/ifc-lite/commit/2143db224f0ab1b79469af1515f7ec9d671c8429) Thanks [@louistrue](https://github.com/louistrue)! - Exporting a model with many entities created this session no longer slows down quadratically. The effective type index copied a type's whole id list for every created entity of that type, so 100,000 created annotations took about 26 seconds to index before export; it now copies each list once.

- [#7804](https://github.com/LTplus-AG/ifc-lite/pull/7804) [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241) Thanks [@louistrue](https://github.com/louistrue)! - GLB, LOD1, Parquet and IFC5 exports of a georeferenced model now land at the model's world position instead of in the viewer's shifted render frame.
  
  The viewer shifts a large-coordinate model toward the origin (an RTC offset) so the GPU keeps its f32 precision. Exports built from those shifted meshes dropped the shift, so the file came out kilometres from where the same model lands through the from-bytes exporters.
  
  - **GLB (`exportGlbFromMeshes`):** takes an optional `worldMatrix`, the column-major 4x4 that carries the baked frame back to IFC world (a rigid transform). The GLB root carries it, as the from-bytes export already does. `renderFrameWorldMatrix(coordinateInfo)` in `@ifc-lite/geometry/world-frame` builds it. The viewer's GLB export and LOD1 pass it. A matrix that is not 16 finite numbers, or not a rotation plus a translation, throws `MALFORMED_MESH_INPUT`.
  - **Parquet (.bos):** vertices stay in the render frame. `Metadata.json` now records `meshCoordinateSpace`, `vertexAxes` and `worldTransform` (`world = M * [x, y, z, 1]`), the keys the Rust BOS writer already uses.
  - **IFC5:** the mesh points are written in IFC world, in f64.
  - **Server models in the viewer:** the server's `origin_shift` is in IFC Z-up axes but was read as Y-up, so the reconstructed `originalBounds` of an RTC model mixed axes. It is converted at the boundary now.
  - **KMZ altitude:** the KML altitude now folds back the whole render-frame offset (the Y-up `originShift` as well as the wasm RTC Z), so a server-loaded RTC model exported with "True elevation" is no longer placed at its shifted height.

- [#7825](https://github.com/LTplus-AG/ifc-lite/pull/7825) [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241) Thanks [@louistrue](https://github.com/louistrue)! - One `PlacementRelTo` chain walker for TypeScript. `@ifc-lite/data` now exports `walkPlacementChain` (iterative, visited set, no depth cap), pinned to the Rust resolver by shared vectors in `rust/geometry/tests/fixtures/placement_chain_vectors.json`. The placement walkers in `create` (storey chain, storey frame, element transform frames, host geometry frame), `export` (anonymised-export root finder, LOD0 world matrices), `cli` (`--storey` selection) and the viewer (compare world placement, storey elevation) now use it, so a legal chain longer than the old 64/128/256/10 000-link caps resolves instead of being dropped, and a cycle is refused everywhere. `extractPlacementElevation` promotes a 2D `Location` to z = 0 like the Rust reader.

- [#7596](https://github.com/LTplus-AG/ifc-lite/pull/7596) [`2344a55`](https://github.com/LTplus-AG/ifc-lite/commit/2344a5577e5efad5fd1be92f8049dbbda563e298) Thanks [@louistrue](https://github.com/louistrue)! - Export walkers that split, rewrite or scan STEP text (reference remapping and collection, slot splitting, unit rescaling, property-set name and owner-history readers, merged spatial matching) now keep a `\S\` PAGE directive's apostrophe operand inside its string, so a record carrying `'Para \S\' 5'` no longer has its references remapped, its slots shifted or the text after it rescaled.
  
  The property-set and element-quantity name readers (`getPropertySetName`, `getElementQuantityName`, and the Rust `property_set_name`) also read a name that holds a doubled apostrophe whole. `'It''s'` used to come back as `It` and now comes back as `It''s`, the raw STEP text, undecoded as before, so a set named "It" is no longer confused with it.

- [#7736](https://github.com/LTplus-AG/ifc-lite/pull/7736) [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646) Thanks [@louistrue](https://github.com/louistrue)! - `convertStepLine` now replaces IfcAlignment, IfcReferent, IfcLinearElement, IfcPositioningElement and IfcLinearPositioningElement with a 9-attribute `IFCPROXY` when converting below IFC4X3, like the other alignment entities. Before, they were renamed to `IFCPROXY` and kept their own attribute list, which wrote an 8-attribute proxy with an alignment enum in `ProxyType` ([#7683](https://github.com/LTplus-AG/ifc-lite/issues/7683)). All nine alignment and positioning types keep their OwnerHistory, Name, Description, ObjectType, ObjectPlacement and Representation in the proxy, so the alignment's curve and the referents' placements stay attached. The GlobalId is still minted, the source type name fills ObjectType when it was `$`, and the ProxyType is `.NOTDEFINED.`. `convertEntityType` no longer maps the five positioning types to `IFCPROXY`; `shouldSkipEntity` reports them instead. `analyzeConversionLoss` now names only the GlobalId and the attributes after the seventh as dropped for these types.
  
  On an IFC2X3 target, a record whose type the IFC2X3 schema does not declare is now refused even when the source schema does not declare it either. That covers a malformed record headed by a defined type, such as `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCLABEL('x');`. The Rust exporter already refused these records. A rooted type still becomes an `IFCPROXY`.

- [#7801](https://github.com/LTplus-AG/ifc-lite/pull/7801) [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805) Thanks [@louistrue](https://github.com/louistrue)! - Schema conversion now treats attributes a schema renamed in place (`IfcStairFlight.NumberOfRiser(s)`, `ItemReference` to `Identification` on the classification, document and library references, `IfcPermit`, `IfcActionRequest`, `IfcProjectOrder`, `IfcCostValue`, the work plan and schedule types, the IFC4X3 `Specification` rename) as the same slot, so they are padded or trimmed to the target arity instead of keeping the source arity. The twin Rust converter (the CLI, wasm and Python `export` path) refuses an IFC4X3-only resource record on an IFC4 target, as this package already did, instead of writing it under its IFC4X3 name into an IFC4 file. `detectSchemaVersion` folds a `FILE_SCHEMA` identifier by ASCII only, like the Rust detector.
  
  Scope of the refusal: a record the target schema does not declare is refused (or becomes an `IFCPROXY` when it is an `IfcRoot` subtype) for an IFC2X3 target from any source, and for an IFC4 target ONLY when the source is IFC4X3 (infrastructure resources readers drop). IFC2X3 and IFC4 sources keep their previous behaviour for IFC4 and IFC4X3 targets: their IFC2X3-only or IFC4-only records (`IfcCalendarDate`, `IfcGeneralMaterialProperties`, ...) are written as they are. Upgrading an IFC2X3 or IFC4 file to IFC4X3 flattens `IfcPresentationStyleAssignment` in both converters, including assignments created in the editor, copied on write or created by a mutation log: each `IfcStyledItem.Styles` entry naming one is replaced by the assignment's own members (deduplicated, order kept, typed `IFCNULLSTYLE` dropped) and the assignment records are not written.

- [#7905](https://github.com/LTplus-AG/ifc-lite/pull/7905) [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the canonical IFC property class in JSON-LD for enumerated, list, bounded, table, reference and complex properties. Single-value primitives and other export formats stay unchanged.

- [#7767](https://github.com/LTplus-AG/ifc-lite/pull/7767) [`4f31972`](https://github.com/LTplus-AG/ifc-lite/commit/4f3197201f5f89e332564a12b8d8fae02a671468) Thanks [@louistrue](https://github.com/louistrue)! - STEP export: one non-finite policy. `toStepReal` now throws for NaN and the infinities instead of writing a made-up `0.`, an INTEGER property with no finite value below 1e21 is written as `$` (never `IFCINTEGER(NaN)` or `IFCINTEGER(1e+21)`), and a typed INTEGER marker of 1e21 or more is refused. Integral numbers of 1e21 or more in an untyped slot are written as a REAL. The Rust writer behaves identically, pinned by the shared parity vectors.

- [#7710](https://github.com/LTplus-AG/ifc-lite/pull/7710) [`8bc1176`](https://github.com/LTplus-AG/ifc-lite/commit/8bc11763c0fe3e673a819b8345e207d7a5f8ba4f) Thanks [@louistrue](https://github.com/louistrue)! - Apply edits to STEP records that carry trivia between their closing `)` and `;` ([#7682](https://github.com/LTplus-AG/ifc-lite/issues/7682)). ISO 10303-21 allows whitespace (including a vertical tab or form feed) and `/* ... */` comments there, but the attribute, positional and retype writers looked for a literal `);`, so every edit on a record such as `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5)=IFCWALL(...) ;` was dropped without a warning, and a relationship carrying a comment before its `;` was withheld from an export that deleted one of its members. Every writer now frames a record through one reader, `stepRecordFrame`, which keeps the trivia in the output, including around a retyped record's keyword (`[#5](https://github.com/LTplus-AG/ifc-lite/issues/5)= IFCWALL(` retyped is now `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5)= IFCCOLUMN(`, where it used to come out as `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5)=IFCCOLUMN(`). A record that declares an instance (`#N=`) but is not one whole record the frame reads (a complex instance, a non-ASCII character in its head, no `;`) is reported as unreadable when an edit is queued for it, instead of being passed over in silence. The Rust mutation-log writer uses the same frame and is pinned to it by shared vectors.

- [#7891](https://github.com/LTplus-AG/ifc-lite/pull/7891) [`c53cfaa`](https://github.com/LTplus-AG/ifc-lite/commit/c53cfaa3a2034638f4c4ab40f7674b29e0528fed) Thanks [@louistrue](https://github.com/louistrue)! - The reference collector treats a `/* ... */` comment as trivia, like the Rust exporter: an apostrophe in a comment no longer hides the references after it and a `#` in one is no reference. The merged exporter's id rewrite, drop analysis and in-attribute substitution share that rule, and a federated storey or container name now matches across models after STEP decoding.

- [#7888](https://github.com/LTplus-AG/ifc-lite/pull/7888) [`5fac092`](https://github.com/LTplus-AG/ifc-lite/commit/5fac092d7e3b7ddc05c074a54ba6ee3c78f198cc) Thanks [@louistrue](https://github.com/louistrue)! - Reading a STEP record's argument list for a by-index edit now follows the grammar the tokenizer reads, the same one the Rust exporter uses: STEP whitespace only (a no-break space is not padding), `.5`, `+1` and `1.E5` are numbers while `1..2` and a bare word are not, a binary literal is `[0-3]` plus hex digits in either case, an empty list element or a comment that never closes refuses the list, and nesting is bounded at 256. `serializeAttributeValue` recognises the same number spellings, so a slot already written as `.5` is no longer rewritten quoted.

- [#7715](https://github.com/LTplus-AG/ifc-lite/pull/7715) [`61d2092`](https://github.com/LTplus-AG/ifc-lite/commit/61d209288c1b117d405628ead302d0ee700bd2a0) Thanks [@louistrue](https://github.com/louistrue)! - Convert every record a converting STEP export appends, and refuse what cannot be written ([#7682](https://github.com/LTplus-AG/ifc-lite/issues/7682)).
  - **Appended records are converted like source records.** These are the regenerated property sets and their relationships, the type objects whose `HasPropertySets` is repointed, and the new georeferencing records. They now go through the same schema conversion as the source records. They used to reach the file in the source schema's shape. An IFC4 `IfcDoorType` exported to IFC2X3 is now written as `IfcDoorStyle`, and generated records take part in the IFC2X3 slot fill.
  - **A created entity that reuses a source record's id refuses the export** ("created entity #N reuses source id #N"). Such a log was written against another file. The writer used to put the id in the file twice.
  - **A repeated express id in the source is written once.** The writer keeps the last record with that id, the one ifc-lite's readers resolve it to, and warns about each earlier one. It used to write every record.
  - **A created entity whose class is not an IFC entity name refuses the export.** Such a class would otherwise be written as the record's keyword verbatim.
  - **Allocating an express id past `u32::MAX` refuses the export.** No ifc-lite reader can read such an id back.

- [#8024](https://github.com/LTplus-AG/ifc-lite/pull/8024) [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve MEP occurrence identity, placement, geometry and relationship endpoints when downgrading IFC4 or IFC4X3 to native IFC2X3 base types, including IfcDuctSegment to IfcFlowSegment. Retain existing duct type assignments and reconcile target attributes by schema name.

- [#7798](https://github.com/LTplus-AG/ifc-lite/pull/7798) [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7) Thanks [@louistrue](https://github.com/louistrue)! - TS STEP readers match the core grammar ([#7785](https://github.com/LTplus-AG/ifc-lite/issues/7785), [#7790](https://github.com/LTplus-AG/ifc-lite/issues/7790)): `parseStepValue` keeps an overflowing REAL such as `1.E400` as raw text instead of `Infinity`; `readRefList` and the list/attribute splitters (`parseStepList`, the viewer schedule stripper) skip `/* ... */` comments through one shared `splitStepTopLevel` in `@ifc-lite/encoding`; `generateLod0` walks `PlacementRelTo` iteratively and refuses a cyclic placement, reporting the element in the new optional `skipped` list instead of overflowing the stack.
- Updated dependencies [[`c9ec1a0`](https://github.com/LTplus-AG/ifc-lite/commit/c9ec1a0886c7c1ea18ec86d34f19c3252a15c5f0), [`8e7a04c`](https://github.com/LTplus-AG/ifc-lite/commit/8e7a04c3e8834ca8eca2719846823fafe72c00b5), [`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`ad3d150`](https://github.com/LTplus-AG/ifc-lite/commit/ad3d1503394047426b12adb5d3da076a552ac3e0), [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee), [`ca6991f`](https://github.com/LTplus-AG/ifc-lite/commit/ca6991fdbe10633a0b879914daa8d8211091ba81), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92), [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e), [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419)]:
  - @ifc-lite/codegen@1.19.0
  - @ifc-lite/parser@9.6.0
  - @ifc-lite/data@6.3.0
  - @ifc-lite/geometry@7.9.0
  - @ifc-lite/ifcx@4.5.0
  - @ifc-lite/encoding@2.4.0

## 4.11.0

### Minor Changes

- [#7358](https://github.com/LTplus-AG/ifc-lite/pull/7358) [`b20cb40`](https://github.com/LTplus-AG/ifc-lite/commit/b20cb40c5e40395a4676c038000ad2a004768886) Thanks [@louistrue](https://github.com/louistrue)! - Add the opt-in `normalizeVerticalDatumToEgm2008` STEP export option. It writes a free-text `IfcProjectedCRS.VerticalDatum` naming a sea-level datum (for example `EVRS2007`) as `EPSG:3855` (EGM2008 height), the geoid Cesium ion applies. Without it, ion placed such models one geoid separation too low (48 m for a public alignment bridge). Explicit EPSG codes and ellipsoidal datum names are preserved, and heights are never rewritten.

### Patch Changes

- Updated dependencies [[`10825f8`](https://github.com/LTplus-AG/ifc-lite/commit/10825f80a10a5fe2e7e8622f9e51b5fede830219), [`7754c19`](https://github.com/LTplus-AG/ifc-lite/commit/7754c19b41179e4fde123e7427cea29fbb36aa89)]:
  - @ifc-lite/parser@9.4.0

## 4.10.0

### Minor Changes

- [#6748](https://github.com/LTplus-AG/ifc-lite/pull/6748) [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9) Thanks [@louistrue](https://github.com/louistrue)! - Share effective affected-product and ownership planning for canonical viewer transforms ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)).
  
  Recognize IfcOpeningStandardCase through canonical IFC type classification when expanding shape-edit remesh dependencies, including overlay creations and retypes.

- [#6645](https://github.com/LTplus-AG/ifc-lite/pull/6645) [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f) Thanks [@louistrue](https://github.com/louistrue)! - Add optional IFC datatype declarations to direct SDK property mutations, validated against the exporter's existing IfcValue schema and domain rules. Specific measures, including whole-number IfcThermalTransmittanceMeasure values, retain their declarations through headless/viewer overlays and STEP export. Existing four-argument calls retain their original primitive inference. Expose the shared declaration validator for the SDK and collaboration adapter consumers.

- [#6646](https://github.com/LTplus-AG/ifc-lite/pull/6646) [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7) Thanks [@louistrue](https://github.com/louistrue)! - Include the effective owning IfcGrid when serializing grid-relative remesh subgraphs, preserving physical placement in IFC2X3, IFC4 and IFC4X3. Report deleted, ambiguous or invalid axis ownership through the existing unreadable result instead of inventing a frame.
  
  Add gridPlacementDependents to query live grid ownership and local-child placement dependencies from the same effective records used for export. The stacked viewer layer consumes this shared dependency query for native remeshing.

### Patch Changes

- [#7349](https://github.com/LTplus-AG/ifc-lite/pull/7349) [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f) Thanks [@louistrue](https://github.com/louistrue)! - Cesium ion compatibility export now supports alignment models: each reached `IfcLinearPlacement` is written as the equivalent `IfcLocalPlacement` (same ID and parent, its resolved curve or `CartesianPosition` frame), because Cesium ion ignores a transformed `PlacementRelTo` for linear placements. Map-unit normalization reads unit records written with spaces after commas (`IFCSIUNIT(*, .LENGTHUNIT., $, .METRE.)`). `GeometryRouter::resolve_linear_placement_local_strict` exposes the strict local frame. Linear placements without `PlacementRelTo` still refuse atomically.

- [#7383](https://github.com/LTplus-AG/ifc-lite/pull/7383) [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a) Thanks [@louistrue](https://github.com/louistrue)! - Share the STEP writer's source-project assigned length-unit resolver and exact
  label normalization with canonical reader consumers. Export behavior keeps its
  existing source-record and deletion-filter eligibility contract.

- [#6697](https://github.com/LTplus-AG/ifc-lite/pull/6697) [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762) Thanks [@louistrue](https://github.com/louistrue)! - Preserve rigid map rotation through original root placement frames without wrapping representation geometry. Supported openings, fills, annotations and endpoint-local boundaries retain their coordinate ownership; TrueNorth metadata rotates with the engineering frame. Invalid or unsupported ownership still refuses atomically.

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

- [#6760](https://github.com/LTplus-AG/ifc-lite/pull/6760) [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc) Thanks [@louistrue](https://github.com/louistrue)! - Retain previous quantity class and unit metadata in edit history, and distinguish explicit unit removal from inherited source units. Preserve quantity classes through viewer Undo and Redo, including native Room cuts, while keeping value-only replay compatible with older histories. Generated length quantity export uses the existing length-unit resolver; other quantity classes inherit project units instead of receiving a reference with the wrong dimension.
- Updated dependencies [[`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`91337ca`](https://github.com/LTplus-AG/ifc-lite/commit/91337cad6306d88b7ad1256b0f637039a19e9573), [`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2), [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad), [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed), [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a), [`8570465`](https://github.com/LTplus-AG/ifc-lite/commit/8570465acd2f68ef9b6f6e180d86af4636f52454), [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a), [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77)]:
  - @ifc-lite/mutations@3.2.0
  - @ifc-lite/parser@9.3.0
  - @ifc-lite/geometry@7.8.0
  - @ifc-lite/ifcx@4.4.0
  - @ifc-lite/data@6.2.0

## 4.9.0

### Minor Changes

- [#6625](https://github.com/LTplus-AG/ifc-lite/pull/6625) [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in STEP map-unit normalization to metres while preserving physical map coordinates, project geometry and project units. Export the immutable shared IFC SI-prefix factors for the normalization consumer, so readers and writers use the same factors. Unsupported coordinate operations, ambiguous project units and retained WKT unit definitions are preserved with explicit export warnings.

- [#6634](https://github.com/LTplus-AG/ifc-lite/pull/6634) [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0) Thanks [@louistrue](https://github.com/louistrue)! - Add opt-in asynchronous STEP map rotation/scale normalization through a canonical Rust entity-patch planner. Preserve authored project/property units and edited attributes, with atomic warnings for unsupported coordinate consumers. Ordinary exports retain their coordinate structure.

### Patch Changes

- Updated dependencies [[`1051a74`](https://github.com/LTplus-AG/ifc-lite/commit/1051a74edca83eb3e6104562a7a65e0e645ac45b), [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb), [`6dace7b`](https://github.com/LTplus-AG/ifc-lite/commit/6dace7b05927505e9a9529674c635a505ce0c887), [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3), [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0), [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4)]:
  - @ifc-lite/geometry@7.7.0
  - @ifc-lite/mutations@3.1.0
  - @ifc-lite/parser@9.2.0

## 4.8.0

### Minor Changes

- [#6239](https://github.com/LTplus-AG/ifc-lite/pull/6239) [`7b2f0f9`](https://github.com/LTplus-AG/ifc-lite/commit/7b2f0f9d8bf403bb5e7728498282e7565127b249) Thanks [@louistrue](https://github.com/louistrue)! - Add `serializeEntitySubgraph` and `remeshContextRoots` ([#6232](https://github.com/LTplus-AG/ifc-lite/issues/6232)). They write a small, self-contained STEP file holding a few elements and everything the mesher needs to rebuild them: each element's forward references, the project's units and representation contexts, its openings and the openings' fillings (with their `IfcRelVoidsElement` / `IfcRelFillsElement`), and its `IfcRelAssociatesMaterial`. Shared relationships are narrowed to what the file holds. The cost scales with the elements' own reference closure rather than the model, so this can run on every authoring commit. Queued edits and overlay-created entities are written exactly as the STEP exporter writes them, express ids are preserved, and styles are left out. Meshing a wall from its subgraph produces the same positions and indices as meshing it inside the whole file.

- [#6060](https://github.com/LTplus-AG/ifc-lite/pull/6060) [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f) Thanks [@louistrue](https://github.com/louistrue)! - Carry draped terrain imagery into the LandXML → IFC4X3 export ([#5942](https://github.com/LTplus-AG/ifc-lite/issues/5942), mapping spec v1.4 §15.5).
  
  - `@ifc-lite/create`: `landXmlToIfc` implements mapping v1.4. A new `imagery` option records the draped image as provenance in `LandXML_Conversion` (`ImagerySourceFileName`, `ImagerySourceHash`, `ImageryPlacement`, `ImageryCrs`, `ImageryProjection`, `ImageryCoveredFraction`, and for a transcode `ImageryShippedFileName`/`ImageryShippedHash`), and the result names each written surface's `IfcGeographicElement` in `surfaceElements`.
  - `@ifc-lite/wasm`: the appearance planner (`planAppearance`) and the geometry router's textured path accept `IfcTriangulatedIrregularNetwork` bodies, the terrain subtype of `IfcTriangulatedFaceSet`, so a TIN can be textured and a textured TIN renders with its image.
  - `@ifc-lite/export`: `serializeEntityArgs`, the exporter's schema-aware serializer for freshly created entities, is exported.
  - `@ifc-lite/viewer`: a LandXML terrain draped with a file image exports as an `.ifcZIP`: the TIN textured by the appearance planner (`IfcImageTexture` + `IfcSurfaceStyleWithTextures` + `IfcIndexedTriangleTextureMap`) and the image beside it, a GeoTIFF shipped as a lossless PNG. The export dialog states the imagery, its covered fraction and an assumed unit it inherits before you commit; map-tile drapes are never exported.

### Patch Changes

- [#5992](https://github.com/LTplus-AG/ifc-lite/pull/5992) [`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcAxis2Placement3D` with an absent (`$`) `RefDirection` now gets the same local X axis everywhere in TypeScript as the renderer draws ([#5922](https://github.com/LTplus-AG/ifc-lite/issues/5922)). The new `firstProjAxis(axis)` export in `@ifc-lite/data` is the one TypeScript copy of that fill. It mirrors `build_axis2_matrix` in the Rust geometry crate: world X projected onto the plane normal to the Axis, and `(0,0,1) x Axis` when that projection is no longer than 1e-6. So an Axis of exactly -X gets `(0,-1,0)`.
  
  Model compare used world Y there. That turned the compared frame 180 degrees about the Axis relative to the viewer. The LOD0 exporter, the viewer's storey display elevation, and collab `placementToMatrix` each had their own fallback, and those gave a frame 90 degrees off for ±X Axes. The viewer's slab split read such a solid Position as identity. All of these now call `firstProjAxis`, as does `@ifc-lite/create` when it completes an Axis-only placement.

- [#6023](https://github.com/LTplus-AG/ifc-lite/pull/6023) [`c34a4b3`](https://github.com/LTplus-AG/ifc-lite/commit/c34a4b32795eaeaa76e35e5b26c6140b05c230c2) Thanks [@louistrue](https://github.com/louistrue)! - `MergedExporter` `dropEmptyContainers` now also drops a container that is left empty because its only child unifies with the primary model's by GlobalId alone, not by name or elevation ([#5937](https://github.com/LTplus-AG/ifc-lite/issues/5937)). The planner replays the GlobalId unification wherever the emit pass is sure to repeat it, and never where the outcome depends on schema conversion, a unit mismatch or a hidden entity, so it still never withholds an edge the export writes. Containment counts too, so a storey whose only element unifies by GlobalId is dropped. The native (Rust) merged export gets the same planner. IFC4X3 facilities and facility parts (`IfcBridge`, `IfcRoad`, `IfcRailway`, `IfcMarineFacility`, `IfcFacility` and their parts) now count as containers and are dropped when empty, like sites, buildings, storeys and spaces.

- [#6008](https://github.com/LTplus-AG/ifc-lite/pull/6008) [`09c1970`](https://github.com/LTplus-AG/ifc-lite/commit/09c19701c4373bdda931b52d86fb4c910cfc6e2e) Thanks [@louistrue](https://github.com/louistrue)! - `MergedExporter`: an IFC2X3 merge no longer writes a second `IfcRelDefinesByProperties` for a property set a later model repeats by GlobalId ([#5774](https://github.com/LTplus-AG/ifc-lite/issues/5774)). IFC2X3 bounds `IfcPropertySetDefinition.PropertyDefinitionOf` to one relationship; the later model's rel is now dropped, and any object only it defined is added to the property set's one written rel instead. IFC4 and IFC4X3 are unchanged, since `DefinesOccurrence` is `SET [0:?]` there. The one-parent pass behind [#5471](https://github.com/LTplus-AG/ifc-lite/issues/5471)/[#5726](https://github.com/LTplus-AG/ifc-lite/issues/5726) is now one table of single-valued inverses per output schema, checked against the EXPRESS schemas.

- [#6044](https://github.com/LTplus-AG/ifc-lite/pull/6044) [`a52b5b6`](https://github.com/LTplus-AG/ifc-lite/commit/a52b5b6d7da9a4184e9d4a7d80cdebd16f457161) Thanks [@louistrue](https://github.com/louistrue)! - `MergedExporter` keeps an entity that several models share by GlobalId in one relationship per single-valued inverse ([#5923](https://github.com/LTplus-AG/ifc-lite/issues/5923)). Before, the output could put one element in two storeys (`ContainedInStructure`), give an opening two voided elements, an element two fillings, an object two types, or a type two type relationships, among other things. The inverse table now also covers containment, `IfcRelVoidsElement`, `IfcRelFillsElement`, `IfcRelDefinesByType` (IFC2X3 `ObjectTypeOf` and `IfcObject.WR1`; IFC4 `IsTypedBy`/`Types`), `IfcRelDeclares`, `IfcRelDefinesByObject`, coverings, flow control, ports, services, structural activities, projections, IFC2X3 groups and task times, and IFC4X3 `IfcRelAdheresToElement`. Each row is checked against the EXPRESS schemas. A later model's objects on a type's relationship are folded into the first one, so no object loses its type.

- [#6047](https://github.com/LTplus-AG/ifc-lite/pull/6047) [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb) Thanks [@louistrue](https://github.com/louistrue)! - `StepExporter` now cleans up references in created (overlay) entities the way it already did for source records: a created `IfcStyledItem`, layer assignment, texture map or non-relationship aggregate (e.g. `IfcShapeRepresentation.Items`) that names a deleted or otherwise omitted entity is narrowed or withheld with a warning, instead of being written with a dangling `#id` ([#5941](https://github.com/LTplus-AG/ifc-lite/issues/5941) review).

- [#6170](https://github.com/LTplus-AG/ifc-lite/pull/6170) [`1eb821b`](https://github.com/LTplus-AG/ifc-lite/commit/1eb821b9e6223fdf0243d3ad3dd7e0ca14e84e13) Thanks [@louistrue](https://github.com/louistrue)! - The Rust mutation-log STEP writer behind `exportStep` now copies a shared property or quantity set on write, as `StepExporter` does since [#5794](https://github.com/LTplus-AG/ifc-lite/issues/5794), instead of withholding the set from every element that shares it. The edited element leaves the shared relation and gets its own set that reuses the untouched source members. A type-owned set another type object still names is kept. Both writers also get two fixes. `IfcRelDefinesByProperties` is read so that its OwnerHistory no longer counts as a related object, which had kept an unshared edited set as an orphan. A property whose value is a list is now written as `IfcPropertyListValue` instead of an invalid aggregate in `IfcPropertySingleValue.NominalValue`.

- [#6012](https://github.com/LTplus-AG/ifc-lite/pull/6012) [`0f52c72`](https://github.com/LTplus-AG/ifc-lite/commit/0f52c72f1ff739ba9f8dc061e45223e9a1307761) Thanks [@louistrue](https://github.com/louistrue)! - STEP export copies a shared property set on write ([#5794](https://github.com/LTplus-AG/ifc-lite/issues/5794)). Editing an `IfcPropertySet` or `IfcElementQuantity` that one `IfcRelDefinesByProperties` relates to several elements now gives only the edited element its own set and relation, and removes it from the shared relation's `RelatedObjects`; the other elements keep the original set. A type-owned set that another type object's `HasPropertySets` still names is also kept, where it used to be dropped and left that type pointing at a missing record. Before, the shared relation and set were dropped, so every other element lost the set. The regenerated set also references the source member of every property the session did not edit, so list, enumerated, bounded, table, reference and complex properties keep their IFC class instead of being written back as single-value text.
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291), [`cd11f20`](https://github.com/LTplus-AG/ifc-lite/commit/cd11f203e11701ce8a9d0364baa4255b71a2fd0e), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`8ac81f7`](https://github.com/LTplus-AG/ifc-lite/commit/8ac81f7346ac346d2b8279b44df72a1679d105f3), [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`72b6b77`](https://github.com/LTplus-AG/ifc-lite/commit/72b6b77e3ef810c5ea9d22b9e9df178e749094c3), [`3f38367`](https://github.com/LTplus-AG/ifc-lite/commit/3f383676a094ad28724b4fd789e240740a865d64), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180), [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3), [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/mutations@3.0.0
  - @ifc-lite/geometry@7.6.0
  - @ifc-lite/ifcx@4.3.0
  - @ifc-lite/encoding@2.3.0

## 4.7.4

### Patch Changes

- [#5706](https://github.com/LTplus-AG/ifc-lite/pull/5706) [`43f40a1`](https://github.com/LTplus-AG/ifc-lite/commit/43f40a12c9bad0cc3515819b204a9b41339367dc) Thanks [@louistrue](https://github.com/louistrue)! - Export live spatial containment and hierarchy in BOS archives
- Updated dependencies [[`66f3d7e`](https://github.com/LTplus-AG/ifc-lite/commit/66f3d7eb085e77a27e4a0bae096daa70b43620c9)]:
  - @ifc-lite/mutations@2.8.0

## 4.7.3

### Patch Changes

- [#5675](https://github.com/LTplus-AG/ifc-lite/pull/5675) [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d) Thanks [@louistrue](https://github.com/louistrue)! - STEP re-export no longer turns a source `FILE_NAME` author or organization of `$` (or `($)`) into `()`, which is not a valid `LIST [1:?]` and failed IfcOpenShell validation. The exporter now writes its `('')` default for those ([#5470](https://github.com/LTplus-AG/ifc-lite/issues/5470)).
  
  BREAKING: `IfcSourceHeader.author` and `.organization` (re-exported by `@ifc-lite/parser`, and returned by `parseSourceHeader`) are now optional. They are absent when the source wrote `$`, a list of only unset entries, or no `FILE_NAME` record. They are `[]` only for a literal `()`, which still round-trips as `()`. Code that reads them must handle `undefined`, e.g. `header.author ?? []`.

- [#5906](https://github.com/LTplus-AG/ifc-lite/pull/5906) [`e6ebbef`](https://github.com/LTplus-AG/ifc-lite/commit/e6ebbefde52670adbdb0c35bc19baed0453ca42f) Thanks [@louistrue](https://github.com/louistrue)! - Write ZIP archives with "version needed to extract" 2.0 on DEFLATE entries, as the ZIP APPNOTE requires. JSZip hardcodes 1.0 on every entry, so `writeBCF` (.bcfzip) and `ParquetExporter.exportBOS` (.bos) now pack with fflate, which writes 2.0 itself. Found while investigating [#3612](https://github.com/LTplus-AG/ifc-lite/issues/3612); this is not shown to be the cause of the Solibri import failure reported there.

- [#5789](https://github.com/LTplus-AG/ifc-lite/pull/5789) [`42b3f21`](https://github.com/LTplus-AG/ifc-lite/commit/42b3f214290d6c7d5fb27f697ec8451b323aabd4) Thanks [@louistrue](https://github.com/louistrue)! - `MergedExporter` with `dropEmptyContainers` now also drops a container that is emptied by the one-parent pass. When a later model's Building unified with one the primary model already parents, that model's `Site -> Building` aggregation is not written, which leaves its Site with nothing in it. The drop planner still counted the Building as that Site's child, so the empty Site was written anyway. The planner now runs the same claim pass first and no longer counts the aggregation edges that pass withholds. Containers that unify only by GlobalId are not yet covered ([#5725](https://github.com/LTplus-AG/ifc-lite/issues/5725)).

- [#5723](https://github.com/LTplus-AG/ifc-lite/pull/5723) [`a0e1bfe`](https://github.com/LTplus-AG/ifc-lite/commit/a0e1bfe567e3a892287faa8ee3e1b3610b59511d) Thanks [@louistrue](https://github.com/louistrue)! - `MergedExporter` no longer gives an object a second `IfcRelAggregates` parent. When a later model's Building (or any object) unified with one the primary model already aggregated under a different parent, for example a Building under a Site in one model and directly under the Project in the other, the later model's relationship was kept and the merged Building failed `IfcSpatialStructureElement.WR41`. A member that already has a parent in the output is now dropped from the later relationship, and the relationship is skipped if nothing is left. This also covers objects unified by GlobalId, and a third model re-parenting an object the second model already parented ([#5471](https://github.com/LTplus-AG/ifc-lite/issues/5471)).

- [#5773](https://github.com/LTplus-AG/ifc-lite/pull/5773) [`11478f7`](https://github.com/LTplus-AG/ifc-lite/commit/11478f7b7e3b530a6111874bb233fada1a36d785) Thanks [@louistrue](https://github.com/louistrue)! - `MergedExporter` no longer gives an object a second `IfcRelNests` parent. In IFC2X3 output, `IfcRelNests` and `IfcRelAggregates` fill the same `Decomposes : SET [0:1]` inverse, so a later model nesting an object that the primary model already aggregated (or nested) gave it two decomposition parents once the two copies unified. In IFC4 and later, a second `IfcRelNests` parent broke `Nests : SET [0:1]` in the same way. The one-parent pass from [#5471](https://github.com/LTplus-AG/ifc-lite/issues/5471) now covers `IfcRelNests` as well, and the output schema decides which relationships share an inverse ([#5726](https://github.com/LTplus-AG/ifc-lite/issues/5726)).
- Updated dependencies [[`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9)]:
  - @ifc-lite/data@6.0.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/mutations@2.7.1
  - @ifc-lite/codegen@1.18.1
  - @ifc-lite/geometry@7.5.2
  - @ifc-lite/ifcx@4.2.1

## 4.7.2

### Patch Changes

- [#5686](https://github.com/LTplus-AG/ifc-lite/pull/5686) [`90221d2`](https://github.com/LTplus-AG/ifc-lite/commit/90221d2f2928e8580050ddf9c26b5165f26af183) Thanks [@louistrue](https://github.com/louistrue)! - User-facing output uses the canonical IFC EXPRESS class name everywhere, as AGENTS.md requires. STEP stores class names UPPERCASE and `entityIndex.byType` is keyed by that raw spelling, so three surfaces printed `IFCWALLSTANDARDCASE` where `IfcWallStandardCase` belongs:
  
  - `ifc-lite info` mapped `typeCounts` through `IFC_ENTITY_NAMES` but not the drop census, so one report showed the same class both ways — `IfcIndexedPolygonalFace` under "Other types" and `IFCINDEXEDPOLYGONALFACE` under "Skipped classes".
  - `ifc-lite gym`'s observation was raw throughout. That is the machine-readable contract an agent consumes, and it disagreed with `info --json` on the same model.
  - The export's withheld-entity warning (reached via `ifc-lite anonymize`) named the raw class. The uppercase form is still used for the `IFCREL*` and style-rescue matching it is load-bearing for; only the message changes.
- Updated dependencies [[`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398)]:
  - @ifc-lite/data@5.3.0

## 4.7.1

### Patch Changes

- [#5578](https://github.com/LTplus-AG/ifc-lite/pull/5578) [`2bae848`](https://github.com/LTplus-AG/ifc-lite/commit/2bae8482ffc606951ebb3626ba1910ea15630395) Thanks [@louistrue](https://github.com/louistrue)! - Fix property relationship export after live edits

- [#5571](https://github.com/LTplus-AG/ifc-lite/pull/5571) [`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0) Thanks [@louistrue](https://github.com/louistrue)! - IFC4X3 output now declares `FILE_SCHEMA(('IFC4X3_ADD2'))`, the ISO 16739-1:2024 identifier, instead of the bare `IFC4X3` ([#5351](https://github.com/LTplus-AG/ifc-lite/issues/5351)). ifc-lite already wrote IFC4X3_ADD2's attribute layouts. IfcOpenShell, and the buildingSMART Validation Service built on it, resolves the bare `IFC4X3` token to a later development schema whose layouts differ (`IfcTriangulatedFaceSet`/`IfcTriangulatedIrregularNetwork` put `Closed` before `Normals`, and `IfcMapConversion` has 10 attributes instead of 8), so it rejected conformant files because of the identifier alone.
  
  This applies wherever ifc-lite chooses the identifier: `IfcCreator` with `Schema: 'IFC4X3'`, a `StepExporter` conversion to `IFC4X3`, a `MergedExporter` export to `IFC4X3`, and the Rust STEP and merged exporters (CLI, wasm) when given an explicit IFC4X3 target. A re-export that does not change schema still keeps the source file's own `FILE_SCHEMA` token verbatim. The Rust STEP exporter now follows the TypeScript rule for that too: an explicit target that does not change the schema family keeps the source token rather than writing the target label. The `schema` options still take `'IFC4X3'`, and ifc-lite reads both identifiers as IFC4X3.
  
  `ProjectParams.FileSchemaIdentifier` (added in `@ifc-lite/create` 2.9.0 as the opt-in for this) is deprecated: IFC4X3 output is declared `IFC4X3_ADD2` without it, so it no longer changes the output. It still refuses a `Schema` other than `'IFC4X3'`, and is removed at the next major ([#5562](https://github.com/LTplus-AG/ifc-lite/issues/5562)).
  
  `@ifc-lite/data` exports `fileSchemaIdentifier(schema)`, which maps a schema family to the identifier a writer declares. It is the single source for the TypeScript writers.
- Updated dependencies [[`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0), [`579b759`](https://github.com/LTplus-AG/ifc-lite/commit/579b7590bfe79cad5689cc89ab8082f95b5d6ea3)]:
  - @ifc-lite/data@5.2.0
  - @ifc-lite/parser@8.2.0

## 4.7.0

### Minor Changes

- [#5285](https://github.com/LTplus-AG/ifc-lite/pull/5285) [`1c12066`](https://github.com/LTplus-AG/ifc-lite/commit/1c12066f096f52389277b5fce738fc7e03a5334d) Thanks [@louistrue](https://github.com/louistrue)! - Fix `Ifc5Exporter` (IFCX/IFC5 export) silently dropping a property set with zero properties: `getPropertiesForEntity` only ever wrote by iterating `pset.properties`, so a pset materialized with `properties: []` — a legitimate, deliberately-created state via `MutablePropertyView.createPropertySet(id, name, [])` — left no trace in the output while `stats.propertyCount`/`nodeCount` still reported success. The IFCX wire dialect has no attribute that means "this set exists, with zero members" (the same constraint `apps/viewer/src/lib/layers/publish.ts` hit and resolved under [#2277](https://github.com/LTplus-AG/ifc-lite/issues/2277)), so the fix is to report the loss rather than invent a representation for it: `Ifc5ExportResult.stats` gains `skippedCount` and `unrepresentedPropertySets`, mirroring `publish.ts`'s `skippedCount`/`unrepresentedOps` naming. A caller must check `skippedCount === 0` before treating an export as a complete, lossless round-trip.

- [#5435](https://github.com/LTplus-AG/ifc-lite/pull/5435) [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d) Thanks [@louistrue](https://github.com/louistrue)! - IFCX export no longer silently merges same-named properties from different property sets ([#5376](https://github.com/LTplus-AG/ifc-lite/issues/5376)). Before this change, every pset property went out under `bsi::ifc::prop::<Name>`, which has no pset component. Two psets on one entity that shared a name wrote the same key, the last value won, and on import the pset each property came from could not be recovered.
  
  - With `onlyKnownProperties: false` (full fidelity, used by Export Changes), every pset property is now written under `bsi::ifc::v5a::<Pset>::<Name>` as a typed `{ type, value }` record. This is the pset-qualified form collab snapshots and MCP draft ops already write, so nothing is lost, and re-import restores each pset with its real name.
  - The flat `bsi::ifc::prop::<Name>` key is still written, but only for names the official IFC5 property schema (`prop@v5a.ifcx`) defines, so standard IFCX consumers still find them. Custom names such as `Reference` no longer get a flat key the schema does not define.
  - `Ifc5ExportResult.stats.propertyCollisions` lists every official flat key that two psets on one entity disagreed on. `valueLost` is true when only the flat key was written (`onlyKnownProperties: true`), which means one value is missing from the file. The viewer's IFCX export toast now reports lost values.
  - On import, `@ifc-lite/ifcx` skips a flat key that only mirrors a pset-qualified value on the same node, so the property is not listed twice.
  - `PROPERTY_TYPE_NAMES` (`PropertyValueType` → IFC defined type name for typed records) now lives in `@ifc-lite/ifcx`, shared by the exporter and collab. `@ifc-lite/collab` still re-exports it.
  
  Files written before this change still read the same: their flat keys land in "IFC Properties", as before.

- [#5439](https://github.com/LTplus-AG/ifc-lite/pull/5439) [`decff6b`](https://github.com/LTplus-AG/ifc-lite/commit/decff6bc31589df65bdd8dd20e72a0b840a4be7a) Thanks [@louistrue](https://github.com/louistrue)! - STEP schema conversion now reconciles enum members the target schema does not define ([#5365](https://github.com/LTplus-AG/ifc-lite/issues/5365)). Before this change, a value like `.TURNSTILE.` (IFC4X3 `IfcDoorTypeEnum`) went unchanged into an IFC4 file, and `.LOUVRE.` (IFC4 `IfcAirTerminalTypeEnum`) into IFC2X3, making each file invalid against its own header.
  
  `StepExporter` and `MergedExporter` now write one of the following, in order of preference, and never an invented member:
  1. `.USERDEFINED.`, with the member name moved into the entity's label slot (`ObjectType`, `ElementType`, `ProcessType`, `ResourceType`, or `UserDefined<Attribute>`).
  2. `.NOTDEFINED.`.
  3. `$`, when the attribute is optional in the target.
  4. The value unchanged, when the target offers nothing valid ("refused").
  
  Every case that loses information, and every refusal, is named in `stats.warnings`. `docs/architecture/schema-enum-reconciliation.md` lists every affected entity attribute per conversion direction, including the nine refusals. It is generated by `scripts/generate-enum-reconciliation.mjs` and checked in CI. `convertStepLine` takes the reconciliation as an optional eighth argument; called without one, it behaves as before.

### Patch Changes

- [#5364](https://github.com/LTplus-AG/ifc-lite/pull/5364) [`7bab13a`](https://github.com/LTplus-AG/ifc-lite/commit/7bab13af06b8d8778f6cdb513ad299e760e55074) Thanks [@louistrue](https://github.com/louistrue)! - Include live entity creations, deletions, and retypes in IFC5 export

- [#5353](https://github.com/LTplus-AG/ifc-lite/pull/5353) [`eb8c3d6`](https://github.com/LTplus-AG/ifc-lite/commit/eb8c3d66a8a9091aecb947ceeb2b2dcae189d533) Thanks [@louistrue](https://github.com/louistrue)! - Use the live effective entity index when collecting IFC2X3 downgrade references to withheld resource types.

- [#5243](https://github.com/LTplus-AG/ifc-lite/pull/5243) [`73c0c5d`](https://github.com/LTplus-AG/ifc-lite/commit/73c0c5de3981987d6672de19cef2c64d61259277) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a STEP export producing schema-invalid IFC for an empty property set or quantity set: `HasProperties`/`Quantities` are declared `SET [1:?]` (not OPTIONAL) in every bundled schema, so `()` and `$` are both invalid there. A property/quantity set with zero members — a legitimate placeholder created via `MutablePropertyView.createPropertySet`/`createQuantitySet` and left unpopulated — is now omitted from the export entirely, along with the `IfcRelDefinesByProperties` that would otherwise bind an entity to it.

- [#5295](https://github.com/LTplus-AG/ifc-lite/pull/5295) [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590) Thanks [@louistrue](https://github.com/louistrue)! - Fix schema conversion silently passing 20 IFC4X3-only entity types (the alignment domain: `IfcLinearPlacement`, `IfcOffsetCurve`, `IfcTriangulatedIrregularNetwork`, and others) through IFC4X3→IFC4 conversion unconverted, and dropping `IfcCartesianPointList2D`/`3D`'s IFC4X3-only `TagList` attribute. The converter's attribute-name table now comes from the EXPRESS-derived schema registry instead of the vendored buildingSMART C# table, which misfiles those entities into its IFC4 section.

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

- [#5448](https://github.com/LTplus-AG/ifc-lite/pull/5448) [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d) Thanks [@louistrue](https://github.com/louistrue)! - Export live Parquet properties and quantities

- [#5279](https://github.com/LTplus-AG/ifc-lite/pull/5279) [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7) Thanks [@louistrue](https://github.com/louistrue)! - STEP export no longer writes a non-finite number that sits inside a list as `$`. In ISO 10303-21, `$` omits a whole attribute and is not a legal list element, so an overlay `IfcCartesianPoint` created with `[NaN, 0, 0]` used to export as `(($,0,0))`, a malformed `LIST [1:3] OF IfcLengthMeasure`. That case now throws an error naming the entity type and attribute index. A non-finite value in a whole attribute slot, such as an optional REAL like `IfcMapConversion.Scale`, is still written as `$`, the omitted-attribute token.

- [#5347](https://github.com/LTplus-AG/ifc-lite/pull/5347) [`f66adb5`](https://github.com/LTplus-AG/ifc-lite/commit/f66adb5fa9a35bf4ae4a9a9e9f36e477f815ad35) Thanks [@louistrue](https://github.com/louistrue)! - Report the invalid IFC4 file that a schema downgrade from IFC4X3 or IFC5 produces when it leaves `$` in a slot IFC4 requires but the source schema made optional, such as `IfcProjectedCRS.Name` ([#5202](https://github.com/LTplus-AG/ifc-lite/issues/5202)). The converter never invents a value there: no measure, label, identifier, reference, flag or enum. Instead `StepExporter` and `MergedExporter` now add a warning to `stats.warnings` counting those slots, so the caller can tell the file is not valid IFC4. The count comes from a table of IFC4-required slots generated from the EXPRESS-derived IFC4 registry. Enum-member reconciliation, the other gap [#5202](https://github.com/LTplus-AG/ifc-lite/issues/5202) reports, is tracked separately.

- [#5265](https://github.com/LTplus-AG/ifc-lite/pull/5265) [`affda87`](https://github.com/LTplus-AG/ifc-lite/commit/affda87e1b892b608d5790387a3ab3315d47ae8c) Thanks [@louistrue](https://github.com/louistrue)! - Fix a dangling reference on export when a single `IfcProperty` or `IfcPhysicalQuantity` is deleted while its parent `IfcPropertySet`/`IfcElementQuantity` survives. The non-relationship dangling-ref scrub's type list is now derived from the generated schema registries instead of a hand-kept set, closing this gap and any others of the same shape.

- [#5426](https://github.com/LTplus-AG/ifc-lite/pull/5426) [`b0f3b80`](https://github.com/LTplus-AG/ifc-lite/commit/b0f3b803d70442307b6741b78b85adef976e6f63) Thanks [@louistrue](https://github.com/louistrue)! - Include overlay-created entities in Parquet Entities tables.

- [#5367](https://github.com/LTplus-AG/ifc-lite/pull/5367) [`1d71f36`](https://github.com/LTplus-AG/ifc-lite/commit/1d71f366e11043a80fa81055323b5118d84d213e) Thanks [@louistrue](https://github.com/louistrue)! - Keep STEP shared property atoms according to effective property-set membership

- [#5434](https://github.com/LTplus-AG/ifc-lite/pull/5434) [`621de01`](https://github.com/LTplus-AG/ifc-lite/commit/621de015a52e65493fcda331ccaf9ffcfb626a47) Thanks [@louistrue](https://github.com/louistrue)! - Include queued relationship creations and endpoint edits in Parquet relationship rows

- [#5333](https://github.com/LTplus-AG/ifc-lite/pull/5333) [`18b082f`](https://github.com/LTplus-AG/ifc-lite/commit/18b082ff95eedf847d29108726d4fee63c93057e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `filterHiddenRefsFromRelationshipLine` narrowing `IfcTextureMap.Vertices` (and any other `STYLE_RESCUE_TYPES` list) below its own declared lower bound when a session deletion excluded one of its members. `Vertices` is `LIST [3:?]`: dropping one excluded vertex out of three previously produced a 2-vertex list, which is a different invalid STEP file than the dangling reference it replaced, since the schema requires at least three. Narrowing now reads each slot's own declared lower bound from the version-correct schema registry (the same fix `narrowNonRelPositionalRefLists` already applies to non-relationship lines) and leaves the slot exactly as the source wrote it, dangling reference intact, when narrowing would drop it below that bound.
- Updated dependencies [[`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88), [`8d45322`](https://github.com/LTplus-AG/ifc-lite/commit/8d45322f544ba1c3a6352303dfb048cc5d3836a6), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e), [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f), [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c), [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9), [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d), [`58691b3`](https://github.com/LTplus-AG/ifc-lite/commit/58691b362d67ab87f666d76d6ee27e39d1ec45f9), [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1), [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97), [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610)]:
  - @ifc-lite/mutations@2.7.0
  - @ifc-lite/geometry@7.5.1
  - @ifc-lite/data@5.1.0
  - @ifc-lite/parser@8.1.0
  - @ifc-lite/ifcx@4.2.0

## 4.6.0

### Minor Changes

- [#5090](https://github.com/LTplus-AG/ifc-lite/pull/5090) [`3a2b62f`](https://github.com/LTplus-AG/ifc-lite/commit/3a2b62f2d36bfb740c3551e86e8641d7e8f596b5) Thanks [@louistrue](https://github.com/louistrue)! - Fix silent structural-analysis data loss on IFC4 → IFC2X3 conversion: `IfcStructuralLoadCase`, `IfcStructuralCurveAction` and `IfcStructuralSurfaceAction` now map to their real IFC2X3 targets (`IfcStructuralLoadGroup`, `IfcStructuralLinearAction`, `IfcStructuralPlanarAction`) instead of becoming generic `IFCPROXY` placeholders. Add `analyzeConversionLoss`/`classifyEntityTypeConversion` (`@ifc-lite/export`), a per-type schema-conversion loss report computed without attempting the export, so a type with no representation at all in the target schema is named — with its express ids and the attributes it cannot carry — instead of surfacing as an uncaught exception from the middle of a full export. `ifc-lite convert` now prints this report and refuses cleanly, before writing any file, when the source contains a type the target schema cannot represent at all. Add the missing `structural_data` MCP tool so an MCP client can read the structural analysis model, matching the CLI/SDK/viewer coverage `bim.structural` already had.

### Patch Changes

- [#5118](https://github.com/LTplus-AG/ifc-lite/pull/5118) [`8356b8e`](https://github.com/LTplus-AG/ifc-lite/commit/8356b8ea43968a291cb8117736bf8cb4e9c4cdfa) Thanks [@louistrue](https://github.com/louistrue)! - `exportToStep({ schema: 'IFC2X3' })` no longer throws on `IfcMaterialProfileSet`, `IfcMaterialProfile`, `IfcMaterialProfileSetUsage` (+ `IfcMaterialProfileSetUsageTapering`/`IfcMaterialProfileWithOffsets`) — IFC4-only, non-rooted material-profile types with no IFC2X3 representation. They're now withheld the same way `IfcStructuralLoadConfiguration` is ([#5114](https://github.com/LTplus-AG/ifc-lite/issues/5114)): omitted from the output, with the referencing `IfcRelAssociatesMaterial` redirected to an `IFCPROXY` instead of the export crashing or shipping a dangling reference.
- Updated dependencies [[`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621), [`35e54fc`](https://github.com/LTplus-AG/ifc-lite/commit/35e54fc20bc8a7632b9caec26cdb820e1ee0c0b7)]:
  - @ifc-lite/mutations@2.6.0
  - @ifc-lite/geometry@7.5.0
  - @ifc-lite/ifcx@4.1.3

## 4.5.0

### Minor Changes

- [#5016](https://github.com/LTplus-AG/ifc-lite/pull/5016) [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837) Thanks [@louistrue](https://github.com/louistrue)! - Add the loaded-model cost-authoring foundation: mutation-aware cost reads, effective created-record export, schema-consistent cost builders, relationship assignment, reference-safe removal, and StoreEditor entity-type/schema lookup.

### Patch Changes

- [#4949](https://github.com/LTplus-AG/ifc-lite/pull/4949) [`9c41278`](https://github.com/LTplus-AG/ifc-lite/commit/9c412786c4fa21f4ace497e7408bad7d742bdf24) Thanks [@louistrue](https://github.com/louistrue)! - A pending edit that set a STRING-typed root attribute (`Name`, `Description`, and other `IfcLabel`/`IfcText` slots) to `''` used to export as `$`, collapsing an explicit empty string to absent. `serializeStringSlot` now keeps STEP's distinction between `''` (present, empty) and `$` (not set): only the literal `$` (or `*`, the derived-value marker) still serializes as the null marker, matching IfcOpenShell and the read-model fix in [#4881](https://github.com/LTplus-AG/ifc-lite/issues/4881)/[#4909](https://github.com/LTplus-AG/ifc-lite/issues/4909) ([#4931](https://github.com/LTplus-AG/ifc-lite/issues/4931)).
- Updated dependencies [[`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`e2ca87d`](https://github.com/LTplus-AG/ifc-lite/commit/e2ca87d9b8f25be2ffeabd5843cbadc4154471c0), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`6a5f3f2`](https://github.com/LTplus-AG/ifc-lite/commit/6a5f3f2ae703ce170b890f85535af846251d3ab7), [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca), [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342), [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f), [`6e283f0`](https://github.com/LTplus-AG/ifc-lite/commit/6e283f0fb187195aae76097dd4ee1660a20ae325), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c)]:
  - @ifc-lite/data@5.0.0
  - @ifc-lite/parser@8.0.0
  - @ifc-lite/mutations@2.5.0
  - @ifc-lite/geometry@7.4.0
  - @ifc-lite/codegen@1.18.0
  - @ifc-lite/ifcx@4.1.2

## 4.4.0

### Minor Changes

- [#4916](https://github.com/LTplus-AG/ifc-lite/pull/4916) [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.cost` now reports the cost graph the session would export, not the one on disk. Cost extraction read straight from a loaded model's source bytes, so an edit or a deletion staged in the model's edit overlay was invisible to `bim.cost.data()` / `items()` / `values()` / `evaluateItem()` while `bim.export.ifc()` applied it — the read model and the exported file disagreed about the same model. `extractCostOnDemand` takes an optional `CostMutationOverlay`, applied at `CostEntityReader`, the one funnel every cost extractor reads an entity through: a tombstoned entity is gone from the graph, a retyped entity is listed under its pending class, and an edited record is read from the text the exporter will write for it. Nesting, assignments, controlling schedules, unit resolution and every diagnostic recompute from that one read rather than from a second projection.
  
  What an edit becomes in the file is decided once, by the exporter. The new `effectiveSourceRecord` in `@ifc-lite/export` runs the exporter's own retype / named / positional mutation pipeline for one source record, and the SDK builds the cost overlay from it, so enum edits read as the enum the exporter writes, positional edits (`AppliedValue`, `UnitBasis`, `CostValues`, …) are visible, and an edit past the end of a truncated record is skipped exactly as export skips it. `ResolvedCostModel` carries the model's `mutationView`. An edit the exporter declines to write (a non-number in a REAL-typed slot, a record whose arguments do not scan) is reported as a `PENDING_EDIT_NOT_APPLIED` warning instead of the source value being passed off as current.
  
  A cost value deleted while an `IfcCostItem` still lists it in `CostValues` reads back as a `MISSING_REFERENCE` error against that item — the same answer the reader already gives for a file with a genuinely dangling reference — rather than being dropped from the canonical list, which would report a coherent graph the file does not contain.
  
  The cost reads accept `{ includeMutations: false }` for the graph as the file on disk states it. That is the file's own cost data, not an empty graph. It mirrors `bim.export.ifc`'s option of the same name, and `true` (the default) is what makes the two describe one file.

### Patch Changes

- Updated dependencies [[`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`9f34896`](https://github.com/LTplus-AG/ifc-lite/commit/9f34896cc7c8e19ce9a75367aa8b4cfa23877944), [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936), [`8ccfa05`](https://github.com/LTplus-AG/ifc-lite/commit/8ccfa0573331dc2ecc602b74945f8cc54229829b), [`603d987`](https://github.com/LTplus-AG/ifc-lite/commit/603d9872bef5d340cccfc76fe0708f2feaafad49), [`39153d1`](https://github.com/LTplus-AG/ifc-lite/commit/39153d155e8c0a5620cdc1802837d6e0f9e7619b), [`6a9fc13`](https://github.com/LTplus-AG/ifc-lite/commit/6a9fc132731132bbbec2d9241242ae99e063a27e), [`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`84941dd`](https://github.com/LTplus-AG/ifc-lite/commit/84941dd8413a153040714968dcd684a610334c9a), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/parser@7.1.0
  - @ifc-lite/geometry@7.3.0
  - @ifc-lite/data@4.5.0
  - @ifc-lite/mutations@2.4.0

## 4.3.5

### Patch Changes

- Updated dependencies [[`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744), [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053), [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753)]:
  - @ifc-lite/geometry@7.2.0
  - @ifc-lite/parser@7.0.0

## 4.3.4

### Patch Changes

- [#4850](https://github.com/LTplus-AG/ifc-lite/pull/4850) [`ce84d98`](https://github.com/LTplus-AG/ifc-lite/commit/ce84d98de5fa2276eb598dff636d580df252babc) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Follow decomposition in the IFC5 tree filter, so an aggregated element and its geometry survive the default export. `Ifc5Exporter`'s `onlyTreeEntities` (default `true`) kept only what the spatial hierarchy named, so an element attached to its parent by `IfcRelAggregates` / `IfcRelNests` rather than by spatial containment — an `IfcRoof`'s `IfcSlab` parts, an assembly's members — was dropped along with its geometry while the parent stayed as a node with nothing under it. The tree set is now closed over decomposition, and an aggregated child that containment leaves unplaced is listed under the parent that decomposes it instead of being emitted unreachable.
- Updated dependencies [[`12482c5`](https://github.com/LTplus-AG/ifc-lite/commit/12482c5f64c1298782508d536af65c4b30c342b2), [`3b10435`](https://github.com/LTplus-AG/ifc-lite/commit/3b10435ab117b1fcaf3ad7c47f7d9fdf74e0f2a4)]:
  - @ifc-lite/geometry@7.1.0

## 4.3.3

### Patch Changes

- [#4750](https://github.com/LTplus-AG/ifc-lite/pull/4750) [`e8e319f`](https://github.com/LTplus-AG/ifc-lite/commit/e8e319ff76e4dac5e0d0de3cc0a00b4d9f3c8e76) Thanks [@louistrue](https://github.com/louistrue)! - Fixed a STEP export to IFC2X3: it kept `$` in every slot IFC2X3 requires a value in other than `OwnerHistory`, which [#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686) covered. IFC4 made attributes optional that IFC2X3 declares mandatory, so a valid IFC4 record legitimately carries `$` there: an IFC4 footing written `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCFOOTING('2O2Fr$t4X7Zf8NOew3FLOH',$,'F',$,$,$,$,$,$);` came out of an IFC2X3 export unchanged, with `$` in the mandatory `PredefinedType`, which a strict IFC2X3 reader rejects ([#4714](https://github.com/LTplus-AG/ifc-lite/issues/4714)).
  
  Each slot now gets a recorded policy, driven by a generated table (`scripts/generate-ifc2x3-required-slots.mjs`, from the EXPRESS-derived IFC2X3 schema registry) rather than a hand-kept list: an enum whose IFC2X3 declaration has a `NOTDEFINED` member takes `.NOTDEFINED.`, a BOOLEAN takes `.F.`, and everything else keeps `$` and is counted. Nothing is invented: no measure, label, identifier or entity reference is fabricated, and an enum without a `NOTDEFINED` member — `IfcBuildingStorey.CompositionType`, for one — keeps `$` rather than being guessed. The table also feeds the `IfcDoorType` -> `IfcDoorStyle` attribute remap, replacing the four-entry map each language kept by hand.
  
  The count reaches the caller through the channels [#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686) added: `StepExportResult.stats.warnings` and `MergeExportResult.stats.warnings` in TypeScript, `MergedStats.warnings` and the new `StepStats.required_slots_unfilled` count in Rust.
  
  Also fixes the property sets the Rust `export_step` synthesizes from `property_mutations`. They are built after the emit loop and never went through the converter, so an IFC2X3 export with property mutations wrote `$` in their `OwnerHistory` even when the file had one to point them at. They now go through the same fill, including when the source is already IFC2X3 and no conversion runs.
  
  A record whose attribute count is not the one IFC2X3 declares is left untouched and not counted: its slots were never reconciled to that list, so writing into one could land on the wrong attribute.
  
  `convertStepLine` now applies these defaults on every conversion to IFC2X3, including the argument forms that pass no fill object. The fill object is still how a caller gets the `OwnerHistory` reuse and the counts; the slots the schema itself can settle no longer depend on passing one. A call whose source schema already IS IFC2X3 still returns the line untouched, in TypeScript: it converts nothing. The Rust `export_step` does cover that case for the records it synthesizes, as described above.
  
  This supersedes one sentence of 4.3.1's entry for [#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686), which said of `convertStepLine` that "called without one it behaves as before". That was true when it shipped and is not any more: called without a fill, what it loses now is the `OwnerHistory` reuse and the counts, not the schema's own defaults.
- Updated dependencies [[`f55d749`](https://github.com/LTplus-AG/ifc-lite/commit/f55d7492893406a59d86a6cba4b41a80aa2589d9)]:
  - @ifc-lite/geometry@7.0.1

## 4.3.2

### Patch Changes

- [#4729](https://github.com/LTplus-AG/ifc-lite/pull/4729) [`a1b2b77`](https://github.com/LTplus-AG/ifc-lite/commit/a1b2b77d7d3de6878d14e73d888e04b50295a5e2) Thanks [@louistrue](https://github.com/louistrue)! - Fix STEP export to IFC2X3 keeping `$` in `OwnerHistory`, which IFC2X3 requires on every `IfcRoot` entity but IFC4 leaves optional. An IFC4 wall written `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,'Wall',$,$,[#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#30](https://github.com/LTplus-AG/ifc-lite/issues/30),$,$);` came out of an IFC2X3 export as `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,'Wall',$,$,[#20](https://github.com/LTplus-AG/ifc-lite/issues/20),[#30](https://github.com/LTplus-AG/ifc-lite/issues/30),$);`, which a strict IFC2X3 reader rejects ([#4686](https://github.com/LTplus-AG/ifc-lite/issues/4686)).
  
  The downgrade now points a `$` OwnerHistory at the first `IfcOwnerHistory` the export writes. That covers every converted record, the `IFCPROXY` placeholder the converter writes for an entity with no IFC2X3 form, and overlay-created records in `StepExporter`. A record that names its own owner history keeps it. `MergedExporter` and the Rust `export_merged` use each model's own owner history, or one an earlier model wrote.
  
  No owner history is invented. When the export writes none (the file has none, or a filtered export does not reach it), the slot stays `$` and the export says so: `StepExportResult.stats.warnings` and `MergeExportResult.stats.warnings` in TypeScript, `MergedStats.warnings` and the new `StepStats.owner_history_unfilled` count in Rust. `convertStepLine` takes the fill as an optional fifth argument; called without one it behaves as before.

- [#4664](https://github.com/LTplus-AG/ifc-lite/pull/4664) [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix JSON-LD and STEP export silently exporting the whole model when an active isolation filter matches zero entities — the last two formats still carrying the null-vs-empty collapse that [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) removed for GLB and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) for OBJ.
  
  Measured on `hello-wall.ifc` before the fix: a zero-match `jsonld` export was byte-identical to a whole-model one (1491 bytes, 9 `@graph` nodes both ways), as was `step` (79580 bytes, 1045 entities both ways), while a real `IfcWall` filter narrowed correctly to 1 node / 46 entities. The two calls were in fact indistinguishable, because the signature could not express the difference.
  
  The `exportJsonld` / `exportStep` wasm bindings took a bare slice and mapped an empty one back to "no filter." Both bindings now use `Option<Vec<u32>>` (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), exposed as `Uint32Array | undefined` in `GeometryProcessor` and `IfcLiteBridge`. JSON-LD's stable Rust `JsonLdOptions::included: Vec<u32>` field keeps its existing shape and behavior for downstream callers; the additive `export_jsonld_with_filter` entry point carries the explicit optional filter used by wasm. An active-but-empty filter now yields an empty `@graph` and a header-only STEP file instead of the whole model. `ifc_lite_export::export_step_json` already took an `Option` and needed no change; only the binding above it did.
  
  Mirroring the same-PR follow-up [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) each needed: `ifc-lite export --format jsonld|step` (`packages/cli/src/commands/export-rust-formats.ts`) used to pass an explicit empty `Uint32Array` whenever no `--type`/`--storey`/`--where`/`--limit` filter was requested, which under the new convention would read as "isolation active, matches nothing" and fail-close every unfiltered export. Both branches now pass `undefined` when their filter is inactive. There is no MCP or viewer caller to update: the MCP server exposes no JSON-LD or STEP export tool, and the viewer's STEP path is the TypeScript `StepExporter`, not this binding.
  
  Also closes the guard asymmetry these two formats had with their siblings. `obj` and `gltf`/`glb` each carry a second, independent check on the produced artifact, so neutering the CLI's shared zero-match guard still leaves them failing closed; `jsonld` and `step` had that guard and nothing else. `@ifc-lite/export` gains `countJsonldNodes` and `countStepEntities` (`packages/export/src/zero-content.ts`) — both writers emit a valid, non-zero-byte document even when every entity is filtered out (JSON-LD keeps its `@context`, the STEP writer regenerates its ISO-10303-21 header), so a byte-length check cannot see an empty export and node/entity count is the content signal. The CLI's `jsonld` and `step` branches now `fatal()` when either comes back 0.
  
  That second check is reachable on its own, not only behind the zero-match guard: `ifc-lite export --format jsonld --type IfcProject` matches an entity but produces no `@graph` node, and used to write that empty document as a reported success.

- [#4672](https://github.com/LTplus-AG/ifc-lite/pull/4672) [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractRelFast`'s hand-written per-STEP-keyword branch ladder (`packages/parser/src/columnar-parser-relationships.ts`) is replaced by a single schema-derived algorithm: for any `IfcRelationship` subtype, the relating (single-reference) and related (reference-or-list) attribute positions are read straight from the codegen-generated schema registries, keyed by the `Relating*`/`Related*` EXPRESS naming convention, not a hand-typed table. `HIERARCHY_REL_TYPES` (the gate that decides which STEP keywords ever reach relationship extraction) is derived the same way, from every concrete `IfcRelationship` subtype across the bundled IFC2X3/IFC4/IFC4X3 registries, replacing an enumeration that [#3964](https://github.com/LTplus-AG/ifc-lite/issues/3964), [#3237](https://github.com/LTplus-AG/ifc-lite/issues/3237) and [#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075) each landed because it was missing one more class.
  
  17 previously wholly-unindexed relationship classes (`IfcRelAssignsToActor`, `IfcRelAssignsToResource`, `IfcRelAssignsToProcess`, `IfcRelAssignsToControl`, `IfcRelAssociatesConstraint`, `IfcRelAssociatesApproval`, `IfcRelAssociatesLibrary`, `IfcRelDeclares`, `IfcRelInterferesElements`, `IfcRelCoversBldgElements`, `IfcRelCoversSpaces`, `IfcRelServicesBuildings`, `IfcRelProjectsElement`, `IfcRelFlowControlElements`, `IfcRelSequence`, and the IFC4X3-only `IfcRelPositions`/`IfcRelAdheresToElement`) each get their own `RelationshipType` enum member and edge, instead of being invisible to the relationship graph. `RelationshipType`-keyed name maps in `relationship-graph.ts`, `parquet-exporter.ts`, `cache/sections/relationships.ts` and `duckdb-integration.ts` were extended for exhaustiveness; the last of those was also converted from a non-exhaustive `Record<number, string>` to `Record<RelationshipType, string>` (it had silently been missing `ConnectsPortToElement`, `ConnectsPorts` and `AssociatesDocument` since they were added).
  
  A handful of concrete relationship subtypes (`IfcRelDefinesByObject`, `IfcRelDefinesByTemplate`, `IfcRelConnectsStructuralActivity`, `IfcRelConnectsStructuralMember`, `IfcRelConnectsWithEccentricity`, `IfcRelConnectsWithRealizingElements`, `IfcRelSpaceBoundary1stLevel`/`2ndLevel`, plus ten IFC2X3-legacy classes such as `IfcRelAssignsTasks`) now pass the schema-derived gate but still have no dedicated `RelationshipType`/edge — a deliberately scoped remainder, not a regression, tracked against [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205).
- Updated dependencies [[`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0), [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`2ecf0f0`](https://github.com/LTplus-AG/ifc-lite/commit/2ecf0f096d0f2d6079963040d3293e5964785486), [`4986957`](https://github.com/LTplus-AG/ifc-lite/commit/4986957c383b88616f3807ee5fe27d41fb0380f4), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/parser@6.4.0
  - @ifc-lite/geometry@7.0.0
  - @ifc-lite/data@4.4.0

## 4.3.1

### Patch Changes

- [`1120b6a`](https://github.com/LTplus-AG/ifc-lite/commit/1120b6a3acbbbb579a4e454083b862ed1d445200) Thanks [@louistrue](https://github.com/louistrue)! - Downgrading an `IfcDoorType` or `IfcWindowType` to IFC2X3 no longer writes `$` into the `IfcDoorStyle`/`IfcWindowStyle` attributes IFC2X3 requires. `OperationType` and `ConstructionType` get `.NOTDEFINED.` and `ParameterTakesPrecedence` and `Sizeable` get `.F.` when the IFC4 source has no value for them, instead of a `$` a strict reader rejects in those slots. Optional slots still get `$`. The Rust exporter follows the same rule.
- Updated dependencies [[`e46e766`](https://github.com/LTplus-AG/ifc-lite/commit/e46e766640bd37553b1f92f53bb384a47f58e66a), [`1120b6a`](https://github.com/LTplus-AG/ifc-lite/commit/1120b6a3acbbbb579a4e454083b862ed1d445200)]:
  - @ifc-lite/parser@6.2.1
  - @ifc-lite/data@4.2.1

## 4.3.0

### Minor Changes

- [#4565](https://github.com/LTplus-AG/ifc-lite/pull/4565) [`ec0fcfe`](https://github.com/LTplus-AG/ifc-lite/commit/ec0fcfe5cccec94b28fa1887822f0046b7522812) Thanks [@louistrue](https://github.com/louistrue)! - Export a clash run as a flat CSV table ([#3944](https://github.com/LTplus-AG/ifc-lite/issues/3944)). `@ifc-lite/clash` gains `clashTableRows` / `CLASH_TABLE_COLUMNS` / `bareIfcGuid`: one row per clash carrying both elements' bare IfcGUIDs (plus the adapter's durable keys), IFC types, names, models, storeys, the contact point, the signed distance and the coordinator's review status, so the table joins back to the model in Excel or Power BI. `@ifc-lite/export` gains `tableToCsv`, the one RFC 4180 writer for row-object tables (every cell through the shared formula-injection escaper; the zone-quantity CSV now uses it). The viewer's clash panel gets a **CSV** button next to the BCF export, and `ifc-lite clash` gets `--csv <out.csv>` (uncapped, unlike the `--json` display limit).

- [#4551](https://github.com/LTplus-AG/ifc-lite/pull/4551) [`8d49593`](https://github.com/LTplus-AG/ifc-lite/commit/8d49593994df9a11b9d658397b70e9211496ce28) Thanks [@louistrue](https://github.com/louistrue)! - Room export without the slot, and a seed that survives the relay's write budget ([#4444](https://github.com/LTplus-AG/ifc-lite/issues/4444)).
  
  `Ifc5ExportOptions.stripPathPrefix` removes a namespace prefix from GlobalId-derived node paths (and every `children` reference that names them). A recipient of a shared room keys its reconstructed store by room path (`/<slotId>/<GlobalId>`); the viewer's Export dialog and "Export changes" now pass the slot of a `room:<roomId>:<slotId>` model (`roomExportPathPrefix`), so an exported `.ifcx` carries the model's own `/<GlobalId>` paths — two copies of one file export as two files whose entity nodes are identical and that differ only in their textures. The second copy's "(2)" name suffix now survives `stripExtension`, so the two downloads no longer share one filename. `stripNodePathPrefix` is exported alongside `IFC5_KNOWN_PROP_NAMES`.
  
  The owner's geometry seed resolves a slot's meshes in one transaction: the per-entity placement-baseline stamps used to be one Yjs update — one websocket frame — each, and two copies of AC20-FZK-Haus.ifc (~245 frames in a burst) tripped the collab-server's default per-connection write budget (200 + 60/s). The relay dropped the tail and Yjs held every later frame from the owner pending, so a guest got the second copy without geometry and without a notice. A two-copy seed is now 9 frames (pinned by `owner-seed.frames.test.ts` and the real-fixture test), the viewer's new `ifc-lite:collab:server-url` `localStorage` override lets a built viewer be pointed at a local relay, and `pnpm test:e2e:collab` runs the two-profile browser acceptance (`tests/e2e/collab-federation-scope.e2e.spec.ts`) against a disposable signed relay.

### Patch Changes

- [#4584](https://github.com/LTplus-AG/ifc-lite/pull/4584) [`315b5cc`](https://github.com/LTplus-AG/ifc-lite/commit/315b5cc5f2dc9b4add51c60bb891bfcf52f654da) Thanks [@louistrue](https://github.com/louistrue)! - Refuse malformed STEP slot lists consistently before positional CLI mutations, export decisions, or schema conversion can rewrite the wrong attribute. Binary literals are now handled by the CLI validator, export record consumers share one validated slot reader, and Rust schema conversion preserves UTF-8 while leaving refused records transactionally unchanged.
- Updated dependencies [[`74aa364`](https://github.com/LTplus-AG/ifc-lite/commit/74aa364a14360f2af67a1902d7760b623d95c029), [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c), [`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798)]:
  - @ifc-lite/parser@6.2.0
  - @ifc-lite/mutations@2.3.0
  - @ifc-lite/geometry@6.0.0
  - @ifc-lite/ifcx@4.1.1

## 4.2.0

### Minor Changes

- [#4364](https://github.com/LTplus-AG/ifc-lite/pull/4364) [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix OBJ export silently exporting the whole model when an active isolation filter matches zero elements — the OBJ twin of the GLB fix in [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) (itself the [#4328](https://github.com/LTplus-AG/ifc-lite/issues/4328) scenario: filtering the hierarchy panel's Class tab to a type present only in a federated model's other member, then exporting "Visible Only").
  
  `ObjOptions::isolated` (Rust, `rust/export/src/obj.rs`) and the wasm `exportObj` binding (`rust/wasm-bindings/src/api/export_obj.rs`) collapsed "no isolation filter" and "isolation active, zero matches" into the same empty value via `Vec::is_empty()`, so both read as "export everything". They now distinguish the two the same way `GltfOptions::isolated` does after [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364): `isolated: Option<Vec<u32>>` on the Rust side (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), `Uint32Array | undefined` on the TS side (`undefined` = no filter, an empty array = active but matching nothing) — `GeometryProcessor.exportObj` / `IfcLiteBridge.exportObj` in `packages/geometry/src`.
  
  Same-PR follow-up, mirroring the one [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) needed for GLB: `ifc-lite export --format obj` (`packages/cli/src/commands/export-rust-formats.ts`) and the MCP `export_obj` tool (`packages/mcp/src/tools/export.ts`) both used to pass an explicit empty `Uint32Array` to `exportObj` whenever no `--type`/`type` filter was requested — under the new convention that reads as "isolation active, matches nothing" and would have made every unfiltered OBJ export fail closed with a misleading "0 meshes" error. Both now pass `undefined` when their filter is inactive.
  
  Also adds a zero-output guard to the CLI's OBJ export path, closing the asymmetry with GLB's `countGlbMeshes` defense-in-depth check: unlike `exportGlb`, the Rust OBJ exporter has no "no render geometry" error signal — it always returns a string, even a header-only one with zero vertices. `@ifc-lite/export` gains `countObjVertices` (`packages/export/src/obj.ts`), and `export-rust-formats.ts`'s OBJ branch now `fatal()`s when it comes back 0 rather than writing that small-but-non-zero-byte file as a reported success.
  
  `packages/geometry/src/index.ts`'s two isolation-semantics doc comments (added for `exportObj`, already present for `exportGlb`-adjacent code) are folded into the existing exporter docblock rather than left as a second block, to stay under `check-module-size.mjs`'s ratchet once `main`'s current budget for this file applies — no information lost, just consolidated.

### Patch Changes

- [#4291](https://github.com/LTplus-AG/ifc-lite/pull/4291) [`39d5158`](https://github.com/LTplus-AG/ifc-lite/commit/39d5158fd5192a14fc2552d73a531b1334831e5a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `splitTopLevelArgs` from misreading a comma inside a STEP comment as a top-level argument boundary ([#4227](https://github.com/LTplus-AG/ifc-lite/issues/4227)).
  
  `step-argument-parser.ts` has two top-level argument splitters. `splitTopLevelStepArguments` skips a `/* ... */` comment atomically so its content can't be read as structure. Its sibling, `splitTopLevelArgs` — the primitive `reference-collector.ts`, `subset-entity-reader.ts`, `merged-empty-containers.ts`, `step-overlay-attribute-overrides.ts`, `schema-converter-attr-remap.ts`, and `anonymize-placement.ts` all use on the write path — had no comment handling at all. A comma inside a comment sitting inside an argument list split a slot in two, and on `filterHiddenRefsFromRelationshipLine` that phantom split let a reference to a deliberately hidden/deleted entity survive the exclusion check and ship into the written IFC file: `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCRELVOIDSELEMENT('guid',$,$,$,[#1](https://github.com/LTplus-AG/ifc-lite/issues/1),/* void, comment */[#5](https://github.com/LTplus-AG/ifc-lite/issues/5));` came back unchanged instead of withheld, even though the same call with no comment (`...,[#1](https://github.com/LTplus-AG/ifc-lite/issues/1),[#5](https://github.com/LTplus-AG/ifc-lite/issues/5));`) correctly returned `null`.
  
  Both splitters now share one `skipStepComment` helper (`step-comment-skip.ts`) for the atomic skip, so the rule can't drift between them again. Fixing the split alone wasn't enough to close the reported reproduction: `filterHiddenRefsFromRelationshipLine` and `refGroupFromArg` decide "is this slot a bare reference" with a regex that also didn't tolerate a comment glued to the `#N` it now correctly keeps as one slot, so `BARE_REF_RE` gained the same STEP-trivia tolerance `RECORD_PREFIX_RE` already gives the type-name/`(` boundary. `BARE_REF_RE` is now exported from `reference-collector.ts`, and its two other callers of the same shape have been switched over rather than left on their own narrow copy:
  
  - `anonymize-placement.ts`'s `parseRef` fed `zeroRootPlacements` — a product whose `ObjectPlacement` slot was comment-wrapped failed the old narrow match, so the product was silently skipped and its real-world coordinates were never zeroed in an "anonymized" export.
  - `merged-empty-containers.ts`'s `singleRef` fed the containment-edge bookkeeping that decides which empty spatial containers `dropEmptyContainers` can safely elide — a comment-wrapped `RelatingObject` or list member was misclassified, which could keep an otherwise-empty container in the merged output.
  
  Every existing behaviour survives: a comma inside a quoted string, doubled-quote escapes, `\X2\...\X0\` opaque sequences, nested lists, and multi-line records all still split the same way as before.
  
  A third, independently-drifted copy of the same splitter carried the same gap: `packages/cli/src/commands/subset-relations.ts`'s own `splitTopLevelArgs` (a documented near-twin, copied rather than imported because `@ifc-lite/export`'s `exports` map exposes only `.`). Reachable from `extract-entities` — a live CLI command that writes an extracted IFC subset a user keeps — a comment containing a comma in an `IfcRelContainedInSpatialStructure`/`IfcRelAggregates`/`IfcRelReferencedInSpatialStructure` record shifted the six-attribute split, causing the module's own keep-whole-or-drop-whole fallback to DROP a relation that should have survived with its hidden member stripped: the orphaned-storey symptom ([#4126](https://github.com/LTplus-AG/ifc-lite/issues/4126)) this module exists to prevent, reproduced by a different route. Fixed the same way, with a local (not imported, same export-barrier reason) copy of `skipStepComment`.

- [#4496](https://github.com/LTplus-AG/ifc-lite/pull/4496) [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two of the relationship-graph folds named in [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) that lost information at parse time:
  
  - `IfcRelNests` was indexed onto the exact same `RelationshipType.Aggregates` edge as `IfcRelAggregates`, with no way to tell a nesting edge apart from a real decomposition edge once indexed. It now also lands on a distinct `RelationshipType.Nests` edge (in addition to the existing `Aggregates` edge, so every current consumer — spatial hierarchy, decomposition, the IDS `partOf`/ancestors bridge — is unaffected).
  - `IfcRelAssignsToGroupByFactor` was indexed onto the same `RelationshipType.AssignsToGroup` edge as a plain `IfcRelAssignsToGroup`, and its `Factor` attribute was unreachable from the relationship graph. It now also lands on a distinct `RelationshipType.AssignsToGroupByFactor` edge, and `extractGroupAssignmentFactorOnDemand(store, groupId, memberId)` resolves the `Factor` value (`undefined`, not `0`, when the assignment is plain or absent).
  
  This is a narrow fix for the two folds the issue calls out as live defects, not the full schema-derived relationship-edge migration [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) also scopes — the hand-written 17-value `RelationshipType` enum and the hand-written relating/related attribute slots are unchanged.
  
  Two follow-up fixes for consumers that don't filter by relationship type and so double-counted or mislabeled the new secondary edges:
  
  - `ParquetExporter`'s `Metadata.json` `statistics.relationshipCount` counted raw graph edges, so a model with `IfcRelNests`/`IfcRelAssignsToGroupByFactor` relationships reported one extra per such relationship (the new secondary edge counted alongside its broad-bucket edge). It now counts distinct `IfcRel*` records instead.
  - The DuckDB-backed `relationships` SQL table (`@ifc-lite/query`) rendered `rel_type` as `'Unknown'` for both new types — its type→string map was missed when the other three were updated. Added, with the same display strings as those three maps.
- Updated dependencies [[`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c), [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f), [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7), [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e)]:
  - @ifc-lite/parser@6.1.0
  - @ifc-lite/geometry@5.0.0
  - @ifc-lite/data@4.2.0

## 4.1.0

### Minor Changes

- [#4337](https://github.com/LTplus-AG/ifc-lite/pull/4337) [`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec) Thanks [@louistrue](https://github.com/louistrue)! - Preserve textured IFCX mesh fragments, UVs, shared pixels and optional original images through a declared versioned appearance transport extension.

- [#4313](https://github.com/LTplus-AG/ifc-lite/pull/4313) [`fc4b6ab`](https://github.com/LTplus-AG/ifc-lite/commit/fc4b6ab4a80a3bcd1a30027b45f30e25ebf2434f) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded effective appearance dependency guards for stale-safe geometry and material replay.

- [#4303](https://github.com/LTplus-AG/ifc-lite/pull/4303) [`8fbd804`](https://github.com/LTplus-AG/ifc-lite/commit/8fbd8045272e5cfdfa86518d8eeb92e8be1b1220) Thanks [@louistrue](https://github.com/louistrue)! - Add a conservative authored appearance cleanup plan that preserves effective IFC references and surviving image URLs.

### Patch Changes

- [#4211](https://github.com/LTplus-AG/ifc-lite/pull/4211) [`098e241`](https://github.com/LTplus-AG/ifc-lite/commit/098e2419cac5bd72f5524c7cddfa1b4da7971696) Thanks [@mpancera](https://github.com/mpancera)! - Expose the runtime hierarchy helpers as their own subpath,
  `@ifc-lite/codegen/schema-hierarchy`, and import them from there in the two
  runtime call sites (`lod0-generator`, the IDS classification bridge).
  
  The package root exports two things with different audiences: the generator,
  which imports `node:fs` and `node:path` because it reads `.exp` files and
  writes source, and the `isSubtypeOf` family, which is pure and is meant to be
  called at runtime against a generated `SCHEMA_REGISTRY`. Importing the second
  therefore dragged the first along. In a bundler that tree-shakes, the generator
  falls away and nothing is wrong. In a dev server that does not, it is fetched
  and evaluated, the `node:fs` stub throws at import, and the viewer never
  mounts — it cycles through boot-self-heal reloads on a blank page.
  
  `schema-hierarchy.ts` has no imports at all, so the subpath is browser-safe by
  construction rather than by convention, and the existing build already emits
  `dist/schema-hierarchy.js` and its declarations. The root entry keeps every
  export it had, so nothing that imports it today has to change.

- [#4213](https://github.com/LTplus-AG/ifc-lite/pull/4213) [`92e5903`](https://github.com/LTplus-AG/ifc-lite/commit/92e59033708882e9d40eaad0cddc7aab1468d2b4) Thanks [@louistrue](https://github.com/louistrue)! - Refuse a STEP attribute edit rather than land it on the wrong attribute, in the three writers that set a slot by index ([#4125](https://github.com/LTplus-AG/ifc-lite/issues/4125)).
  
  `step-attribute-mutations.ts` (named and positional edits) and `retype.ts` split a record's argument list with the PERMISSIVE `splitTopLevelArgs` and then wrote `args[index]`. A permissive split still produces parts when the scan went wrong, and those parts are not the record's slots. On a record with two undoubled apostrophes, which is what an authoring tool emits when it forgets to double one, quote parity stays even and paren depth returns to zero, so nothing structural notices: `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL('g',$,IFCLABEL('a's'),$,IFCLABEL('b's'),[#5](https://github.com/LTplus-AG/ifc-lite/issues/5),[#6](https://github.com/LTplus-AG/ifc-lite/issues/6),'T',.SOLIDWALL.);` split into seven parts for a nine-attribute class. Editing `Description` then overwrote `ObjectPlacement`, deleting the `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5)` reference that was there, and reported `attributed: true`; retyping it to `IfcWallStandardCase` emitted eleven top-level arguments for a nine-attribute class.
  
  All three now use `splitTopLevelStepArguments`, which carries a per-slot grammar check, and drop the edit when it refuses. The refusal is reported rather than left to look like a no-op: `SourceLineMutations` gains `unreadable`, and both passes that write a source line push a warning naming the entity.
  
  Measured on 122 real IFC files (19,461,436 records): zero records change verdict, so no file that previously mutated stops mutating. That sweep found no argument list carrying a `/* ... */` comment, which is why it did not catch the Rust splitter refusing one; that was caught in review and fixed afterwards, and the fix only widens what is accepted, so the conclusion is unaffected.
  
  The Rust exporter had the same shape (`step_text.rs`'s `apply_attr_mutations_counted`). Its splitter now validates too and lives in `step_slot.rs`, and each refusal is counted into `StepStats::attribute_edits_refused`, which callers of `export_step_with_stats` can read. The wasm JSON path does not surface that count today: `export_step` discards the stats, so nothing reaches `export_step_json`. Wiring it through is a separate change. The inputs both languages must refuse are pinned to one shared fixture, `rust/export/tests/fixtures/step_refuse_vectors.json`, following the `step_escape_vectors.json` precedent.
  
  Two follow-ups from review of that change, both about the same contract.
  
  The per-slot grammar is recursive descent, and this PR is what routes `retype.ts`, `applyAttributeMutations` and `applyPositionalMutations` into it. Deep enough nesting in a record therefore threw a `RangeError` out of a function documented to return parts or `null`, a third outcome no caller handles, so one adversarial record aborted a whole export instead of refusing one edit. Nesting is now bounded at 64 and refused past that, which makes the contract total. The bound sits between two measurements: the deepest nesting inside any slot of any record in the 122-file corpus is 3, and the shallowest depth measured to exhaust the stack in a fresh Node 22 process is 3763. The Rust twin's `is_well_formed_step_slot` is an iterative loop with an explicit depth counter, so it has no such exposure and is unchanged.
  
  The refusal warning no longer says the record "was written exactly as the source file has it". It is produced before `convertStepLine` runs, and a cross-schema export can rename the record's type, adjust its attribute list, replace it with a proxy, or drop it from the output. On that path the sentence was false in exactly the case a caller reads it for. It now describes only what was dropped.

- [#4169](https://github.com/LTplus-AG/ifc-lite/pull/4169) [`0581b28`](https://github.com/LTplus-AG/ifc-lite/commit/0581b28ff4cebf20de2d973b7a9b2f81dcf47275) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `schema-converter-attr-remap.ts`'s `splitTopLevelAttributes` no longer carries its own copy of the top-level-STEP-comma-split rule; it now delegates to `step-argument-parser.ts`'s `splitTopLevelArgs`, the same package's general-purpose splitter already used by seven other read paths. No observable output change for `remapRenamedAttributesByName`'s real (IFCDOORTYPE/IFCWINDOWTYPE) inputs.

- [#4263](https://github.com/LTplus-AG/ifc-lite/pull/4263) [`1e09d1c`](https://github.com/LTplus-AG/ifc-lite/commit/1e09d1cec57a5c26e82b721a6451185c83c34eb2) Thanks [@louistrue](https://github.com/louistrue)! - Preserve inverse texture maps and their UV resources when exporting a visible or isolated subset. Resolve maps through their effective MappedTo geometry so shared images cannot restore hidden surfaces and pending retargets/deletions are respected.

- [#4319](https://github.com/LTplus-AG/ifc-lite/pull/4319) [`f3efce7`](https://github.com/LTplus-AG/ifc-lite/commit/f3efce7382d9018a70740909a18ee87b043e5901) Thanks [@louistrue](https://github.com/louistrue)! - Scan unchanged appearance dependencies directly from source bytes while preserving edit validation and compressed-source support.

- [#4316](https://github.com/LTplus-AG/ifc-lite/pull/4316) [`49763b4`](https://github.com/LTplus-AG/ifc-lite/commit/49763b48cbc9a18d7bc8f090a3dcc1ca0dc718a2) Thanks [@louistrue](https://github.com/louistrue)! - Inspect only reachable authored candidate payloads when planning resource cleanup, so history-only UV data can be omitted from detached exports without exhausting live-reference budgets.

- [#4173](https://github.com/LTplus-AG/ifc-lite/pull/4173) [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `splitTopLevelStepArguments`'s outer comma/paren/quote scan is now
  comment-aware, and `rescaleEntityLengths`'s `findOuterArgs` span-finder
  (moved to its own module, `step-outer-args.ts`) is too.
  
  ISO-10303-21 comment (`/* ... */`) content is unrestricted text: a comma, an
  unbalanced paren, or an odd number of `'` inside one is legal and occurs in
  real files, but neither scan previously skipped a comment as a unit — each
  read the comment's raw characters as argument-list structure. A comma inside
  a comment was read as a top-level separator, producing a phantom fragment
  that begins with `/` (outside every STEP token's character set), which the
  per-part well-formedness check added for [#4162](https://github.com/LTplus-AG/ifc-lite/issues/4162) then rejected — turning a
  fully legal line into a `null` split. Separately, an apostrophe or unbalanced
  paren inside a comment could make `findOuterArgs` miss a record's own closing
  `)` entirely.
  
  Previously both failure modes were silent: `rescaleEntityLengths` read the
  `null`/missing span as "nothing to rescale" and returned the line's
  length/area/volume data unscaled. A follow-up in this same series made the
  `splitTopLevelStepArguments` case throw instead (correct for a function with
  no safe permissive fallback for a unit conversion) — which meant a legal
  comment could abort an otherwise-legal export. Both scans now skip a
  `/* ... */` region wholesale, so a comment's content can no longer be
  misread as structure in either direction.
  
  The [#4162](https://github.com/LTplus-AG/ifc-lite/issues/4162) per-part rejection itself is unchanged: a comment standing alone as
  its own slot (no value) is still rejected, and a phantom string swallowing a
  real argument boundary is still rejected.

- [#4173](https://github.com/LTplus-AG/ifc-lite/pull/4173) [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `splitTopLevelStepArguments` — the validating splitter `replaceStepArgument`
  uses to write a STEP attribute by index — now rejects an argument list whose
  parts do not each parse back as one well-formed STEP value (a string, `$`,
  `*`, a bare keyword/number/`#`-reference token, or a typed value/list).
  
  The three checks it already had (quote parity, paren depth, final depth)
  track scan state, not slot content, and can all pass on a slot list that is
  not the record's actual arguments: an undoubled `'` inside one string-typed
  argument can read as a string spanning into the next one, swallowing a real
  `),NAME(` boundary, and a comment sitting alone between two commas becomes a
  phantom slot that shifts every index after it. Either way,
  `replaceStepArgument` would write a value into the wrong slot and report
  success on a record it had actually corrupted.
  
  `replaceStepArgument`'s one caller (`rewriteTypeOwnedPsetLine`) already
  treats a `null` result as "could not repoint" — it keeps the line unrewritten
  for that slot and surfaces a warning rather than dropping the record, so this
  newly-reachable rejection degrades the same way an unparseable record already
  did.
  
  Two follow-ups, since `splitTopLevelStepArguments` has five call sites total
  and the per-part check reaches every one of them, not only
  `replaceStepArgument`:
  
  - The per-part check did not recognize the ISO 10303-21 binary literal
    (`"..."`, e.g. `"0123ABC"`) as a value, so a perfectly legal line
    containing one was rejected outright. `isWellFormedStepSlot`/`parseValue`
    now accept it.
  - `unit-normalize.ts`'s `rescaleEntityLengths` — reached through
    `MergedExporter`'s cross-unit merge path — treated that `null` as "nothing
    to do" and returned the line's length/area/volume data UNSCALED, silently:
    the one call site among the five where "unknown, don't act" is not a safe
    fallback. It now throws instead. The other three call sites
    (`merged-context.ts`, `merged-subcontext.ts`) already read `null`
    permissively as "unresolvable, don't unify" — audited and left as-is, since
    falling back to not merging is the safe direction for a WCS/kind
    comparison.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999), [`098e241`](https://github.com/LTplus-AG/ifc-lite/commit/098e2419cac5bd72f5524c7cddfa1b4da7971696), [`e69c9b5`](https://github.com/LTplus-AG/ifc-lite/commit/e69c9b5ac993e672ebd1e736c2b7d3997a7ac8bc), [`e119819`](https://github.com/LTplus-AG/ifc-lite/commit/e1198197556375019c5a7820cc7c99da55e5c639), [`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec), [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9), [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb), [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b), [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724), [`78905e6`](https://github.com/LTplus-AG/ifc-lite/commit/78905e6866c33d97f6ee7e39e35c3f86d9121ae2), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3), [`7427343`](https://github.com/LTplus-AG/ifc-lite/commit/742734300487f78df8192dc6fd4126615b63b966), [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`b9c3aa1`](https://github.com/LTplus-AG/ifc-lite/commit/b9c3aa1b7da9b0c26742bacb6eb3c7c4b44ca80b), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f), [`591c593`](https://github.com/LTplus-AG/ifc-lite/commit/591c5938bdc4e8210c3b3158f22ecd78552bcdc2)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/parser@6.0.0
  - @ifc-lite/codegen@1.17.0
  - @ifc-lite/mutations@2.2.0
  - @ifc-lite/ifcx@4.1.0
  - @ifc-lite/geometry@4.4.0

## 4.0.1

### Patch Changes

- [#4049](https://github.com/LTplus-AG/ifc-lite/pull/4049) [`c7f59ce`](https://github.com/LTplus-AG/ifc-lite/commit/c7f59ce33c94d71a40db223d834cf236256a94f5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix an anonymized subset export over-scrubbing `IfcComplexProperty`'s `Name`. `isNonRootNameExempt`'s `startsWith('IFCPROPERTY')` check exempts `IfcProperty` subtypes' names from pseudonymization (so property/quantity names stay legible under `keepPropertySets`), but `IfcComplexProperty` is a direct `IfcProperty` subtype in both IFC4 and IFC4X3 whose own name doesn't start with `IFCPROPERTY`, so it fell through to the sweep and got pseudonymized instead of exempted. This is an over-scrub (a debuggability loss), not a data leak — the direction is the opposite: the export was more anonymized than intended.
  
  Fixed with an explicit exact-type check rather than widening the string prefix, to avoid reintroducing the same defect shape at a different edge; pinned with a test that derives the answer from the EXPRESS schemas directly. Should be converted to a proper `isSubtypeOf` schema-hierarchy check once `@ifc-lite/codegen`'s exported schema hierarchy ([#4041](https://github.com/LTplus-AG/ifc-lite/issues/4041)) lands.
  
  Also tightens `anonymize-scrub.test.ts`'s "control: a type that should still be scrubbed" test, which used `IfcPropertySet` — an `IfcRoot`, so `slotsFor` never reaches `isNonRootNameExempt` for it at all (it short-circuits on `IFC_ROOT_TYPES` first) — and stayed green even when `isNonRootNameExempt` was mutated to `return true` unconditionally. The control now pins a non-root `IfcMaterial`, whose `Name` genuinely depends on `isNonRootNameExempt`'s answer.

- [#4041](https://github.com/LTplus-AG/ifc-lite/pull/4041) [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Export `@ifc-lite/codegen`'s generated schema hierarchy so type-membership questions ("is this entity a subtype of X?") can be answered from the actual EXPRESS `SUBTYPE OF` chain instead of a string test on the type name.
  
  `@ifc-lite/codegen` now ships its generated `ifc4` and `ifc4x3` bundles (`SCHEMA_REGISTRY`, entity/type/enum/select interfaces, serializers) as `@ifc-lite/codegen/ifc4` and `@ifc-lite/codegen/ifc4x3` subpath exports, and adds `isSubtypeOf` / `isSubtypeOfAny` / `isProperSubtypeOf` / `isProperSubtypeOfAny` helpers built on each bundle's `inheritanceChain`.
  
  `@ifc-lite/ids`'s `isNonRootedClassifiableResourceType` (deciding whether an entity can carry classifications via `IfcExternalReferenceRelationship`) and `@ifc-lite/export`'s LOD0 generator (excluding materials from candidate elements) now use these helpers instead of pinned `startsWith`/`endsWith`/`includes` string tests on the type name — the pattern behind three separate one-string-test-wrong-at-a-different-edge incidents in as many days.
- Updated dependencies [[`a24b8cf`](https://github.com/LTplus-AG/ifc-lite/commit/a24b8cff9598e48c75c5f9fbebd036e72c09063e), [`90f4859`](https://github.com/LTplus-AG/ifc-lite/commit/90f4859b73f694114baec821721be498757b9c48), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`68c322f`](https://github.com/LTplus-AG/ifc-lite/commit/68c322f91195adcf5b206d020025e11824b80d08), [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10), [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b), [`2ac2d03`](https://github.com/LTplus-AG/ifc-lite/commit/2ac2d03b874bd9f58637c8c8d194b8f8a9e563af), [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b), [`5cbe8aa`](https://github.com/LTplus-AG/ifc-lite/commit/5cbe8aac32ee1b8871357c7dcd9c1154161322d5)]:
  - @ifc-lite/parser@5.2.0
  - @ifc-lite/geometry@4.3.0
  - @ifc-lite/mutations@2.1.0
  - @ifc-lite/codegen@1.16.0

## 4.0.0

### Major Changes

- [#3509](https://github.com/LTplus-AG/ifc-lite/pull/3509) [`9ffdb35`](https://github.com/LTplus-AG/ifc-lite/commit/9ffdb35a9282adf3334a8df26f4a3c80f7f41582) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `parseGLB` (and everything built on it — `countGlbMeshes`, `extractGlbMapping`, `parseGLBToMeshData`) walking chunks past the GLB header's declared `total` length instead of stopping there.
  
  The loop bound was the raw buffer's `byteLength`, not the header's validated `total` field, and a chunk's own declared length was never checked against that total before slicing. Two consequences of a malformed or tampered buffer:
  
  - Bytes appended after a structurally valid GLB (a phantom chunk shaped with its own length prefix and the `BIN\0`/`JSON` magic) got parsed as a genuine trailing chunk and silently REPLACED the real JSON/BIN chunk — the file, structurally, still looked fine to iterate, so it never threw.
  - A chunk whose declared length overran the header's `total` relied on `Uint8Array.subarray` silently clamping to a truncated view rather than a thrown error.
  
  Neither can reach data outside the declared bounds any more, but they end differently. The walk now stops at `total`, so an appended chunk is ignored and the genuine JSON/BIN are the ones returned -- no error. A chunk whose own declared length overruns `total` throws `GLB chunk extends beyond declared length: ...`, where it previously returned. This mirrors the bounds check the sibling GLB reader in `@ifc-lite/cache` already has. A well-formed GLB — the only shape any of our own exporters or WASM assemblers produce — is unaffected.

### Minor Changes

- [#3428](https://github.com/LTplus-AG/ifc-lite/pull/3428) [`44a3c95`](https://github.com/LTplus-AG/ifc-lite/commit/44a3c95ac99c46d5eb800c3ff067477329d7bca9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `exportAnonymizedSubset` no longer leaks property sets that reach `includedIds` outside the viewer's coupled toggles or the CLI's `--keep-psets` ([#3351](https://github.com/LTplus-AG/ifc-lite/issues/3351)). `keepPropertySets: false` (the default) previously only cleared an `IfcTypeObject`'s `HasPropertySets` slot — a property set an `IfcRelDefinesByProperties` walk (or a hand-built `includedIds`) added directly still exported complete, values included. The orchestrator now excludes any `IfcPropertySet`/`IfcElementQuantity` id from the subset unless `keepPropertySets` is `true`, the same way the CLI already behaved, and reports what it dropped as `AnonymizeResult.stats.droppedPropertySetIds`.

- [#3361](https://github.com/LTplus-AG/ifc-lite/pull/3361) [`8bdb7fe`](https://github.com/LTplus-AG/ifc-lite/commit/8bdb7fef31b8fafd9341bdc59725cacb8983195e) Thanks [@louistrue](https://github.com/louistrue)! - Three defects in the anonymized subset export ([#3351](https://github.com/LTplus-AG/ifc-lite/issues/3351)), all reachable from the viewer.
  
  **"Keep georeferencing" produced an invalid STEP file.** With `removeGeoreferencing: false`, the export still dropped `IfcPostalAddress` unconditionally, leaving `IfcSite.SiteAddress` pointing at a line that was never written, and reported no warning, because the dangling-reference repair only rewrites `IFCREL*` lines and never sees a direct attribute slot. The classes that option governs are now kept when it asks for them, by the mechanism each one needs. An address is a forward reference (`SiteAddress`, `BuildingAddress`, a person's or organization's `Addresses`), so keeping it means only that it is no longer excluded and the export's existing closure walk decides: an address belonging to a site the caller did not select, or to owner history whose `Addresses` slot the scrub blanked, is still absent. `IfcMapConversion`/`IfcProjectedCRS` are referenced only by an INVERSE attribute, so nothing in the file can reach them and they have to be collected explicitly; merely removing them from the exclusion set left them silently absent, and the toggle named "map conversion, CRS, lat/long, addresses" delivered the last two and dropped the first two without a word. `IfcActorRole` is deliberately not among them: it belongs to owner history, which this option does not govern.
  
  **Two leaks on default settings.** `IfcElementType.ElementType` is the type-side twin of `ObjectType` and carries the same authored text ("Basic Wall: <project> Exterior 300"); `IfcMaterial.Category` and `IfcMaterialLayer.Category` are authored text in practice. Both now scrub under the default `pseudonymizeAllNames`, along with `IfcTypeObject.ApplicableOccurrence`, which is the same authored-text slot one level up. The option's doc comment and the exporting guide list all three. `ElementType` had to go in the root-attribute list rather than the non-root one: the slot lookup short-circuits on `IfcRoot` types, and `IfcWallType` is an `IfcRoot`, so the obvious placement would have been inert.
  
  **The test fixture could not fail.** Both leaking slots were `$` in the fixture and `IfcMaterial` was written with one argument, so the "contains none of the source model's identifying strings" sweep was blind to all three gaps however badly they leaked. The fixture now carries values in those slots.
  
  `StepExportOptions` gains an optional `subsetIdentifyingTypes`, which is what carries the caller's answer down to the subset closure.

- [#3600](https://github.com/LTplus-AG/ifc-lite/pull/3600) [`e8682d5`](https://github.com/LTplus-AG/ifc-lite/commit/e8682d5add8bf0fb08c6cafcfbdf3b6784e3b47e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - fix(export): default `exportToStep` to the source schema instead of a hardcoded `IFC4`
  
  `exportToStep(store)` called without an explicit `schema` hardcoded
  `schema: 'IFC4'`, so it silently schema-CONVERTED every non-IFC4 model: an
  IFC2X3 or IFC4X3 file came back out under a `FILE_SCHEMA(('IFC4'))` header —
  the wrong schema token, and an invalid file wherever the source used
  schema-specific entities (e.g. an IFC4X3 model's `IfcRoad` / `IfcCourse` /
  `IfcPavement`, which have no IFC4 equivalent). The default now falls back to
  `dataStore.schemaVersion`, matching `StepExporter.export()`'s own fallback and
  the `?? store.schemaVersion ?? 'IFC4'` guard every internal caller already
  spelled out, so a plain `exportToStep(store)` round-trip preserves the model's
  schema. Pass `schema` explicitly to convert, exactly as before.

- [#3608](https://github.com/LTplus-AG/ifc-lite/pull/3608) [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `Ifc5Exporter.export()` (STEP → IFCX/IFC5) no longer drops an entity's `IfcClassificationReference`s. Every other source attribute the exporter carries — class, name, description, properties, mesh — had a path into the IFCX output; classification (`IfcClassificationReference` via `IfcRelAssociatesClassification`, including type-level associations) had none, so a classified wall exported to IFCX silently lost its classification with no warning anywhere in the pipeline.
  
  Classified entities now carry an `ifclite::classifications` attribute (`{ system, code, uri?, description? }[]`), the same key and shape `@ifc-lite/collab`'s snapshot layer already uses for its structured classification branch. Paired with the companion `@ifc-lite/ifcx` change in this release (which stops skipping that key on read), the classification now survives a re-import through `parseIfcx` too, not just through the collab layer. An entity with no classification is unaffected — no attribute is added.

- [#3605](https://github.com/LTplus-AG/ifc-lite/pull/3605) [`d46732e`](https://github.com/LTplus-AG/ifc-lite/commit/d46732ec22638a5391aa2c04f473795a12c4ab55) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `Ifc5Exporter` (IFC → IFCX/IFC5) never wrote `bsi::ifc::material`, the only attribute IFCX carries an element's material on — an `IfcRelAssociatesMaterial` association from the STEP source was silently dropped on export, even though our own IFCX reader (`@ifc-lite/ifcx`'s `property-extractor.ts`) already unpacks that attribute into a "Material" pset. The exporter now emits `bsi::ifc::material: { code: <material name> }` for an entity with a resolved material. `uri` is intentionally omitted: unlike an IFC class name, a freeform IFC4 material name has no buildingSMART identifier registry to point at, and fabricating a resolvable-looking URI would misrepresent it as officially registered.

- [#3707](https://github.com/LTplus-AG/ifc-lite/pull/3707) [`eb3000a`](https://github.com/LTplus-AG/ifc-lite/commit/eb3000aa21f13528bb75861f0f810bfc93c91fcc) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Merged export can now drop spatial containers the merge leaves holding nothing — the step of IfcOpenShell/BlenderBIM's "Merge Projects" recipe that container *matching* (`mergeSites` / `mergeBuildings` / `mergeStoreys`) does not cover. `MergedExporter` takes `dropEmptyContainers` (off by default, so existing output is byte-identical) and reports `stats.droppedContainerCount`; the CLI exposes it as `ifc-lite merge … --drop-empty-containers`, and the native merge as `MergedOptions::drop_empty_containers` / `MergedStats::dropped_container_count`.
  
  An `IfcSite` / `IfcBuilding` / `IfcBuildingStorey` / `IfcSpace` counts as empty when it contains no surviving element, directly aggregates no surviving non-spatial object, and transitively aggregates no non-empty spatial child; `IfcProject` is never a candidate. Emptiness is judged on the **merged** model — after visibility filtering and after spatial unification — so a container that only a later model fills is kept. Because the drop happens inside the merge plan rather than as a pass over the assembled bytes, nothing is ever written referencing a dropped container (a relationship that named one is narrowed; one left with no subject goes with it), so no dangling-reference clean-up pass has to follow and a native consumer never has to materialise the merged file to do it.

### Patch Changes

- [#3647](https://github.com/LTplus-AG/ifc-lite/pull/3647) [`1f657d5`](https://github.com/LTplus-AG/ifc-lite/commit/1f657d5e7f82de890b27b10bc1b7c40d8d31203e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `exportAnonymizedSubset` blanks the STEP header's `author`/`organization`/`authorization` fields outright, but left `FILE_DESCRIPTION` unset — which falls through to `buildStepHeader`'s own default of carrying the SOURCE file's description items verbatim when no explicit value is given. An authoring tool's free-text `Comment [...]` item there (a project or client name, a contact address) survived every anonymized export unscrubbed, alongside the header fields right next to it that were already blanked. `description` is now blanked the same unconditional way as the other header identity fields.

- [#3378](https://github.com/LTplus-AG/ifc-lite/pull/3378) [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The STEP string escaper (`escapeStepString`) existed twice in TypeScript: once, private, in `@ifc-lite/data`'s `step-serializers.ts`, and again, exported, in `@ifc-lite/export`'s `step-serialization.ts`. The two bodies were identical — same backslash/quote doubling, same `\X2\`/`\X4\` non-ASCII directive thresholds, same one-space-per-control-character rule. `@ifc-lite/export` already depends on `@ifc-lite/data` with no cycle, so there was no reason for the second copy.
  
  `@ifc-lite/data` now exports `escapeStepString` as the single implementation; `@ifc-lite/export`'s `step-serialization.ts` re-exports it instead of keeping its own copy, so every existing call site is unaffected. The Rust implementation, `ifc_lite_export::step_text::escape`, stays separate — sharing it with TypeScript would need a wasm adapter, which is a bigger change than this one — and continues to be pinned by a hand-kept vector test rather than shared code.
  
  A prior fix ([#3284](https://github.com/LTplus-AG/ifc-lite/issues/3284)) added a test in each of the two TypeScript files asserting that both matched the Rust half's output on the same inputs; with only one TypeScript implementation left, that duplication is gone and the coverage lives once, in `@ifc-lite/data`'s `step-serializers.test.ts`.

- [#3550](https://github.com/LTplus-AG/ifc-lite/pull/3550) [`62399a4`](https://github.com/LTplus-AG/ifc-lite/commit/62399a456661d3db7dd3f86f01a26f4fe8ca594c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `MergedExporter` emitting a duplicate `IfcRelAggregates` membership when a spatially-unified relationship was only partially redundant. When a later model's `Building`/`Site`/`Storey` unifies with the first model's, and its `IfcRelAggregates` lists both a now-unified member and a genuinely new one, the rel was previously kept unmodified — re-listing the unified member a second time (the first model's own relationship already aggregates it), so the same child appeared twice under the same parent. The rel's `RelatedObjects` list is now stripped of the already-covered members, keeping only the new ones.

- [#3653](https://github.com/LTplus-AG/ifc-lite/pull/3653) [`5f44fec`](https://github.com/LTplus-AG/ifc-lite/commit/5f44fec2630bff04fde00dac0eeeb520854dcde1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite convert --schema IFC2X3` (and any IFC4/IFC4X3 → IFC2X3 STEP export) replacing every `IfcDoorType`/`IfcWindowType` with an `IFCPROXY` carrying a freshly minted GlobalId, instead of mapping it to its real IFC2X3 target.
  
  `IFC4_TO_IFC2X3` had no entry for `IFCDOORTYPE`/`IFCWINDOWTYPE`, so `convertStepLine` treated them as having no IFC2X3 representation at all and fell through to `resolveUnrepresentedEntity`'s IFCPROXY substitution — losing the door/window type's own GlobalId, Name, Description and property-set associations, even though IFC2X3 has a real target for both: `IfcDoorStyle`/`IfcWindowStyle`. Found round-tripping `AC20-FZK-Haus.ifc` (IFC4 → IFC2X3 → IFC4) and diffing against the source with `ifc-lite diff --by-content`: all 8 door/window type instances came back with a different GlobalId (added+deleted, not modified).
  
  `IFC4_TO_IFC2X3` now maps `IFCDOORTYPE`/`IFCWINDOWTYPE` to `IFCDOORSTYLE`/`IFCWINDOWSTYLE`. Their attribute lists only partially overlap by name (IFC4 inserted `ElementType`/`PredefinedType` ahead of the attributes it kept), so a new `schema-converter-attr-remap.ts` reconciles them by attribute NAME rather than position, preserving `GlobalId`/`Name`/`Description`/`HasPropertySets`/`RepresentationMaps`/`Tag`/`OperationType`/`ParameterTakesPrecedence` and `$`-ing out only the attributes IFC2X3's `IfcDoorStyle`/`IfcWindowStyle` genuinely don't carry under that name. This is a deliberately narrow allowlist, not a general rule: any other cross-schema rename whose attribute lists aren't a strict positional prefix (e.g. `IFCBRIDGE` → `IFCBUILDING`) still passes its attributes through unchanged, as before.

- [#3553](https://github.com/LTplus-AG/ifc-lite/pull/3553) [`49581d6`](https://github.com/LTplus-AG/ifc-lite/commit/49581d6f3a622d34f677661651c778a36a01e88b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `convertStepLine` (and, through it, `MergedExporter`'s per-entity schema conversion) silently copying an entity type that has no representation at all in the target schema. Only 4 hand-listed IFC4X3 alignment types were caught before; every other unmapped type — `IfcTriangulatedFaceSet`, `IfcCartesianPointList3D`, `IfcIndexedPolyCurve`, `IfcPolygonalFaceSet`, `IfcMapConversion`, `IfcProjectedCRS`, `IfcMaterialConstituentSet`, and more — passed through with its IFC4-shaped attributes verbatim, so a downgrade to IFC2X3 (directly, or through `MergedExporter` merging an IFC4 model into an IFC2X3-targeted output) produced a file whose `FILE_SCHEMA` declared IFC2X3 but whose body contained entity types and attribute shapes IFC2X3 never defined. A rooted (`IfcRoot`) unmapped type now falls back to the same `IFCPROXY` placeholder the alignment types already used. A non-rooted type — referenced positionally from an `IfcShapeRepresentation.Items` list or a representation context, where `IFCPROXY` (an `IfcProduct`) is not a valid substitute and dropping the line would dangle the reference — now throws a clear error instead of guessing.

- [#3696](https://github.com/LTplus-AG/ifc-lite/pull/3696) [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `collectGeoreferencingEntities` missing IFC4X3's `IfcMapConversionScaled` when rescuing georeferencing into a `visibleOnly`/`subsetEntityIds` STEP export closure.
  
  `entityIndex.byType` is keyed by the raw STEP type name, not resolved to a supertype, and the rescue only looked up `IFCMAPCONVERSION`. A model georeferenced via IFC4X3's concrete subtype `IfcMapConversionScaled` still silently lost its georeferencing on such an export — the exact bug this rescue exists to fix. Fixed by looking up both concrete spellings, matching the same fix already applied in `step-georeferencing.ts`, `subset-roots.ts`, and `on-demand-georeferencing.ts` ([#3243](https://github.com/LTplus-AG/ifc-lite/issues/3243)).

- [#3609](https://github.com/LTplus-AG/ifc-lite/pull/3609) [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed `@ifc-lite/export`'s own GLB reader (`parseGLBToMeshData`, published from the package root and shown in the exporting guide) copying `pbrMetallicRoughness.baseColorFactor` straight into `MeshData.color`, the same defect just fixed in `@ifc-lite/cache`'s GLB reader. `baseColorFactor` is defined in LINEAR colour space (glTF 2.0 spec), while the mesh-colour pipeline is sRGB — after the exporter fix that emits linear factors, this reader (unlike `@ifc-lite/cache`'s) still read them as sRGB and rendered a re-imported mesh about 2.3x too dark. It now applies the same inverse IEC 61966-2-1 encode (linear → sRGB) to the R/G/B channels only, clamped to [0, 1]; alpha passes through untouched.
  
  The linear→sRGB conversion (`linearToSrgb`) moved to `@ifc-lite/data` — a package both `@ifc-lite/cache` and `@ifc-lite/export` already depend on — so the two GLB readers share one implementation instead of drifting again.

- [#3676](https://github.com/LTplus-AG/ifc-lite/pull/3676) [`7f670f9`](https://github.com/LTplus-AG/ifc-lite/commit/7f670f934d52f789ef7800badb3bb74bad56681c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `Ifc5Exporter` emitted `bsi::ifc::material` as `{ code }`, omitting the `uri` key. The vendored buildingSMART schema (`packages/export/src/__fixtures__/schemas/ifc@v5a.ifcx`) declares `bsi::ifc::material` as an Object with both `code` and `uri` required — neither key is marked `optional`, the same convention `bsi::ifc::class` uses right next to it, and that attribute already emits both. The real buildingSMART reference sample committed at `apps/viewer/public/samples/hello-wall.ifcx` confirms a registry exists for materials too: every `bsi::ifc::material` value there carries a `uri` resolving into buildingSMART's `midas-materials` identifier registry. `uri` is now always present, emitted as an empty string when the material name cannot be resolved into a real registry entry (this package has no lookup service for arbitrary IFC4 material names), rather than omitted outright — so IFC5 output for any element with a material association now matches the required shape of the schema it is imported against.

- [#3716](https://github.com/LTplus-AG/ifc-lite/pull/3716) [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `collate_refs` (GPU-instancing collation) trusted a shared `rep_identity` outright: every occurrence in a group was assumed to bake from the same canonical geometry, so its per-instance transform was computed from placement metadata alone, with no check that the assumption actually held. A run over a large multi-model merge measured a `rep_identity` collision between two unrelated occurrences from different source models (same vertex/index counts, genuinely different geometry) that reconstructed up to 2m away from where it actually was, with nothing erroring or warning anywhere on the path. The occurrence still rendered; it was simply in the wrong place ([#3666](https://github.com/LTplus-AG/ifc-lite/issues/3666)).
  
  `collate_refs` now reconstructs each exact-tier occurrence from `(template, rel)` and verifies it against that occurrence's OWN baked vertices before trusting the pairing, at a tolerance scaled to the vertex's own coordinate magnitude (an f32-ULP-scale relative term, floored at a micrometre near the origin; a fixed epsilon is meaningless at survey-scale coordinates, and a genuine collision's residual clears it by orders of magnitude regardless of scale). A group with any member that fails reconstruction falls back to the flat (unshared) path in its ENTIRETY, not just the failing member: once one pairing is wrong the template itself is in doubt, so keeping members that happen to agree would leave the rest silently exposed to the same failure mode. The RIGID tier (congruent-but-not-bit-identical occurrences, `InstanceMeta::canonical_transform`) is unaffected: its members can legitimately carry a different raw vertex count than the template by design, and its congruence is established upstream of collation.
  
  This trades a small amount of instancing (a colliding or malformed group now renders flat instead of sharing a template) for the guarantee that a consumer of `collate_refs` (the in-memory GLB exporter, the WASM viewer, the Parquet routes) does not ship a mis-grouped occurrence. **Scope:** the BOUNDED GLB export (`export_glb_streaming_bounded`, the path for models too large to hold resident) does not call `collate_refs`: it reimplements the same rep-identity grouping over a plan that deliberately keeps no vertex data, so it cannot run this reconstruction check and is NOT covered by it. Its own guard remains vertex/index counts only, exactly as before this change. On an ordinary model with no collisions the reuse ratio is unchanged. The bounded path's gap is now reported at its own seam rather than only in a source comment: `GltfStats` carries `unverified_instance_groups`, the number of distinct rep identities instanced on the count guard alone (always 0 from the in-memory assembler, non-zero from the bounded one), and `export_glb_streaming_bounded`'s doc says so.
  
  **Fix (this update):** the GLB exporter's in-memory assembler converts every visible mesh's baked vertices from IFC's native Z-up to glTF's Y-up BEFORE calling into `collate_refs`, while `InstanceMeta.transform` (and the `rel` derived from it) stays Z-up throughout; the per-occurrence node matrix is independently recomposed and Y-up-conjugated further downstream, never reading `collate_refs`'s own `rel` back. The reconstruction check above compared that Z-up `rel` directly against the already-Y-up baked vertices, which reads as a `rep_identity` collision for nearly every rotated group on a real model (a wrong-axis reconstruction lands many orders of magnitude outside tolerance, at any coordinate scale), collapsing GLB instancing from most repeated geometry down to a handful of translation-only groups. `collate_refs` gained `collate_refs_verified_in`, an opt-in variant that conjugates `rel` into a caller-supplied basis before the reconstruction check only (the `rel` returned per occurrence, and every other caller of plain `collate_refs`, is unaffected); the GLB exporter passes its Z-up to Y-up basis. A genuine `rep_identity` collision ([#3666](https://github.com/LTplus-AG/ifc-lite/issues/3666)) still falls back to flat under the conjugated check: its residual clears the tolerance by the same orders of magnitude regardless of basis.
  
  **Review fixes (this update):** the GLB exporter's basis is `S_YUP . T(-rtc_zup)`, not `S_YUP` alone. It hands the collator `rtc = [0,0,0]` (it applies its own RTC conjugation downstream), so the `rel` the check sees is pre-RTC while the baked vertices are post-RTC, leaving a residual of `(R_rel - I) . rtc`. That is zero for a translated-only sibling and hundreds of kilometres for a rotated one on a georeferenced model, so rotated groups on such models were still falling back to flat. The check now also fails closed on a non-finite transform or position (NaN loses every comparison, so `err > tolerance` was false and a NaN passed unexamined) and on a singular `verify_basis` (which used to degrade to comparing an unconjugated `rel`, the one comparison the parameter exists to prevent). The rigid-tier exemption from both checks is decided per member rather than per group, where one rigid member switched them off for every exact-tier sibling; the GLB exporter's own instanced/flat partition is now per member too, so a MIXED group (exact-tier members alongside a rigid one) instances its exact members, verified, and flattens only the rigid ones instead of losing the shared mesh for the whole group. A refused group is also counted (`Collated::verification_rejections`) and routed differently by the WASM batch partition: the IFNS encoder emits every `flat_indices` entry as a ONE-INSTANCE template, so a refused group of N would have arrived in the shard as N singleton templates, which is the orbit-FPS regression `INSTANCE_MIN_OCCURRENCES` exists to prevent; the partition now takes those members back into its flat MeshCollection, where they are consolidated and frustum-culled as before. Finally, a failing group keeps its [#1623](https://github.com/LTplus-AG/ifc-lite/issues/1623) don't-bake placeholders instanced against the template instead of dropping them: they carry no geometry of their own, so the flat path is not somewhere they can go, and they were vanishing from the output entirely.

- [#3479](https://github.com/LTplus-AG/ifc-lite/pull/3479) [`4246aaa`](https://github.com/LTplus-AG/ifc-lite/commit/4246aaa2035124dbe827827155dbbac2851fda4e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `MergedExporter`'s unit normalization applying a prefixed SI area/volume unit's multiplier linearly instead of raised to the unit's dimension (a CENTI square metre is `(10⁻²)²`, not `10⁻²`). Reachable only when merging models under `unitReconciliation: 'normalize'` where a non-primary model declares an explicit prefixed `IFCSIUNIT` for `AREAUNIT`/`VOLUMEUNIT` (rare); every area/volume quantity from that model was silently rescaled by the wrong factor.

- [#3551](https://github.com/LTplus-AG/ifc-lite/pull/3551) [`b45180b`](https://github.com/LTplus-AG/ifc-lite/commit/b45180b7821014c1be6835201fa7a45b528c6377) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `MergedExporter` no longer unifies a model's `IfcGeometricRepresentationContext` onto the primary model's when the two disagree on `WorldCoordinateSystem`. The context is the root anchor of every placement in it; dropping a model's own context in favour of the primary's silently re-interpreted every one of that model's untouched coordinates against the wrong origin, a wrong-place error equal to the WCS delta. A model whose context WCS matches the primary's (including the common case of both at the identity origin) still unifies exactly as before; a mismatched context is now kept as that model's own root, the same way an incompatible length unit already keeps its own project.

- [#3552](https://github.com/LTplus-AG/ifc-lite/pull/3552) [`a3d5a3a`](https://github.com/LTplus-AG/ifc-lite/commit/a3d5a3a23b6638a4cc68d9bb0da55035d4176bd0) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `MergedExporter` no longer unifies a model's `IfcGeometricRepresentationSubContext` (`'Body'`, `'Axis'`, …) onto the primary model's by array position. Two exporters don't guarantee the same subcontext emission order, so a positionally-matched second model's `'Body'` subcontext could get unified onto the primary model's `'Axis'` subcontext (or vice versa): every `IfcShapeRepresentation.ContextOfItems` that pointed at the dropped subcontext now resolved to a surviving one of the wrong kind, which many viewers filter out of the 3D view entirely — geometry silently vanishing, with no dangling reference to reveal it. Subcontexts are now matched by kind (`ContextIdentifier`, falling back to `TargetView`) before being deduplicated; a subcontext with no same-kind match in the primary model keeps its own (offset-only) copy instead of being merged onto an unrelated one.

- [#3855](https://github.com/LTplus-AG/ifc-lite/pull/3855) [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e) Thanks [@louistrue](https://github.com/louistrue)! - Corrected the code samples on each package's npm landing page: the README fences are now typechecked against the package's real exports, so the snippets import what they call, declare the values they read, and no longer show removed options or renamed methods. Patch-bumping every package whose README changed so the corrections actually reach npmjs.com.

- [#3568](https://github.com/LTplus-AG/ifc-lite/pull/3568) [`4c00738`](https://github.com/LTplus-AG/ifc-lite/commit/4c007381bf14b3a4885adfea9b921beb105a8cc3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ParquetExporter.exportBOS()`/`exportTable('properties'|'quantities')` wrote a zero-row `Properties.parquet` and `Quantities.parquet` for every model parsed the normal way — `Entities.parquet` and `Relationships.parquet` alongside them fully populated. `IfcParser.parseColumnar` (the only parse path used by every real caller) never bulk-populates `store.properties`/`store.quantities`; it serves them lazily through `onDemandPropertyMap`/`onDemandQuantityMap` and `store.getProperties()`/`store.getQuantities()` instead. The two writers read the never-populated bulk tables directly, so the gap was silent: no error, no warning, just an empty table next to full ones. Verified independently — DuckDB opened the exported `.bos` archive and read back 0 rows from both tables against a real fixture carrying thousands of property/quantity relationships.
  
  Both writers now fall back to the on-demand path (through the same `store.getProperties()`/`store.getQuantities()` accessor every other consumer uses) when the bulk table is empty but on-demand data exists, and keep the existing bulk-table path for stores that populate it directly. `Quantities.Formula` is NULL on the on-demand path — the on-demand quantity reader carries no formula string, only the bulk-table path can populate it.

- [#3447](https://github.com/LTplus-AG/ifc-lite/pull/3447) [`a21f271`](https://github.com/LTplus-AG/ifc-lite/commit/a21f2718e93cd6bb432591ab006a9ecbb0cb648d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `exportAnonymizedSubset` emitting a dangling `IFCPROPERTYREFERENCEVALUE` reference when a kept property's `PropertyReference` pointed at an `IfcPostalAddress`/`IfcTelecomAddress` the anonymization excluded ([#3439](https://github.com/LTplus-AG/ifc-lite/issues/3439)).
  
  The subset closure already refuses to walk into an excluded id, so the address itself was correctly dropped from the output — but the `IfcPropertyReferenceValue` entity naming it was still copied to the output verbatim, because the dangling-reference repair only ever rewrote `IfcRel*` lines (the same gap [#3351](https://github.com/LTplus-AG/ifc-lite/issues/3351) found for a direct `IfcSite`/`IfcBuilding` attribute slot). The result was a `#N` with no `#N=` line for that address, an invalid STEP file some readers reject outright.
  
  `exportAnonymizedSubset` now nulls `PropertyReference` on any `IfcPropertyReferenceValue` whose target the exclusion left out, before the export closure runs — `PropertyReference` is optional, so there is no relationship-style "withhold the whole entity" fallback needed. Reported as `AnonymizeResult.stats.droppedPropertyReferenceIds`. A property whose value pointed at legitimately-included territory (e.g. an included building's own address) is unaffected.
  
  Checked the rest of `IfcObjectReferenceSelect` (the type `PropertyReference` accepts) and the sibling property-value classes (`IfcPropertyBoundedValue`, `IfcPropertyEnumeratedValue`, `IfcPropertyListValue`, `IfcComplexProperty`): `IfcAddress` is the only member of that select ever excludable by this feature, and no sibling class's own reference-typed attribute (`EnumerationReference`, `Unit`, nested `HasProperties`) ever names an excludable type, so this closes the whole gap rather than one instance of a wider one.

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

- [#3724](https://github.com/LTplus-AG/ifc-lite/pull/3724) [`de3c82d`](https://github.com/LTplus-AG/ifc-lite/commit/de3c82d03047737fc4b870477b2cc0b61ffc56dc) Thanks [@Blogbotana](https://github.com/Blogbotana)! - `setProperty(…, PropertyValueType.Text)` on a property whose source line declares `IFCLABEL` now exports `IFCTEXT` instead of silently re-declaring `IFCLABEL`. `IfcLabel` → `IfcText` (a value outgrowing 255 characters) and `IfcLabel` → `IfcIdentifier` are ordinary corrections, and neither was expressible: the declared-type gate added in [#2482](https://github.com/LTplus-AG/ifc-lite/issues/2482) compares the source token's EXPRESS base against the effective `PropertyValueType`, and since all three collapse to `STRING` the source token always won — so the caller's type was accepted, recorded on the mutation, and then discarded in the exported bytes. A downstream IDS `property` facet with `dataType="IFCTEXT"` could not be satisfied by any sequence of operations.
  
  The gate now distinguishes a `PropertyValueType` that NAMES an `IfcValue` member from one that is merely a shape. `Label`, `Identifier` and `Text` name exactly one member each and no extraction path produces them (the parser collapses every string token to `String` and keeps the token in `dataType`), so one of those can only have come from a caller who asked for it, and it outranks the source token. Shapes keep [#2482](https://github.com/LTplus-AG/ifc-lite/issues/2482)'s precedence unchanged — which is what stops a value-only edit, where the UI passes `String`, from rewriting an untouched neighbouring `IFCTEXT` as `IFCLABEL` when the property set is regenerated. Numeric types are unaffected: `Real` names neither `IfcLengthMeasure` nor `IfcReal`, so the source token still wins there.

- [#3674](https://github.com/LTplus-AG/ifc-lite/pull/3674) [`c65ec91`](https://github.com/LTplus-AG/ifc-lite/commit/c65ec91b411754b73c6317455873f771a15ba9f7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `setAttribute` on a source-backed IFC2X3/IFC4X3 entity resolving its STEP positional slot against a fixed IFC4-pinned attribute order, writing the new value into a different, unrelated attribute of the record instead of the one named.
  
  `applySourceLineMutations`'s named-attribute pass (`step-attribute-mutations.ts`) resolved a mutation's `attrName` to a positional slot via `getAttributeNamesAcrossSchemas`, which tries the parser's IFC4-pinned codegen registry first regardless of the entity's actual schema. An entity's attribute order can differ between IFC2X3, IFC4 and IFC4X3 for a shared attribute name — e.g. `IfcTask.Status` sits at slot 6 in IFC2X3, but IFC4 inserts `Identification`/`LongDescription` ahead of it, pushing `Status` to slot 7 — so editing `Status` on an IFC2X3 `IfcTask` silently overwrote `WorkMethod` instead, leaving `Status` itself unchanged and no error raised. This is the write-side counterpart of the read-side fix `subset-entity-reader.ts`'s `attrIndex`/`stepSourceSchema` already applied for `anonymize-scrub.ts` ([#3309](https://github.com/LTplus-AG/ifc-lite/issues/3309)), and had been called out there as a known, unfixed pitfall on this exact function.
  
  `applyAttributeMutations` now resolves each name through `attrIndex(entityType, attrName, stepSourceSchema(schemaVersion))` — the source entity's own bundled schema table first, falling back to the pinned-then-union resolver only for a type that schema's table doesn't know.

- [#3698](https://github.com/LTplus-AG/ifc-lite/pull/3698) [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A `visibleOnly` STEP export could ship a hidden product's geometry through a shared `IfcPresentationLayerAssignment` (or `IfcStyledItem`/`IfcStyledRepresentation`). These entities reference geometry the closure walk cannot reach on its own, so the export rescues one whenever it names an already-visible item — but the rescue then walked ALL of that entity's references unconditionally, with no check for whether the other item(s) it named belonged to a hidden product. One CAD layer naming every wall's shape representation is a routine real-world shape, so hiding one wall that shared a layer with a visible wall pulled the hidden wall's own geometry back into the export. The forward walk now refuses to add a representation/geometry id that was not already independently visible, and the rescued entity's own output line is narrowed (or withheld) the same way a relationship's is, so it no longer ships a dangling reference to the geometry it can no longer name.
  
  The `subsetEntityIds` path (what the anonymize export drives) is pinned by its own real-fixture test, including the case where the rescued entity's line cannot be narrowed at all and is withheld: the export now names it in `stats.warnings` instead of letting it disappear silently.

- [#3698](https://github.com/LTplus-AG/ifc-lite/pull/3698) [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A `visibleOnly`/subset STEP export (viewer hide/isolate export, the anonymize-export subset path, and `MergedExporter`) dropped `IfcPresentationLayerAssignment` (and its `IfcPresentationLayerWithStyle` subtype) whenever the export included the layer's assigned geometry — the same reference-direction gap already fixed for georeferencing ([#3696](https://github.com/LTplus-AG/ifc-lite/issues/3696)) and styled items: `IfcPresentationLayerAssignment.AssignedItems` points AT the representation/items it names, but nothing in the file points back at the layer assignment, so the forward closure walk from the visible roots never reached it.
  
  `collectStyleEntities` (`packages/export/src/reference-collector.ts`) now also runs its reverse pass over `IFCPRESENTATIONLAYERASSIGNMENT`/`IFCPRESENTATIONLAYERWITHSTYLE`, alongside the `IFCSTYLEDITEM`/`IFCSTYLEDREPRESENTATION` pass it already did: a layer assignment naming an item already in the closure is rescued in. Both `StepExporter` (`visibleOnly` and `subsetEntityIds`) and `MergedExporter` share this function, so both paths are fixed by the one change. A layer assignment naming only entities excluded from the export (a hidden product, or the anonymize-export privacy scrub) is still correctly left out.

- [#3696](https://github.com/LTplus-AG/ifc-lite/pull/3696) [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `visibleOnly`/`subsetEntityIds` STEP exports silently dropping `IfcMapConversion`/`IfcProjectedCRS`.
  
  `IfcMapConversion.SourceCRS` points AT the `IfcGeometricRepresentationContext` it converts — nothing points the other way, and `IfcCoordinateOperation` is otherwise reached only through an inverse attribute the closure walk never follows. `IfcGeometricRepresentationContext` is always a closure root, but that only pulls in what it references forward, so every `visibleOnly` export (the viewer's hide/isolate export) and every federated `visibleOnly` export in `MergedExporter` of a georeferenced model dropped its `IfcMapConversion`/`IfcProjectedCRS` — grid alignment, EPSG code, vertical datum — leaving the exported file un-georeferenced at the local origin for the next tool.
  
  `subsetEntityIds` (the anonymize-export "keep georeferencing" path, [#3351](https://github.com/LTplus-AG/ifc-lite/issues/3351)) already had its own fix for the same inverse-attribute gap via `subset-roots.ts`'s explicit rooting; this closes the equivalent gap in the ordinary `visibleOnly` closure, which had none. A new `collectGeoreferencingEntities` (in `georef-closure.ts`) does the same reverse-pass rescue `collectStyleEntities` already does for styled items, and respects any caller-supplied `excludeIds` so a deliberately-scrubbed map conversion (the anonymize-export "remove georeferencing" option) is never resurrected by it.

- [#3796](https://github.com/LTplus-AG/ifc-lite/pull/3796) [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop dropping an entity or typed value whose type name is separated from its opening `(` by whitespace or a `/* ... */` comment.
  
  `EntityExtractor.extractEntity`'s entity regex allowed whitespace around `=` but required the type name and `(` to be adjacent, so a record like `[#5](https://github.com/LTplus-AG/ifc-lite/issues/5)=IFCSURFACESTYLERENDERING\r\n([#4](https://github.com/LTplus-AG/ifc-lite/issues/4),0.);` returned `null` and the entity was invisible to every extractor keyed on it (properties, quantities, materials, units, georeferencing). The typed-value regex in the same file had the same gap one level down: `IFCPOSITIVELENGTHMEASURE\r\n(1.)` fell through to a plain-string attribute instead of a typed value, which then made a downstream conversion-unit reader default an unreadable `ValueComponent` to `conversionValue 1.0` — silently wrong scaling for an inch-based `IFCCONVERSIONBASEDUNIT`.
  
  The same adjacency requirement was found in several more places that read or rewrite a decoded STEP record: `@ifc-lite/export`'s `scaleTypedMeasures` (unit-normalize rewrite), `replaceStepArgument` (positional attribute rewrite), the merged-export helpers that read one attribute of a subcontext, representation context, or spatial-structure line (`merged-subcontext.ts`, `merged-context.ts`, `merged-empty-containers.ts`), the two record-splitting regexes in `reference-collector.ts` that narrow or drop a relationship line, and `subset-entity-reader.ts`'s `readEntityArgs` (whose `null` makes the anonymizer silently skip the entity). Each had the same failure mode: a wrapped or commented record read as unparseable, which degrades from a lost dangling reference or an unscaled measure to (depending on the caller) a blocked empty-container drop or a subcontext kind-match collapsing into the wrong bucket.
  
  ISO 10303-21 additionally permits a comment anywhere whitespace is legal, including at this exact position, and the Rust tokenizer already tolerates one there (`skip_step_trivia`). Every site above now shares one pattern (`STEP_TRIVIA`, new in `@ifc-lite/parser`) that tolerates both a run of whitespace and a non-nesting `/* ... */` comment between the type name and `(`, so the TS and Rust halves agree on the same STEP bytes.
  
  `STEP_TRIVIA` is a `(?:whitespace|comment)*` run, and that shape backtracks catastrophically whenever either alternative gives the outer `*` more than one way to partition the same span: a failing suffix then makes the engine enumerate them all. Both alternatives were shaped to keep that count at one, and both hazards were measured against the real `EntityExtractor` rather than argued:
  
  - The comment body is `(?:[^*]|\*(?!/))*`, not a lazy `[\s\S]*?`. A lazy body is retried against every later `*/` when the overall pattern fails past a comment, so one comment absorbs the ones after it and the two alternatives overlap. With it, ~120 bytes of legal, correctly paired trivia (30 empty comments) took seconds. This also brings the pattern into line with the Rust scanner, which stops a comment at its first `*/`: `/* a */ */` is a comment followed by junk, not one long comment. That is a deliberate narrowing, pinned by a shared Rust/TS vector.
  - The whitespace alternative is a single-character class, not `[...]+`. `+` looks like it collapses a run into one iteration, but the outer `*` can still split an n-character run into any composition of `+` matches, which is the textbook `(?:A+|B)*` blowup, on the far more common input: plain whitespace is exactly what this issue is about. Measured with `+`: 26 spaces 510ms, 28 spaces 1.9s, 1000 spaces did not finish in two minutes. Without it, one million spaces match in ~4ms.
  
  `packages/parser/test/step-trivia-redos.test.ts` pins one case per axis.
- Updated dependencies [[`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`82343f7`](https://github.com/LTplus-AG/ifc-lite/commit/82343f75dd2e6029946cbcd0990d3f8fd38a26ad), [`793fce2`](https://github.com/LTplus-AG/ifc-lite/commit/793fce217039f11d6b74f898daed03f48c33809d), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9), [`3efe762`](https://github.com/LTplus-AG/ifc-lite/commit/3efe762a993897fc3ddc029a8de1e5914e27df3f), [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc), [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d), [`5297514`](https://github.com/LTplus-AG/ifc-lite/commit/52975142846390bb1eb12b723d53c0e275289a90), [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2), [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7), [`c6ffda4`](https://github.com/LTplus-AG/ifc-lite/commit/c6ffda4789099a45fafdb5fe237c33c6edd9884c), [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f), [`d2fb0e4`](https://github.com/LTplus-AG/ifc-lite/commit/d2fb0e4121ccd19f326837ea574b189ee2a5f6c8), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`19f1312`](https://github.com/LTplus-AG/ifc-lite/commit/19f13120a05cd3a3b729eeaf5550cff71b7506d9), [`82c77c1`](https://github.com/LTplus-AG/ifc-lite/commit/82c77c118d5a4be8e5ee5b7f7e0648514e9fb74e), [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`f1a006a`](https://github.com/LTplus-AG/ifc-lite/commit/f1a006af952dd670c6486cdb4ef0e8e1e0e280d7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`fdac473`](https://github.com/LTplus-AG/ifc-lite/commit/fdac4734ce04758d2cd12b365f8b6de624713de6), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`dc8198c`](https://github.com/LTplus-AG/ifc-lite/commit/dc8198ce3f9b9be4b2420dce90343822e0079465), [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8), [`cb9dad2`](https://github.com/LTplus-AG/ifc-lite/commit/cb9dad2df38f1796ab8cb6eefe881ad795876cc9), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`2edd144`](https://github.com/LTplus-AG/ifc-lite/commit/2edd14432999ceeed4c0bb0baf6b2000c1c5b041), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`3ccb417`](https://github.com/LTplus-AG/ifc-lite/commit/3ccb4176f3a61a227bcfc302c3e0b1fb43a6f0ec), [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331), [`a99ecd9`](https://github.com/LTplus-AG/ifc-lite/commit/a99ecd9998dada941dc66e8bcc85ce3864b44065), [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a)]:
  - @ifc-lite/parser@5.0.0
  - @ifc-lite/encoding@2.2.0
  - @ifc-lite/data@4.0.0
  - @ifc-lite/mutations@2.0.0
  - @ifc-lite/geometry@4.2.0

## 3.1.0

### Minor Changes

- [#3309](https://github.com/LTplus-AG/ifc-lite/pull/3309) [`21003c6`](https://github.com/LTplus-AG/ifc-lite/commit/21003c6d5c730ef5c4d57ee2c44c95d9c7a1c723) Thanks [@Sonderwoods](https://github.com/Sonderwoods)! - Add an anonymized isolated export: pick a seed selection, expand it by relationship context, and export exactly that subset as a STEP file with every project-identifying signal removed.
  
  `@ifc-lite/export` gains `collectRelatedEntities(store, seeds, options?)`, which walks host/opening/filler, aggregate parent/child, type, material, spatial-containment and (bounded) connected-element relationships outward from a seed selection, and `exportAnonymizedSubset(store, includedIds, options?)`, which exports that subset with root placements zeroed (rotations kept), georeferencing/addresses removed, names pseudonymized (`IfcRoot` text fields via `pseudonymizeNames`; `ObjectType`, `Phase` and non-`IfcRoot` names such as surface styles, materials, layers and profiles via `pseudonymizeAllNames`), `GlobalId`s regenerated, property sets dropped, owner history scrubbed (persons, organizations, dates, the authoring tool's version string and the header's `originating_system`), and `IfcMonetaryUnit.Currency` neutralized to USD — every toggle defaulting to the maximally-scrubbed direction. Only the spatial containers the selection actually sits in are exported; sibling storeys are not pulled in through the building. See the new `RelatedEntityOptions`/`RelatedEntities`/`AnonymizeOptions`/`AnonymizeResult` types and the "Anonymized isolated export" section of the exporting guide.
  
  `@ifc-lite/cli` gains `ifc-lite anonymize <file.ifc> --out F`, selecting objects by `--id`/`--guid`/`--type`/`--storey`, with flags to tune the relationship expansion (`--no-rel-voids-element`, `--no-rel-fills-element`, `--no-rel-defines-by-type`, `--no-rel-associates-material`, `--no-rel-aggregates`, `--no-rel-nests`, `--connect-depth`), `--keep-psets` / `--keep-names` / `--keep-other-names` / `--keep-currency`, and a `--guid-map` sidecar file for the old→new `GlobalId` mapping.
  
  The viewer's Export menu gains a matching "Anonymized" dialog laid out beside the live 3D view (the objects about to be exported are isolated and highlighted), with a category overview to block whole IFC classes, uniform Anonymize/Keep switches for every scrub (all on by default), and a prompted download name that is never derived from the model's name.

### Patch Changes

- [#3325](https://github.com/LTplus-AG/ifc-lite/pull/3325) [`111b733`](https://github.com/LTplus-AG/ifc-lite/commit/111b733b21915522cf9678fb05d4595ac4a8906e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The Parquet `Type` column now names the IFC class the file declares, instead of the class its `IfcTypeEnum` value coalesces to.
  
  `IfcTypeEnum` maps several STEP class names onto one value on purpose, so the viewer's scope chips show one chip per family: `IfcDoorStandardCase` shares `IfcDoor`, `IfcSlabStandardCase` shares `IfcSlab`, and `IfcDistributionFlowElement` and `IfcDistributionControlElement` both share `IfcDistributionElement`. `EntityTable.getTypeName` resolves through that enum and only falls back to the parsed name when the enum says `Unknown`, so a known-but-coalesced class never reached the fallback and `ParquetExporter` wrote the coalesced name. A nine-entity model exported `IfcDoor` twice for one `IFCDOOR` and one `IFCDOORSTANDARDCASE` line, `IfcDistributionElement` three times for three different classes, and `IfcSlab` for an `IFCSLABSTANDARDCASE` — while `IfcWallStandardCase` came through intact only because it happens to hold its own enum value. The class is unrecoverable once written, and the archive disagreed with `StepExporter`, which re-emits every class verbatim.
  
  `EntityTable` gains an optional `getExactTypeName`, read through the new `exactTypeName(entities, expressId)` helper, which answers the declared class and falls back to `getTypeName` for table shapes that track no parsed names (a pre-v15 cache section, whose bytes never carried the column). Both table builders that keep their own columns now implement the accessor from one shared row reader, `exactNameOfRow`, also newly exported — so a model loaded from the server exports the same class as the same model parsed locally, rather than the coalesced one. `getTypeName` itself is unchanged, so the ~90 grouping, search and display callers that depend on the coalescing — the scope chips among them — keep the answer they had.
  
  CSV, JSON and ifcx exports read the class through other paths and still report the coalesced name; those are not addressed here.
- Updated dependencies [[`111b733`](https://github.com/LTplus-AG/ifc-lite/commit/111b733b21915522cf9678fb05d4595ac4a8906e), [`758ed93`](https://github.com/LTplus-AG/ifc-lite/commit/758ed93f24d48dd0067568a1e4b62f9380e9d131)]:
  - @ifc-lite/data@3.5.1

## 3.0.1

### Patch Changes

- [#3270](https://github.com/LTplus-AG/ifc-lite/pull/3270) [`537a0a2`](https://github.com/LTplus-AG/ifc-lite/commit/537a0a2070b17973b15fac709725a0f5ab6ef44b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop re-declaring an out-of-range property as `IfcPHMeasure` or `IfcHeatingValueMeasure`.
  
  Regenerating a property set writes each property back with the declared type its source line carried, unless the value falls outside that type's EXPRESS WHERE rule. The table of constrained `IfcValue` members listed six of the eight, so `IFCPHMEASURE(99.)` (`WR21 : {0.0 <= SELF <= 14.0}`) and `IFCHEATINGVALUEMEASURE(-5.)` (`WR1 : SELF > 0.`) were emitted as schema-invalid lines. Both now relax to `IFCREAL(...)`, and the drift test derives the constrained set from the bundled EXPRESS schemas instead of guessing it from the member's name.

- [#3294](https://github.com/LTplus-AG/ifc-lite/pull/3294) [`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - STEP string escaping: a run of control characters now becomes one space per character, not one space for the whole run, matching `ifc_lite_export::step_text::escape`. Both TS escapers used `/[\x00-\x1F\x7F]+/g`, so `"a\t\t\tb"` was written as `'a b'` by TypeScript and `'a   b'` by Rust while each escaper's doc comment claimed it matched the other. ISO 10303-21 6.3.3.4 permits either (it only bars the control byte from a literal); preserving the count loses no information.

- [#3243](https://github.com/LTplus-AG/ifc-lite/pull/3243) [`38460bd`](https://github.com/LTplus-AG/ifc-lite/commit/38460bd543d6c869db15f867b129db6f965695da) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Read and write IFC4X3's `IfcMapConversionScaled`, not just its supertype.
  
  `entityIndex.byType` is keyed by the raw STEP type name, so a georeferencing lookup for `IfcMapConversion` alone never matched a file written with the concrete subtype `IfcMapConversionScaled` — the only subtype it has in any bundled schema, added in IFC4X3.
  
  On the read path this did not merely omit a field. `extractGeoreferencing` produced no `mapConversion`, and therefore no `transformMatrix`, so the model was placed at its local origin instead of its map position — while `hasGeoreference` stayed `true` off the `IfcProjectedCRS` alone and `source` was left undefined. The file reported a projected CRS it could not be transformed into.
  
  On the write path `StepExporter` saw a file with a map conversion as a file with none: a `georefMutations.mapConversion` edit was not applied to the record in the file, and a second coordinate operation was emitted against the same source CRS beside it.
  
  `IfcMapConversionScaled`'s first eight attributes are `IfcMapConversion`'s own (`SourceCRS`, `TargetCRS`, `Eastings`, `Northings`, `OrthogonalHeight`, `XAxisAbscissa`, `XAxisOrdinate`, `Scale`); the three it adds — `FactorX`/`FactorY`/`FactorZ` — sit after them, so reading it as its supertype is well-defined and the exporter's by-name attribute edits leave that tail alone.
  
  `MAP_CONVERSION_TYPE_NAMES` is now exported from `@ifc-lite/parser` so any consumer of `extractGeoreferencing` widens identically, and both it and the exporter's uppercase twin are pinned against the generated per-schema entity tables in both directions, so neither can silently fall behind a schema bump. The Rust extractor (`ifc-lite-processing`) classified by the same raw name and had the same gap; it is widened to match.

- [#3276](https://github.com/LTplus-AG/ifc-lite/pull/3276) [`365e209`](https://github.com/LTplus-AG/ifc-lite/commit/365e209f559122113dc641899c94c0f777c26c27) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop rewriting `IfcProjectedCRS.MapUnit` to metres.
  
  `normalizeMapUnitName` tested for the SUBSTRING `METRE`, so `MILLIMETRE`, `CENTIMETRE` and `KILOMETRE` all collapsed to a plain metre, and every other unrecognised unit fell through to a synthesised `IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)`. A millimetre map unit produced bytes identical to a metre one — a silent 1000x error in the attribute a georeference hangs on.
  
  A prefixed SI metre now keeps its prefix and reuses a matching unit already in the file. A unit the exporter cannot express (`INCH`, a vendor label) leaves `MapUnit` unset — schema-valid, since it is `OPTIONAL` — and reports it in `stats.warnings` rather than claiming metres.
  
  The foot half of the same test was `includes('FOOT') || includes('FEET')`, and it is fixed the same way: normalise, then match exactly. Labels that merely contain a foot token no longer receive the international foot's 0.3048 m — `SQUARE FOOT` and `CUBIC FEET` (an area and a volume, so a wrong dimension rather than a wrong magnitude), `FOOTCANDLE`, `FOOT-POUND`, `FOOTPRINT`, and the national survey feet `SURVEY FOOT`, `CLARKE'S FOOT`, `INDIAN FOOT`, `SEARS FOOT` and `BRITISH FOOT (1936)`, which are five different ratios. `SQUARE US SURVEY FOOT` and `NON-US SURVEY FOOT` no longer resolve as the US survey foot. All of them leave `MapUnit` unset with a warning.
  
  Recognisable spellings still resolve, in any case, with any separators and with one plural suffix: `FEET`, `foot (US survey)`, `SURVEY FEET (US)`, `USSURVEYFT`, `FTUS`, `METRES`, `MILLIMETERS`. `US FOOT` and `USFOOT` now resolve to the US survey foot (1200/3937 m) rather than the international foot — EPSG 9003 is the only US foot.

- [#3246](https://github.com/LTplus-AG/ifc-lite/pull/3246) [`ff5c233`](https://github.com/LTplus-AG/ifc-lite/commit/ff5c233d49d8e1d85400ae23b004c803b6d890ba) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Schema conversion trims an attribute list whenever the target schema is strictly shorter, in either direction. The trim was gated on schema rank rather than on the attribute-name prefix relation, so the 10 entities IFC4 shortened relative to IFC2X3 (and the 4 IFC4X3 shortened relative to IFC4) kept their extra trailing arguments in a file whose header declares the newer schema.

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

- [#3241](https://github.com/LTplus-AG/ifc-lite/pull/3241) [`2ddb206`](https://github.com/LTplus-AG/ifc-lite/commit/2ddb206860f3afa3ca157abbaeb49136a3eb67c2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Schema downgrade now trims an entity's trailing attributes from the generated buildingSMART schema tables rather than a hand-written count map. Converting to IFC2X3 previously left 63 entity types IFC4-shaped — `IFCMATERIAL('Concrete','C30/37 cast in situ',$)` in a file declaring IFC2X3, where `IfcMaterial` takes exactly one argument — along with `IfcMaterialLayer`, `IfcCostItem`, `IfcClassification`, `IfcWallStandardCase`, `IfcGrid` and every `IfcQuantity*`. IFC4X3 → IFC4 was not trimmed at all, so the five entities IFC4X3 appended to (`IfcAnnotation`, `IfcDerivedUnit`, `IfcObjectPlacement`, `IfcRelInterferesElements`, `IfcVirtualElement`) kept their extra trailing attribute. Entities that inserted attributes mid-list rather than appending them (`IfcApproval`, `IfcTask`, `IfcMaterialProperties`, …) are still left untouched, since trimming their tail would shift values into the wrong slots.

- [#3253](https://github.com/LTplus-AG/ifc-lite/pull/3253) [`3ea5e7d`](https://github.com/LTplus-AG/ifc-lite/commit/3ea5e7d4d790cec7eeea37321e1969da07505632) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop dropping IFC2X3-only elements from a visible-only export.
  
  `reference-collector`'s `PRODUCT_TYPES` decides which entities become roots of the reference closure under `visibleOnly`. Its doc comment described it as "the complete set of all IfcProduct subtypes", but it was hand-written from IFC4 and IFC4X3 only. Seven concrete IFC2X3 products were absent: `IfcElectricDistributionPoint`, `IfcElectricalElement`, `IfcEquipmentElement`, `IfcChamferEdgeFeature`, `IfcRoundedEdgeFeature`, `IfcStructuralLinearActionVarying` and `IfcStructuralPlanarActionVarying`.
  
  An entity of a missing type matched neither the infrastructure, spatial, `IFCREL*` nor product branch. The `hiddenIds` fallback below them only catches an entity the user explicitly hid, so a **visible** one fell through to "not a root" and never entered the closure — the element and the geometry only it referenced were silently absent from the written file, with no warning. Legacy IFC2X3 MEP models, where `IfcElectricDistributionPoint` carries switchboards and distribution panels, lost that equipment on every `--visible-only` STEP export and on every federated merge export with visibility filtering.
  
  The set is now derived at module load from `@ifc-lite/data`'s generated `ENTITIES_IFC2X3` / `ENTITIES_IFC4` / `ENTITIES_IFC4X3` tables by walking each entity's parent chain to `IfcProduct`, so regenerating the schema tables can no longer leave this classifier behind. IFC4 and IFC4X3 classification is unchanged — the diff that found this reported those two schemas complete.
- Updated dependencies [[`b456e27`](https://github.com/LTplus-AG/ifc-lite/commit/b456e279831dbde5b2889b788aada9bd06ff32b8), [`8092522`](https://github.com/LTplus-AG/ifc-lite/commit/80925228ec72aca31d7e9fa3ab4466895c4b1f66), [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea), [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea), [`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2), [`329008d`](https://github.com/LTplus-AG/ifc-lite/commit/329008d2324204ff39d2ac4a0423add6a60e8907), [`c1490aa`](https://github.com/LTplus-AG/ifc-lite/commit/c1490aa48037c396d014f1dcb9647934fc16e43d), [`38460bd`](https://github.com/LTplus-AG/ifc-lite/commit/38460bd543d6c869db15f867b129db6f965695da), [`e2c67f0`](https://github.com/LTplus-AG/ifc-lite/commit/e2c67f084bfca20ff82460ae54aa80a383fcb39a), [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4), [`08cbf72`](https://github.com/LTplus-AG/ifc-lite/commit/08cbf72dbb3e375d20f703c8c813d4cd873657c1), [`5e236e2`](https://github.com/LTplus-AG/ifc-lite/commit/5e236e26a33bfc5e41d82ccd742351e743131293), [`c8049a0`](https://github.com/LTplus-AG/ifc-lite/commit/c8049a0bf464cd1fec7a4cd2aad2f08326e04737), [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d), [`c2885ef`](https://github.com/LTplus-AG/ifc-lite/commit/c2885ef575fe57d9bc8e1960bb0ea31cb02f0665), [`bb3fc2c`](https://github.com/LTplus-AG/ifc-lite/commit/bb3fc2c5af754a120b98b545e186303de0fb4951)]:
  - @ifc-lite/parser@4.3.2
  - @ifc-lite/data@3.5.0
  - @ifc-lite/geometry@4.1.0

## 3.0.0

### Major Changes

- [#3057](https://github.com/LTplus-AG/ifc-lite/pull/3057) [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Remove two advertised-but-unread option surfaces, and with them the `--quality`
  CLI flag. Both were found by the issue [#2731](https://github.com/LTplus-AG/ifc-lite/issues/2731) audit; an earlier changeset marked
  the audit's inert *fields* `@deprecated` and deliberately left these two out,
  because each carries a behaviour decision rather than only a doc fix. This is
  that decision, taken as removal.
  
  **`DynamicBatchConfig.initialBatchSize` / `.maxBatchSize` (`geometry`,
  breaking).** The interface promised a ramp-up — small first batches for a fast
  first frame, larger ones later. No ramp-up exists.
  `getStreamingBatchSize` reads `fileSizeMB` alone (falling back to the buffer's
  own length when it is absent or zero) and returns a fixed value off a size
  ladder; the two size fields were never read on any path. `DynamicBatchConfig`
  is now `{ fileSizeMB?: number }`. Streaming behaviour is unchanged for every
  caller — the values were already ignored — but an object literal that still
  sets either field is now an excess-property error. Delete the fields; the
  resulting batch sizes are identical.
  
  **`GeometryProcessorOptions.quality` and the `GeometryQuality` enum
  (`geometry`, breaking).** The constructor discarded the value (`void
  options.quality;`) and nothing downstream consulted it, so `Fast`, `Balanced`
  and `High` selected exactly the same geometry. The field and the exported
  `GeometryQuality` enum are both gone. Callers wanting a real detail-level
  control want `tessellationQuality` (`'lowest' | 'low' | 'medium' | 'high' |
  'highest'`), which is honoured by the WASM pipeline.
  
  **`GenerateLod1Options.quality` (`export`, breaking).** It existed only to
  forward into the discard above. Removed.
  
  **`ifc-lite lod --quality` (`cli`, user-visible removal).** The flag accepted
  `low | medium | high | fast | balanced`, validated the value, rejected anything
  else with a non-zero exit — and then fed the result into the discarded field.
  Every accepted value produced byte-identical LOD1 output. The flag is removed
  rather than left validating into nothing: a command that still fails on
  `--quality gorgeous` while ignoring `--quality low` misleads more than an
  unknown-flag path does. Scripts passing it need the flag dropped; the generated
  GLB and metadata are unchanged.
  
  `geometry` and `export` take `major` because a public export is removed and
  optional fields disappear from published types — the repo's own API-surface
  guard puts a removed export at `major` for a package at or past 1.0. `cli` is
  `0.x` and takes `minor` for the flag removal.

### Minor Changes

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

### Patch Changes

- [#3078](https://github.com/LTplus-AG/ifc-lite/pull/3078) [`bc2e5e5`](https://github.com/LTplus-AG/ifc-lite/commit/bc2e5e56d7324f605b15b6e6f939849859a5d0ad) Thanks [@louistrue](https://github.com/louistrue)! - Stop `resolveExpressBase` throwing on an `Object.prototype` member name.
  
  `SCHEMA_REGISTRY.types` is a plain object literal, so `types['constructor']`
  returned the `Object` constructor. That is truthy, so the `!underlying` guard
  let it through and the next line called `.replace()` on a function:
  
      TypeError: underlying.replace is not a function
  
  The documented contract is to return `null` for a type the registry does not
  know.
  
  Reachable through `IfcAttributeValue`'s `{ typed: { type, value } }` marker,
  whose `type` is a caller-supplied string, via `createEntity` and
  `setPositionalAttribute`. The throw escapes `StepExporter.export()`, so one bad
  marker name aborts the whole file export rather than one attribute.

- [#3161](https://github.com/LTplus-AG/ifc-lite/pull/3161) [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Name the `geometryClass` ordinals once, in a new `@ifc-lite/geometry/geometry-class` entry point.
  
  Every mesh carries a `geometryClass` tag decided in Rust and read here: 0 occurrence, 1 orphan type, 2 instanced type, 3 material-layer slice. It crosses the WASM boundary as a bare `u8`, so nothing in the type system connects the two sides — and until now the TypeScript half compared against bare integers in six files across three packages (`type-view-visibility.ts`, `kmz-exporter.ts`, `GLBExportDialog.tsx`, `ViewportContainer.tsx`, `demesh-session.ts` and `geometry/src/index.ts`). Renumbering a class meant finding all six, and missing one was silent: geometry is reclassified, not rejected, so a layered wall drops out of Model view or a type-library duplicate renders as real building geometry with nothing thrown.
  
  The new module exports the four ordinals, a `geometryClassOf(mesh)` reader carrying the `?? 0` default every call site already applied, and the two predicates the visibility rule is built from. All six call sites now go through it, with no behaviour change — the comparisons are the same, spelled differently.
  
  Both halves of the contract are now pinned. The TypeScript side asserts the ordinals are distinct and that placed / type-library partition them, and `scripts/test-wasm-contract.mjs` asserts what Rust **actually emits** across the WASM boundary — a layered-wall fixture must produce class 3 alongside class 0, so the ordinals cannot be renumbered on the Rust side without a test failing.
  
  That second half matters because the script's existing `geometryClass` read lives inside `meshFingerprint()`, comparing two code paths against each other — satisfied by any value provided both sides agree, which is a self-round-trip rather than a pin. The occurrence-class assertion is there so that a build tagging *everything* 3 would fail too, instead of passing the layer-slice check.

- [#3030](https://github.com/LTplus-AG/ifc-lite/pull/3030) [`0146f0a`](https://github.com/LTplus-AG/ifc-lite/commit/0146f0a3b2ed36313f7f91236bcc95587cdcc8d3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the merged STEP exporter mistaking a non-rooted entity's leading string
  attribute for a GlobalId.
  
  `MergedExporter.extractGlobalIdFast` identifies a rooted entity's GlobalId
  positionally (first quoted attribute, 22 charset characters), then relied on a
  hand-maintained denylist of non-rooted types known to lead with a
  Name/Identifier string, so their string was never mistaken for a GlobalId. The
  denylist was incomplete — `IfcMaterialProfileWithOffsets` and several other
  `IfcMaterialDefinition`/resource types were missing — so a merge could
  misidentify such an entity's Name as a GlobalId. On a coincidental collision
  with a real GlobalId, the entity was silently unified away (or re-stamped),
  corrupting ordinary model data.
  
  Replaced the denylist with a schema-derived positive check:
  `getInheritanceChainAcrossSchemas(type).includes('IfcRoot')`, mirroring the
  Rust exporter's `IfcType::is_subtype_of(IfcRoot)`. This cannot go stale as the
  schema grows, and the two exporters now agree on what "rooted" means instead
  of keeping two hand-maintained answers to the same question.

- [#2987](https://github.com/LTplus-AG/ifc-lite/pull/2987) [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the STEP/IFC exporter writing non-ASCII characters (accented Latin, Cyrillic, CJK, emoji, etc.) as raw UTF-8 bytes instead of ISO 10303-21 `\X2\`/`\X4\` control directives.
  
  ISO 10303-21 6.3.3.4 restricts a string literal's plain-text bytes to the basic graphic range 32-126; every other character must be a control directive, never a raw byte. A consumer that treats the file's bytes as ISO-8859-1 — the byte encoding the base standard and most real-world IFC tooling assumes for IFC2X3/IFC4/IFC4X3 — turned any name, label, or description carrying a non-ASCII character into mojibake or a broken parse. `escapeStepString` (in both `@ifc-lite/export` and `@ifc-lite/data`, the two copies that back the STEP writer and the shared header/entity serializer) now encodes such characters as `\X2\HHHH\X0\` (BMP) or `\X4\HHHHHHHH\X0\` (non-BMP), matching what our own reader already decodes and what real IFC tools expect.

- [#3091](https://github.com/LTplus-AG/ifc-lite/pull/3091) [`af48854`](https://github.com/LTplus-AG/ifc-lite/commit/af488542a19a8559065cfd450d0eaad5ba2f7489) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Check the glTF, COLLADA and DXF exporters against the formats, not against our
  own readers.
  
  Test-only; no exporter behaviour changed. Three export formats had no external
  validator and no third-party fixture anywhere in the repo: the only reader of a
  GLB we write was our own `parseGLB`, the only reader of a DXF we write was our
  own `parser.ts`, and COLLADA had no reader at all — every assertion was a
  substring of the output. A writer and a reader that agree with each other prove
  they share a convention, not that the convention is the format.
  
  - **glTF** — `scripts/test-wasm-contract.mjs` now runs the Khronos
    glTF-Validator (`gltf-validator`, the reference implementation, pinned exact)
    over the GLBs the real wasm exporter produces on both entry points, failing on
    errors *and* warnings, plus a guard that the validator saw actual geometry so
    a silently-empty export cannot pass vacuously. It reports 0 errors and 0
    warnings on today's output. `rust/export/src/gltf_conformance_tests.rs` adds
    the spec rules that lane cannot reach (`quantize`, the bounded/streaming
    assembler and the multi-buffer path have no wasm binding): accessor TOTAL
    byteOffset alignment, declared `min`/`max` recomputed from the bytes actually
    written, index values against the primitive's own vertex count,
    `mode`/`componentType` legality, and the GLB chunk framing and padding bytes.
  - **COLLADA** — `rust/export/src/collada_conformance_tests.rs` checks the
    document's internal agreement: `count=` attributes against the data they
    introduce, every `#reference` resolving to a declared `id`, `<p>` indices
    inside the accessor they index, and `<input offset>` against the `<p>` stride.
    An out-of-range `<p>` index leaves all eleven pre-existing COLLADA tests green.
  - **DXF** — `packages/drawing-2d/src/dxf/writer-interop.test.ts` reads the
    writer's output back with `dxf-parser` (npm, MIT), an unrelated third-party
    reader, and separately pins the raw group codes against the R12 rules a
    lenient reader never needs: POLYLINE's `66` vertices-follow flag, the TEXT
    alignment point `11/21/31` that must accompany a non-zero `72`/`73`, section
    balance, and the absence of any post-R12 group code. Dropping the alignment
    point leaves all 74 other DXF tests green.
  
  Every check was mutation-proved: the writer was broken, the check was confirmed
  to fail, and the writer was restored.
- Updated dependencies [[`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f), [`412f78c`](https://github.com/LTplus-AG/ifc-lite/commit/412f78c1bf4907f8c230fc149bbb00e0711b6689), [`487866d`](https://github.com/LTplus-AG/ifc-lite/commit/487866dac131bf50a0b3008ddce5db933768dca2), [`932f043`](https://github.com/LTplus-AG/ifc-lite/commit/932f0439fc1625419aae3cf2d9f81a614fb2273c), [`754837b`](https://github.com/LTplus-AG/ifc-lite/commit/754837b066172dad8afcdf1a0104f1a021b5f6e5), [`2273a73`](https://github.com/LTplus-AG/ifc-lite/commit/2273a73127d03ec36d667544da6237479737881a), [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3)]:
  - @ifc-lite/parser@4.3.0
  - @ifc-lite/encoding@2.1.0
  - @ifc-lite/data@3.4.1
  - @ifc-lite/geometry@4.0.0
  - @ifc-lite/mutations@1.27.0

## 2.9.4

### Patch Changes

- [#2725](https://github.com/LTplus-AG/ifc-lite/pull/2725) [`ae14cd3`](https://github.com/LTplus-AG/ifc-lite/commit/ae14cd3036f11c039d9b7cd786acf51a68b884dc) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix named-attribute STEP export writing a quoted string over a REAL-typed slot that was previously `$`.
  
  Setting a numeric georeferencing field for the first time — `IfcMapConversion.OrthogonalHeight`, `XAxisAbscissa`, `XAxisOrdinate`, `Scale`, or any other REAL-backed named attribute previously unset in the file — inferred the STEP output form from the token being replaced. All four fields are OPTIONAL in IFC4, so a real project's file legitimately has `$` there; with no numeric token to read, the fallback fell through to string quoting and wrote e.g. `'12345'` in a slot ISO 10303-21 requires to be the unquoted REAL literal `12345.` — a silently invalid file.
  
  `applyAttributeMutations` (source-buffer named-attribute edits) and `applyOverlayEntityOverrides` (overlay-created entities) now resolve the slot's declared schema type first via `getRealTypedSlots`, the same schema-aware REAL detection positional attribute edits have used since [#1839](https://github.com/LTplus-AG/ifc-lite/issues/1839), and only fall back to token inference for slots the schema does not classify. This fixes every named-attribute mutation through a REAL-typed slot, not only `IfcMapConversion` — `IfcProjectedCRS` georeferencing edits and general per-entity attribute edits (`setAttribute`) share the same code path.

- [#2811](https://github.com/LTplus-AG/ifc-lite/pull/2811) [`c849b13`](https://github.com/LTplus-AG/ifc-lite/commit/c849b1395511e48ed6c8b6bd01bc0b1a66d60bfa) Thanks [@louistrue](https://github.com/louistrue)! - A non-numeric value in a REAL-typed named attribute is no longer written as a
  quoted string. `[#2725](https://github.com/LTplus-AG/ifc-lite/issues/2725)` fixed the numeric case; a non-numeric one still fell
  through and was quoted, producing the same ISO 10303-21 violation that fix
  exists to prevent. `StoreEditor.setAttribute` takes a string, so any UI text
  field bound to a georeferencing REAL could deliver one.
  
  The slot now keeps the value the file had AND the export reports the dropped
  edit through `stats.warnings`, so a discarded edit is visible rather than
  inferred from its absence.

- [#2668](https://github.com/LTplus-AG/ifc-lite/pull/2668) [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `filterHiddenRefsFromRelationshipLine` (part of this release's dangling-reference fix) dropping the `IfcRelConnectsStructuralMember.ConditionCoordinateSystem` → `$` rewrite — and withholding the whole relationship instead — when the source line's `#N = TYPE(` has whitespace between `#N` and `=`, or between `=` and the type name. Both are legal STEP; the line regex already accepted them (`#\d+\s*=\s*\w+\(`), but the code that pulled the entity type out of the matched prefix did not trim it before comparing with `===`, so `' IFCRELCONNECTSSTRUCTURALMEMBER'` never matched `'IFCRELCONNECTSSTRUCTURALMEMBER'` and the position-10-of-10 rewrite never fired. On a `includeGeometry: false` export of such a file, the entire relationship — and every association it carried — was withheld instead of just its optional coordinate system.

- [#2875](https://github.com/LTplus-AG/ifc-lite/pull/2875) [`2affb53`](https://github.com/LTplus-AG/ifc-lite/commit/2affb534e8ed7b339dc52984789638d4ea4774bc) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a STEP export with `includeGeometry: false`: an entity retyped across the geometry boundary (e.g. `IfcWall` to `IfcCartesianPoint`, or the reverse) disagreed with itself about whether its line survived. The source-iteration pass's own geometry skip classified the entity by its RAW authored type, while `isGeometryExcluded` — the predicate `hasEmittableHostBytes`/`willBeEmitted` use to decide whether an edit counts as a delivered modification — classified it by the EFFECTIVE (retyped) type. A wall retyped to a geometry class still shipped its rewritten geometry line into `DATA` despite `includeGeometry: false`, while the header claimed a modification for it; the reverse retype (geometry to non-geometry) silently dropped a legitimate edit with no line and no count. The source-iteration skip now reads `isGeometryExcluded` too, so both agree.

- [#2668](https://github.com/LTplus-AG/ifc-lite/pull/2668) [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix a STEP export that could emit a relationship referencing an entity it never wrote. On a plain full export — no `visibleOnly`, no deletions, no overlay — an entity whose source byte range the buffer cannot serve is skipped by the source-iteration pass, but an `IfcRelContainedInSpatialStructure` (or any `IFCREL*`) naming it was still copied out verbatim, leaving a `#N` with no `#N=` line. Strict viewers reject such a file; lenient ones fall the geometry back to the origin.
  
  **Scope: this targets a corrupt-input edge case, not everyday exports.** On a well-formed model nothing changes. Measured on `tests/models/AB22.ifc`, plain and under `visibleOnly` and `includeGeometry: false`, the output is byte-identical to the previous release but for the header timestamp. The `includeGeometry: false` export still carries 80 dangling refs, exactly as before: the filter only rewrites `IFCREL*` lines, and geometry is named from products' `Representation` / `ObjectPlacement` slots, which it does not touch.
  
  The cause was two predicates for one question. `willBeEmitted` recognises seven reasons a line never lands in the file, while the relationship-reference filter consumed a separate predicate — `(hiddenProductIds !== null && hiddenProductIds.has(id)) || effective.isDeleted(id)` — that answered for two of them: hidden product, and tombstoned. A second gate in front of the filter then suppressed it entirely unless hidden products or an overlay were present, which is why the unreadable-ref case shipped. Both relationship-emission passes now filter on one derived predicate, `isOmittedFromOutput`.
  
  The gate in front of them is kept, but rebuilt as an over-approximation of that predicate rather than as a second enumeration of exclusion reasons. Running the filter on every `IFCREL*` line was measured at **+13%** on a 714k-entity export (463 → 523 ms median, `tests/models/ara3d/schependomlaan.ifc`), which is a real price on every export to protect a state most exports are not in. The gate is now four disjuncts, each mapped in the source to the `willBeEmitted` branch it covers: the visible-only closure EXISTS (`allowedEntityIds !== null`), the overlay is active, geometry is excluded, or some record's source ref is unreadable. Three are reads of values the export already has; only the fourth costs anything, and `||` runs it solely when the other three are false — one short-circuiting pass over the complete entity index, measured at 12 ms of a 470 ms export. Residual cost of the fix on a well-formed model: **+2.7%** instead of +13%, and the output is byte-identical to both the previous release and to unconditional filtering across 12 fixtures up to 714k entities.
  
  Two spellings in that gate are deliberate. It reads `allowedEntityIds !== null` — the state the closure walk produced — and not `options.visibleOnly === true`, because the closure is built behind a *truthy* test on the caller's own object: a JS caller of this published package passing `visibleOnly: 1` built the closure while a `=== true` gate read false, shipping the dangling ref it was meant to stop (192 of an 800-case option sweep did exactly that). And `applyMutations` / `includeGeometry` are each read once, into a const the gate and the predicate share, so the two cannot answer differently for the same export. `relationship-filter-gate.test.ts` puts the exporter in a state where exactly one disjunct is true and asserts on the bytes, once per disjunct; deleting any one of the four turns a specific test red.
  
  `isOmittedFromOutput` is **not** the plain negation of `willBeEmitted`. It is `(effective.has(id) || effective.isDeleted(id)) && !willBeEmitted(id)` — that negation narrowed to ids this model actually has, or has tombstoned. The narrowing is load-bearing. `willBeEmitted` also answers NO for an id neither the file nor the session ever had, and a `[#999](https://github.com/LTplus-AG/ifc-lite/issues/999)` already dangling in the **input** file is exactly such an id: a broken reference this export did not create and cannot repair. Were it counted as omitted, the filter would withhold the entire relationship naming it — there is no STEP spelling for an omitted reference — and every other association that relationship carried would go with it, deleting a perfectly visible element's pset over somebody else's corrupt file. That is the harm [#2637](https://github.com/LTplus-AG/ifc-lite/issues/2637) was about, so a pre-existing dangling ref stays out of scope and ships as it arrived. Deleting an entity, by contrast, *is* this session's doing and must be filtered, which is why the tombstone arm is spelled out separately (`effective.has` answers false for a tombstone). This is a scope qualifier, not a second hand-kept list of omission reasons: an eighth reason added to `willBeEmitted` reaches the filter with no edit.
  
  What that actually buys, reason by reason:
  
  - **Unreadable source ref ([#2491](https://github.com/LTplus-AG/ifc-lite/issues/2491))** — fixed, and covered by tests. This is the reason with the reproduction.
  - **Visible-only closure** — reachable by the predicate; the pre-existing `visible-only-dangling-refs.test.ts` cases cover it, and `relationship-filter-gate.test.ts` adds the closure-EXISTS case that the old `hiddenProductIds.size > 0` gate could not express. No fixture has yet produced a closure exclusion that is not also a hidden product, so the widening is defensive rather than demonstrated.
  - **`includeGeometry: false`** — now covered, and it is the reason a cheap gate is easy to get wrong: it leaves no trace in the store, so a gate assembled from "what state is this export in" misses it. `IfcRelConnectsStructuralMember.ConditionCoordinateSystem` is the one `IFCREL*` attribute in IFC4 and IFC4X3 typed to an entity `isGeometryEntity` classifies as geometry (`IfcAxis2Placement3D`, in both schemas' `.exp` — re-derived by scanning every `IFCREL*` attribute against the allowlist, not assumed). It is also `OPTIONAL` in both schemas, so this one case is rewritten with `$` in that slot rather than withheld — a structural model exported with `includeGeometry: false` keeps its member-to-connection associations instead of losing them to protect an attribute the schema does not require. `IfcRelConnectsWithEccentricity`, the one subtype, is excluded from this rewrite: it appends a mandatory 11th attribute after `ConditionCoordinateSystem`, so the general withhold rule below still applies there. Note the limit stated in the scope note above is unchanged: the filter only rewrites `IFCREL*` lines, so refs named from `Representation` / `ObjectPlacement` still dangle under this option.
  
  **The default export path can now drop a relationship.** `filterHiddenRefsFromRelationshipLine` withholds a whole relationship line when an omitted id sits in a single-valued attribute with no schema-known `$` substitute, or is a set's only member — there is no general STEP spelling for an omitted reference. Withholding beats shipping a dangling `#N`, but anything else that relationship named loses the association, and this can happen with no options set at all. Every such drop now pushes a message onto `stats.warnings` naming the relationship; previously it was silent.
  
  The closure walk keeps its own, narrower predicate: `willBeEmitted` reads the very id set that walk produces, so wiring it in there is circular (it does not even evaluate — `ReferenceError: Cannot access 'willBeEmitted' before initialization`). This is a real departure from the contract [#2637](https://github.com/LTplus-AG/ifc-lite/issues/2637) was closed on, where the bridge decision and the output filter were the same call. The two predicates are ordered — everything the walk excludes, the output excludes too, so [#2548](https://github.com/LTplus-AG/ifc-lite/issues/2548)'s leak cannot return — but the reverse gap is open and observable: for an unreadable ref the walk bridges through a relationship the output then withholds, leaving an orphan pset. That case is now pinned by a test rather than left to be found later, and the right long-term shape is an open question.
  
  Also corrects the stated reason `source-ref-bounds.ts` exempts its incidental readers (`getPropertySetName` and siblings). The old wording claimed a clamped decode is empty and so yields no match; a negative offset carrying a real length instead decodes the *wrong* record and returns a confidently wrong name. The exemption is still safe, but because no such ref exists — the only negative offset in the repo is always paired with a zero length and never enters the parsed entity index — and that is now what the doc says, with both facts pinned by tests.

- [#2803](https://github.com/LTplus-AG/ifc-lite/pull/2803) [`f19206b`](https://github.com/LTplus-AG/ifc-lite/commit/f19206b8912ba418627373e147c1699019450ebf) Thanks [@louistrue](https://github.com/louistrue)! - STEP export is deterministic again for IFC4X3 models targeting IFC4. Alignment
  classes with no IFC4 equivalent (`IfcAlignmentCant`, `IfcAlignmentHorizontal`,
  `IfcAlignmentVertical`, `IfcAlignmentSegment`) are replaced by an `IFCPROXY`
  placeholder, and each one was minted a fresh GlobalId on every export, so
  exporting an unchanged model twice never produced the same bytes and anything
  keyed on GlobalId across exports lost its association. Other IFC4X3-only classes
  are mapped to IFC4 equivalents and were never affected.
  
  The placeholder id is now derived from the source line. Re-exporting an
  unchanged model reproduces it, while two federated occurrences of the same
  entity still get distinct ids, because the merged exporter offsets each model's
  express ids. A caller-supplied seeded `RandomSource` still takes precedence.
  
  Note that fully byte-identical output also needs `pinnedTimestamp`: the STEP
  header otherwise carries the export instant.
- Updated dependencies [[`05592f8`](https://github.com/LTplus-AG/ifc-lite/commit/05592f8c1ef5b34a00c2ea077542dc68107a7ae5), [`c688a12`](https://github.com/LTplus-AG/ifc-lite/commit/c688a1272ec72d575e8ecf78072e0a0084b517ca), [`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e), [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8), [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`989ee2c`](https://github.com/LTplus-AG/ifc-lite/commit/989ee2c4e396575529488c17b73e1a884e4e8b9d), [`1cda2d0`](https://github.com/LTplus-AG/ifc-lite/commit/1cda2d04dc66542892dd0181768c027b3d1b4e6f), [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2)]:
  - @ifc-lite/mutations@1.26.1
  - @ifc-lite/geometry@3.8.4
  - @ifc-lite/parser@4.2.0
  - @ifc-lite/data@3.4.0

## 2.9.3

### Patch Changes

- [#2678](https://github.com/LTplus-AG/ifc-lite/pull/2678) [`cc8cfcf`](https://github.com/LTplus-AG/ifc-lite/commit/cc8cfcf426b02bd999aa37e0fa12ca2ff3ee18de) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `StepExporter`'s incidental line readers no longer answer from another entity's record when a source ref is out of range.

  `entityLineText` gated on `byteLength === 0`, on the stated grounds that an out-of-range ref degrades to "a clamped, empty decode, which is the same answer". It does not. `IfcSourceBytes.decodeUtf8` clamps an unaddressable range onto real file bytes, so the window that survives holds a DIFFERENT record. On a two-record source, giving `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)` the ref `(byteOffset: 0, byteLength: 9999)`:

  ```
  getPropertySetName([#1](https://github.com/LTplus-AG/ifc-lite/issues/1))  = "SetA"      <- right, by luck: that pattern is unanchored
  getPropertyIdsInSet([#1](https://github.com/LTplus-AG/ifc-lite/issues/1)) = [201, 202]  <- wrong: those are [#2](https://github.com/LTplus-AG/ifc-lite/issues/2)'s members ([#1](https://github.com/LTplus-AG/ifc-lite/issues/1)'s are [101, 102])
  ```

  The `$`-anchored patterns (`getPropertyIdsInSet`, `getRelatedPropertySet`) match at the end of the CLAMPED window, i.e. against whatever record the file ends on. `retainSharedAtoms` then calls `skipIds.delete(atomId)` for every id returned, so a member list read out of the wrong record un-skips the wrong atoms.

  The readers are now gated on `isReadableSourceRef` ([#2491](https://github.com/LTplus-AG/ifc-lite/issues/2491)), the same predicate the source-iteration pass already uses to decide whether a record's line is emitted at all — so the two passes agree, instead of one making decisions on behalf of a container the other had decided not to write. A record with an unreadable ref degrades to the shape the exporter already handles: nothing generated for it, nothing naming it.

  The defect is pre-existing, not introduced by [#2398](https://github.com/LTplus-AG/ifc-lite/issues/2398) — the same probe gives `[201, 202]` on the commit before it. What [#2398](https://github.com/LTplus-AG/ifc-lite/issues/2398) added was a docstring arguing the behaviour was safe for every out-of-range shape except a negative offset; that docstring, and the matching rationale in `source-ref-bounds.ts`, are corrected to the measured behaviour, in one place with the other citing it.

  Also pinned: the byte range's START. Advancing `byteOffset` by one while leaving the end alone previously passed every test in the package, because no reader parses anything from the record's first byte.

- [#2398](https://github.com/LTplus-AG/ifc-lite/pull/2398) [`79503d3`](https://github.com/LTplus-AG/ifc-lite/commit/79503d3346c6c383c831b08ecaab94c6da13192d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Make the dead `if (!dataStore.source)` guards in `StepExporter`'s five line readers live, without changing an answer. `IfcDataStore.source` is a mandatory accessor — a model that kept no bytes carries `EMPTY_SOURCE_BYTES`, not `null` — so those guards never fired. They were also redundant where they sat: a zero-length range decodes to `''`, which fails every regex the readers below them run.

  `getRelatedEntities`, `getRelatedPropertySet`, `getPropertySetName`, `getElementQuantityName` and `getPropertyIdsInSet` now share one `entityLineText` reader whose check is on the entity's BYTE RANGE rather than on `source`. Strictly equivalent, verified by mutation: swapping the range check back for the old guard leaves every test in the package passing.

  Left as-is, verified neutral: the per-entity `byteLength === 0 || byteOffset < 0` skip in the source-iteration pass and the owner-history read already conjoin their own byte check, and `EntityExtractor` construction degrades safely.

  A new `sourceless-store-export.test.ts` drives `StepExporter` from a store with no source bytes and pins both directions, with file-parsed controls alongside. (`sourceless-header-count.test.ts`, [#2414](https://github.com/LTplus-AG/ifc-lite/issues/2414), was the first such case in this package; this one covers the reader and closure paths it does not.)

## 2.9.2

### Patch Changes

- [#2637](https://github.com/LTplus-AG/ifc-lite/pull/2637) [`7cd8193`](https://github.com/LTplus-AG/ifc-lite/commit/7cd81939ed4acf9e93686d1d96dddcf7606fb59a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `visibleOnly` STEP and merged exports shipping a hidden element's property sets, quantity sets, type, material and classification.

  `getVisibleEntityIds` (`reference-collector.ts`) treats every `IFCREL*` entity as an unconditional root of the reference closure — relationships point at products, never the other way round, so they have to stay reachable for a _visible_ element's psets, materials, types etc. to survive. But the closure walk (`collectReferencedEntityIds`) followed every reference an `IFCREL*` root named, including ones only a hidden product used, because a pset/material/type/classification is never itself in `hiddenIds` (it isn't a product). A hidden element's associated data shipped as an "orphan" record — present in the file, byte-identical to what a fully visible export would emit, but named by no relationship the file still contains.

  Fixed at the closure walk: a relationship whose own line would be withheld entirely by `filterHiddenRefsFromRelationshipLine` (every id it names is excluded) no longer propagates any of its references, so its otherwise-unreachable target is dropped from the closure too. A relationship that still names at least one visible/kept entity is unaffected — its target (e.g. a pset shared by a visible and a hidden element) still ships. The same fix also closes the equivalent gap for a DELETED (not merely hidden) sole subject, since a deletion is invisible to `hiddenIds` by a different route (the effective index's iteration skips a tombstoned entity outright).

  `collectReferencedEntityIds` walks references from two sources — decoded STEP bytes for a source-parsed relationship, and an authored attribute list (`refsOf`) for one created by the mutation overlay (`store.addEntity` / `mutationView.createEntity`). The exclusion check above initially landed in the byte-scanned branch only: an **overlay-created** `IfcRelDefinesByProperties` (or `…ByType`/`…AssociatesMaterial`/`…AssociatesClassification`) naming solely a hidden or deleted product still bridged into its pset/material/type/classification, because the authored branch pushed every reference unconditionally. Closed by adding a `refGroupsOf` accessor (`effective-index.ts`) that gives the authored branch the same list-vs-single-valued attribute shape `filterHiddenRefsFromRelationshipLine` reads off STEP text, and a shared `relationshipRefsSurviveExclusion` predicate both branches now call for the bridging decision — one function, one call site, so the two ref sources cannot silently diverge on this check again the way they just did.

  `MergedExporter`'s `visibleOnly` shares the same `getVisibleEntityIds` / `collectReferencedEntityIds` closure code as `StepExporter`, so this fix closes the identical leak there too. **Correction to an earlier draft of this changeset:** it previously claimed `MergedExporter` was otherwise unaffected by this change. That was wrong. `MergedExporter` never applied `filterHiddenRefsFromRelationshipLine` to a relationship's own OUTPUT line the way `StepExporter` does — so once the closure stopped growing a hidden-only relationship's target into the file, that relationship's own copied-verbatim line kept naming the now-absent target: a dangling `#N` with no `#N=` line, i.e. this fix would have _traded_ the leak for structurally invalid output in `MergedExporter`, silently. Fixed here by applying the same relationship-own-line filtering `StepExporter` already has to `MergedExporter`'s per-model entity-rendering pass (`renderEntity`), keyed off the same `hiddenProductIds` the closure walk already computes.

  This overlaps [#2398](https://github.com/LTplus-AG/ifc-lite/issues/2398)'s scope (dangling refs from a relationship naming a hidden/deleted entity) for `MergedExporter` specifically, and closes it for the `hiddenEntityIdsByModel`/`visibleOnly` path added here. [#2398](https://github.com/LTplus-AG/ifc-lite/issues/2398)'s DELETION shape was already prevented for `MergedExporter`'s async export by the pre-merge bake step, which round-trips any model with pending mutations through `StepExporter` (already deletion-aware, via `filterHiddenRefsFromRelationshipLine` + `effective.isDeleted`) before the merge loop ever sees it; `export()`'s sync path refuses input with pending mutations outright. The new filtering also excludes a reference to any id absent from the model's own entity index, as a defensive backstop, but that path has no dedicated deletion-specific test here — only the `hiddenEntityIdsByModel` leak is pinned with a regression test.

  IFC5 (`.ifcx`) export was not affected to begin with: `Ifc5Exporter` gates each entity once and keeps properties in a table keyed by owning entity rather than as freestanding entities reached via a relationship. CSV/JSON/Parquet export have no `visibleOnly` concept. glTF/GLB metadata behavior for a hidden mesh was not traced (goes into the WASM geometry pipeline) and is left undetermined.

  **Two more rounds of maintainer review found two further defects in this same closure-walk code, both fixed here:**

  1. _Predicate asymmetry._ The closure's bridge check (`isBridgeTargetExcluded` in `collectReferencedEntityIds`) invented its own proxy for "excluded" — `excludeIds.has(id) || !entityIndex.has(id)` — while emission's own predicate (`isExcludedFromRelationshipRefs` in `step-exporter.ts`) is `hiddenProductIds.has(id) || effective.isDeleted(id)`. The two agree on a hidden product and on a tombstoned id, but not on an id that never existed in the file at all (e.g. a dangling ref left by a truncated source or another tool's exporter bug): the closure's proxy treated it as excluded and refused to bridge, while emission's real predicate did not and still shipped the relationship's line naming it — dropping a _visible_ sibling's pset while adding a fresh dangling ref, the exact failure class this changeset otherwise fixes. `collectReferencedEntityIds` now takes an optional `isRefExcluded` parameter; `StepExporter` passes its own `isExcludedFromRelationshipRefs` in, so the closure's bridge decision and the OUTPUT-line filter are the same function call, not two expressions that happened to agree. `MergedExporter` and `demesh-prune.ts` have no caller-side emission predicate to share (their own filtering already reduces to the same `!entityIndex.has` fallback), so they keep the previous behaviour unchanged.
  2. _`refGroupsOf` unioned stale values into a blocking predicate._ `effective-index.ts`'s `refGroupsOf` returned the same UNION `refsOf` does — creation payload plus every queued override — which is safe for `refsOf`'s own consumers (over-inclusion only grows a closure, which is harmless) but unsafe for `relationshipRefsSurviveExclusion`, a _blocking_ predicate: a stale, since-superseded group (e.g. a `RelatedObjects` list retargeted from a hidden entity to a visible one by a later `setPositionalAttribute`) could still veto bridging on the value it was overridden away from. `refGroupsOf` now resolves the EFFECTIVE value per authored attribute slot (attribute-name override wins, else positional override, else the creation payload — the same precedence `effectiveAttributeRef` already uses for one named attribute) instead of unioning every value that slot ever held. `refsOf` itself is unchanged — one other consumer (`propagateOpeningExclusions`'s no-`effectiveAttributeRef` fallback) already documents that it only needs the union's imprecise "last two ids" approximation, so a second, precise accessor was added rather than changing `refsOf`'s contract.

  Also aligned, while fixing (1): the closure's `IFCREL*` classification now reads `entityIndex.effectiveType` (retypes applied) instead of the authored/source `ref.type`, matching the effective-type check emission's own `filterHiddenRefsFromRelationshipLine` call site already uses — so a record retyped across the `IFCREL*` boundary is classified consistently by both passes.

  **Two more maintainer rounds found two further defects in this same closure-walk code, both fixed here:**

  3. _The bridge decision was mutation-aware; the enqueued refs still weren't._ `effective-index.ts`'s `refGroupsOf` gained a `sourceGroups` parameter so a SOURCE-backed `IFCREL*` entity's bridge decision could splice in a queued positional or named-attribute override (a mutation retargeting the relationship's own reference, e.g. `setPositionalAttribute` moving `RelatedObjects` off a hidden product) — but that mutation-aware answer fed only the bridge decision. The refs actually pushed onto the walk queue for a source-backed entity still came from byte-scanning the entity's ORIGINAL, pre-mutation bytes. A named-attribute override (`getAttributeNamesAcrossSchemas`-resolved) landed nowhere the byte scan could see. `refGroupsOf` itself was also fixed in the same round: its named-attribute resolver used the IFC4-pinned attribute registry, which answers empty for an IFC4X3-only relationship class (`IfcRelAdheresToElement` and similar), silently dropping a named override the closure needed to see.
  4. _The enqueued refs still came from a separate byte-scan, not the bridge decision's own answer._ Reviewer-found: a source-backed relationship retargeted with `setAttribute` onto an entity nothing else in the file references — a single-valued attribute like `RelatingPropertyDefinition`, not a list — let the bridge decision through correctly (the emitted line will name the new target, so the relationship's own line survives), but the closure never enqueued the retargeted id, because `collectReferencedEntityIds` still re-scanned the entity's original bytes for what to walk instead of reusing the mutation-aware groups it had just computed for the bridge check. The relationship's line shipped naming an entity whose own defining line never did — a dangling ref, structurally invalid IFC, with no error raised. Fixed by making the walk reuse the SAME parsed-and-spliced groups for both purposes (`sourceRelGroups` in `collectReferencedEntityIds`): a source-backed `IFCREL*` entity's line is decoded and parsed into groups once, and that one array is what both the bridge decision and the enqueue step consume, so the two cannot diverge again by construction. Overlay-created relationships were never affected by this specific gap — their walked refs already come from `refsOf`'s union of the creation payload and every queued override, which already includes an override's target.

  **A further coverage pass (targeting `IfcRelAssociatesClassification`, `IfcRelDefinesByType`, `IfcRelSpaceBoundary`, `IfcRelContainedInSpatialStructure`, a genuine IFC2X3 arity difference, and a retype-out-of-`IFCREL*` fused with a same-record retarget) found one more, more general defect while probing that last combination:**

  5. _The mutation-aware refs above (item 3/4) only ever applied to an `IFCREL_`entity — an ORDINARY product's own retargeted reference dangled the identical way.*`sourceRelGroups`(item 4) is only computed on the`IFCREL*`bridge path, because that path already needs a parsed answer for its own bridge decision regardless of whether a mutation exists. A product never takes that path, so a plain`setPositionalAttribute`/`setAttribute`retargeting one of ITS OWN references (e.g.`ObjectPlacement`) onto an id the source bytes never named fell through to a byte scan of the STALE original bytes — invisible to the closure — while emission (which does apply the mutation) still wrote the retargeted id into the output line. Reproduces with no `IFCREL*`, no retype, and no `visibleOnly`hiding involved at all — discovered via a record retyped OUT of`IFCREL*`and retargeted on the same id, but the gap is general. Fixed by extending the same mechanism: a new`hasSourceMutation` accessor (`effective-index.ts`) gives `collectReferencedEntityIds`a cheap, decode-free check for "does this id carry ANY queued mutation", so the walk can pay the parse cost for the mutation-aware groups on ANY source-backed entity that needs it — not just`IFCREL*` ones — while an entity with nothing queued (the overwhelming majority) still takes the original byte-scan path with no added cost.

  **CodeRabbit review found one more gap in that same `hasSourceMutation` path:**

  6. _The mutation-aware parse only walks ONE level of parenthesised nesting._ `extractRelationshipRefGroupsIndexed` (the STEP-text parser `relationshipRefGroupsFromSourceLine` uses) treats a bracketed list holding anything other than a bare `#N` — including a NESTED list — as "contains a non-ref item" and drops the whole attribute, refs included. That is correct for a genuinely mixed list (the reason it exists at all — see the docstring), but a doubly-nested list of entity refs is a real IFC shape (e.g. `IfcBSplineSurfaceWithKnots.ControlPointsList: LIST OF LIST OF IfcCartesianPoint`), and its refs were silently lost from the closure whenever that entity ALSO carried an unrelated queued mutation (the `hasSourceMutation` gate covers the whole record, not just the mutated attribute). Fixed by unioning the mutation-aware parse's output with a plain `extractRefsFromBytes` scan of the same entity's bytes in that one branch — the byte scan has no nesting blind spot, and the union can only add ids the positional parse missed (the closure already de-dupes via `visited`). Pinned with a regression test using `IfcBSplineSurfaceWithKnots`'s real doubly-nested attribute shape.

- Updated dependencies [[`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599), [`307693c`](https://github.com/LTplus-AG/ifc-lite/commit/307693c678d525ab007773f74e13a308bfe63b34), [`649aa0c`](https://github.com/LTplus-AG/ifc-lite/commit/649aa0ccbc4e67c233b9175a6a2f9c8e1ff310ec)]:
  - @ifc-lite/parser@4.1.0
  - @ifc-lite/geometry@3.8.3

## 2.9.1

### Patch Changes

- [#2612](https://github.com/LTplus-AG/ifc-lite/pull/2612) [`256e4cd`](https://github.com/LTplus-AG/ifc-lite/commit/256e4cd3cd6c318af6ed3746df2187ebf3c3ae5c) Thanks [@louistrue](https://github.com/louistrue)! - Stop the Parquet export wrapping large express ids to negative numbers.

  `columnsToParquet` inferred Int32 for any whole-number column, so an IFC express
  id at or above 2,147,483,648 came back NEGATIVE: an id-shaped number that joins
  to nothing, in a file that opens cleanly. An express id is a `u32` everywhere
  else in this codebase (`Uint32Array` in the parser's entity index and its
  transports, `u32` in the Rust crates), and STEP bounds an entity id only by the
  `u32` the readers use, so this was reachable input rather than a hypothetical.

  `columnsToParquet` takes an optional `uintColumns` set, and `ParquetExporter`
  declares its id and geometry-index columns (`ExpressId`, `EntityId`, `SourceId`,
  `TargetId`, `RelId`, `ElementId`, `StoreyId`, `BuildingId`, `SiteId`, `Index0-2`,
  `VertexStart`/`Count`, `IndexStart`/`Count`).

  `SpatialHierarchy.parquet`'s `BuildingId`, `SiteId` and `SpaceId` are
  deliberately NOT in that set: they carry **-1 as "none"**, and declaring them
  unsigned turns that sentinel into 4294967295 - an id-shaped number where an
  obviously-absent marker belongs, which is the same defect in the other
  direction. A building or site id at or above 2^31 therefore still wraps in those
  three columns; fixing that means writing NULL rather than -1 for "none", which
  changes what every consumer reads for an absent parent and is a separate
  decision.

  **Schema change for `.bos` consumers:** the declared columns are now `UINT32`
  rather than `INT32`. Readers that pinned the old signed type will need updating.
  The values are unchanged except for ids at or above 2^31, which were previously
  written as negative numbers.

## 2.9.0

### Minor Changes

- [#2602](https://github.com/LTplus-AG/ifc-lite/pull/2602) [`e51f5cb`](https://github.com/LTplus-AG/ifc-lite/commit/e51f5cb82d10b6c7d73186d8126f788b48c7f3a1) Thanks [@louistrue](https://github.com/louistrue)! - Export `columnsToParquet`, the Arrow-to-Parquet conversion `ParquetExporter`
  already used internally.

  A caller with a table that is not an `IfcDataStore` view - the viewer's
  per-element x per-zone quantity breakdown is the first - now writes Parquet
  through the same type inference and the same Arrow IPC fallback, rather than a
  second conversion beside it. `ParquetExporter` delegates to it, so there is one
  implementation of the schema inference rather than two that agree today.

  Also exports `isParquet`, and fixes the browser path: the package resolves to
  its wasm-bindgen ESM build there, which does nothing until its default export is
  awaited. Without that every browser call threw inside `Table.fromIPCStream` and
  fell through to the Arrow IPC fallback silently, so a caller naming a file
  `.parquet` wrote Arrow IPC into it. `isParquet` lets a caller name the file
  after what it actually got.

### Patch Changes

- [#2580](https://github.com/LTplus-AG/ifc-lite/pull/2580) [`9b4d791`](https://github.com/LTplus-AG/ifc-lite/commit/9b4d791990cf72786b04f5b02933395fed1fe085) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `StepExporter` no longer emits a relationship record that names an entity the export itself excluded. A hidden PRODUCT under `visibleOnly` keeps its own defining line out of the file, but `IFCREL*` records are unconditional roots and their bytes used to be copied to the output verbatim — so a relationship naming both a kept and a hidden product still named the hidden one, shipping a `#N` reference with no `#N=` defining line. Strict STEP readers reject that file; lenient ones silently mis-place the geometry it pointed at.

  A new `filterHiddenRefsFromRelationshipLine` (`reference-collector.ts`) runs on every relationship's line right before it is written, for both source-parsed and overlay-authored relationships: a hidden or deleted id is dropped from a nested list attribute (`RelatedObjects`, `RelatedElements`, …), and the relationship is withheld entirely when a hidden/deleted id sits in a bare scalar attribute (`RelatingSpace`, `RelatedOpeningElement`, …) or when dropping it from a list would leave that list empty.

  Two exclusion sources are covered, both previously unhandled:

  - **`visibleOnly` hidden products** — the case above.
  - **Deleted (tombstoned) entities, on any export, `visibleOnly` or not.** The existing deletion-path guard only withholds an `IfcRelDefinesByProperties` when _every_ related object was deleted, and only for that one relationship class — a spatial-containment relation (or any other `IFCREL*` type) still naming a partially-deleted related list shipped the same dangling reference on a plain full export.

  The relationship's excluded/effective type is resolved through `EffectiveEntityIndex.effectiveType`, not the record's authored (pre-retype) class: an entity retyped across the `IFCREL*` boundary — into or out of a relationship class — is now classified by what the export actually writes, not by the class it started as. Classifying by the authored class alone let a retyped relationship skip the filter (or apply it wrongly) depending on retype direction.

  This is a behaviour change to STEP export output, split out of [#2398](https://github.com/LTplus-AG/ifc-lite/issues/2398) to stand on its own: the surrounding source-guard refactor in that PR is a provable no-op and does not touch this code path.

- Updated dependencies [[`cd72412`](https://github.com/LTplus-AG/ifc-lite/commit/cd724127245fcb767894642cd0994baaba88ff7d), [`b85b2be`](https://github.com/LTplus-AG/ifc-lite/commit/b85b2be4dd79045f1dd02ed344d102f27ecc2594)]:
  - @ifc-lite/geometry@3.8.2
  - @ifc-lite/parser@4.0.3

## 2.8.6

### Patch Changes

- [#2579](https://github.com/LTplus-AG/ifc-lite/pull/2579) [`6d09c4a`](https://github.com/LTplus-AG/ifc-lite/commit/6d09c4a768a9caa1600fb6db38d0e80ec8051aee) Thanks [@louistrue](https://github.com/louistrue)! - `StepExporter` now honours a quantity set the session DELETED.

  It withholds a source `IfcElementQuantity` when it is writing a replacement for it, and a deletion has no replacement to be recognised by, so a deleted set stayed in the exported bytes while the panel showed it gone. [#2487](https://github.com/LTplus-AG/ifc-lite/issues/2487) wrote that rule when `MutablePropertyView` had no public quantity-set delete; `deleteQuantitySet` ([#2508](https://github.com/LTplus-AG/ifc-lite/issues/2508)) gives it one, so the exporter asks `isQuantitySetDeleted` as well.

  Behaviour is unchanged for every session that does not delete a quantity set, which is every session before this one could exist.

- Updated dependencies [[`02079a6`](https://github.com/LTplus-AG/ifc-lite/commit/02079a66042a6e446b9f83f656685f6056020718), [`6d09c4a`](https://github.com/LTplus-AG/ifc-lite/commit/6d09c4a768a9caa1600fb6db38d0e80ec8051aee)]:
  - @ifc-lite/data@3.3.0
  - @ifc-lite/mutations@1.26.0

## 2.8.5

### Patch Changes

- Updated dependencies [[`0ab480d`](https://github.com/LTplus-AG/ifc-lite/commit/0ab480dd78fbce9f8159b6248579356cfa25bfaa), [`7ee619f`](https://github.com/LTplus-AG/ifc-lite/commit/7ee619f8c6a7490982136d5677674f4f6355a568), [`b4b3e0c`](https://github.com/LTplus-AG/ifc-lite/commit/b4b3e0cfa8ffa9185e96dc266dd6fdc3fef34797), [`c532d6a`](https://github.com/LTplus-AG/ifc-lite/commit/c532d6a9cb9397a24e718bcfe09f1c515067852d), [`1de1696`](https://github.com/LTplus-AG/ifc-lite/commit/1de16969db1c56f4901e4af49da74085bae3b3fe)]:
  - @ifc-lite/geometry@3.8.1
  - @ifc-lite/parser@4.0.2
  - @ifc-lite/encoding@2.0.0
  - @ifc-lite/data@3.2.4

## 2.8.4

### Patch Changes

- [#2469](https://github.com/LTplus-AG/ifc-lite/pull/2469) [`7f7255a`](https://github.com/LTplus-AG/ifc-lite/commit/7f7255acb6ab5a6d34b2e0782215ab0dbb9462a9) Thanks [@louistrue](https://github.com/louistrue)! - Fix a `deltaOnly` STEP export claiming a modification count it cannot deliver ([#2462](https://github.com/LTplus-AG/ifc-lite/issues/2462)). A session whose only edit was `setAttribute(8, 'Name', 'X')` exported a header reading `"Re-exported by ifc-lite, 1 modification"` over a `DATA` section with zero entity lines.

  The count was incremented at the INTENT sites, which is sound only for a full export: there the source-iteration pass writes every modified host's own rewritten line, so intending to modify an emittable host and emitting the modification are the same event. `deltaOnly` skips that pass wholesale, and the only lines a source-backed host can then contribute are the ones the property-set generator, the quantity-set generator and the type-object `HasPropertySets` rewrite produce for it. Three kinds of edit produce none of those and still counted: an in-place attribute edit (applied by rewriting the entity's own line, inside the skipped pass); a georeferencing edit to an **existing** `IfcProjectedCRS` / `IfcMapConversion`, which is queued as exactly such attribute edits; and a property/quantity-set **deletion**, which produces no replacement content for a delta to carry. `exportPropertiesOnly()` sets `deltaOnly`, so it was affected on all three.

  The count is now nominated at the edit sites and settled at the end from what the emit passes actually wrote, so the header claim and the `DATA` section cannot disagree. Deltas that do carry their modification — a replacement property set or quantity set, a repointed type-object `HasPropertySets` line — count exactly as before, and a full export counts the same entities it always did, apart from the no-op edits described in the next paragraph (its ledger keys on the entity rather than counting nominations, which changes no count reachable today and stops a future second nomination of one host from inflating one). The `willBeEmitted` / `hasEmittableHostBytes` carve-out that lets a generated `IFCRELDEFINESBYPROPERTIES` name a source host under `deltaOnly` is untouched; whether a host's line exists in the file being patched and whether THIS file contains the change are different questions, and only the second one is the header's.

  A modification is also counted only when the export actually **changed the line**, which narrows what counts on both paths. `setEntityType(id, 'IfcWall')` on an entity that already is an `IfcWall`, and `setPositionalAttribute(id, slot, value)` writing the token the slot already holds, used to count as a modification and to reach the ledger as a landed edit — over a file the exporter left byte-identical; so did a retype the source line was too malformed to apply. Each of those now compares the line across its own operation, the way a named attribute edit already did. The same rule reaches the type-object `HasPropertySets` repoint: a repoint can resolve to the list the line already names — deleting a property set name the type object does not own leaves every original id in place and generates no replacement content — and such a line is no longer written into a delta, nor credited with delivering the edit that nominated the host (which is then reported as undelivered, because nothing in that file carries it). A **full** export still writes it, since `rewrittenEntityIds` made the source-iteration pass skip that entity and withholding the line would delete the record. In short: a session whose edits all resolve to the text already present now reports `0` modifications and a header with no claim, where it used to report one per edited host.

  `stats.warnings` also gains entries naming what a `deltaOnly` export could not carry. (They are not the only new warning — see the last paragraph for one that fires on a full export too.) The ledger is keyed on **(entity, edit kind)**, not on the entity: a pass records an emission for the kind its content genuinely delivers — generated property-set lines deliver the property-set edit and nothing else, a rewritten type-object line delivers the in-place edits it carries — so one warning is emitted per dropped **kind**, naming the hosts it was dropped for and why that kind cannot survive a delta. A wall renamed **and** given a property set in one session now exports the pset into `DATA`, still counts **1** modification (the delta really does contain a modification for that wall, and `modifiedEntityCount` counts entities, not edits), and warns that it carried no attribute edits for `[#8](https://github.com/LTplus-AG/ifc-lite/issues/8)`. Keyed per entity, that same session returned `warnings: []` — a caller could apply the delta believing the rename was in it, which is the silent misreport this whole change exists to remove.

  "Delivered" means the emitting pass reports having applied that kind, not merely that a line came out: a named attribute edit whose name resolves to no slot in the record's class is discarded by the rewrite, and it is now named as undelivered rather than covered by the line that dropped it. Warnings whose cause is not the delta format are not duplicated by the ledger either: when a type object's `HasPropertySets` could not be repointed (see the last paragraph), the specific warning about that line is the only one you get for that property-set edit — the format is not why it failed.

  One gap is left, and it is in **nomination**, not in the warning: retypes and positional edits are recognised only inside the source-iteration pass, which `deltaOnly` skips, so a delta that drops one still does not name it. They are not always dropped — a retype or positional edit to a type object whose `HasPropertySets` is repointed rides along on that rewritten line and is recorded as delivered — and the one place this is visible in the count is narrow: a type object whose repoint FAILED, whose only other edit is a retype or a positional edit, emits its fallback line while the header claims nothing for it. Every other delta drops those two kinds without emitting anything, so claiming nothing is right.

  Also fixes a type object whose type-owned `HasPropertySets` is repointed losing every other edit to the same entity, on both the full and the `deltaOnly` path. That line is written by the rewrite pass rather than the source-iteration pass (`rewrittenEntityIds` makes that pass skip it), and the rewrite replaced slot 5 and nothing else — so renaming a wall type and editing one of its type-owned property sets in one session wrote the new pset list and the OLD name, with no error and no warning; `setEntityType` and `setPositionalAttribute` were dropped on that same line in the same silence. The rewrite now runs the same mutation pipeline the source-iteration pass runs — retype, then named attribute edits, then positional edits — and resolves `HasPropertySets` last, on its output. Applying the property-set resolution first would let a positional edit to slot 5 overwrite it, orphaning the property set the export had just generated.

  And that rewrite no longer deletes the entity when it cannot repoint the slot. Because `rewrittenEntityIds` makes the source-iteration pass skip the type object, the rewrite pass owns its only defining line — and it emitted one only when the slot replacement succeeded. The schema cannot make that fail (every `IfcTypeObject` subtype declares `HasPropertySets` at slot 5), but the INPUT can: a truncated or otherwise unparseable source line has no sixth argument to write into. Both passes then wrote nothing and the whole record vanished from the exported file, silently — a full export of a file with one malformed type line came back without that type. The rewrite now falls back to the line the mutation pipeline produced, which is exactly what the source-iteration pass would have written, so the record survives with the session's retype, attribute and positional edits applied. Only the property-set change is lost, it now says so in `stats.warnings` naming the entity, and any replacement property set generated for that host is left unreferenced — the warning says that too. Under `deltaOnly` the fallback line is emitted only when the mutation pipeline actually changed it, since a delta carries changes and that pass never ran; a host whose sole failed edit was the property set counts as nothing delivered, as it should.

- [#2497](https://github.com/LTplus-AG/ifc-lite/pull/2497) [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171) Thanks [@louistrue](https://github.com/louistrue)! - Three fixes to what a STEP export claims and what it writes: an attribute edit is counted from effect rather than intent ([#2483](https://github.com/LTplus-AG/ifc-lite/issues/2483)), an `Enum` property value is qualified as `IFCLABEL` instead of written as a bare enumeration token ([#2488](https://github.com/LTplus-AG/ifc-lite/issues/2488)), and a source byte range the store cannot address is refused rather than emitted as a blank line ([#2491](https://github.com/LTplus-AG/ifc-lite/issues/2491)).

  **A no-op attribute edit no longer claims a modification.** `setAttribute` was the last nomination site in the family [#2462](https://github.com/LTplus-AG/ifc-lite/issues/2462) / [#2469](https://github.com/LTplus-AG/ifc-lite/issues/2469) / [#2474](https://github.com/LTplus-AG/ifc-lite/issues/2474) converted from intent to effect. Two edits reachable on the FULL export path write nothing and still counted: `setAttribute(id, 'Name', v)` where `v` is the value already in the slot, and `setAttribute(id, name, v)` naming an attribute the class declares no slot for, which `applyAttributeMutations` discards. Either one put `"1 modification"` in the header of a file byte-identical to its input. The signal already existed — the mutation pipeline reports `attributed` by comparing the line across the named-attribute write, which is an effect and not an intent — so what moved is the nomination, from the collection pass to the two passes that write a rewritten source line (the source-iteration pass, and the type-object `HasPropertySets` rewrite that replaces it for the hosts that pass skips; both, because a host whose line only ever comes out of the rewrite path would otherwise stop counting a rename that genuinely landed). The georeferencing site moved with it: its fields are queued into the same `modifiedAttributes` map and applied by the same call, and its own `changed` flag is likewise intent — a field was supplied, not a field that differs — so writing `name: 'EPSG:2056'` onto an `IfcProjectedCRS` already named that counted too. `deltaOnly` is unchanged and still nominates at INTENT, deliberately: its per-kind warning exists to NAME an edit the delta format could not carry, so an undeliverable edit is exactly the one that must still be nominated, and a full export has no such warning and nothing for the caller to do — the honest report there is the count alone. The behavioural difference a caller may notice: a session whose attribute or georeferencing edits ALL resolve to no change now reports `0` modifications and a header with no claim, where it used to report one per edited host. An edit that does change the line counts exactly as before, once per entity however many kinds landed.

  **An `Enum` property value is written as a member of the SELECT it goes into.** `serializePropertyValue` wrote `PropertyValueType.Enum` as a bare EXPRESS enumeration token (`.EXTERNAL.`) into `IfcPropertySingleValue.NominalValue`, which is declared `IfcValue`. That SELECT resolves to `IfcMeasureValue | IfcSimpleValue | IfcDerivedMeasureValue` in every schema this exporter targets (IFC2X3, IFC4, IFC4X3) and none of them has an ENUMERATION leaf, so there is no wrapper for an enumeration token and a bare one is not a member at all — this was the one branch writing an unqualified token where every other branch writes `IFCLABEL('…')` / `IFCBOOLEAN(.T.)` / `IFCLOGICAL(.U.)`. It is now `IFCLABEL('…')`, which is what `@ifc-lite/collab`'s `PROPERTY_TYPE_NAMES` has always called this member, and the value is escaped like any other string (a bare token never was, because an enumeration name cannot contain a quote). The `.toUpperCase()` goes with it: it existed to build an enumeration name, which is upper-case by construction, and folding the case meant an authored `'external'` read back as `'EXTERNAL'`. The blast radius is small and known: NO extraction path produces `Enum` — the property extractor collapses every string-valued token to `String`, and a source `IfcPropertyEnumeratedValue` is a different property class rather than a `NominalValue` token — and `StoreEditor.PropertyKind` cannot express it either, so the only way to reach this branch is `MutablePropertyView.setProperty(…, PropertyValueType.Enum)` with the type named explicitly. No source file's re-export moves; a session that authored an enum-typed property writes a conforming line where it used to write an invalid one.

  **A byte range the source cannot serve is refused instead of emitted empty.** The exporter's byte-range gates asked two weaker questions — is there a source at all, and does this ref claim a non-empty range — and relied on an unstated invariant to join them: an empty source implies zero-length entity refs. Every producer in the repo honours it (the one source-less store builder adds every ref as `(0, 0)`) and nothing states or enforces it. A store that violates it made the exporter write a corrupt file in silence: refs claiming real bytes over a source with none passed the presence gates, so the property-set generator wrote an `IfcRelDefinesByProperties` naming the wall, while the source-iteration pass emitted the wall's own line as the EMPTY STRING, because `IfcSourceBytes.decodeUtf8` clamps a range it cannot address. A relationship pointing at a record that is not in the file, with no error and no warning. One predicate now answers "can this line be read" at every gate — both emittability predicates, the source-iteration skip, the type-object rewrite's decode and the `OwnerHistory` lookup — so a violating store degrades to the shape the exporter already handles correctly (a record with no emittable bytes: nothing is generated FOR it and nothing that names it is written) rather than to a broken file. Testing the ref rather than asserting the invariant at construction is deliberate: stores are built by the parser, by the viewer's server data model, by test doubles and by any embedder of the published API, so an assertion would have to be added to each and the next producer — a partial or streaming source, or one that attaches bytes after building its index — would be free to skip it. Nothing on any reachable path changes: a store whose refs are in range behaves exactly as before, and a source-less store with `(0, 0)` refs behaves exactly as before.

  Released as a patch: no exported API changes. The emitted-content difference is confined to properties a session authored as `PropertyValueType.Enum`, which previously produced an invalid `NominalValue`; the count difference is confined to attribute and georeferencing edits that resolved to no change at all.

- [#2496](https://github.com/LTplus-AG/ifc-lite/pull/2496) [`97ed6ef`](https://github.com/LTplus-AG/ifc-lite/commit/97ed6ef3addb81de2bba175882be35760eb25bc9) Thanks [@louistrue](https://github.com/louistrue)! - Two ways a re-export wrote wrong data into the file a user keeps: a regenerated property set re-declared its neighbours' types ([#2482](https://github.com/LTplus-AG/ifc-lite/issues/2482)), and a source `IfcElementQuantity` was deleted with nothing written in its place ([#2487](https://github.com/LTplus-AG/ifc-lite/issues/2487)).

  **A regenerated property keeps the type its source line declared.** Editing one property regenerates the whole property set, so every other property in it is re-serialized too — and they were written from `PropertyValueType` alone, which is a shape and not a type. The extractor collapses `IFCLABEL` / `IFCTEXT` / `IFCIDENTIFIER` to `String` and every `…MEASURE` / `…RATIO` to `Real`, keeping the source token only in `Property.dataType`, which the generator never read. So one edit rewrote its untouched neighbours: `IFCTEXT('…')` and `IFCIDENTIFIER('A-01')` came back as `IFCLABEL`, and `IFCLENGTHMEASURE(2500.)` and `IFCAREAMEASURE(12.5)` came back as `IFCREAL` — on the numeric side the measure token IS the unit semantics, so the number stopped saying what it measures. A re-export that touches a property set now writes each property's own declared type back, under four gates: the token must name a member of the `IfcValue` SELECT (resolved from the schema registry, so all 106 IFC4 leaves qualify and a vendor token like `IFCACMEWIDGETCODE` does not — it falls back to `IFCLABEL`, lossy but valid, rather than putting a non-member in the slot); its EXPRESS base must agree with the effective value type (so a session that retyped the property with `setProperty(…, valueType)` wins, and a property nobody edited always agrees, since the extractor derived both from the same token); the value must be representable in that base (so an `IfcPropertyBoundedValue`'s measure `dataType` is not wrapped around the display string it is extracted as, and no `IFCLENGTHMEASURE(NaN)` is written where the old path wrote `$`); and the value must satisfy the declared type's own EXPRESS domain, since six `IfcValue` members are constrained defined types and `setProperty` performs no schema validation. Editing an `IFCPOSITIVELENGTHMEASURE(5.)` to `-1`, or an `IFCNORMALISEDRATIOMEASURE(0.5)` to `2`, therefore no longer re-declares the constrained type over a value that violates it; the property relaxes to the nearest unconstrained ancestor of the same measure family (`IFCLENGTHMEASURE(-1.)`, `IFCRATIOMEASURE(2.)`), which is schema-valid and still says what the number measures. Properties AUTHORED in the session are unaffected — they carry no `dataType` and are written from the type they were created with, exactly as before. `null` values are untouched too: a null is the extractor's reading of `IFCLOGICAL(.U.)` as much as of an absent value, and which it is belongs to the mapping table ([#2472](https://github.com/LTplus-AG/ifc-lite/issues/2472)), not here.

  **A quantity edit no longer deletes the source quantity set.** A full export withheld a source `IfcElementQuantity` — the container, its quantity atoms and the `IfcRelDefinesByProperties` attaching it — whenever the session's mutation history merely NAMED that set, and then regenerated it from `getQuantitiesForEntity`. Those two disagree whenever the overlay has no base under it, and it has none by default: properties fall back to the view's `baseTable` or its on-demand extractor, but base quantities have only `setQuantityExtractor`, which is opt-in with no diagnostic when it is missing. Two reachable shapes followed. Editing one quantity of a source set regenerated that set holding ONLY the edited quantity, and the siblings the file came with were withheld and never rewritten. Undoing a quantity creation (`setQuantity` then `removeQuantityMutation`, which is what Ctrl+Z runs) left the append-only `CREATE_QUANTITY` record still naming the set while the overlay had dropped it, so the source lines were withheld and nothing at all replaced them: the export of a file WITH the quantity set was byte-identical to an export of the file WITHOUT it, under `modifiedEntityCount: 1` and no warning. Fixed in two independent places. The exporter now supplies the missing base itself — it is handed the very store the view is an overlay on, so it installs a store-backed quantity extractor when, and only when, the view has none, which covers every caller including external embedders of the published API rather than the in-tree callers we happened to find. And the skip loop now withholds a source quantity set only when the generator actually wrote a replacement for that name, rather than on the strength of a name in the history; there is no quantity-set REMOVAL this could suppress, because `deletedQsets` has no public populator, so withholding without a replacement was always the bug. A view that resolves its own quantities (the viewer, MCP, the CLI headless backend) is untouched — its extractor is never overwritten, whether it was installed before the first export or after one, and both view methods are feature-probed so a partial or older view falls back instead of throwing mid-export.

  What a re-export now produces, precisely. A property set the session edited: every property that came from the file keeps its source `NominalValue` token instead of the shape-derived one, so the same file re-exported through an edited pset differs from before on those lines and only on those lines (a property with a vendor or unrecognized token, a bounded/enumerated/list/table property, and every authored property are byte-identical to before). A quantity set the session edited: the emitted `IfcElementQuantity` now carries the source set's other quantities alongside the edited one, where it used to carry the edited one alone; an edit that was undone leaves the quantity set in the file, either as the untouched source lines or as a regenerated set with the same values and fresh express ids and GlobalId, where the whole set used to disappear. Counts are unchanged in shape: an edit that regenerates a set still counts as one modification of its host.

  `MutablePropertyView` gains `hasQuantityBase()` (minor), which is how a consumer holding the base data tells "this entity has no quantities" apart from "this view cannot see them". `packages/cli`'s `mutate`, `gym` and `generate-spaces` now wire `setQuantityExtractor` alongside the property extractor they already wired, so their views report quantity sets whole and not only at export time.

- [#2481](https://github.com/LTplus-AG/ifc-lite/pull/2481) [`9311e3f`](https://github.com/LTplus-AG/ifc-lite/commit/9311e3f045754931035cbc8cdba50a1412163006) Thanks [@louistrue](https://github.com/louistrue)! - Three fixes to what a STEP export claims and what it writes: property/quantity-set modifications are counted from effect rather than intent ([#2474](https://github.com/LTplus-AG/ifc-lite/issues/2474)), a `Text` property is emitted as `IFCTEXT` and a `Logical` one as `IFCLOGICAL` ([#2472](https://github.com/LTplus-AG/ifc-lite/issues/2472)), and the STEP argument splitter behind the type-object `HasPropertySets` repoint rejects an argument list it could not scan instead of writing a slot into it ([#2470](https://github.com/LTplus-AG/ifc-lite/issues/2470)).

  **A re-export produces different bytes for two property kinds.** A property authored as `Text` was serialized as `IFCLABEL` — `IfcLabel` is a bounded, name-like string and `IfcText` is unbounded prose, so a consumer read a different declared type than the property was created with, and a long value exceeded what `IfcLabel` is specified to carry. Auditing the rest of the mapping found one more: `Logical` was written as `IFCBOOLEAN` for its two definite states, borrowing the two-valued primitive's name for the three-valued one, and a Logical whose value is the third state (`.U.`, which the property extractor reads back as `null`) was written as `$`, dropping the state entirely. Both now name the primitive the property was authored as. Nothing else in the table moved: `String` remains `IFCLABEL` (it is the extractor's catch-all for a string whose declared type it did not keep, so the bounded primitive is the conservative default), `Enum` remains a bare enumeration token (which is not a member of the `IfcValue` SELECT it is written into — a pre-existing conformance gap this pass deliberately leaves alone, tracked as [#2488](https://github.com/LTplus-AG/ifc-lite/issues/2488)), and `Reference` — which no extraction path produces — remains a label, since an entity reference is a different property class rather than a different `NominalValue` token. `@ifc-lite/collab`'s `PROPERTY_TYPE_NAMES`, the same table for a different transport, already named both correctly. No round-trip test could have caught either: the extractor collapses every string-valued token (`IFCLABEL`, `IFCTEXT`, `IFCIDENTIFIER`) to `PropertyValueType.String` and keeps the token name only in `dataType`, so a value survives export and re-import through the wrong wrapper unchanged and only its declared type is lost. That collapse is also why re-exporting a source `IfcText` property still writes `IFCLABEL` — the regenerated property is written from the extracted value type, not from `dataType` — which is a wider change (it would mean honouring `dataType` for every regenerated property, `IFCLENGTHMEASURE` included) and is tracked separately as [#2482](https://github.com/LTplus-AG/ifc-lite/issues/2482).

  **A no-op property-set edit no longer claims a modification.** [#2462](https://github.com/LTplus-AG/ifc-lite/issues/2462) converted the source-line pipeline to report effect; the property-set and quantity-set sites still counted intent. Both nominate from a set NAME the session's mutation history mentions, which says nothing about whether that name resolves to content: `deletePropertySet(id, 'AName')` on a host that owns no such set was still "affected", matched nothing, generated nothing — and a full export reported `modifiedEntityCount: 1` with a header claiming a modification over a file byte-identical to its input. The quantity side reaches the same state through an undone quantity-set creation whose name matches no source set, since its `CREATE_QUANTITY` record stays in the append-only mutation history after the overlay has dropped the set. The test applied is effect on the emitted FILE: this export either wrote a line for the host's set or left one out. Regenerating a set with identical property values still counts, because the replacement carries fresh express ids and genuinely is different bytes; deleting a set that exists counts through the lines the export withholds — which is how a full export applies a removal, and why the generator's emission record alone could not settle it (a type-owned set is recorded by the `HasPropertySets` repoint that drops it from the list instead); deleting a set that does not exist touches neither side. Both set kinds record that withheld half, quantities included: the SAME undone quantity-set creation against a name the source file already uses is not a no-op at all — it withholds the source `IfcElementQuantity`, its atoms and its relationship while regenerating nothing, so it must keep counting. (That drop is itself a bug, older than this change and not fixed here — the exporter withholds a source quantity set on the strength of a name in the mutation history, and a `MutablePropertyView` with no `setQuantityExtractor` has no base to regenerate it from. It is reproduced and tracked as [#2487](https://github.com/LTplus-AG/ifc-lite/issues/2487), with a test on this branch pinning the current behaviour.) `deltaOnly` is unchanged — its nominations are not withdrawn, so the warning naming a property-set change a delta could not carry still fires, and the empty-delta early return still keys on the same intent-populated set it always did. A full export stays silent about an edit that resolved to nothing: there is no other flag to re-export with, and the count already says it.

  **An argument list the splitter could not scan is rejected rather than split into plausible parts.** `splitTopLevelStepArguments` tracked quote state and paren depth to find the top-level commas and then ignored where that scan ended up, so text that never left a string or never closed a nested list still produced parts — parts whose boundaries are wherever the scanner stopped rather than the record's slots. `replaceStepArgument`'s regex pins only the two ends of the record (`#N=CLASS(` … `);`), so such a line reached the split, had a slot written by index, and came back non-null: a success it had not achieved, and a corrupted line where [#2469](https://github.com/LTplus-AG/ifc-lite/issues/2469) had a dropped one. An unterminated string, an unbalanced nested list and a depth that dips below zero and climbs back (balanced at the end, every comma in between read as nested) are all `null` now, which the type-object repoint already handles by keeping the line as it stands and warning. The unit-rescale pass, the splitter's other caller, already stops one step earlier — it locates the record's argument span with its own quote- and depth-aware scan, so a line that never closes its string or its list has no span and is returned untouched; the span it does produce is balanced by construction, which makes the splitter's refusal an invariant there rather than a reachable branch.

  An EMPTY top-level slot (`a,,b`, or a trailing comma) is deliberately NOT rejected, though it is invalid STEP. It shifts nothing — an empty argument is one part, exactly as the entity parser counts it, so every index still names the attribute it is meant to. Rejecting it as well was tried and measured to be worse: the parser resolves `HasPropertySets` on such a line, so a session deleting that type object's property set has already had the pset's lines withheld by the time the repoint runs, and refusing the repoint left the record naming a property set the export had just dropped. That is a dangling reference and an invalid file, where the accepted split produces a correct one.

  The other two places that write a type object's slot 5 were audited for the drop [#2469](https://github.com/LTplus-AG/ifc-lite/issues/2469) fixed and are not affected: `retypeStepLine` parses the line itself and returns its input unchanged when it cannot, so there is no null to misread, and the overlay new-entities pass writes the slot as a positional override that pads the record to the class's declared arity first — a short authored payload grows to reach the slot rather than falling off the end, and the line is written either way. Both are now pinned by tests on the truncated input that produced the original drop.

  Released as a patch: no exported API changes, and the emitted-content differences are corrections to a declared type that was wrong — `IfcText` and `IfcLogical` are `IfcValue` members any IFC consumer already reads. The behavioural difference a caller may notice is the count, and only for property- and quantity-set edits. A host counts when this export wrote a line for its set or left one out, and not otherwise: a session whose set edits ALL resolve to no line either way — the reported case is `deletePropertySet` naming a set the host does not own — now reports `0` modifications and a header with no claim, where it used to report one per edited host. A set edit that does change the file counts exactly as it did before, including the ones whose only effect is lines the export leaves OUT and does not replace. Nothing else moved: the other four modification kinds are settled by the pass that writes them, and `deltaOnly`'s count and warnings are untouched.

- [#2507](https://github.com/LTplus-AG/ifc-lite/pull/2507) [`1e3595e`](https://github.com/LTplus-AG/ifc-lite/commit/1e3595ec0b5599d892407065357b9f6284d62b17) Thanks [@louistrue](https://github.com/louistrue)! - Split `step-serialization.ts` (678 lines, past the ~400-line module guideline) into three modules along the seams the file already had. No behaviour change: every moved function is byte-identical to what it was, and no import path outside `packages/export/src` changes — none of the moved symbols is re-exported from the package entry point, so `@ifc-lite/export`'s published surface is unchanged.

  - `step-argument-parser.ts` (221) takes the STEP argument parser and rewriter: `splitTopLevelArgs`, `replaceStepArgument`, `splitTopLevelStepArguments`. These are the one text layer in the export path that runs the other way — they read a record's slots back OUT of a line and write one back by index, where everything left behind turns a value INTO a token. They share one set of rules (quote state, doubled-quote escapes, paren depth, what counts as a slot), and those rules are what someone has to be able to find when a rewritten line comes out wrong. Both hardened functions from the malformed-input work now sit next to each other rather than 100 lines apart with an unrelated splitter and the file assembler in between.
  - `step-file-assembly.ts` (111) takes `assembleStepBytes` / `assembleStepBlob`, which do not serialize anything: they join a finished header and finished entity lines into the delivered artifact, and their contract is that the two stay byte-identical to each other.
  - `step-serialization.ts` (389) keeps exactly what its own docblock claims — pure value-to-token serialization.

  The test file split the same way (`step-argument-parser.test.ts`, `step-file-assembly.test.ts`), each block moving with the code it pins. Test count is unchanged at 648 passing / 30 skipped; five guard mutations from the moved code (the negative-depth rejection, the unterminated-string rejection, the `replaceStepArgument` slot validation, the `splitTopLevelArgs` comma trim, and the `assembleStepBytes` newline accounting) each kill exactly the same set of tests before and after the move.

- Updated dependencies [[`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd), [`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831), [`97ed6ef`](https://github.com/LTplus-AG/ifc-lite/commit/97ed6ef3addb81de2bba175882be35760eb25bc9), [`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd), [`8bddeca`](https://github.com/LTplus-AG/ifc-lite/commit/8bddeca78313c6a2575e46975471055982389f12), [`eb39b27`](https://github.com/LTplus-AG/ifc-lite/commit/eb39b27f5eba186b23b3a683c25fff2c60084d9c), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/geometry@3.8.0
  - @ifc-lite/mutations@1.25.0
  - @ifc-lite/encoding@1.16.0
  - @ifc-lite/data@3.2.3
  - @ifc-lite/parser@4.0.1

## 2.8.3

### Patch Changes

- [#2397](https://github.com/LTplus-AG/ifc-lite/pull/2397) [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `EffectiveEntityIndex.effectiveAttributeRef` resolving an overlay-created entity's named attribute by its _authored_ type instead of its _effective_ (post-retype) type.

  `effectiveAttributeRef`'s positional fallback looked up an attribute's schema position via `getAllAttributesForEntity(entity.type)`, where `entity.type` is the type the record was created as — ignoring `this.retypes`, the same map `effectiveType` already consults. For an entity retyped after creation (e.g. `IfcRelAggregates` retyped to `IfcRelVoidsElement`), a lookup for an attribute name that exists only in the new type's schema (`RelatingBuildingElement`) found no match in the old schema and returned `undefined`. This broke `propagateOpeningExclusions`' opening-exclusion propagation for a `visibleOnly` export: an opening whose retyped `IfcRelVoidsElement` names a hidden host was not excluded, because the relation's host could not be resolved.

- [#2330](https://github.com/LTplus-AG/ifc-lite/pull/2330) [`51cd3ab`](https://github.com/LTplus-AG/ifc-lite/commit/51cd3ab46c7f9d40588e319e7b2c24ce66e99c29) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the export package's own (parallel, `@ifc-lite/cache`-independent) GLB reader silently decoding an empty mesh instead of erroring when an accessor's `count` is present but non-numeric.

  `readAccessor` computed `count` as `Number(acc.count || 0)`: the `|| 0` only substitutes a default for a _missing_ count — a present-but-bogus value (a corrupted JSON chunk with `"count":"abc"`) survives it and becomes `NaN`. The bounds check right below it (`byteOffset + byteLen > bin.byteLength`) is a bare comparison, so `NaN > bin.byteLength` evaluated `false` and the guard was bypassed; `bin.subarray(offset, NaN)` then silently returned an empty view, and the accessor decoded as a mesh with zero vertices/indices rather than a diagnosable error. `count` is now validated as a non-negative integer before use; a valid `count` (including `0`) is unaffected.

- [#2397](https://github.com/LTplus-AG/ifc-lite/pull/2397) [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `visibleOnly` export keeping an opening whose host wall was hidden, when the host wall's `IfcRelVoidsElement` was an overlay-created relation that got edited (e.g. `RelatingBuildingElement` repointed) after creation.

  `propagateOpeningExclusions` identified an `IfcRelVoidsElement`'s ends by taking the last two entries of `OverlayIndex.refsOf`, which is documented as the UNION of the creation payload and every queued mutation ref, not a positional readout — a mutation ref is appended after both creation-payload refs regardless of which attribute it overrides. Editing the relation after creation therefore shifted "last two" off `(RelatingBuildingElement, RelatedOpeningElement)`, so hiding the new host failed to hide the opening. Overlay-created relations now resolve each end by attribute name (`EffectiveEntityIndex.effectiveAttributeRef`) instead of by position; the byte-scanned (parsed-from-file) path is unchanged.

- [#2318](https://github.com/LTplus-AG/ifc-lite/pull/2318) [`f67c622`](https://github.com/LTplus-AG/ifc-lite/commit/f67c622147ea51f2b04b93a7b7a9b485160b3e9c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ParquetExporter.writeEntities()` writing an overlay-retyped entity's PRE-retype class into `Entities.parquet`'s `Type` column. `writeEntities` already consults the overlay (`MutablePropertyView`) to drop tombstoned rows, but read `Type` straight off the parsed `entities.typeEnum` array regardless, never asking the same `EffectiveEntityIndex` its `isDeleted` check already uses. `StepExporter`/`Ifc5Exporter` resolve `effective.typeOf(id)` before emitting an entity's class, so a `setEntityType` retype (e.g. reclassifying a wall as a column) changed what those two exporters wrote but silently left the `.bos` archive's `Entities.parquet` naming the entity's original class — disagreeing with every other export of the same overlay.

  Rows whose type resolution is unchanged keep their existing rendering: the overlay's class is only used where it actually disagrees with the parsed one. A row whose old rendering came from the enum round trip (rather than the source name) can legitimately change even without an overlay retype — that is this fix working, not a regression. That distinction matters because `typeOf` answers for every indexed entity (not just retyped ones) and answers uppercase, so sourcing the whole column from it would have re-rendered untouched rows through a name table that is missing four of the 125 enum types — turning `IfcProxy`, `IfcSolidStratum`, `IfcVoidStratum` and `IfcWaterStratum` rows uppercase.

- [#2285](https://github.com/LTplus-AG/ifc-lite/pull/2285) [`33f11a8`](https://github.com/LTplus-AG/ifc-lite/commit/33f11a82d34b622c9d6d2c417e9fb38a7ace816e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ParquetExporter` emitting geometry for an overlay-deleted entity into the `.bos` archive. When a `MutablePropertyView` is supplied, `Entities`, `Properties`, `Quantities`, `Relationships` and `SpatialHierarchy` already dropped a tombstoned entity's rows, but `VertexBuffer.parquet`, `IndexBuffer.parquet` and `Meshes.parquet` never checked the overlay at all — a deleted entity's mesh still exported, so `Meshes.ExpressId` (and the vertices/triangles it indexes) could name an entity `Entities.parquet` had no row for. The three geometry writers now apply the same `isDeleted` filter as the other tables.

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

- [#2291](https://github.com/LTplus-AG/ifc-lite/pull/2291) [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da) Thanks [@louistrue](https://github.com/louistrue)! - Widen the byte-range readers so they accept either the raw source bytes or the `IfcSourceBytes` accessor ([#2183](https://github.com/LTplus-AG/ifc-lite/issues/2183)). Behaviour-neutral groundwork: every widened helper normalises through `asSourceBytes` and reads via `decodeUtf8`/`slice`, and no call site changes shape. (`IfcDataStore.source` still held a `Uint8Array` at this step; the type flip lands in the same release, below.)

  `@ifc-lite/parser` now exports `asSourceBytes` and the `IfcSourceBytes` type. They were internal in the previous step because nothing outside the package consumed them; the widened readers in `@ifc-lite/export`, `@ifc-lite/cli` and the viewer are that consumer, and `IfcDataStore.source` is on its way to the type regardless.

  Widened: `BufferEntitySource`, `extractLengthUnitScale`, `extractProjectUnits`, `SpatialHierarchyBuilder.build`, `buildEntityRefsFromIndex`, `collectReferencedEntityIds`, `collectStyleEntities`, `collectRefsInByteRange`, and the CLI's dangling-reference scan.

- [#2414](https://github.com/LTplus-AG/ifc-lite/pull/2414) [`72bf949`](https://github.com/LTplus-AG/ifc-lite/commit/72bf949bd3a58dfb460c2c445e546d930a248e02) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `StepExporter`'s header claiming a modification the exported `DATA` section does not contain, on a store with no source bytes carrying a pset/attribute/georef edit against one of its entities. This is reachable in production, not just constructible in a test: `createSyntheticDataStore` — the function `apps/viewer/src/hooks/ingest/pointCloudIngest.ts` and `viewerModelIngest.ts` use for LAS/LAZ scans and GLB meshes — builds exactly this shape, a real (non-overlay) entity row with a zero-length byte range. Editing a pset on such an ingested entity and exporting STEP produced a header saying `"Re-exported by ifc-lite, 1 modification"` over an otherwise-empty `DATA;ENDSEC;`.

  The entity's own line was never written by the source-iteration pass (it skips zero-byte-length records) and its pset generation was already correctly gated behind `willBeEmitted`'s byte-range check — only the modification COUNT disagreed with what those two passes actually emit. The fix counts a modification only when the host entity will actually get a defining line: overlay-created (counted separately as new) or backed by real source bytes AND, under `visibleOnly`, not excluded by the visibility closure — the same predicate `willBeEmitted` uses. A normal file-parsed store with real edits is unaffected — its entities have real byte ranges and were never miscounted. A `visibleOnly` export whose hidden host had real edits was also miscounted before this pass and is now fixed the same way.

  The same mismatch existed for `options.includeGeometry === false`: an attribute edit against a geometry-classified host (`IfcShapeRepresentation`, `IfcCartesianPoint`, etc.) still counted as a modification even though the source-iteration pass's own `includeGeometry` filter drops that entity's line from `DATA`. `hasEmittableHostBytes` and `willBeEmitted` now agree with that filter too — except under `deltaOnly` (and `exportPropertiesOnly()`, which sets both flags), where the source-iteration pass's geometry filter never runs in the first place because the whole pass is skipped, so a source geometry entity's line is correctly assumed to already exist in the file being patched.

- Updated dependencies [[`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`273b068`](https://github.com/LTplus-AG/ifc-lite/commit/273b06827ef1469f63c396d204474a9f2400c642), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5), [`710fd83`](https://github.com/LTplus-AG/ifc-lite/commit/710fd83638b51b2e4744a1ac364827a27dc0fc73), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`d89960a`](https://github.com/LTplus-AG/ifc-lite/commit/d89960aaab08387fbd2307c0f238bd112c684933), [`8751ba4`](https://github.com/LTplus-AG/ifc-lite/commit/8751ba41dc4d1893530b0f1db6ad0f8fa0d5d3fd), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6), [`35e37ac`](https://github.com/LTplus-AG/ifc-lite/commit/35e37ac99ab444773bfec669cfc5cf3937443942), [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32), [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8), [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da)]:
  - @ifc-lite/data@3.2.2
  - @ifc-lite/encoding@1.15.1
  - @ifc-lite/parser@4.0.0
  - @ifc-lite/mutations@1.24.2
  - @ifc-lite/geometry@3.7.1

## 2.8.2

### Patch Changes

- [#2059](https://github.com/LTplus-AG/ifc-lite/pull/2059) [`bdeb80d`](https://github.com/LTplus-AG/ifc-lite/commit/bdeb80d79443d89027a4d96879116e99dcc989a4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - STEP export: keep georeferencing edits when the session deleted the file's existing georeferencing.

  The exporter looked up `IfcProjectedCRS` / `IfcMapConversion` in the raw entity index, so a CRS the session had deleted still counted as "existing". The edit was queued against the deleted entity, the export skipped that entity, and the replacement georeferencing vanished from the output with no error. The lookup now goes through the effective (overlay-aware) index, so a deleted CRS or map conversion is recreated instead.

  The same index now backs the source-CRS context and length-unit lookups the georef path uses, so newly created georeferencing can no longer reference a deleted context or unit.

- [#2105](https://github.com/LTplus-AG/ifc-lite/pull/2105) [`b3742d9`](https://github.com/LTplus-AG/ifc-lite/commit/b3742d9d29c3adfcbf67f573c62194547d7d172d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Report a requested `IfcMapConversion` that the STEP export could not write, instead of returning a file that looks like none was asked for ([#2067](https://github.com/LTplus-AG/ifc-lite/issues/2067)).

  `StepExporter.export()` writes a new `IfcMapConversion` only when it can resolve an `IfcGeometricRepresentationContext` to use as `SourceCRS`; with no candidate it skips the conversion and writes the requested `IfcProjectedCRS` alone. Skipping is the right call — an `IFCMAPCONVERSION` whose `SourceCRS` points at a `#id` the export never writes is an invalid file — but the resulting output is byte-identical to one where the caller requested a CRS and no map conversion at all, so nothing distinguished "you asked for nothing" from "we refused". The refusal was written to `console.warn` and nowhere the caller could read.

  `StepExportResult.stats` now carries `warnings: string[]`, the same shape `MergeExportResult.stats.warnings` already uses, and the refusal is pushed there as well as to the existing console line (both from one shared message string, so they cannot drift). It is populated on both return paths, including the delta-only early return, where a georeferencing-only export can refuse the conversion and then have nothing else to write. `warnings` is empty on every export that refuses nothing, so a caller can treat a non-empty array as "the file is not everything you asked for".

  Which sessions this affects: only those that request a map conversion against a model with no usable `IfcGeometricRepresentationContext` to reference as `SourceCRS`, or against a model with no `IfcProjectedCRS` to reference as `TargetCRS` (requested or existing) — a file that never had a context, or (once the georeferencing resolution moves to the effective index, [#2048](https://github.com/LTplus-AG/ifc-lite/issues/2048)) a session that deleted every one of them. Ordinary georeferencing edits against a model with both are unchanged and report nothing.

  Not changed here: an overlay-created replacement context is still not used as `SourceCRS`. That behaviour was verified rather than assumed — with the id allocator watermarked above the fixture's maximum `expressId`, a context created through `MutablePropertyView.createEntity()` is written to the output file but never selected as `SourceCRS`, both before and after [#2048](https://github.com/LTplus-AG/ifc-lite/issues/2048). Selecting one would need its own decision, because `createEntity` does not require the mandatory `WorldCoordinateSystem` placement, so an overlay-created context can be a schema-invalid target.

  A second refusal is reported with its own message: a map conversion requested with no `projectedCRS` in the same call, against a model carrying neither `IfcProjectedCRS` nor `IfcMapConversion`. Both CREATE branches skip — there is no `IfcProjectedCRS` to reference as `TargetCRS`, requested or existing — so nothing is written and, before this addition, nothing was refused either. This is a different condition from the context refusal above ("no context to reference" vs. "no CRS to attach it to") and gets its own `stats.warnings` message so it does not repeat the context-specific wording.

- [#2047](https://github.com/LTplus-AG/ifc-lite/pull/2047) [`803005f`](https://github.com/LTplus-AG/ifc-lite/commit/803005f1c8d976350111c2f52a6b41b584393ca6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `Ifc5Exporter` (IFC5/IFCX) from exporting entities deleted via `MutablePropertyView.deleteEntity()` ([#2046](https://github.com/LTplus-AG/ifc-lite/issues/2046)).

  `Ifc5Exporter` walked `dataStore.entities` directly and never consulted the overlay's tombstone state, so a deleted entity still came out in the IFCX output — both as its own node and, in some cases, as a child reference of a still-exported spatial container. `StepExporter` already resolved this via `getEffectiveEntityIndex(...).isDeleted()` ([#2036](https://github.com/LTplus-AG/ifc-lite/issues/2036)); `Ifc5Exporter` now builds the same `EffectiveEntityIndex` once per export and gates the node-collection loop, the UUID-assignment pass, and the child-name/grouping passes on it, so a deleted entity is absent from the output entirely rather than surviving as a dangling child path.

  `ParquetExporter` has the same gap plus a wider one (no `MutablePropertyView` parameter at all) and is intentionally out of scope here — [#2046](https://github.com/LTplus-AG/ifc-lite/issues/2046) remains open for the Parquet half.

  Follow-up ([#2047](https://github.com/LTplus-AG/ifc-lite/issues/2047)): deleting a still-non-empty spatial container (e.g. a storey) left its surviving contents (e.g. a wall) present in `file.data` but unreachable from the document root — the deleted container was skipped when the exporter asked "what are this node's children", so nothing ever listed the wall as a child. `Ifc5Exporter` now re-parents a surviving child to its nearest surviving ancestor when its direct parent is deleted, walking up the hierarchy, and this re-parented map is now the single source the exporter consults for the emitted `children` tree. When no ancestor survives at all — the whole chain above the element is deleted, or the only route up runs through a cycle in the source hierarchy — the survivor is listed directly under the document-root node, which is emitted for that purpose even when the project itself was deleted. Either way, deleting a container never drops an undeleted element out of the exported hierarchy. The ancestor walk is bounded against cycles.

  The same inconsistency existed for the other two things that keep an entity out of an IFC5 export — the visibility filter (`visibleOnly` with `hiddenEntityIds`/`isolatedEntityIds`) and the spatial-tree filter (`onlyTreeEntities`) — because only the deletion check reached the map-building pass. Hiding an element left its uuid dangling in its still-visible parent's `children` dict; hiding a container, or isolating an element whose container is not itself isolated, left the element in `file.data` with nothing listing it as a child. All three filters now feed one `isOmitted` predicate that drives both node emission and the uuid/children/re-parenting construction, so an entity that is not emitted cannot be referenced as a child, and one that is emitted is always reachable from the document root — including via the root node itself, which is now emitted whenever filtering severed an element from every ancestor. Which entities each filter excludes is unchanged: visibility filtering remains a UI-level show/hide mechanism, separate from overlay deletion, and only the consistency of the tree it leaves behind is affected.

- [#2111](https://github.com/LTplus-AG/ifc-lite/pull/2111) [`6722e08`](https://github.com/LTplus-AG/ifc-lite/commit/6722e08b76c4cd89d8e7e1bbd06c768a36ae93ac) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `ParquetExporter` from exporting entities deleted via `MutablePropertyView.deleteEntity()` ([#2046](https://github.com/LTplus-AG/ifc-lite/issues/2046)).

  `ParquetExporter`'s table writers clone whole typed-array columns straight out of `IfcDataStore` — `Entities`, `Properties`, `Quantities`, `Relationships`, and the derived `SpatialHierarchy` — with no per-entity loop and, until now, no `MutablePropertyView` parameter to consult at all. An entity deleted via the overlay was exported anyway, and so were its properties, quantities, and relationship edges. `StepExporter`/`Ifc5Exporter` already resolved the same class of bug via `getEffectiveEntityIndex(...).isDeleted()` ([#2036](https://github.com/LTplus-AG/ifc-lite/issues/2036), [#2047](https://github.com/LTplus-AG/ifc-lite/issues/2047)).

  `ParquetExporter` now takes an optional `mutationView` as its third constructor argument — existing `new ParquetExporter(store)` callers (the README example, `tests/integration.test.ts`) are unaffected. When supplied, a deleted entity's own row is dropped from `Entities`, and every `Properties`/`Quantities`/`SpatialHierarchy` row keyed by that entity and every `Relationships` edge touching it are dropped too. This is deletion-only, and only for the entity actually deleted: unlike `StepExporter`/`Ifc5Exporter`, the column-copy shape here has no per-entity emission pass to also apply the overlay's pset/quantity/attribute _edits_, so those still export the source values verbatim; and `SpatialHierarchy` is a source-parse snapshot with no overlay-aware re-parenting, so a deleted storey/building/site can still surface as a surviving element's `StoreyId`/`BuildingId`/`SiteId` (the class of problem `Ifc5Exporter`'s re-parenting pass solved in [#2047](https://github.com/LTplus-AG/ifc-lite/issues/2047), not addressed here). Call out to `StepExporter`/`Ifc5Exporter` for full overlay-aware export in the meantime.

  **The exported Parquet is deliberately NOT referentially closed.** A deletion drops the rows that are _identified by_ or _keyed to_ the deleted entity, but surviving rows may still carry ids that no longer resolve — most visibly a surviving element's `StoreyId`/`BuildingId`/`SiteId` pointing at a deleted storey. This matches how a relational export normally behaves: the tables are a queryable projection, not a self-contained graph, and a consumer joining them must tolerate unresolved ids exactly as it must for any partial export (`exportTable('entities')` alone has never been closed either). Cascading deletions instead would silently remove elements the caller never deleted, which is a worse answer for an export format. Callers needing a closed graph should use `StepExporter`/`Ifc5Exporter`.

  No shipped surface (viewer, CLI, MCP) constructs `ParquetExporter` today, so this closes the exporter-side gap without a call-site change; a future consumer can now pass its `MutablePropertyView` and get correct output from the start.

- Updated dependencies [[`2c47277`](https://github.com/LTplus-AG/ifc-lite/commit/2c47277ee6dfbd9779eb4948d1f2e7b0ea61d00e), [`5371d7d`](https://github.com/LTplus-AG/ifc-lite/commit/5371d7def2671f6568c838879b8be058bb6247c9), [`4c739be`](https://github.com/LTplus-AG/ifc-lite/commit/4c739be2aba74ad6868b6dca51dad441c6fa9903), [`f493930`](https://github.com/LTplus-AG/ifc-lite/commit/f4939309aed136979bd5cc1f95a25c2a0ebe779f), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47), [`0ceb99a`](https://github.com/LTplus-AG/ifc-lite/commit/0ceb99a36125a2dfc8775e762d9f4f9ddb69d733), [`3c2ffa6`](https://github.com/LTplus-AG/ifc-lite/commit/3c2ffa6a1bd0a04d3d73e2ea7c0fb1a2233599a9), [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9)]:
  - @ifc-lite/geometry@3.7.0
  - @ifc-lite/mutations@1.24.1
  - @ifc-lite/data@3.2.1
  - @ifc-lite/parser@3.15.1

## 2.8.1

### Patch Changes

- [#2039](https://github.com/LTplus-AG/ifc-lite/pull/2039) [`818990b`](https://github.com/LTplus-AG/ifc-lite/commit/818990b772e3cda41a0aa5feda1263c5fe6d518c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop silently dropping IFC4X3-only element types from de-meshed and LOD0 exports ([#2032](https://github.com/LTplus-AG/ifc-lite/issues/2032)).

  Both `demesh-writer.ts` and `lod0-generator.ts` carried a private `findAttrIndex` that resolved positional attribute slots through the parser's IFC4-pinned registry. For a class that exists only in IFC4X3 — `IfcSignal`, `IfcPavement`, `IfcCourse` and the rest of the infrastructure additions — that registry returns nothing, so every attribute index came back null.

  In the de-mesh writer that meant `Representation` could not be located and the element was skipped with reason `no-representation-attribute`. In the LOD0 generator it meant `ObjectPlacement` could not be located and the element was dropped from the walk entirely, with no skip reason recorded anywhere — so an infrastructure model could lose elements from its LOD0 export with nothing in the output to say so.

  Both now resolve slots through the cross-schema union already used by `attribute-real-slots.ts` and `attribute-slot-types.ts`.

- Updated dependencies [[`c65bdbe`](https://github.com/LTplus-AG/ifc-lite/commit/c65bdbe033494e71e35e0222895fa1d017f0fd76), [`d9abe5b`](https://github.com/LTplus-AG/ifc-lite/commit/d9abe5b48eee9066ff1b21d7408350f152c9f4f1)]:
  - @ifc-lite/parser@3.14.0
  - @ifc-lite/mutations@1.23.1

## 2.8.0

### Minor Changes

- [#2036](https://github.com/LTplus-AG/ifc-lite/pull/2036) [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab) Thanks [@louistrue](https://github.com/louistrue)! - Answer exists / class / deleted from the mutation overlay first, so the saved file agrees with what the session did ([#2012](https://github.com/LTplus-AG/ifc-lite/issues/2012)).

  `StepExporter` repeatedly asked the parsed `IfcDataStore` questions the `MutablePropertyView` overlay is the authority on. The buffer answers for the file as parsed; the overlay knows what the session has since created, edited, retyped and deleted. Every pass that reached for the store produced output that disagreed with the user:

  - `visibleOnly: true` computed its reference closure from the source index alone. An overlay-created entity is not in that index and nothing in the source references it, so it could never become a root and could never be walked into: a created wall was absent from the export, with no error and no warning. This is reachable from the viewer's "export visible only" and from `export_ifc`'s `global_ids` allowlist.
  - `isTypeEntity()` read the source record's class, so a property set added to an overlay-created `IfcWallType` was emitted as an occurrence `IFCRELDEFINESBYPROPERTIES` while the type's `HasPropertySets` stayed `$`. Its already-authored `HasPropertySets` list was dropped from the rewrite for the same reason.
  - A generated property set on an overlay-created host took the file's first `IfcOwnerHistory` rather than the one the caller authored, and kept referencing one the session had cleared or deleted. Owner-history resolution now goes through the same `willBeEmitted` predicate the emit guards use, because a reference is a reference.
  - `IfcDoorStyle` and `IfcWindowStyle` were classified as occurrences. Type-object-ness is now decided from the cross-schema inheritance chain rather than a `TYPE` suffix, the same way [#2033](https://github.com/LTplus-AG/ifc-lite/issues/2033) decides it: those two are IFC2X3 `IfcTypeProduct` subtypes carrying `HasPropertySets` at slot 5 whose names do not end in `Type`, and the committed Duplex fixture has six of each. The suffix test was wrong in both directions — `IfcRelDefinesByType` ends in `TYPE` and is a relationship.
  - An explicitly cleared positional override was read as an absence. `setPositionalAttribute(id, slot, null)` is the overlay saying "nothing here", and `??` discarded that answer in favour of the creation payload, so a cleared OwnerHistory came back as the authored reference and a cleared `HasPropertySets` resurrected the list the user had removed. Both sites now ask `Map.has`.
  - A deleted entity could still make the exporter **remove** something. An edited property set is replaced wholesale, so its original id is skipped — but IFC exporters share one `IfcPropertySet` between entities, and once the host is deleted there is no replacement to take its place, leaving a surviving entity's relation pointing at a container nobody wrote. Verified against `e6516991`; the quantity path had the same hole on its own bookkeeping. `retainSharedAtoms` rescues a shared _atom_ one level down; nothing rescued the shared container.
  - A source `IfcRelDefinesByProperties` whose every related object the session deleted is now dropped, which also covers a plain delete with no property edit.

  The questions now have one place to be asked: `getEffectiveEntityIndex` folds the overlay into the complete source index and answers `get` / `has` / `typeOf` / `effectiveType` / `isDeleted` / `isOverlayCreated` / `refsOf` / `byType`. `getVisibleEntityIds` takes it as an optional fourth argument, and `collectReferencedEntityIds` / `collectStyleEntities` follow an overlay record's authored `'[#42](https://github.com/LTplus-AG/ifc-lite/issues/42)'` references where a source record would be byte-scanned. A store with no overlay, or an overlay that has queued nothing structural, takes the previous code path with no wrapper allocated.

  **Builds on [#2030](https://github.com/LTplus-AG/ifc-lite/issues/2030) rather than replacing it.** That PR's `willBeEmitted` predicate — will this id have a defining STEP line at all — is the right question for the emit sites and is kept, including its deliberate carve-out for source records under `deltaOnly` / `exportPropertiesOnly`. It is now answered by the effective index in one lookup instead of four, and its documented workaround falls away: the `getNewEntity` fallback existed because `deleteEntity` forgot an overlay-created entity instead of tombstoning it, so `isDeleted` could not answer for one. The overlay branch itself stays and is load-bearing — a _live_ overlay-created entity has no source bytes and would fail the byte-range test a source record passes.

  Every case is covered by a test that re-parses the exported STEP rather than matching the emitted string.

### Patch Changes

- [#2030](https://github.com/LTplus-AG/ifc-lite/pull/2030) [`e651699`](https://github.com/LTplus-AG/ifc-lite/commit/e651699180b791b95cbd721ad66d5f38e03eca2b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `StepExporter` emitting a dangling `IFCRELDEFINESBYPROPERTIES` (or a type entity's rewritten `HasPropertySets`) that references an entity with no defining line in the output.

  Editing a property or quantity on an entity, then making that entity disappear from the export by any of three routes, used to leave the reference behind:

  - **Deleting the entity.** The entity-emission loop already skipped a deleted entity's own line, but the pset/qset generation loops didn't consult tombstones, so they still emitted a relation pointing at nothing.
  - **Creating an entity in the overlay, then deleting it.** `deleteEntity` forgets a newly-created entity instead of tombstoning it, so a tombstone check alone can't catch this case — the entity was never tombstoned, it just no longer exists.
  - **Hiding the entity under a `visibleOnly` export.** The visibility filter drops the entity's own line, but the pset/qset generation loops ignored the visible-entity closure entirely.

  All four places that generate a property or quantity set entity, or rewrite a type entity's `HasPropertySets` attribute, now share one check — "will this entity id have a defining line in the output at all" — instead of three separate special cases that each covered only one route.

  This makes the export internally consistent: it no longer writes a relation with a dangling reference. It does not make a hidden or deleted entity's edits survive export, and an entity created in the overlay and then hidden under `visibleOnly` is still dropped from the output (a separate, pre-existing gap).

- [#2024](https://github.com/LTplus-AG/ifc-lite/pull/2024) [`63905dc`](https://github.com/LTplus-AG/ifc-lite/commit/63905dc3993ad227500a0f68c406276c909eb6f5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed the remaining `GeometryProcessor` WASM handle leaks tracked in issue [#1959](https://github.com/LTplus-AG/ifc-lite/issues/1959), beyond the viewer P0 sites fixed separately. Each site now frees its handle in a `try/finally` covering every early-return and throw path, not just the happy path:

  - `@ifc-lite/mcp`: `clash_check` / `clash_matrix`'s model meshing (long-lived MCP server process, one handle per never-before-clashed model).
  - `@ifc-lite/export`: `generateLod1`'s primary and fallback processors, including the forced-meshing-failure fallback path.
  - `@ifc-lite/cli`: `diagnose-geometry`, `extract-entities --detect`, and `gym`'s lazily-created clash-channel processor — all reachable more than once per process from a long-lived host (a test harness, a REPL session) even though each is a one-shot CLI command in normal use.
  - `create-ifc-lite`: the generated React + WebGPU template's mount effect now disposes its `GeometryProcessor` on both the mid-init cancellation path and on unmount, so scaffolded projects don't inherit the leak.

  `apps/viewer/src/hooks/useIfcLoader.ts` is intentionally untouched: its processor's WASM handle is shared with `IfcParser.parseColumnar` via `getApi()`, and disposal there needs a design decision (owned-and-reused vs. freed-per-call) that has not been made yet.

- [#2011](https://github.com/LTplus-AG/ifc-lite/pull/2011) [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841) Thanks [@louistrue](https://github.com/louistrue)! - Fix `StepExporter` silently dropping attribute edits made after an entity was created through the mutation overlay ([#2006](https://github.com/LTplus-AG/ifc-lite/issues/2006)).

  `getAttributeMutationsByEntity()` / `getPositionalMutationsForEntity()` were applied only inside the source-iteration loop, which walks the parsed buffer. An entity created via `entity_create` / `store.addEntity()` has no source record, so the new-entities pass wrote it from its authored creation payload alone: create a wall, set its `Name`, save, and the file said `'untitled'` with no error and no warning. The overlay-created line now takes the same named-attribute and positional overrides the source path applies, resolved against the effective class so a retype and an attribute edit compose.

  Overlay-created records PAD, which the source-buffer path deliberately does not: `entity_create` takes whatever positional list the caller passes, so a wall authored with three arguments still has a real `Tag` slot at index 7, and dropping that edit is the same data loss. Named and positional overrides share one padding rule and grow the record to the class's full declared arity, so an edited record is never emitted with fewer arguments than its class declares — a truncated record parses here but a schema-validating consumer rejects it. An index past the declared layout is not a slot and still cannot grow the record. On a source line a short argument list means a different schema rather than a partial authoring payload, so nothing there is padded.

  Two further fixes on the same call path, each of which applied to existing entities read from the source buffer as well as to created ones:

  - Named attributes now resolve through `getAttributeNamesAcrossSchemas` instead of the parser's IFC4-pinned registry. An IFC4X3-only class (`IfcCourse`, `IfcRoad`, `IfcBridge`, `IfcFacility`, …) resolved no slots under the pin, so every named edit on one was discarded. Measured identical — same names, same order — for all 755 pinned classes that declare attributes, so no IFC4 export changes behaviour.
  - A named edit is now serialized from the slot's DECLARED type rather than inferred from the token it replaces. Inference has nothing to read when the slot holds `$`, and it failed in both directions: an ENUMERATION came out quoted (`'USERDEFINED'`, not `.USERDEFINED.`), and a text value that merely looked like a token was emitted as one, so a `Tag` or `Name` of `[#12](https://github.com/LTplus-AG/ifc-lite/issues/12)` became an entity reference and `.FOO.` an enumeration. Both write a schema-invalid record rather than a wrong value, and a room or tag literally named `[#12](https://github.com/LTplus-AG/ifc-lite/issues/12)` is ordinary on a real project. On a class the IFC4 pin does not carry, declared types for inherited slots come from the nearest ancestor it does carry, matched by attribute NAME (`IfcRoad.CompositionType` → `IfcElementCompositionEnum`), and alias names are canonicalized so the stratum leaves resolve like `IfcGeotechnicalStratum`.
  - Enumeration tokens are checked for lexical validity before being written. A value carrying a comma, parenthesis, semicolon, space or quote is not a token at all: `.A,B.` re-parses as TWO arguments and shifts every following slot, and `.O'BRIEN.` opens a string literal that runs past the end of the record. Such a value falls back to a quoted string with a warning — the record keeps its arity and the user keeps their text — rather than being dropped or throwing. Domain validity (is `.FOO.` a legal member of this enum) is still deliberately not checked here.

  Also stops counting an overlay-created entity as both new and modified, which made the header provenance claim two affected entities for one created-then-renamed wall. All three counting sites an overlay-created id can reach are guarded — attributes, properties and quantities — not just the first.

- Updated dependencies [[`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`263c3ef`](https://github.com/LTplus-AG/ifc-lite/commit/263c3efba5baf503f192700ba7f70ce08a1dafc8), [`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841)]:
  - @ifc-lite/geometry@3.6.0
  - @ifc-lite/parser@3.13.0
  - @ifc-lite/data@3.2.0
  - @ifc-lite/mutations@1.23.0

## 2.7.1

### Patch Changes

- [#1966](https://github.com/LTplus-AG/ifc-lite/pull/1966) [`80051a5`](https://github.com/LTplus-AG/ifc-lite/commit/80051a51868b7343c4c3e08e335c0d5bdf900424) Thanks [@louistrue](https://github.com/louistrue)! - Fix undone attribute edits being resurrected on STEP export ([#1957](https://github.com/LTplus-AG/ifc-lite/issues/1957)).

  `StepExporter` reconstructed attribute values by replaying `MutablePropertyView.getMutations()` — the append-only mutation history. Undo applies its reverse edit with `skipHistory: true`, so a superseded `UPDATE_ATTRIBUTE` record keeps its stale `newValue` forever and the exporter baked the pre-undo value into the output. The editor showed the reverted value; the file did not. Silent, with no error and nothing in the output signalling it, and directional: it restored data the user had explicitly reverted.

  The exporter now reads attribute values from the overlay via the new `MutablePropertyView.getAttributeMutationsByEntity()`, which returns the current state — an undone edit has had its overlay entry reset to the pre-edit value, or removed outright when the attribute was newly set. This makes attributes consistent with every other overlay-backed path in the exporter: property sets (`getForEntity`), quantities (`getQuantitiesForEntity`), positional attributes (`getPositionalMutationsForEntity`) and retypes (`getEntityTypeMutation`) already read current state, so attributes were the sole outlier rather than an instance of a general pattern.

  **Scope.** Only the attribute path was affected. Property and quantity edits take their _values_ from the overlay and use the history only to decide which pset names to re-emit, so an undone property edit was already re-emitted with its correct current value. Georeferencing edits reach the exporter through `ExportOptions.georefMutations`, not through the view, and are untouched.

  `getAttributeMutationsByEntity()` and the existing `getAttributeMutationsForEntity()` are both backed by a new entityId-keyed secondary index, mirroring the one already used for property and quantity mutations. That also removes a full-map `startsWith` scan from the per-entity accessor, which the properties panel calls on every selection.

  No migration: the overlay and the history are both in-process state, and any edit that was not undone exports exactly as before.

- Updated dependencies [[`80051a5`](https://github.com/LTplus-AG/ifc-lite/commit/80051a51868b7343c4c3e08e335c0d5bdf900424), [`0571583`](https://github.com/LTplus-AG/ifc-lite/commit/05715834ce94a1f8e5dc20d6a60b7468190c2e88)]:
  - @ifc-lite/mutations@1.22.0
  - @ifc-lite/parser@3.12.0

## 2.7.0

### Minor Changes

- [#1887](https://github.com/LTplus-AG/ifc-lite/pull/1887) [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661) Thanks [@louistrue](https://github.com/louistrue)! - `StepExportOptions.guidRandom` seeds the GlobalIds `StepExporter` synthesizes at export time - the `IfcPropertySet` / `IfcElementQuantity` roots it regenerates for mutated or overlay-created property and quantity sets, their `IfcRelDefinesByProperties` links, and any `IFCPROXY` placeholder minted by schema conversion (`convertStepLine` gained a matching optional `random` argument). Without it those four roots came from the platform CSPRNG, so a seeded in-store build that used `addPropertySet` / `addQuantitySet` still exported different bytes on every run. `StepExportOptions.timeStamp` additionally pins the STEP header `FILE_NAME` instant, so a fully seeded export is byte-identical run to run. Both are optional; omitting them keeps the previous random / wall-clock behaviour exactly.

### Patch Changes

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

- [#1850](https://github.com/LTplus-AG/ifc-lite/pull/1850) [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc) Thanks [@louistrue](https://github.com/louistrue)! - Type-qualify SELECT-typed and IfcValue-family STEP attributes on export. A
  defined-type SELECT member (a boolean in an `IfcTranslationalStiffnessSelect`
  slot, a length in `IfcSizeSelect`) now serializes as the ISO 10303-21 required
  `IFCBOOLEAN(.T.)` / `IFCLENGTHMEASURE(3.)` rather than a bare `.T.` / `3` that
  strict validators reject and that loses the member type on round-trip. The
  exporter auto-qualifies unambiguous slots from the schema registry with no
  caller change; a new write-only `{ typed: { type, value } }` marker on
  `IfcAttributeValue` pins the type for ambiguous selects and the `IfcValue`
  family (`NominalValue`, quantity values) and subsumes `{ real }`. Completes the
  `setPositionalAttribute` / `addEntity` follow-up to [#1839](https://github.com/LTplus-AG/ifc-lite/issues/1839).
- Updated dependencies [[`382fa7c`](https://github.com/LTplus-AG/ifc-lite/commit/382fa7cf97c04bad07963e25052cbaeb6c2ba7e3), [`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`8799484`](https://github.com/LTplus-AG/ifc-lite/commit/87994844a5edb66404fa12b0719c89f5ec026c4d), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336), [`3dc3eb5`](https://github.com/LTplus-AG/ifc-lite/commit/3dc3eb56bd372ddd0e317347db1cad888dffd609)]:
  - @ifc-lite/encoding@1.15.0
  - @ifc-lite/data@3.0.0
  - @ifc-lite/parser@3.11.0
  - @ifc-lite/mutations@1.21.1
  - @ifc-lite/geometry@3.5.0

## 2.6.0

### Minor Changes

- [#1769](https://github.com/LTplus-AG/ifc-lite/pull/1769) [`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Demesher: selective per-element mesh simplification with lightweight IFC re-export ([#1767](https://github.com/LTplus-AG/ifc-lite/issues/1767)). `@ifc-lite/export` gains `DemeshSession` — pick elements (usually the heaviest, see `heaviest(n)`), escalate simplification one level per `simplify()` call (levels 1-4 = internal-cavity removal + vertex-clustering decimation at target ratios 0.5/0.25/0.10/0.03, level 5 = bounding-box collapse) with render-ready replacement meshes for live scene updates, then export a lighter IFC separately via `exportIfc()`, which authors `IfcTriangulatedFaceSet` geometry and prunes the replaced representation subgraphs (IFC2X3 input auto-upconverts to IFC4). Also exported: `applySimplifiedGeometry` and the supporting types.

  `@ifc-lite/geometry` gains `GeometryProcessor.simplifyMeshes()` backed by the new wasm `simplifyMeshes` API (`SimplifiedMeshes`). `@ifc-lite/cli` gains `ifc-lite simplify <file.ifc> --level 1..5 [--ids ...] --out light.ifc [--json]` for dev/testing. `@ifc-lite/data` / `@ifc-lite/mutations` widen `IfcAttributeValue` with a write-only `{ real: number }` marker (serialized by `stepReal()` in `@ifc-lite/export`) so tessellation coordinates always carry a decimal point.

### Patch Changes

- [#1791](https://github.com/LTplus-AG/ifc-lite/pull/1791) [`37224e8`](https://github.com/LTplus-AG/ifc-lite/commit/37224e8cd852d246cf463622cd612a38e0cf6e27) Thanks [@louistrue](https://github.com/louistrue)! - Demesher follow-ups: `applySimplifiedGeometry` now replaces a repeated express id once and skips duplicates with a `duplicate-id` reason (a second overlay chain would be orphaned bloat); the prune mark-and-sweep moved to its own module (`demesh-prune.ts`); documented the complete-`entityIndex.byId` requirement and the triangle-count-vs-bytes expectation for `ifc-lite simplify`.

- Updated dependencies [[`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`90522d2`](https://github.com/LTplus-AG/ifc-lite/commit/90522d218d5a9c4df0760349b5bfc60916a23f8f), [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72), [`05c8bdf`](https://github.com/LTplus-AG/ifc-lite/commit/05c8bdf348c5afae8978293cd324d45104e24940), [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90), [`502bdbf`](https://github.com/LTplus-AG/ifc-lite/commit/502bdbf5c4c4c86999f4e662b71ee5b0b16307ae), [`6102a22`](https://github.com/LTplus-AG/ifc-lite/commit/6102a222a6a71afcdab89855f1dcfa9437d3994f)]:
  - @ifc-lite/geometry@3.3.0
  - @ifc-lite/data@2.7.0
  - @ifc-lite/mutations@1.21.0
  - @ifc-lite/parser@3.10.0

## 2.5.3

### Patch Changes

- [#1772](https://github.com/LTplus-AG/ifc-lite/pull/1772) [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7) Thanks [@louistrue](https://github.com/louistrue)! - Fix STEP REAL serialization and string-attribute quoting.

  `toStepReal` / `serializePropertyValue` (export) and `serializeValue` (data) appended a bare `.` to JavaScript's exponent notation, emitting invalid ISO-10303-21 literals (`5e-8` -> `5e-8.`, `1e21` -> `1e+21.`) and leaving a nonconforming lowercase `e` (`1.5e-7`). A single shared `formatStepReal` helper now performs the mantissa/`E` rewrite (`5.E-8`, `1.E+21`, `1.5E-7`), and `toStepRealScaled` reuses it.

  `serializeAttributeValue` (export) now always emits a quoted+escaped STEP string when the edited attribute's source token is a quoted string, so user free-text like `[#12](https://github.com/LTplus-AG/ifc-lite/issues/12)`, `$`, `*`, or `.FOO.` can no longer be reinterpreted as an entity reference, null/derived marker, or enum.

- Updated dependencies [[`7ef3622`](https://github.com/LTplus-AG/ifc-lite/commit/7ef36225d863ec64dfb254cf0767d4ab9d034849), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`0d400ed`](https://github.com/LTplus-AG/ifc-lite/commit/0d400edd61a71108c2affd0923fb561affbfe9fe), [`564a800`](https://github.com/LTplus-AG/ifc-lite/commit/564a800e997322d863aac84127497ef4f8310ac3), [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7), [`a42b8a9`](https://github.com/LTplus-AG/ifc-lite/commit/a42b8a9cfc559781575dde893b2116a5dc493732)]:
  - @ifc-lite/parser@3.9.1
  - @ifc-lite/data@2.6.0
  - @ifc-lite/encoding@1.14.11
  - @ifc-lite/geometry@3.2.1

## 2.5.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- Updated dependencies [[`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`26de705`](https://github.com/LTplus-AG/ifc-lite/commit/26de705b8608b9cd75e90411288c7ada96b3352b), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/data@2.5.2
  - @ifc-lite/encoding@1.14.10
  - @ifc-lite/geometry@3.1.4
  - @ifc-lite/mutations@1.18.1
  - @ifc-lite/parser@3.8.2

## 2.5.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39)]:
  - @ifc-lite/data@2.5.1
  - @ifc-lite/encoding@1.14.9
  - @ifc-lite/parser@3.8.1

## 2.5.0

### Minor Changes

- [#1558](https://github.com/LTplus-AG/ifc-lite/pull/1558) [`47bde10`](https://github.com/LTplus-AG/ifc-lite/commit/47bde10dcacddf8f99e1e6b2bf036c78c192c5ff) Thanks [@louistrue](https://github.com/louistrue)! - Add `MergedExporter.exportBlobAsync` (and its `MergeBlobExportResult` type): assembles the merged STEP file as an off-heap multi-part `Blob` instead of one contiguous `Uint8Array`, so the largest STEP output ifc-lite produces (every federated model concatenated) never materialises as a single buffer on the JS heap. The viewer's merged-export download now uses it, handing the Blob straight to the download path with no copy. Byte content is identical to `exportAsync`. Also rewrites the internal `assembleStepBytes` (used by `StepExporter`/`MergedExporter`) as a two-pass single-allocation assembler (`TextEncoder.encodeInto`) instead of retaining a persistent `Uint8Array[]` of every encoded entity; output is byte-identical, verified against the previous implementation on a multi-byte UTF-8 corpus.

### Patch Changes

- [#1562](https://github.com/LTplus-AG/ifc-lite/pull/1562) [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db) Thanks [@louistrue](https://github.com/louistrue)! - Weld per-face-duplicated faceted-brep vertices at the mesh SOURCE instead of per export. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicates every shared corner once per incident face (~3-6x). That collapse now happens once, at the single per-element mesh funnel (`build_mesh_data` in `produce_element_meshes`), so every element -- render, GLB/OBJ export, and analysis -- arrives welded in its `MeshData`, and the previously separate per-export welds (from-bytes `to_yup` and the viewer's from-meshes GLB path) are removed as redundant. The weld keys on the exact position plus a quantized normal, so creases (a cube corner shared by three faces with distinct normals) stay split and flat/crease shading is preserved; world triangles, winding, and the world AABB are unchanged. It is deterministic and byte-identical cross-arch (native == wasm32, positions and topology identical, only the documented libm-trig normals differ), and closes the volume/watertightness gap for non-voided faceted breps on the render path (voided elements already welded via the coplanar-facet pass). The mesh-output determinism manifests are re-pinned for the one affected battery element (the round column [#500](https://github.com/LTplus-AG/ifc-lite/issues/500), an extruded circular profile: 216 -> 144 vertices, triangle count unchanged).

- Updated dependencies [[`0762522`](https://github.com/LTplus-AG/ifc-lite/commit/076252241ec4201462f7fcf0555c83606de5fecd), [`d7a3205`](https://github.com/LTplus-AG/ifc-lite/commit/d7a3205524e023f936b29ee1bc113d1d10e3b0b1), [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db), [`b157b48`](https://github.com/LTplus-AG/ifc-lite/commit/b157b4841bfa795f8a937a9be20c21b645757fbe)]:
  - @ifc-lite/geometry@3.1.0
  - @ifc-lite/parser@3.6.0

## 2.4.1

### Patch Changes

- [#1553](https://github.com/LTplus-AG/ifc-lite/pull/1553) [`369ee9b`](https://github.com/LTplus-AG/ifc-lite/commit/369ee9b680309ca70c569b3f26bd07acfb83c19d) Thanks [@louistrue](https://github.com/louistrue)! - Shrink GLB exports by welding per-face-duplicated vertices. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicated every shared corner once per incident face (~3-6x) -- the direct cause of the ~8x-larger GLBs seen on structural (faceted-brep-heavy) models versus reference extractors. Exports now collapse vertices that share an identical position and coinciding normal at the single glTF write funnel, then remap indices. World triangles, the world AABB, and flat/crease shading are preserved exactly (creases keep distinct normals and stay split); the weld is deterministic and cross-arch, applies to every GLB path (in-memory, streaming, bounded, and the viewer's from-meshes export), and leaves `process_geometry` output and the mesh-output determinism manifests untouched.

- Updated dependencies [[`369ee9b`](https://github.com/LTplus-AG/ifc-lite/commit/369ee9b680309ca70c569b3f26bd07acfb83c19d)]:
  - @ifc-lite/geometry@3.0.3

## 2.4.0

### Minor Changes

- [#1481](https://github.com/LTplus-AG/ifc-lite/pull/1481) [`204cab4`](https://github.com/LTplus-AG/ifc-lite/commit/204cab48f8e3b6326a8005628ed5b7174d9d694c) Thanks [@louistrue](https://github.com/louistrue)! - feat(export): add `unitReconciliation: 'normalize'` merge mode

  `MergedExporter` can now rescale a model whose length unit differs from the first
  model's into the primary unit, so a mixed-unit merge produces one ordinary
  single-unit `IfcProject` with one `IfcUnitAssignment` (opens correctly everywhere,
  BIM Vision included) instead of a multi-project federation.

  - Every length-valued datum is rescaled: all `IfcCartesianPoint` /
    `IfcCartesianPointList` coordinates, scalar lengths (extrusion depths, profile
    dimensions, radii, thicknesses, `IfcVector.Magnitude`, CSG primitive sizes,
    `IfcBuildingStorey.Elevation`, `IfcSite.RefElevation`), `IfcLengthMeasure`
    property values, and `IfcQuantityLength`. Which attributes are length-valued is
    derived from the IFC schema registry, not hand-rolled.
  - Areas and volumes are converted by their own declared `AREAUNIT`/`VOLUMEUNIT`
    ratio (not the length factor squared/cubed), so a model with millimetre lengths
    but square-/cubic-metre quantities (the common authoring-tool default) is not
    corrupted.
  - Angles, direction ratios, counts, unit definitions and georeferencing offsets
    are left untouched. `MergeExportResult.stats.normalizedModelCount` reports how
    many models were rescaled, and advisories are surfaced for schemas the length
    registry does not fully cover (IFC4X3) and for georeferenced models.

  The CLI `merge` command gains a `--unit-reconciliation <auto|normalize|assume-shared>`
  flag, and the viewer's merged export adds a "Mixed units" selector.

- [#1484](https://github.com/LTplus-AG/ifc-lite/pull/1484) [`a48abac`](https://github.com/LTplus-AG/ifc-lite/commit/a48abacfacdf226702f2454859afe9abe018e029) Thanks [@Blogbotana](https://github.com/Blogbotana)! - feat(export): configurable spatial merge matching in `MergedExporter`

  `MergedExporter` unifies `IfcSite`/`IfcBuilding`/`IfcBuildingStorey` across
  merged models with a single fixed heuristic today. It now accepts explicit
  matching strategies, mirroring IfcOpenShell/BlenderBIM's "Merge Projects"
  recipe:

  - `mergeSites?: 'single' | 'by-name'` — `'single'` ignores Name and unifies
    iff each model contributes exactly one `IfcSite`; `'by-name'` matches only
    same-name (case-insensitive) sites, with no single-instance fallback.
  - `mergeBuildings?: 'single' | 'by-name'` — same strategy, for `IfcBuilding`.
  - `mergeStoreys?: 'by-name' | 'by-elevation' | 'by-name-then-elevation'` —
    `'by-name'`/`'by-elevation'` match on exactly one criterion with no
    fallback; `'by-name-then-elevation'` is the pre-existing combined heuristic
    made explicit.

  All three options are optional and, when omitted, preserve today's exact
  default behavior (name match, else single-instance fallback for site/building;
  name-then-elevation for storeys) — purely additive, no default behavior change.

  One edge-case hardening applies in every mode, including the default: when two
  sites (or buildings) in the same secondary model would match the same
  first-model target (e.g. identical names), only the first claims it and the
  second is kept as its own root instead of being silently collapsed onto the
  same target. This brings site/building matching to parity with the
  pre-existing storey behavior.

  The CLI `merge` command gains matching `--merge-sites` / `--merge-buildings` /
  `--merge-storeys` flags.

### Patch Changes

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229), [`a46dcdf`](https://github.com/LTplus-AG/ifc-lite/commit/a46dcdf68d05e8cdec4199167647f2dfa3c62cb6), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/geometry@3.0.0
  - @ifc-lite/data@2.3.0
  - @ifc-lite/encoding@1.14.8
  - @ifc-lite/parser@3.5.2

## 2.3.0

### Minor Changes

- 24e1648: Make the Rust-backed exporters reliable on large and degenerate inputs.

  Remove the ~512 MB input cap on GLB/glTF (and the sibling OBJ, CSV, JSON, JSON-LD,
  STEP, IFCX, HBJSON exporters). They decoded the entire input IFC byte buffer into a
  single JS string via `safeUtf8Decode` before crossing into WASM, where the binding
  immediately turned it back into bytes (`content.as_bytes()`). For an input over V8's
  `0x1fffffe8` (~512 MB) string ceiling that decode threw "Cannot create a string longer
  than 0x1fffffe8 characters", so files in the 0.5 GB+ range failed before any geometry
  ran. The boundary now passes the raw `Uint8Array`/`&[u8]` straight through (matching the
  existing `exportMerged` path), which removes the cap, drops a redundant full-buffer copy
  and a UTF-8 re-encode, and is byte-faithful for non-UTF-8 input.

  Scope: this lifts the cap on the INPUT side for all exporters. GLB returns a
  `Uint8Array`, so its output also escapes the V8 ceiling; the string-returning
  exporters (OBJ/CSV/JSON/JSON-LD/STEP/IFCX/HBJSON) still cap their serialized OUTPUT
  at the same ~512 MB string limit. In-browser, the wasm32 linear-memory heap (not the
  string cap) is the practical ceiling for the very largest models.

  Fail loud on an empty GLB export. A malformed-but-parseable model (or a filter whose
  matched entities carry no triangulated geometry) produced a structurally valid GLB with
  zero meshes, which the CLI and MCP tools wrote to disk and reported as success. Both now
  reject a zero-mesh GLB with a clear error (new `countGlbMeshes` helper in
  `@ifc-lite/export`).

  Guard the GLB assembler against the glTF 32-bit buffer limit. The assembler cast every
  buffer offset and byteLength `as u32`; past 4 GiB those casts silently wrapped (release
  builds disable overflow checks) and emitted a corrupt GLB. It now sums the binary buffer
  length in `usize` and asserts the 4 GiB ceiling with a clear message instead of wrapping.

### Patch Changes

- 775e479: Fix IFC2X3 → IFC4/IFC4X3 schema conversion producing invalid entities. The converter trimmed
  trailing attributes when downgrading but never **padded** the new trailing attributes that
  newer schemas added (e.g. `PredefinedType` on `IfcWall` / `IfcBeam` / `IfcOpeningElement` /
  `IfcFastener` / …, the IfcDoor/IfcWindow additions, `IfcMaterial.Category`, etc.). Upgraded
  entities were left a positional attribute short and rejected by strict readers (e.g. BIM
  Vision). Padding is driven by the generated buildingSMART attribute tables (`@ifc-lite/data`),
  scoped to upconversion so the downconversion trim path is untouched.

  Padding is applied **only when the source attribute name-list is a strict prefix of the
  target's** (i.e. the newer schema merely appended attributes). Many entities insert/reorder
  attributes mid-list — e.g. `IfcMaterialProperties` (`[Material]` → `[Name, Description,
Properties, Material]`), `IfcApproval`, `IfcTask` — where blindly appending `$` would shift
  values into the wrong, type-invalid slots; those are left untouched. All headline targets
  (`IfcWall`/`Beam`/`Column`/`Member`/`Plate`/`OpeningElement`/`Door`/`Window`/`Fastener`/
  `MechanicalFastener`/`Grid`, `IfcMaterial`) are prefix-safe, so the intended fix is preserved.

  Also tolerate whitespace after `=` in `convertStepLine` (e.g. Tekla's `#34498= IFCWALL(...)`);
  such lines previously failed the entity-line regex and passed through **unconverted**, so
  neither type renames nor attribute adjustment applied. Validated end-to-end with ifcopenshell:
  a federated IFC2X3 + IFC4X3 → IFC4 export went from 2556 "Invalid attribute value" errors to 0
  (remaining issues are pre-existing source-data defects). ([#1416](https://github.com/LTplus-AG/ifc-lite/issues/1416))

- Updated dependencies [e6bd2dd]
- Updated dependencies [24e1648]
- Updated dependencies [f9f0784]
- Updated dependencies [7c45192]
- Updated dependencies [6eb46f1]
- Updated dependencies [4f76955]
- Updated dependencies [909c1b0]
- Updated dependencies [3f25a72]
  - @ifc-lite/geometry@2.13.0

## 2.2.0

### Minor Changes

- [#1407](https://github.com/LTplus-AG/ifc-lite/pull/1407) [`6af9dc2`](https://github.com/LTplus-AG/ifc-lite/commit/6af9dc26f97f87237c27ae502c127e6170a80d64) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Apply pending edits in merged (federated) export. `MergeModelInput` gains an optional
  `mutationView`; `MergedExporter.exportAsync` now bakes each model's edits (attribute /
  property / quantity / retype / positional mutations and overlay-created entities) into its
  source via `StepExporter` before merging, so federated export round-trips edits exactly like
  single-model export. Previously the merged path read raw source bytes and silently dropped
  every mutation — only single-model export reflected edits ([#1406](https://github.com/LTplus-AG/ifc-lite/issues/1406)).

  Models without pending edits pass through unchanged (no export/parse cost). The synchronous
  `MergedExporter.export()` throws if a model carries pending edits, since baking needs the
  async parser. The viewer's "Merged (All Models)" export now passes each model's mutation view
  (gated by the Apply Mutations toggle).

  `MutablePropertyView` gains `hasPendingChanges()`, which reports the current overlay footprint
  (what the exporter would bake) rather than the append-only mutation history; the merged
  exporter uses it to decide whether to re-bake a model.

### Patch Changes

- Updated dependencies [[`6af9dc2`](https://github.com/LTplus-AG/ifc-lite/commit/6af9dc26f97f87237c27ae502c127e6170a80d64)]:
  - @ifc-lite/mutations@1.17.0

## 2.1.1

### Patch Changes

- [#1415](https://github.com/LTplus-AG/ifc-lite/pull/1415) [`829b208`](https://github.com/LTplus-AG/ifc-lite/commit/829b208735ef05f36c0bd3fc9ba802cc12cfcabb) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Stop dropping shared property atoms when a property is edited. Editing a property replaces its
  property set and skips that set's member atoms wholesale; because exporters deduplicate shared
  `Pset_*Common` atoms (e.g. one `IsExternal` `IfcPropertySingleValue` referenced by dozens of
  psets), this orphaned every other pset referencing the atom, leaving dangling `#id` references —
  an invalid IFC that strict readers (e.g. BIM Vision) refuse to open. `StepExporter` now retains
  any atom still referenced by a surviving property set / element quantity; the edited pset still
  emits its replacement with the new value while shared atoms stay for the psets that keep their
  original. Fixes both single-model and merged export (the merged exporter bakes through
  `StepExporter`). ([#1413](https://github.com/LTplus-AG/ifc-lite/issues/1413))

  Also stamp generated `IfcPropertySet` / `IfcRelDefinesByProperties` / `IfcElementQuantity`
  entities (emitted when a property/quantity is edited) with an existing `IfcOwnerHistory`
  instead of `$`. OwnerHistory is optional in IFC4 but **mandatory** in IFC2X3, so the previous
  `$` produced an invalid IFC2X3 file that strict readers (e.g. BIM Vision) reject. The exporter
  now reuses the model's owner history (falling back to `$` only when the file has none).

- Updated dependencies [[`8a4ce69`](https://github.com/LTplus-AG/ifc-lite/commit/8a4ce694ea1d8c1b0f25310f8a1addb3ff649f14)]:
  - @ifc-lite/parser@3.5.0

## 2.1.0

### Minor Changes

- [#1392](https://github.com/LTplus-AG/ifc-lite/pull/1392) [`d38ee2f`](https://github.com/LTplus-AG/ifc-lite/commit/d38ee2fb2e8003503600df261b0fd9aa1f279a4e) Thanks [@louistrue](https://github.com/louistrue)! - Make `MergedExporter` unit-aware so federating models with different length units no longer mis-scales geometry, and reconcile shared GlobalIds instead of emitting duplicates ([#1332](https://github.com/LTplus-AG/ifc-lite/issues/1332)).

  Previously the merge folded every model into the first model's `IfcProject` and deduplicated its `IfcUnitAssignment`, so a second model's raw coordinates were silently reinterpreted under the first model's unit (e.g. a metre model read as feet, ≈3.28x off). Models that reused the same `GlobalId` for `IfcSite`/`IfcBuilding`/`IfcBuildingStorey` or products also produced duplicate-entity errors in strict viewers.

  Now:

  - A model that shares the first model's length unit is unified as before (single project, spatial structure and infrastructure deduplicated).
  - A model with a different length unit is **federated**: it keeps its own `IfcProject`, `IfcUnitAssignment` and representation contexts, so its coordinates stay correctly scaled. The output then contains more than one `IfcProject` only when units actually differ — an intentional, flagged relaxation of the `IfcSingleProjectInstance` rule that is strictly better than the previous silent mis-scale.
  - GlobalIds are reconciled, not blindly duplicated: a non-relationship rooted entity repeating a GlobalId already emitted **in the same unit space** is unified to the one instance. Otherwise it is kept and re-stamped with a fresh deterministic GlobalId — this preserves objectified relationships (`IfcRel*`), whose membership can differ even when the GlobalId matches, and prevents a unit-compatible model from being unified onto a federated (different-unit) instance.
  - Resource entities whose Name is coincidentally a 22-character GlobalId-charset string (properties, quantities, materials, styles, …) are no longer mistaken for rooted entities, so their values and names are never dropped or overwritten.

  The model's unit scale is read from `dataStore.lengthUnitScale` automatically. New `MergeModelInput.lengthUnitScale` lets callers override it, and a new `MergeExportOptions.unitReconciliation: 'auto' | 'assume-shared'` option (default `'auto'`) can force the pre-1332 single-project behaviour when the caller has already normalised units. `MergeExportResult.stats` now also reports `federatedModelCount` and `warnings` (the latter flags the multi-`IfcProject` conformance trade-off); the CLI `merge` command prints these warnings.

## 2.0.0

### Major Changes

- [#1242](https://github.com/LTplus-AG/ifc-lite/pull/1242) [`fec82b9`](https://github.com/LTplus-AG/ifc-lite/commit/fec82b9f3eea3655f92413fce82387ddce2f9722) Thanks [@louistrue](https://github.com/louistrue)! - Add Rust-backed domain-format exporters. The new `ifc-lite-export` crate is the
  source of truth for Wavefront OBJ, glTF/GLB, CSV, JSON and JSON-LD (plus a
  native-only ara3d BOS/Parquet path). They are exposed via wasm
  (`exportObj`/`exportGlb`/`exportCsv`/`exportJson`/`exportJsonld`) and
  reachable from TypeScript through `GeometryProcessor.export*` and
  `IfcLiteBridge.export*`. Geometry exporters fold per-mesh RTC origin correctly (glTF
  emits it as a node translation, keeping f32 vertex precision at georef scale).

  STEP export also supports schema conversion (`IFC2X3`/`IFC4`/`IFC4X3`/`IFC5` entity-type
  renames + attribute trimming) and a mutation bridge — `exportStep` takes a `mutations_json`
  payload (`MutablePropertyView` attribute edits + property-set synthesis: new
  `IfcPropertySingleValue`/`IfcPropertySet`/`IfcRelDefinesByProperties` entities). New Rust exporters:
  **IFC5/IFCX** (`exportIfcx` — USD-style node graph: spatial hierarchy + classes + known
  IFC5 properties) and **Merged** (`exportMerged` — combine several models into one STEP,
  id-offset + project unification).

  The CLI `export` command gains `--format obj|gltf|glb|jsonld|step|ifcx` (Rust-backed;
  `--type`/`--storey`/`--where`/`--limit` act as the isolation set — for `step` the forward
  `#`-reference closure is added so a filtered export never dangles a reference; `--schema`
  converts entity types). The MCP `export_glb` tool is unstubbed, `export_ifcx` is unstubbed,
  and a new `export_obj` tool is added (all honour an optional `type` filter).

  Also makes the wasm geometry engine usable under Node: `IfcLiteBridge.init()` now reads
  the `.wasm` bytes itself when running in Node (whose `fetch()` cannot load `file://`),
  strictly Node-gated so the browser/worker path is unchanged. This additionally fixes
  headless `clash`/geometry commands that previously failed to initialize wasm in Node.

  The viewer's GLB export now assembles the binary in Rust over the meshes it already
  holds (`GeometryProcessor.exportGlbFromMeshes`, wasm `exportGlbFromMeshes`) instead of the
  TypeScript GLTFExporter — no re-meshing, and the per-element RTC origin rides a glTF node
  translation so georef-scale models keep vertex precision.

  **BREAKING (`@ifc-lite/export`):** `GLTFExporter`, `JSONLDExporter`, and `CSVExporter`
  (+ their option types) are removed — glTF/GLB, JSON-LD, and CSV are now produced in Rust. Use
  `GeometryProcessor.exportGlb` / `exportGlbFromMeshes`, `exportJsonld`, and
  `exportCsv(bytes, mode, …)` (mode ∈ `entities`|`properties`|`quantities`|`spatial`). All in-repo
  callers (viewer GLB / command-palette / mobile / location-map / main-toolbar CSV exports, LOD1
  generator) are migrated; the Rust CSV gained the spatial-hierarchy mode to match.

### Patch Changes

- Updated dependencies [[`fec82b9`](https://github.com/LTplus-AG/ifc-lite/commit/fec82b9f3eea3655f92413fce82387ddce2f9722), [`0a0a922`](https://github.com/LTplus-AG/ifc-lite/commit/0a0a922adba1dabc56e97cc5ce0c553ab7356b3e)]:
  - @ifc-lite/geometry@2.9.0

## 1.21.0

### Minor Changes

- [#1234](https://github.com/LTplus-AG/ifc-lite/pull/1234) [`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb) Thanks [@louistrue](https://github.com/louistrue)! - Add entity retype (reassign class) to the mutation overlay.

  `EntityTable` gains an additive `setTypeOverride(expressId, typeName | null)` so
  a host (the viewer) can reflect a pending retype live in `getTypeName` /
  `getTypeEnum` without rebuilding the table; the original columnar type is left
  intact.

  `StoreEditor.setEntityType(expressId, newType, { predefinedType? })` and
  `MutablePropertyView.setEntityType(...)` change an entity's IFC class in place,
  and a new `BulkAction { type: 'SET_ENTITY_TYPE', entityType, predefinedType? }`
  applies it to a selection. `StepExporter` materializes the retype on export.

  The entity keeps its expressId, so geometry, placement, representation and every
  `IfcRel*` reference (all keyed by `#id`) carry over unchanged. Attributes are
  re-laid-out by name against the target class's declared layout — dropping
  attributes the target lacks (e.g. IFC2X3 `CompositionType`) and validating
  `PredefinedType` against the target enum (an unknown override falls back to
  `USERDEFINED` + `ObjectType`). This mirrors IfcOpenShell's
  `ifcopenshell.util.schema.reassign_class`. Intended for compatible
  reassignments such as the building-element subtypes that share the IfcElement
  layout (`IfcBuildingElementProxy` ↔ `IfcColumn`/`IfcBeam`/`IfcMember`/
  `IfcPlate`/`IfcWall`).

### Patch Changes

- Updated dependencies [[`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb), [`1693b95`](https://github.com/LTplus-AG/ifc-lite/commit/1693b9593a07791439a6577bed5046d22fd21384)]:
  - @ifc-lite/mutations@1.16.0
  - @ifc-lite/data@2.2.0
  - @ifc-lite/geometry@2.8.0

## 1.20.0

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

- Updated dependencies [[`61bad47`](https://github.com/LTplus-AG/ifc-lite/commit/61bad47257196b766fb0b8a17c56e53b763ca34a), [`bfd9004`](https://github.com/LTplus-AG/ifc-lite/commit/bfd9004daa17f481a7b33b5c3c11f620e6cd894d), [`69e5425`](https://github.com/LTplus-AG/ifc-lite/commit/69e5425e3d7586fcc2d44a33465806adc0ed53f8), [`bd585c7`](https://github.com/LTplus-AG/ifc-lite/commit/bd585c73de1f39db3c9aac168174012b98b79855), [`248f2c0`](https://github.com/LTplus-AG/ifc-lite/commit/248f2c09a4d61fa27dfeaba5511a2a641d4cd278), [`200681b`](https://github.com/LTplus-AG/ifc-lite/commit/200681ba17f162aaafaabf56c0723ddba693faf8), [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3)]:
  - @ifc-lite/mutations@1.15.5
  - @ifc-lite/data@2.1.0
  - @ifc-lite/parser@3.3.0
  - @ifc-lite/geometry@2.7.3

## 1.19.8

### Patch Changes

- [#1116](https://github.com/LTplus-AG/ifc-lite/pull/1116) [`49778b1`](https://github.com/LTplus-AG/ifc-lite/commit/49778b179826d46e1c96361fe7b557e42db4ecfe) Thanks [@louistrue](https://github.com/louistrue)! - Fix STEP exporters dropping deferred property atoms, which produced hundreds of thousands of dangling `#`-references in merged (and single-model) IFC output.

  On large files the parser can move high-cardinality property atoms (`IfcPropertySingleValue`, `IfcQuantity*`, `IfcPropertyEnumeratedValue`, …) out of `entityIndex.byId` into a secondary `deferredEntityIndex` to cap memory (`deferPropertyAtomIndex`). Every other consumer (on-demand property/material extraction) reads through the `byId.get(id) ?? deferredEntityIndex.get(id)` fallback, but `MergedExporter` and `StepExporter` walked `byId` alone. They therefore emitted the `IfcPropertySet` / `IfcElementQuantity` _containers_ while silently dropping the atoms those containers reference — leaving the STEP output full of references to entities that are never defined. Strict viewers (e.g. BIM Vision) reject such files, and lenient ones fall geometry back to the origin when a placement / type / material chain resolves to a dropped entity.

  Both exporters now iterate the complete entity set via a shared `getCompleteEntityIndex` helper (primary index + deferred atoms), and the merge offset / new-id allocation now spans deferred ids too so remapped ids can't collide with a deferred atom sitting at a higher express id. When nothing was deferred the primary index is returned unchanged, so the common path keeps its existing behaviour and cost.

- Updated dependencies [[`49778b1`](https://github.com/LTplus-AG/ifc-lite/commit/49778b179826d46e1c96361fe7b557e42db4ecfe)]:
  - @ifc-lite/mutations@1.15.4

## 1.19.7

### Patch Changes

- [#1114](https://github.com/LTplus-AG/ifc-lite/pull/1114) [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb) Thanks [@louistrue](https://github.com/louistrue)! - Per-element local frame: eliminate f32 "fan" corruption on building-scale and georeferenced models.

  When a mesh is stored at f32 precision while its vertices sit at building-scale world coordinates (a model whose extent reaches ~200 m from the coordinate origin), the f32 mantissa only resolves ~15 µm there, so vertices closer than one ULP collapse to the same value and the triangles joining them fan out as long needles across the model. Lowering the global RTC threshold is the wrong lever (it is reserved for >10 km federation re-basing), and a single global recentre still leaves the model genuinely spanning ~200 m.

  Each element's vertices are now stored RELATIVE to a per-element `MeshData.origin` (the f64 AABB centre, snapped to the kernel reconcile grid `1/65536 m`), so the f32 coordinates stay element-small and collapse-free at any building or georef scale; the world position is `origin + position`. The renderer reconstructs world space with a per-batch model-matrix translate around a single shared scene origin (so abutting elements in different colour batches stay bit-coincident with no seam z-fighting), and the selection-highlight / GPU-picker buffers replicate the batch's exact f32 path so highlights are bit-coincident with no depth bias. The local frame is ON for the wasm (viewer) path and opt-in for native/server, so determinism snapshots and server output stay absolute-coordinate byte-identical.

  Every world-space consumer of element geometry now folds `origin` (`world = origin + position`): camera/scene bounds, the CPU raycast + BVH narrow phase, snap detection, the section cutters (CPU + GPU), the BIM↔scan deviation BVH, the spatial index, clash (world-frame triangles fed to both the TS and Rust kernels), the glTF / IFC5 / Parquet exporters, the Cesium GLB overlay, the construction-projection outline + storey-band derivation, and the federation alignment / mesh-duplicate paths. `MeshData.origin` is serialized in the geometry cache (format version 6, which auto-heals stale entries). Position differences (normals, edge vectors, areas) are origin-invariant and unchanged.

  This composes with the sub-grid sliver hygiene pass: the local frame removes the f32-storage fans, and `Mesh::clean_degenerate` removes the sub-grid slivers the finer-grained CSG host emits.

- Updated dependencies [[`d2086aa`](https://github.com/LTplus-AG/ifc-lite/commit/d2086aa0c5ab5e4d4f98cb25498f58a88c24443c), [`4af01aa`](https://github.com/LTplus-AG/ifc-lite/commit/4af01aabe1c669864c3c3d1757789d7de81beaec), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`02d5ba7`](https://github.com/LTplus-AG/ifc-lite/commit/02d5ba76151bcab80595c8ea80e4046260be73e8), [`977b41d`](https://github.com/LTplus-AG/ifc-lite/commit/977b41db04a83d912f85cc9167cd564ffcb0aafb), [`e42b703`](https://github.com/LTplus-AG/ifc-lite/commit/e42b70324a9d5caab23257d52e96df0198d8caa9), [`16d87f2`](https://github.com/LTplus-AG/ifc-lite/commit/16d87f201dfd7d4cba46bb43e0f4a44ccce717bb)]:
  - @ifc-lite/geometry@2.7.0

## 1.19.6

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

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`da1999f`](https://github.com/LTplus-AG/ifc-lite/commit/da1999fc6e482fa3d668b9aa98a840d2bb838112)]:
  - @ifc-lite/parser@3.2.0
  - @ifc-lite/geometry@2.6.1
  - @ifc-lite/data@2.0.3

## 1.19.5

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.
- Updated dependencies [[`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc)]:
  - @ifc-lite/data@2.0.2
  - @ifc-lite/encoding@1.14.7
  - @ifc-lite/geometry@2.4.1
  - @ifc-lite/mutations@1.15.3
  - @ifc-lite/parser@3.1.1

## 1.19.4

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

- Updated dependencies [[`b33e1f7`](https://github.com/LTplus-AG/ifc-lite/commit/b33e1f7c4706fe4b0d850d3da782ea84267dd525), [`55fd14e`](https://github.com/LTplus-AG/ifc-lite/commit/55fd14e5017f626567b10622bb41ddac3311e70c), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`ca293ed`](https://github.com/LTplus-AG/ifc-lite/commit/ca293ed7080495b29dd555b191ae0095ff267e4b)]:
  - @ifc-lite/parser@3.1.0
  - @ifc-lite/geometry@2.3.0
  - @ifc-lite/mutations@1.15.2
  - @ifc-lite/data@2.0.1

## 1.19.3

### Patch Changes

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Centralize IFC STEP entity scan selection behind a typed scanner helper, remove the unused duplicate `parseEntityOnDemand` implementation, keep the legacy `parse()` adapter on the shared scan path, route LOD exports through shared/adaptive ingestion paths, persist cache entity-index columns to avoid cache reload rescans, and update public docs away from legacy sync parse/geometry paths.

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/parser@3.0.0
  - @ifc-lite/geometry@2.0.0
  - @ifc-lite/data@2.0.0
  - @ifc-lite/mutations@1.15.1

## 1.19.2

### Patch Changes

- [#813](https://github.com/LTplus-AG/ifc-lite/pull/813) [`78f1d10`](https://github.com/LTplus-AG/ifc-lite/commit/78f1d10aab812da682962845638daa95b86ae178) Thanks [@louistrue](https://github.com/louistrue)! - fix(glb): preserve per-mesh colours when re-importing a `.glb`

  Both GLB importers (`parseGLBToMeshData` in `@ifc-lite/cache` and the
  secondary one in `@ifc-lite/export`) hardcoded
  `color: [0.8, 0.8, 0.8, 1.0]` on every mesh and never looked at
  `materials[*].pbrMetallicRoughness.baseColorFactor`. After the
  GLB-export-dialog work ([#688](https://github.com/LTplus-AG/ifc-lite/issues/688)) wired colour authoring through the
  exporter end-to-end, a round-trip
  (IFC → GLB → re-import as model) silently lost all colour and the
  viewport went grey.

  Fix: resolve each primitive's `material` index against the glTF
  `materials` array and copy `baseColorFactor` into `MeshData.color`,
  keeping the previous grey as the fallback when a primitive has no
  material (e.g. third-party glTFs). Regression tests added in both
  packages cover the round-trip and the no-material fallback.

- Updated dependencies [[`bdb9978`](https://github.com/LTplus-AG/ifc-lite/commit/bdb997842fe38627fefbcddf250fc0136289bc84)]:
  - @ifc-lite/parser@2.4.2

## 1.19.1

### Patch Changes

- [#810](https://github.com/LTplus-AG/ifc-lite/pull/810) [`e80e728`](https://github.com/LTplus-AG/ifc-lite/commit/e80e7281273a4a8352d9efae151f07c9f6be18f7) Thanks [@louistrue](https://github.com/louistrue)! - fix(glb): preserve per-mesh colours when re-importing a `.glb`

  Both GLB importers (`parseGLBToMeshData` in `@ifc-lite/cache` and the
  secondary one in `@ifc-lite/export`) hardcoded
  `color: [0.8, 0.8, 0.8, 1.0]` on every mesh and never looked at
  `materials[*].pbrMetallicRoughness.baseColorFactor`. After the
  GLB-export-dialog work ([#688](https://github.com/LTplus-AG/ifc-lite/issues/688)) wired colour authoring through the
  exporter end-to-end, a round-trip
  (IFC → GLB → re-import as model) silently lost all colour and the
  viewport went grey.

  Fix: resolve each primitive's `material` index against the glTF
  `materials` array and copy `baseColorFactor` into `MeshData.color`,
  keeping the previous grey as the fallback when a primitive has no
  material (e.g. third-party glTFs). Regression tests added in both
  packages cover the round-trip and the no-material fallback.

## 1.19.0

### Minor Changes

- [#688](https://github.com/LTplus-AG/ifc-lite/pull/688) [`d0ba541`](https://github.com/LTplus-AG/ifc-lite/commit/d0ba541dda3936b985c2189fbca4300cbb89df91) Thanks [@louistrue](https://github.com/louistrue)! - Add GLB export dialog with colour-source selection and visibility
  filtering (PR [#688](https://github.com/LTplus-AG/ifc-lite/issues/688)).

  The new `GLBExportDialog` in the viewer replaces the inline GLB
  export handler in `MainToolbar` with a dedicated dialog. Features:

  - **Model picker** for federated multi-model scenes.
  - **Colour source** selector: "Rendering" (the apparent display
    colour — `IfcSurfaceStyleRendering.DiffuseColour` if authored,
    falling back to `IfcSurfaceStyleShading.SurfaceColour`) or
    "Shading" (the raw `SurfaceColour`, only available when the file
    authored a distinct `DiffuseColour`).
  - **Visible-only filter** that respects the viewer's hidden /
    isolated entity sets. Mesh-vs-set comparison runs in global ID
    space so federated models with non-zero `idOffset` filter
    correctly.
  - **Metadata inclusion** toggle for IFC GlobalId / type / name
    side-tables.

  Pipeline changes underneath:

  - `MeshData` / `MeshDataJs` carry an optional `shadingColor`
    alongside `color`. The Rust styling module now extracts both
    `IfcSurfaceStyleRendering.DiffuseColour` (rendering) and
    `IfcSurfaceStyleShading.SurfaceColour` (shading) in a single
    pre-pass and returns them as separate maps; `shadingColor` is
    only populated when it actually differs from the rendering
    colour, so memory cost stays sparse on the common case.
  - The streaming geometry path
    (`convertMeshCollectionToBatch`) and the worker collector
    (`IfcLiteMeshCollector`) both copy `shadingColor` end-to-end so
    the dialog's "Shading" source works on every load path, not just
    the batch path.
  - `GLTFExporter` gains `colorSource`, `visibleOnly`,
    `hiddenEntityIds`, and `isolatedEntityIds` options. Visibility
    filtering compares mesh `expressId` (global) against the dialog-
    supplied sets (also global) — no offset arithmetic in the
    exporter.

### Patch Changes

- Updated dependencies [[`d0ba541`](https://github.com/LTplus-AG/ifc-lite/commit/d0ba541dda3936b985c2189fbca4300cbb89df91)]:
  - @ifc-lite/geometry@1.19.0

## 1.18.1

### Patch Changes

- [#726](https://github.com/LTplus-AG/ifc-lite/pull/726) [`58e2e9e`](https://github.com/LTplus-AG/ifc-lite/commit/58e2e9ed3e3f17b6d2fc73ae320ec95be5b17e36) Thanks [@louistrue](https://github.com/louistrue)! - Fix STEP/IFC export failing with `TextDecoder.decode: ArrayBufferView ... can't
be a SharedArrayBuffer` when the data store's source buffer is SAB-backed.
  Both `StepExporter` and `MergedExporter` now route all source-byte decodes
  through `safeUtf8Decode` from `@ifc-lite/data`, which transparently copies
  into a scratch buffer on the (Firefox / Chrome-with-mitigation) runtimes
  that reject `TextDecoder.decode()` on `SharedArrayBuffer` views.

## 1.18.0

### Minor Changes

- [#598](https://github.com/louistrue/ifc-lite/pull/598) [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c) Thanks [@louistrue](https://github.com/louistrue)! - `StepExporter` improvements for the overlay-driven add/duplicate/edit flow.

  - Overlay-created entities (`view.createEntity()` / `store.addEntity()`)
    now respect `includeGeometry: false` and the `visibleOnly` /
    `allowedEntityIds` closure — same filters that already apply to
    source entities. Without this a freshly-added wall would smuggle
    its `IfcCartesianPoint`/`IfcExtrudedAreaSolid` helpers past
    `exportPropertiesOnly()`.
  - `deltaOnly` mode now keeps overlay-created entities even when no
    other modifications exist — the early-return predicate consults
    `mutationView.getNewEntities()` and `newGeorefLines` so a
    `createEntity()`-only edit isn't silently dropped from the
    delta. Regression test
    (`emits overlay-created entities under deltaOnly when no other
modifications exist`) locks this behaviour in.
  - `serializeStepArgs` / `serializeStepValue` are exported from
    `@ifc-lite/export/step-serialization` so the overlay-emit path
    and the rest of the codebase share one canonical STEP-formatting
    implementation.

### Patch Changes

- Updated dependencies [[`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`16d7a63`](https://github.com/louistrue/ifc-lite/commit/16d7a6361a78bb39a2bd61bba6990db5d3df0c04)]:
  - @ifc-lite/mutations@1.15.0
  - @ifc-lite/parser@2.2.0
  - @ifc-lite/geometry@1.16.6

## 1.17.2

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/data@1.15.1
  - @ifc-lite/encoding@1.14.6
  - @ifc-lite/geometry@1.16.2
  - @ifc-lite/mutations@1.14.5
  - @ifc-lite/parser@2.1.6

## 1.17.1

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7), [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/data@1.15.0
  - @ifc-lite/geometry@1.16.1
  - @ifc-lite/parser@2.1.5
  - @ifc-lite/encoding@1.14.5
  - @ifc-lite/mutations@1.14.4

## 1.17.0

### Minor Changes

- [#456](https://github.com/louistrue/ifc-lite/pull/456) [`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0) Thanks [@louistrue](https://github.com/louistrue)! - Add LOD geometry generation, profile projection for 2D drawings, and streaming server integration

### Patch Changes

- Updated dependencies [[`e07f960`](https://github.com/louistrue/ifc-lite/commit/e07f960097649c5f63a5abc5f35009949d54a5c0)]:
  - @ifc-lite/geometry@1.16.0

## 1.16.0

### Minor Changes

- [#392](https://github.com/louistrue/ifc-lite/pull/392) [`6cbcf90`](https://github.com/louistrue/ifc-lite/commit/6cbcf904c99b17e4095424ba087c903fb4c82061) Thanks [@louistrue](https://github.com/louistrue)! - Fix "Invalid string length" error when exporting large merged IFC models by using chunked Uint8Array assembly instead of string concatenation. Add async export methods with progress callbacks to StepExporter and MergedExporter. ExportDialog now shows a progress bar with phase indicator and entity counts during export, matching the BulkPropertyEditor feedback pattern.

## 1.15.1

### Patch Changes

- [#368](https://github.com/louistrue/ifc-lite/pull/368) [`0f9d20c`](https://github.com/louistrue/ifc-lite/commit/0f9d20c3b1d3cd88abffc27a2b88a234ef8c74c8) Thanks [@louistrue](https://github.com/louistrue)! - Refactor internals across parser, renderer, export, and viewer packages

- Updated dependencies [[`0f9d20c`](https://github.com/louistrue/ifc-lite/commit/0f9d20c3b1d3cd88abffc27a2b88a234ef8c74c8)]:
  - @ifc-lite/parser@2.1.1

## 1.15.0

### Minor Changes

- [#354](https://github.com/louistrue/ifc-lite/pull/354) [`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f) Thanks [@louistrue](https://github.com/louistrue)! - Add dynamic IFCX schema import detection for IFC5 export

### Patch Changes

- Updated dependencies [[`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f), [`40bf3d0`](https://github.com/louistrue/ifc-lite/commit/40bf3d00cb5d5ef3512b96cd5e066442adcaab87), [`3f212f1`](https://github.com/louistrue/ifc-lite/commit/3f212f1e24b896cbc6ff63444c02635a1128ba3f)]:
  - @ifc-lite/parser@2.1.0
  - @ifc-lite/encoding@1.14.4

## 1.14.4

### Patch Changes

- Updated dependencies [[`ba9040c`](https://github.com/louistrue/ifc-lite/commit/ba9040c6ff3204f3a936dd2f481c4cd8a4e6f5b5)]:
  - @ifc-lite/parser@2.0.0

## 1.14.3

### Patch Changes

- [#309](https://github.com/louistrue/ifc-lite/pull/309) [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0) Thanks [@louistrue](https://github.com/louistrue)! - Expose uploaded chat attachments to sandbox scripts through `bim.files.*`, teach the LLM prompt to reuse those files instead of `fetch()`, and add first-class root attribute mutation support for script/export workflows.

- Updated dependencies [[`07851b2`](https://github.com/louistrue/ifc-lite/commit/07851b2161b4cfcaa2dfc1b0f31a6fcc2db99e45), [`041ddb4`](https://github.com/louistrue/ifc-lite/commit/041ddb4a40c7e23b08fb7b7ce42690a9cc9708a0)]:
  - @ifc-lite/mutations@1.14.3
  - @ifc-lite/geometry@1.14.3
  - @ifc-lite/data@1.14.3
  - @ifc-lite/parser@1.14.3

## 1.14.2

### Patch Changes

- [#316](https://github.com/louistrue/ifc-lite/pull/316) [`740f7a7`](https://github.com/louistrue/ifc-lite/commit/740f7a7228413657d13014565d9e457f0e00e8a3) Thanks [@louistrue](https://github.com/louistrue)! - Preserve edits to type-owned `HasPropertySets` during STEP export instead of re-emitting them as duplicate `IfcRelDefinesByProperties` property sets.

- Updated dependencies [[`740f7a7`](https://github.com/louistrue/ifc-lite/commit/740f7a7228413657d13014565d9e457f0e00e8a3)]:
  - @ifc-lite/parser@1.14.2
  - @ifc-lite/data@1.14.2
  - @ifc-lite/geometry@1.14.2
  - @ifc-lite/mutations@1.14.2

## 1.14.1

### Patch Changes

- Updated dependencies [[`071d251`](https://github.com/louistrue/ifc-lite/commit/071d251708388771afd288bc2ef01b4d1a074607)]:
  - @ifc-lite/geometry@1.14.1
  - @ifc-lite/parser@1.14.1
  - @ifc-lite/data@1.14.1
  - @ifc-lite/mutations@1.14.1

## 1.14.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.14.0
  - @ifc-lite/geometry@1.14.0
  - @ifc-lite/mutations@1.14.0
  - @ifc-lite/parser@1.14.0

## 1.13.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.13.0
  - @ifc-lite/geometry@1.13.0
  - @ifc-lite/mutations@1.13.0
  - @ifc-lite/parser@1.13.0

## 1.12.0

### Minor Changes

- [#268](https://github.com/louistrue/ifc-lite/pull/268) [`2562382`](https://github.com/louistrue/ifc-lite/commit/25623821fa6d7e94b094772563811fb01ce066c7) Thanks [@louistrue](https://github.com/louistrue)! - Add IFC5 (IFCX) export with full schema conversion and USD geometry

  New `Ifc5Exporter` converts IFC data from any schema (IFC2X3/IFC4/IFC4X3) to the IFC5 IFCX JSON format:

  - Entity types converted to IFC5 naming (aligned with IFC4X3)
  - Properties mapped to IFCX attribute namespaces (`bsi::ifc::prop::`)
  - Tessellated geometry converted to USD mesh format with Z-up coordinates
  - Spatial hierarchy mapped to IFCX path-based node structure
  - Color and presentation exported as USD attributes

  The export dialog is simplified: schema selection now drives the output format automatically (IFC5 → `.ifcx`, others → `.ifc`). No separate format picker needed.

  Schema converter fixes:

  - Skipped entities become IFCPROXY placeholders instead of being dropped, preventing dangling STEP references
  - Alignment entities (IFCALIGNMENTCANT, etc.) are preserved for IFC4X3/IFC5 targets

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.12.0
  - @ifc-lite/geometry@1.12.0
  - @ifc-lite/mutations@1.12.0
  - @ifc-lite/parser@1.12.0

## 1.11.3

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.3
  - @ifc-lite/geometry@1.11.3
  - @ifc-lite/mutations@1.11.3
  - @ifc-lite/parser@1.11.3

## 1.11.1

### Patch Changes

- Updated dependencies [[`02876ac`](https://github.com/louistrue/ifc-lite/commit/02876ac97748ca9aaabfc3e5882ef9d2a37ca437)]:
  - @ifc-lite/geometry@1.11.1
  - @ifc-lite/data@1.11.1
  - @ifc-lite/mutations@1.11.1
  - @ifc-lite/parser@1.11.1

## 1.11.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.11.0
  - @ifc-lite/geometry@1.11.0
  - @ifc-lite/mutations@1.11.0
  - @ifc-lite/parser@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [[`3823bd0`](https://github.com/louistrue/ifc-lite/commit/3823bd03bb0b5165d811cfd1ddfed671b8af97d8)]:
  - @ifc-lite/data@1.10.0
  - @ifc-lite/parser@1.10.0
  - @ifc-lite/geometry@1.10.0
  - @ifc-lite/mutations@1.10.0

## 1.9.0

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.9.0
  - @ifc-lite/geometry@1.9.0
  - @ifc-lite/mutations@1.9.0
  - @ifc-lite/parser@1.9.0

## 1.8.0

### Minor Changes

- [#211](https://github.com/louistrue/ifc-lite/pull/211) [`0b6880a`](https://github.com/louistrue/ifc-lite/commit/0b6880ac9bafee78e8b604e8df5a8e14dc74bc28) Thanks [@louistrue](https://github.com/louistrue)! - Improve IFC export with visible-only filtering, material preservation, and full schema coverage

  - **Visible-only export**: Single-model export now correctly filters hidden entities (fixes `__legacy__` model ID handling)
  - **Material preservation**: Multi-model merged export preserves colors and materials by collecting `IfcStyledItem` entities via reverse reference pass
  - **Full IFC schema coverage**: Expanded product type classification from ~30 hand-curated types to 202 schema-derived types (IFC4 + IFC4X3), covering all `IfcProduct` subtypes including infrastructure (bridges, roads, railways, marine facilities)
  - **Orphaned opening removal**: Hidden elements' openings are automatically excluded via `IfcRelVoidsElement` propagation
  - **Performance**: Replaced `TextDecoder` + regex with byte-level `#ID` scanning and `byType` index lookups for style/opening collection (~95% fewer iterations)

### Patch Changes

- Updated dependencies []:
  - @ifc-lite/data@1.8.0
  - @ifc-lite/geometry@1.8.0
  - @ifc-lite/mutations@1.8.0
  - @ifc-lite/parser@1.8.0

## 1.7.0

### Patch Changes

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

- Updated dependencies [[`e0af898`](https://github.com/louistrue/ifc-lite/commit/e0af898608c2f706dc2d82154c612c64e2de010c), [`6c43c70`](https://github.com/louistrue/ifc-lite/commit/6c43c707ead13fc482ec367cb08d847b444a484a)]:
  - @ifc-lite/parser@1.7.0
  - @ifc-lite/data@1.7.0
  - @ifc-lite/geometry@1.7.0
  - @ifc-lite/mutations@1.7.0

## 1.3.0

### Patch Changes

- [#119](https://github.com/louistrue/ifc-lite/pull/119) [`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3) Thanks [@louistrue](https://github.com/louistrue)! - Fix WASM safety, improve DX, and add test infrastructure

  - Replace 60+ unsafe unwrap() calls with safe JS interop helpers in WASM bindings
  - Clean console output with single summary line per file load
  - Pure client-side by default (no CORS errors in production)
  - Add unit tests for StringTable, GLTFExporter, store slices
  - Add WASM contract tests and integration pipeline tests
  - Fix TypeScript any types and data corruption bugs

- Updated dependencies [[`0c1a262`](https://github.com/louistrue/ifc-lite/commit/0c1a262d971af4a1bc2c97d41258aa6745fef857), [`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3), [`4bf4931`](https://github.com/louistrue/ifc-lite/commit/4bf4931181d1c9867a5f0f4803972fa5a3178490), [`07558fc`](https://github.com/louistrue/ifc-lite/commit/07558fc4aa91245ef0f9c31681ec84444ec5d80e), [`cc4d3a9`](https://github.com/louistrue/ifc-lite/commit/cc4d3a922869be5d4f8cafd4ab1b84e6bd254302)]:
  - @ifc-lite/geometry@1.3.0
  - @ifc-lite/parser@1.3.0
  - @ifc-lite/data@1.3.0

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages
