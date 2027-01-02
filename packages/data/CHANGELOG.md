# @ifc-lite/data

## 7.6.1

### Patch Changes

- [#16059](https://github.com/LTplus-AG/ifc-lite/pull/16059) [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf) Thanks [@louistrue](https://github.com/louistrue)! - Exported IFC files keep a valid header when the source file had an empty author or organization list. The list is now written as `('')` instead of `()`, which the STEP standard does not allow. The Rust exporter also no longer writes an empty time stamp when the source has none or when models are merged; it writes `1970-01-01T00:00:00`, the value the exports from IFCX already use for an unknown time. Exports that keep the source text (`preserveSource`) still keep its header lists.
- Updated dependencies [[`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd)]:
  - @ifc-lite/encoding@2.7.0

## 7.6.0

### Minor Changes

- [#15776](https://github.com/LTplus-AG/ifc-lite/pull/15776) [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98) Thanks [@louistrue](https://github.com/louistrue)! - Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP, IFCX, IFC5, and published layers validate the choice against the target class and report values it cannot represent. A value set by position follows the attribute when the new class has it in another place, and a refused value no longer hides a valid one from the file. The viewer lists those values after an IFCX export. A PredefinedType edited or deleted as an IFCX property is in the changes-only IFC5 file too, and filters, metadata and the panels read the value that the saved file has after a class change.

- [#15505](https://github.com/LTplus-AG/ifc-lite/pull/15505) [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692) Thanks [@louistrue](https://github.com/louistrue)! - Someone who joined a shared room as an editor can now add walls, slabs, columns and other elements with the modelling tools, in the schema and units of the shared file and at the right place on their storey. Until now every tool refused with "no IfcGeometricRepresentationContext found". For older rooms or missing shared records, the tools explain when the owner needs to share the file in a new room.
  
  The owner’s IFC export keeps explicit property units sent with a new element, including millimetres in a metre project. The viewer reports properties it cannot apply because of their unit.
  
  `@ifc-lite/data`: a model rebuilt from a shared room says in `sharedFile` which STEP schema its file has and which records of it are at hand. The new `recordSchemaOf(store)` returns the schema that a model's records are written in.
  
  `@ifc-lite/rules`: filters and rules read a new element in the schema of the shared file, so `InteriorOrExteriorSpace` of a space is found in an IFC2X3 model.
  
  `@ifc-lite/create`: a flat roof in an IFC2X3 model gets its `ShapeType`, which IFC2X3 requires. Until now the attribute was missing and the exported file was not valid.

### Patch Changes

- [#15783](https://github.com/LTplus-AG/ifc-lite/pull/15783) [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93) Thanks [@louistrue](https://github.com/louistrue)! - Skip sorting and rebuilding the relationship count map when sparse entity IDs first appear in ascending order. Repeated edges keep their original order within each row.

- [#15783](https://github.com/LTplus-AG/ifc-lite/pull/15783) [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93) Thanks [@louistrue](https://github.com/louistrue)! - Reuse the entity name index across inheritance and subtype queries on the same IFC schema table.

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15863](https://github.com/LTplus-AG/ifc-lite/pull/15863) [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce) Thanks [@louistrue](https://github.com/louistrue)! - Harden `@ifc-lite/encoding` and `@ifc-lite/data` against malformed inputs, crashes, and algorithmic-complexity DoS vectors: guard `\S\` scalar bounds, memoize `\X0\` scanning in `decodeIfcString`, align `decodeStepStringLiteral` with Rust, clamp `splitStepTopLevel` depth, bound `parsePropertyValue` / `parseStepValue` / `serializeValue` nesting and cycles, close `stepRecordWidthRefusal` token-count bypasses, reject invalid `ifcGuidToUuid` first characters, eliminate ReDoS in EPSG `CODE_FORM`, validate columnar table counts and CSR bounds, guard plain-object prototype lookups, prevent `firstProjAxis` overflow/`NaN`, remove NUL-key collisions in property set grouping, and validate `decodeSchemaTable` shape tags.

- [#15675](https://github.com/LTplus-AG/ifc-lite/pull/15675) [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f) Thanks [@louistrue](https://github.com/louistrue)! - A number property without a value now reads as `null` instead of 0, so a filter for 0 no longer finds it. In a restored table that stores a name more than once, lookups, filters and sums by that name now find all of its properties and quantities.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Keep exact IfcNumericMeasure digits alongside finite rounded values in Parquet and BOS, including after edits. Preserve bounded display text through property tables and cache reads. Bounded displays and numbers outside the finite double range leave ValueReal null.

- [#15783](https://github.com/LTplus-AG/ifc-lite/pull/15783) [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93) Thanks [@louistrue](https://github.com/louistrue)! - Speed up filtered entity queries after bulk class changes by reusing each source class scan within the query.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Preserve exact integer digits through property storage and cache.
- Updated dependencies [[`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/encoding@2.6.1

## 7.5.1

### Patch Changes

- [#15430](https://github.com/LTplus-AG/ifc-lite/pull/15430) [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3) Thanks [@louistrue](https://github.com/louistrue)! - Avoid sorting compact ranges of IFC express IDs when building forward and inverse relationship graphs. A bounded typed array counts edges while preserving row order, edge order and duplicate relationship IDs.

- [#15430](https://github.com/LTplus-AG/ifc-lite/pull/15430) [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3) Thanks [@louistrue](https://github.com/louistrue)! - Reduce repeated string lookups and temporary allocations when reading an entity's property and quantity sets from live or cached tables. Set instances and their members retain their original order.

## 7.5.0

### Minor Changes

- [#15324](https://github.com/LTplus-AG/ifc-lite/pull/15324) [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e) Thanks [@louistrue](https://github.com/louistrue)! - Export `PARAMETER_VALUES_SET` alongside `IFCX_VERSION` so IFCX readers do not need to load `@ifc-lite/mutations` at runtime just for the reserved parameter-values property-set name.

- [#15100](https://github.com/LTplus-AG/ifc-lite/pull/15100) [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a) Thanks [@louistrue](https://github.com/louistrue)! - Keep every digit of an integer property beyond 2^53 in IFCX files.
  
  `1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.
  
  `PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.
  
  Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
  
  Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.

- [#15217](https://github.com/LTplus-AG/ifc-lite/pull/15217) [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes measures in properties in SI units with their type and unit, as it does for quantities. Before, a length property of 3000 in a millimetre file stayed 3000 without a unit, and readers of IFCX take lengths as metres. Lists and ranges are converted number by number, and a range of lengths in metres is written under an official name such as `Height` too. Temperatures become kelvin, and a count keeps its fraction. In a file with several projects the properties of an element are converted with the units of its own project. Units changed in the session count. A value whose unit was named in an edit keeps that unit, and values of an IFCX source keep their type and unit.
  
  `Ifc5ExportResult.stats.propertiesLeftOut` lists each property left out because of its unit or value and why: a measure whose unit is not known, a table, a range or group that would lose a bound or a unit, or a value under an official name that stands for something else, such as a plain number called `Height`. That includes a number without a type or unit that is added to an IFCX model under an official name; such values already in the file stay as they are. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. A property read from an IFCX file in the SI unit of its measure now has the size of that unit (`unitSiScale`).
  
  A `changesOnly` export removes the old value of an edited property from its source if the new one is not in the file under the same key.
  
  The parser reads the unit of an enumerated value from its `IfcPropertyEnumeration`. Before, the value counted as one in the unit of the project. `readCurrentProjectUnits` can be asked for the currency alone (`MONETARYUNIT`), so that a unit of another kind that cannot be read does not hide it.

- [#15133](https://github.com/LTplus-AG/ifc-lite/pull/15133) [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e) Thanks [@louistrue](https://github.com/louistrue)! - Distinguish known zero-attribute IFC entity classes (such as `IfcVertex`) from unknown classes and EXPRESS non-entity types on retype across attribute matching (`@ifc-lite/mutations`) and effective entity record resolution (`@ifc-lite/parser`), backed by shared schema attribute-name and non-entity lookups in `@ifc-lite/data` (`getNonEntityTypeNamesUpper`, `schemaEntityAttributeNames`, `resolveSchemaEntityAttributeNames`).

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

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - The IFCX export writes every element of the model, wherever it hangs, except openings; type objects are not written either. It left out, without a word, what hangs directly on the project or on a bridge of an IFCX file, and in any file what has no container or parent: walls without relations, doors that only fill an opening, groups, and the parts of an assembly outside the building. Such an element is now written at the top of the file, next to the project, and gets no storey or building it does not have. What the file says bounds a space is written as such, and no longer moves a wall out of its storey. Elements in a loop of relations and elements that share a GlobalId are written too.
  
  `Ifc5Exporter` names what it does not write: `stats.leftOutElements` lists the openings and the type objects that the session changed. `stats.parametricDataLeftOut` lists the elements that lose the parametric data of their IFCX source. `ifc-lite convert --schema IFC5` prints the openings as a warning.
  
  The new option `changesOnly` writes a file that is laid over its source: it changes the place of an element in the tree only if the session created or moved it. An element of the source keeps its GlobalId there, and `stats.globalIdsLeftOut` names those whose edited GlobalId is not in the file. `changesOnly` cannot be combined with `preserveStep`.
  
  An element below an IFCX node without a class, such as a plain transform, now has a parent in the relationships of the parsed file. `DerivedEntities.parametric` lists the entities of an IFCX file that have parametric data, their own or their type's.
  
  `MutablePropertyView.getEditedEntityIds()` lists the entities that a session's edits name.

## 7.4.2

### Patch Changes

- [#14608](https://github.com/LTplus-AG/ifc-lite/pull/14608) [`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de) Thanks [@louistrue](https://github.com/louistrue)! - `searchEpsgIndex` lists the systems of a country first when the query is its name. "Netherlands" starts with RD instead of Indonesian grids, and "Switzerland" with LV95 instead of a county in Indiana. "United Kingdom" and "United States" find the short names EPSG uses.

## 7.4.1

### Patch Changes

- [#14491](https://github.com/LTplus-AG/ifc-lite/pull/14491) [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360) Thanks [@louistrue](https://github.com/louistrue)! - A copied shape or quantity record keeps typed integers beyond 2^53 exactly. `IFCINTEGER(1234567890123456789)` was written back as `IFCINTEGER(1234567890123456800)`. A `{ typed }` attribute value can now carry such an integer as text, and its digits are written unchanged.

- [#14564](https://github.com/LTplus-AG/ifc-lite/pull/14564) [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20) Thanks [@louistrue](https://github.com/louistrue)! - `searchEpsgIndex` returns nothing when no entry matches. Before, every current entry counted as a match, so an unknown word such as a city name listed unrelated coordinate systems. A query such as `EPSG:2056` now finds the code.
- Updated dependencies [[`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0)]:
  - @ifc-lite/encoding@2.6.0

## 7.4.0

### Minor Changes

- [#14254](https://github.com/LTplus-AG/ifc-lite/pull/14254) [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2) Thanks [@louistrue](https://github.com/louistrue)! - IFCX type nodes of every class the IFC schema gives a type class, MEP included, are read as types (`IfcValveType`, `IfcPipeFittingType`), related to their occurrences by `IfcRelDefinesByType` and kept out of the spatial tree. The stored input values of a parametric object show as one `IfcxParam_Values` property set on the type and on each occurrence, with the IFC measure type where the file embeds the pinned definition; other `ifcxparam::` keys no longer show as properties. The set is read-only: `MutablePropertyView` refuses to change it, and `draftApplyOps` now rejects `set_property`/`set_attribute` on `IfcxParam_Values`. An IFCX export writes it as an ordinary `User IfcxParam_Values` set. `PropertyTable` rows can carry an IFC measure type. The `IfcxParam_Values` set is new, so existing callers that never wrote that name are not broken.

- [#14456](https://github.com/LTplus-AG/ifc-lite/pull/14456) [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf) Thanks [@louistrue](https://github.com/louistrue)! - Shorten the pause when a large model's parsed data reaches the viewer. The parser worker now transfers relationship, storey, container and property lookups as typed columns instead of maps that the browser rebuilds entry by entry, and builds each map when something first reads it. The viewer no longer prints and hashes a line of text per element to key its annotation cache, and the status bar and model panel share one scan of the elements that have geometry. `relationshipGraphToColumns` takes an optional second argument that packs the row lookup.

- [#14370](https://github.com/LTplus-AG/ifc-lite/pull/14370) [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82) Thanks [@louistrue](https://github.com/louistrue)! - CLI users should pass a supported target to `convert --schema`. For `export --format ifc`, `export --format step`, and `merge`, omit `--schema` to use the default. All four commands exit with status 1 before writing output if the explicit schema is blank or unrecognized.
  
  For SDK and export package callers, omit `schema` when you do not need a specific target. Validate explicit targets with `validateStepTargetSchema` from `@ifc-lite/data` and handle errors before starting an export.
  
  For WASM callers, omit a target by passing the empty string to `exportStep` or `exportMerged`. Handle exceptions for unsupported nonempty targets, including whitespace-only strings.
  
  Accept revision identifiers in typed export options. Native IFCX conversion honors requested IFC4 revisions and supports a validated `nativeSchema` fallback for mixed inputs.
  
  Fail closed on unsupported explicit STEP export target schemas before producing any output across both Rust/WASM and TypeScript surfaces:
  
  - `@ifc-lite/data`: export `validateStepTargetSchema` (the TypeScript twin of Rust `file_schema::validate_target_schema` backed by `SchemaFamily::of_file_schema`) and make `fileSchemaIdentifier` ASCII-case-insensitive on `IFC4X3`.
  - `@ifc-lite/wasm` & Rust `ifc-lite-export`: validate explicit target schemas before allocating buffers or writing bytes across `exportStep` / `exportMerged` and all `export_step*`, `export_step_with_log*`, `export_step_json`, and `export_merged*` entry points.
  - `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`: enforce the same runtime validation on `StepExporter` (`export`, `exportAsync`, `exportPropertiesOnly`), `exportToStep`, `MergedExporter` (`export`, `exportAsync`, `exportBlobAsync`), `exportIfcxToStep`, `bim.export.ifc` (headless and viewer backends), and CLI `export --format ifc|step --schema`, `convert --schema`, and `merge --schema`.
  
  Passing an unrecognized or blank explicit target schema now throws before producing output instead of falling back to `IFC4` (or silently ignoring the target). Implicit re-exports (`undefined` / `None` / `""` on the WASM ABI) continue to preserve the exact source `FILE_SCHEMA`, and supported families, standard `_ADD`/`_TC`/`_RC` revisions (including `IFC4X3_ADD2`), `IFC5`, and IFC 4.4 draft round-trip contracts are preserved.

### Patch Changes

- [#14378](https://github.com/LTplus-AG/ifc-lite/pull/14378) [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498) Thanks [@louistrue](https://github.com/louistrue)! - Use IFCX's SI unit context for typed measures without reading a STEP project unit assignment. Preserve authored unit symbols on typed properties and quantities.

## 7.3.1

### Patch Changes

- [#13981](https://github.com/LTplus-AG/ifc-lite/pull/13981) [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1) Thanks [@louistrue](https://github.com/louistrue)! - Split `@ifc-lite/create` geometry and element type definitions and extract the `@ifc-lite/data` upstream properties parser from `generate-ifc-schema.ts` into bounded sibling modules under 400 lines.

## 7.3.0

### Minor Changes

- [#13797](https://github.com/LTplus-AG/ifc-lite/pull/13797) [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480) Thanks [@louistrue](https://github.com/louistrue)! - Fix seven CSV import defects ([#13761](https://github.com/LTplus-AG/ifc-lite/issues/13761)). `CsvConnector` now reads CSV through one shared RFC 4180 reader, `parseCsvText` in `@ifc-lite/data` (moved from `@ifc-lite/flow-nodes`, which now imports it). The viewer's Data Connector reads the file through the same reader before a model is chosen, via the newly exported `parseCsv`:
  
  - A quoted cell keeps its line breaks instead of splitting the row. A quote that never closes is now an error in `CsvConnector` instead of reading the rest of the file into one cell.
  - A quote inside an unquoted cell is a literal and no longer merges columns.
  - A tab-delimited row with an empty first cell keeps its column positions.
  - Blank lines before the header are skipped. A header of empty cells (`,`) is still a header.
  - A repeated header gets a `_2`, `_3` … suffix no other header has, and an empty header cell or a cell past the header width is kept as `col<N>` (suffixed if a header already has that name). Only a record that has such an extra cell carries its key, so one wide record no longer widens every row. A `__proto__` header is an ordinary column. With `skipEmpty: false`, empty records are kept, a blank last line included.
  - Auto-detected custom property names are never empty (`Column_<N>`) and never shared (`_2` suffix).
  - FireRating, LoadBearing, IsExternal, AcousticRating and ThermalTransmittance now auto-map to `Pset_{Class}Common`. It resolves per element to its own common set (`Pset_DoorCommon` on a door, `Pset_WallCommon` on a wall type) through the new `resolveTargetPset` and the now-exported `effectiveClass`, in both `CsvConnector` and the viewer's review-as-changes path.
  
  Reader behaviour changes for other callers:
  
  - `@ifc-lite/data` `parseCsvText(text, options)` takes `delimiter`, `strict`, `unclosedQuote` (`'lenient'` by default, as before, or `'error'`; strict mode always throws), `skipLeadingBlankLines` and `keepBlankLastLine`. Its defaults read as the flow-nodes reader did, apart from the changes below.
  - `@ifc-lite/flow-nodes` `table.readCsv` now fails on a quote that never closes (it opts into `'error'`) instead of reading the rest of the file into one cell.
  - In non-strict mode (`table.readCsv`, `CsvConnector`), a quote after spaces now opens a quoted cell: `W1, "a,b"` reads as `W1` and `a,b`, where `table.readCsv` used to read three cells, ` "a` and `b"` among them.
  - The Influx reader reads in strict mode, which still rejects an unclosed quote and a quote after spaces as before.
  - In every mode, the Influx reader included, a quoted empty last record (`""`) is now kept instead of being dropped as a trailing blank line.

## 7.2.1

### Patch Changes

- [#13437](https://github.com/LTplus-AG/ifc-lite/pull/13437) [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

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

- [#12974](https://github.com/LTplus-AG/ifc-lite/pull/12974) [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1) Thanks [@louistrue](https://github.com/louistrue)! - Enable package tree-shaking metadata and lazy loaders:
  - Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
  - Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
  - Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
  - Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
  - Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.

- [#12999](https://github.com/LTplus-AG/ifc-lite/pull/12999) [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7) Thanks [@louistrue](https://github.com/louistrue)! - Add an opt-in `lazyIndexes` parse option (default false; `WorkerParser` and `parseColumnar`). Without it every load keeps plain `Map`s exactly as before. With it, pre-pass column parses back `byType` with a lazy columnar `LazyByTypeMap`, borrow SharedArrayBuffer pre-pass columns instead of copying them, and `WorkerParser` requests the `columns-by-type-v1` worker transport, whose on-demand relationship maps arrive as CSR-packed `LazyPackedIdListMap`s. A `keys()` + `get(type)` walk over a `LazyByTypeMap` costs O(entities), not types x entities. Also forward optional pre-interned `typeIndices`/`typeStrings` on `WorkerParser.setEntityIndex`, and avoid eager `byType` bucket materialization in data, SDK, create, and viewer readers.

- [#12975](https://github.com/LTplus-AG/ifc-lite/pull/12975) [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10) Thanks [@louistrue](https://github.com/louistrue)! - Prepare data, parser, and renderer foundations for zero-copy instant model re-open:
  
  - `@ifc-lite/data`: build `EntityTable` lookup indexes lazily and binary-search sorted `expressId` columns on cache/OPFS rehydration.
  - `@ifc-lite/parser`: add opt-in `directLazyLookup: true` on `attachDataStoreAccessors` to resolve single-entity `getProperties`/`getQuantities` via `RelationshipType.DefinesByProperties` when on-demand maps are lazy and unmaterialized (O(degree) for single-set entities; multi-set ordering lazily caches `byType` ranks once per store).
  - `@ifc-lite/renderer`: extend finished-scene snapshots (revision 6) with optional compact GPU pages + LOD1 buffers, zero-copy `Uint8Array` subview decoding, `sceneSnapshotPolicyCompatible` (`f32` snapshot adoption on quantized renderers), `Picker.waitLanesReady()` for immediate lane picking after snapshot adoption, pristine-capture preservation across `requantizeEarlyBatches`, and `queue.writeTexture` upload for `SymbolicTextAtlas`.

- [#13552](https://github.com/LTplus-AG/ifc-lite/pull/13552) [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `property-table.ts`, `step-serializers.ts`, and `types.ts` below the 400-line ceiling (`property-table-value.ts`, `step-value-parser.ts`, `ifc-type-enum.ts`) and replace the redundant `as unknown as StepValue` cast in `parseStepValue`, with no public API or behavior change.

- [#13620](https://github.com/LTplus-AG/ifc-lite/pull/13620) [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c) Thanks [@louistrue](https://github.com/louistrue)! - Extract C# marker/tokenising helpers and schema emitters from `generate-ifc-schema` (1/2).
- Updated dependencies [[`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1)]:
  - @ifc-lite/encoding@2.5.1

## 7.2.0

### Minor Changes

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

## 7.1.0

### Minor Changes

- [#11627](https://github.com/LTplus-AG/ifc-lite/pull/11627) [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0) Thanks [@louistrue](https://github.com/louistrue)! - `Quantity` declares the optional `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` fields the quantity collector already attaches to a quantity with its own `Unit`, so code that rebuilds a quantity (such as the mutations overlay) carries them typed instead of dropping them.

### Patch Changes

- [#11490](https://github.com/LTplus-AG/ifc-lite/pull/11490) [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `spatialHierarchy.elementToStorey` now names the storey of an element contained in an `IfcSpace` (or `IfcSpatialZone`) that the storey aggregates, and of that element's aggregated parts. Before, only elements the storey contained directly were mapped, so the same element had a storey after an edit and none on the parsed model.
  
  The server's Rust data model (`element_to_storey` in `ifc-lite-processing`) applies the same rule, so server-parsed models answer the same: direct storey containment still wins, and a space reached through another space counts. An element reached through spaces on more than one storey (a malformed file) goes to the lowest storey express id on both paths, and the server now also maps the aggregated parts of a directly contained element to its storey, as the parser already did. In `@ifc-lite/rules`, the `storey in` prefilter used by AND queries now holds every element `elementToStorey` puts on the storey, so AND and OR return the same elements.

## 7.0.0

### Major Changes

- [#9461](https://github.com/LTplus-AG/ifc-lite/pull/9461) [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c) Thanks [@louistrue](https://github.com/louistrue)! - Typed STEP attribute markers also accept positive integer arrays for `IfcLineIndex` and `IfcArcIndex`, preserving IFC4 indexed-polycurve segments when copying a file element with its own shape. Invalid segment aggregates refuse export.
  
  Breaking type change: code reading `value.typed.value` must now narrow arrays before treating the payload as a scalar. For scalar-only consumers, use `!Array.isArray(value.typed.value)` before reading it as `string | number | boolean`.

### Minor Changes

- [#9865](https://github.com/LTplus-AG/ifc-lite/pull/9865) [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66) Thanks [@louistrue](https://github.com/louistrue)! - Schema-table constants no longer have to be decoded at load. Each generated table's exported constant (`ENTITIES_IFC4X3`, `IFC_DATA_TYPES`, …) is now written `eagerSchemaTable(marker, getter)`, where the marker string names the constant, and returns the same object the getter does. The new exports `eagerSchemaTable` and `eagerSchemaTablesEvaluated` let a bundle's build-tail check tell where a constant was kept (its marker string survives exactly where the constant does) and a test see which constants a realm evaluated. Values and the existing exports are unchanged.

- [#9840](https://github.com/LTplus-AG/ifc-lite/pull/9840) [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192) Thanks [@louistrue](https://github.com/louistrue)! - The generated schema tables in `@ifc-lite/data` (attributes, entities, property sets and data types per IFC version) are less than half their former size and are decoded the first time they are used. They used to be object literals (`attributes.ts` alone was 1 MB of source) that every bundle carrying them compiled and evaluated on load. Each is now a compact string (every string and every object shape named once) that decodes to the same value: the same keys in the same order, including the `parent: undefined` of a root entity. The exported constants (`ENTITIES_IFC4X3`, `IFC_DATA_TYPES`, …) are unchanged and synchronous. New getters `getEntitiesIfc2x3()`, `getEntitiesIfc4Express()`, `getEntitiesIfc4x3()` and `getIfcDataTypes()` return the same arrays, decoding on first call. The parser's cross-schema entity lookup and the package's versioned lookups (`getEntities`, `getAttributes`, `getPropertySets`, `getAttributeXsdTypes`, …) use them, so a bundle whose code reads only the getters (the viewer) decodes no table until something asks. An unbundled Node import still evaluates each exported constant when its module loads, as it evaluated the object literal before (now through the faster decode): `/* @__PURE__ */` lets a tree-shaking bundler drop a constant nothing reads, it does not defer it.

- [#10174](https://github.com/LTplus-AG/ifc-lite/pull/10174) [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f) Thanks [@louistrue](https://github.com/louistrue)! - Add optional `EntityTable.clearTypeOverrides()`, which drops every display-class override set through `setTypeOverride`. The viewer calls it when clearing edits, so a discarded retype no longer leaves its class behind.

- [#10398](https://github.com/LTplus-AG/ifc-lite/pull/10398) [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9) Thanks [@louistrue](https://github.com/louistrue)! - The bundled EPSG data now carries each CRS's area of use, native units and compound components, so headless checks can tell when coordinates lie outside the CRS they claim. The data is a separate lazily loaded module (about 59 KB gzipped, loaded only on first use) and the search index itself is unchanged. New exports: `getEpsgAreaOfUse` / `getEpsgAreasOfUse` (WGS84 bounding box, `west > east` with `crossesAntimeridian` for extents that cross the date line), `getEpsgUnits` (separate horizontal and vertical unit, name and metres per unit), `getEpsgCompoundComponents`, `isLonLatInAreaOfUse` / `isLonLatInEpsgAreaOfUse` (degree margin, antimeridian-aware, `|lat| > 90` and non-finite input are outside, a negative margin throws), `loadEpsgExtentsFetchedDate` / `loadEpsgExtentsDatasetVersion`, and `createEpsgCrsCatalog()`, a synchronous `lookup(code)` / `resolveName(name)` catalog whose area of use is the hull of all current usages and carries `crossesAntimeridian` and a wrap-aware `contains(lon, lat, margin?)`. The extents come from EPSG dataset 13.106 while the main index is 12.054; the licence notice and the exact transformations applied are in the package README. `@ifc-lite/data` is now marked `sideEffects: false`. Regenerate with `pnpm generate:epsg-extents`.

- [#10414](https://github.com/LTplus-AG/ifc-lite/pull/10414) [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49) Thanks [@louistrue](https://github.com/louistrue)! - Preserve explicit literal STEP strings, including dollar and asterisk labels, when copying structural thickness aspects. Existing omitted and derived marker inputs keep their meanings.

- [#9976](https://github.com/LTplus-AG/ifc-lite/pull/9976) [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0) Thanks [@louistrue](https://github.com/louistrue)! - A data store now says what backs it, separately from its schema. `IfcStoreBase.sourceKind` is `'step'` for a parsed STEP file and `'tabular'` for a store a reader built from finished tables (IFCX). `iterateEffectiveEntities` and `countEffectiveEntityTypes` walk the entity table of a `'tabular'` store, where they used to do so only for a store labelled `'IFC5'`. `EffectiveEntitySource` gains `sourceKind` and keeps `schemaVersion` as a deprecated fallback: when `sourceKind` is absent, an `'IFC5'` label still selects the entity table, so a caller that passes the label alone gets the rows it used to get. An explicit `sourceKind` overrules the label. The paths that need STEP records (`export.ifc`, the changes export and its schedule splice, ion upload and its model list, wall joins, hosted openings, stairs and railings, trim/extend, carried joins, curtain walls, remeshing, the IDS worker, the alignment section, the analytic source decoder and registry publishing) refuse a tabular store whatever its schema label. Two sites of the same class still decide by the label alone and are left for a follow-up: the main Export dialog's STEP and merged branches (`ExportDialog.tsx`), and the collab share seed (`share-scope.ts`). Neither is reachable until a reader builds a tabular store under a non-IFC5 label. Loading and exporting STEP and IFCX files is unchanged.
  
  `declareLengthUnitScale` takes the unit's source as an optional third argument, so a reader whose file declares its unit is no longer reported as defaulted.

- [#10023](https://github.com/LTplus-AG/ifc-lite/pull/10023) [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b) Thanks [@louistrue](https://github.com/louistrue)! - Physical-object counts no longer read 0 for a model whose rows are a table rather than STEP records ([#10018](https://github.com/LTplus-AG/ifc-lite/issues/10018)). An IFCX model (and a Rhino `.3dm` import, which builds the same kind of store) showed "Elements with Geometry: 0" in the model metadata panel, and 0 objects in the status bar and viewport summary, because `collectEffectivePhysicalEntityIds` collected the classes to enumerate from `entityIndex.byType`, which such a store leaves empty.
  
  `@ifc-lite/data` now exports `sourceEntityClasses(source)`: the classes a source's own rows carry, read from the STEP type index or, for a tabular source, from the entity table's buckets. It is the class-list counterpart to `iterateEffectiveEntities`, keyed on the same `sourceKind` marker, so the two agree about what a source holds. The buckets are the ones a filtered `iterateEffectiveEntities` call reads, so narrowing a walk this way does not walk the table twice. STEP sources yield exactly the type-index keys they did before.

### Patch Changes

- [#10385](https://github.com/LTplus-AG/ifc-lite/pull/10385) [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89) Thanks [@louistrue](https://github.com/louistrue)! - Depend on proj4 ^2.23.0, the version `@ifc-lite/geo` and the viewer use.

- [#9959](https://github.com/LTplus-AG/ifc-lite/pull/9959) [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4) Thanks [@louistrue](https://github.com/louistrue)! - Retain parser relationship coverage in worker and disk-cache stores so current type quantities do not rebuild a model inventory after cache hydration. Cache format v28 refreshes older viewer entries that lack this metadata.

- [#9467](https://github.com/LTplus-AG/ifc-lite/pull/9467) [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8) Thanks [@louistrue](https://github.com/louistrue)! - Build a hydrated string table's reverse index only when a value lookup or intern needs it. Reuse CSR count/offset maps during construction and read target IDs without allocating full relationship-edge objects. Preserve string positions and first-occurrence lookup, ascending CSR keys, per-key edge order and shadowed relationship IDs.

## 6.4.0

### Minor Changes

- [#8195](https://github.com/LTplus-AG/ifc-lite/pull/8195) [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `iterateEffectiveEntities` walks the entity table of an IFCX (`schemaVersion` `'IFC5'`) source that has no STEP type index, so spaces and every other class are enumerable there instead of the walk finding nothing; a filtered call reads classes from buckets built once per table. New type `DerivedEntities` describes the rows an IFCX reader derived (`retyped`, `added`) that the source file does not state, for exporters.

## 6.3.1

### Patch Changes

- [#8185](https://github.com/LTplus-AG/ifc-lite/pull/8185) [`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46) Thanks [@louistrue](https://github.com/louistrue)! - Resolve deprecated DB_REF compound CRSs offline with the corrected datum operation inherited from their horizontal EPSG component.

## 6.3.0

### Minor Changes

- [#7825](https://github.com/LTplus-AG/ifc-lite/pull/7825) [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241) Thanks [@louistrue](https://github.com/louistrue)! - One `PlacementRelTo` chain walker for TypeScript. `@ifc-lite/data` now exports `walkPlacementChain` (iterative, visited set, no depth cap), pinned to the Rust resolver by shared vectors in `rust/geometry/tests/fixtures/placement_chain_vectors.json`. The placement walkers in `create` (storey chain, storey frame, element transform frames, host geometry frame), `export` (anonymised-export root finder, LOD0 world matrices), `cli` (`--storey` selection) and the viewer (compare world placement, storey elevation) now use it, so a legal chain longer than the old 64/128/256/10 000-link caps resolves instead of being dropped, and a cycle is refused everywhere. `extractPlacementElevation` promotes a 2D `Location` to z = 0 like the Rust reader.

### Patch Changes

- [#7665](https://github.com/LTplus-AG/ifc-lite/pull/7665) [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c) Thanks [@louistrue](https://github.com/louistrue)! - Place DB_REF models correctly ([#7658](https://github.com/LTplus-AG/ifc-lite/issues/7658)). The bundled definitions for EPSG:5682-5685 (DB_REF / Gauss-Kruger zones 2-5) carried the Coordinate Frame rotation signs, and the DB_REF2003/DB_REF2016 compounds EPSG:9928-9935 and the geographic EPSG:5681/5830 and geocentric EPSG:5828 had no datum shift at all, so an IfcMapConversion landed 140-185 m off. All fifteen now use the Position Vector `+towgs84` of EPSG:5826 and agree with PROJ (about 1 cm measured; the tests allow 0.5 m). The EPSG index generator now re-applies these and the earlier [#2904](https://github.com/LTplus-AG/ifc-lite/issues/2904) corrections after every fetch, so a regeneration cannot revert them.

- [#7803](https://github.com/LTplus-AG/ifc-lite/pull/7803) [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d) Thanks [@louistrue](https://github.com/louistrue)! - `firstProjAxis` now follows the schema's `IfcFirstProjAxis` for an Axis within 1e-6 of +X or -X ([#7751](https://github.com/LTplus-AG/ifc-lite/issues/7751)). The renderer's projection cut moved from 1e-6 to a 1e-9 numeric noise floor, so an Axis such as `(1, 1e-7, 0)` with no `RefDirection` gets about `(0,-1,0)` instead of `(0,+1,0)`. An Axis of exactly +X still gets `(0,1,0)` and exactly -X still gets `(0,-1,0)`.

- [#7822](https://github.com/LTplus-AG/ifc-lite/pull/7822) [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89) Thanks [@louistrue](https://github.com/louistrue)! - The cost-lexeme reader now uses `isCompleteStepNumericLiteral` (the one STEP numeric grammar) instead of its own regex copy, and that grammar is pinned by the shared vector file `rust/core/tests/fixtures/step_numeric_vectors.json`, which the Rust tokenizer and byte readers read too (F4-1, [#7778](https://github.com/LTplus-AG/ifc-lite/issues/7778)).

- [#7597](https://github.com/LTplus-AG/ifc-lite/pull/7597) [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63) Thanks [@louistrue](https://github.com/louistrue)! - Keep a PAGE directive's apostrophe operand (`'Para \S\' 5'`) inside its STEP string in the CLI's extract, subset, validate and mutate scanners, the cost-removal reference guard, group-graph reference reads and list parsing. They closed the string at the operand, which dropped real references, shifted argument slots and read `#N` text as a reference.
  
  The geometry content hash (Rust, shipped in `@ifc-lite/wasm`) also walks STEP strings by the shared rule, so a record holding a PAGE-operand literal hashes the same as its equivalent text.

- [#7798](https://github.com/LTplus-AG/ifc-lite/pull/7798) [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7) Thanks [@louistrue](https://github.com/louistrue)! - TS STEP readers match the core grammar ([#7785](https://github.com/LTplus-AG/ifc-lite/issues/7785), [#7790](https://github.com/LTplus-AG/ifc-lite/issues/7790)): `parseStepValue` keeps an overflowing REAL such as `1.E400` as raw text instead of `Infinity`; `readRefList` and the list/attribute splitters (`parseStepList`, the viewer schedule stripper) skip `/* ... */` comments through one shared `splitStepTopLevel` in `@ifc-lite/encoding`; `generateLod0` walks `PlacementRelTo` iteratively and refuses a cyclic placement, reporting the element in the new optional `skipped` list instead of overflowing the stack.
- Updated dependencies [[`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7)]:
  - @ifc-lite/encoding@2.4.0

## 6.2.0

### Minor Changes

- [#7439](https://github.com/LTplus-AG/ifc-lite/pull/7439) [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73) Thanks [@louistrue](https://github.com/louistrue)! - Apply the additive SI offset of an `IfcConversionBasedUnitWithOffset` (°F) wherever a resolved unit's scale is used: `scaleMeasureValue` / `scaledPropertyValue` (model diff) now gives 293.15 K for 68 °F instead of 37.78, and the viewer's display-unit conversion, chart field columns and table-cell write-back keep the unit's offset. `Property` gains an optional `unitSiOffset`, which the mutation overlay carries through. Rules, whose SI conversion is a factor only, report no SI factor for such a value instead of a wrong one.

- [#6971](https://github.com/LTplus-AG/ifc-lite/pull/6971) [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e) Thanks [@louistrue](https://github.com/louistrue)! - Central perf-flag registry ([#6962](https://github.com/LTplus-AG/ifc-lite/issues/6962)). Every runtime perf toggle is declared once in the viewer's `PERF_FLAGS` registry with an owner, a removal condition and its bindings. The existing `__IFC_LITE_*` globals, URL params and sticky keys keep working unchanged; each global-backed flag also accepts a `?perf.<id>=` URL param when the global is unset (for example `?perf.chunks=0`). `@ifc-lite/data` adds the shared `readPerfFlagRaw` reader and `@ifc-lite/geometry` exports `GEOMETRY_PERF_FLAG_BINDINGS`, the bindings of the three flags its host thread reads.

### Patch Changes

- [#7368](https://github.com/LTplus-AG/ifc-lite/pull/7368) [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321) Thanks [@louistrue](https://github.com/louistrue)! - Avoid rebuilding printable ASCII STEP strings character by character while preserving canonical escaped bytes.

## 6.1.0

### Minor Changes

- [#5992](https://github.com/LTplus-AG/ifc-lite/pull/5992) [`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24) Thanks [@louistrue](https://github.com/louistrue)! - An `IfcAxis2Placement3D` with an absent (`$`) `RefDirection` now gets the same local X axis everywhere in TypeScript as the renderer draws ([#5922](https://github.com/LTplus-AG/ifc-lite/issues/5922)). The new `firstProjAxis(axis)` export in `@ifc-lite/data` is the one TypeScript copy of that fill. It mirrors `build_axis2_matrix` in the Rust geometry crate: world X projected onto the plane normal to the Axis, and `(0,0,1) x Axis` when that projection is no longer than 1e-6. So an Axis of exactly -X gets `(0,-1,0)`.
  
  Model compare used world Y there. That turned the compared frame 180 degrees about the Axis relative to the viewer. The LOD0 exporter, the viewer's storey display elevation, and collab `placementToMatrix` each had their own fallback, and those gave a frame 90 degrees off for ±X Axes. The viewer's slab split read such a solid Position as identity. All of these now call `firstProjAxis`, as does `@ifc-lite/create` when it completes an Axis-only placement.

### Patch Changes

- Updated dependencies [[`9828849`](https://github.com/LTplus-AG/ifc-lite/commit/9828849515862f0649f31a6433a5870e77249709)]:
  - @ifc-lite/encoding@2.3.0

## 6.0.0

### Major Changes

- [#5945](https://github.com/LTplus-AG/ifc-lite/pull/5945) [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/data` builds for the browser again. 5.3.0 exported `readPackageVersion` and `UNKNOWN_VERSION` from the package root with a static `node:fs` import, so every Vite app that bundles `@ifc-lite/data` failed its production build on `"readFileSync" is not exported by "__vite-browser-external"` ([#5767](https://github.com/LTplus-AG/ifc-lite/issues/5767)). Both now live on a Node-only subpath, `@ifc-lite/data/node`, and are no longer exported from the root (breaking: import them from `@ifc-lite/data/node`). `@ifc-lite/cli` and `@ifc-lite/mcp` import from there. A test bundles the package root for the browser and fails on any Node builtin reaching it.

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

## 5.3.0

### Minor Changes

- [#5586](https://github.com/LTplus-AG/ifc-lite/pull/5586) [`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398) Thanks [@louistrue](https://github.com/louistrue)! - The MCP server reports the version you can actually install. `VERSION` was the literal `'0.1.0'`, so `--version`, `--help` and the `serverInfo` block of every MCP `initialize` handshake announced 0.1.0 while the package was at 0.19.0 — in the one field a client UI puts in front of an operator.
  
  The CLI had already paid for this exact mistake (a hard-coded `'0.4.0'` that `--version` still reported at 0.22.0) and fixed it with a `readCliVersion` helper. Rather than copy that helper into a second package, it moves to `@ifc-lite/data` as `readPackageVersion`, which both already depend on, so the two shipped servers cannot drift apart on how they answer `--version`. Its behaviour is unchanged: a broken install reports `0.0.0-unknown` on stderr rather than inventing a plausible number.

## 5.2.0

### Minor Changes

- [#5571](https://github.com/LTplus-AG/ifc-lite/pull/5571) [`0f5d174`](https://github.com/LTplus-AG/ifc-lite/commit/0f5d174d2fb726536d1a3a30c7e5415603db72c0) Thanks [@louistrue](https://github.com/louistrue)! - IFC4X3 output now declares `FILE_SCHEMA(('IFC4X3_ADD2'))`, the ISO 16739-1:2024 identifier, instead of the bare `IFC4X3` ([#5351](https://github.com/LTplus-AG/ifc-lite/issues/5351)). ifc-lite already wrote IFC4X3_ADD2's attribute layouts. IfcOpenShell, and the buildingSMART Validation Service built on it, resolves the bare `IFC4X3` token to a later development schema whose layouts differ (`IfcTriangulatedFaceSet`/`IfcTriangulatedIrregularNetwork` put `Closed` before `Normals`, and `IfcMapConversion` has 10 attributes instead of 8), so it rejected conformant files because of the identifier alone.
  
  This applies wherever ifc-lite chooses the identifier: `IfcCreator` with `Schema: 'IFC4X3'`, a `StepExporter` conversion to `IFC4X3`, a `MergedExporter` export to `IFC4X3`, and the Rust STEP and merged exporters (CLI, wasm) when given an explicit IFC4X3 target. A re-export that does not change schema still keeps the source file's own `FILE_SCHEMA` token verbatim. The Rust STEP exporter now follows the TypeScript rule for that too: an explicit target that does not change the schema family keeps the source token rather than writing the target label. The `schema` options still take `'IFC4X3'`, and ifc-lite reads both identifiers as IFC4X3.
  
  `ProjectParams.FileSchemaIdentifier` (added in `@ifc-lite/create` 2.9.0 as the opt-in for this) is deprecated: IFC4X3 output is declared `IFC4X3_ADD2` without it, so it no longer changes the output. It still refuses a `Schema` other than `'IFC4X3'`, and is removed at the next major ([#5562](https://github.com/LTplus-AG/ifc-lite/issues/5562)).
  
  `@ifc-lite/data` exports `fileSchemaIdentifier(schema)`, which maps a schema family to the identifier a writer declares. It is the single source for the TypeScript writers.

## 5.1.0

### Minor Changes

- [#5464](https://github.com/LTplus-AG/ifc-lite/pull/5464) [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5) Thanks [@louistrue](https://github.com/louistrue)! - Adding many elements into a model no longer slows down quadratically ([#5413](https://github.com/LTplus-AG/ifc-lite/issues/5413)). Every `bim.store.add*` call, Flow `Add element` lane and UI add looked up the owner history and representation contexts by walking every entity created so far, so adding 2,000 columns took about 12 s. The effective-entity enumeration now reads a single-class query from a per-class index of created entities, and checks created-entity membership in O(1). The same 2,000 columns now take about 0.4 s, and 4,000 about the same. `MutablePropertyView` gains `getNewEntitiesOfType(type)`, and `EffectiveEntityOverlay` gains two optional members, `getNewEntity` and `getNewEntitiesOfType`. A plain-data overlay without them keeps the previous full scan.

- [#5276](https://github.com/LTplus-AG/ifc-lite/pull/5276) [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f) Thanks [@louistrue](https://github.com/louistrue)! - Add `iterateEffectiveEntities`, the single effective-entity enumeration for a live model session ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). Given a store's entity index and its mutation overlay, it yields every source entity except tombstoned ones and every overlay-created entity, with its effective class (retypes applied) and an `overlayCreated` flag. The overlay can be a `MutablePropertyView` or any object with the same `isDeleted`/`getNewEntities`/`getTypeMutations` shape, such as a worker snapshot. It lives in `@ifc-lite/data` so that packages which do not depend on `@ifc-lite/mutations`, such as IDS, can use it. `@ifc-lite/mutations`' `iterateEffectiveEntityIds` now delegates to it, with the same signature and results.

- [#5546](https://github.com/LTplus-AG/ifc-lite/pull/5546) [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43) Thanks [@louistrue](https://github.com/louistrue)! - Add an effective entity type-count accessor and report queued retypes under their current class in MCP model summaries, audits, and diffs.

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

- [#5305](https://github.com/LTplus-AG/ifc-lite/pull/5305) [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking (`@ifc-lite/ids`):** `PropertyValueResult.dataType` and `PropertySetInfo` properties' `dataType` are now `string | undefined`, where `undefined` means the type is unknown. Code that assumed a `string` must handle `undefined`.
  
  An IDS property facet that requires a `dataType` now **fails** when the property's dataType is unknown, instead of skipping the check ([#5224](https://github.com/LTplus-AG/ifc-lite/issues/5224)). A spec that demanded `IFCBOOLEAN` used to pass `"not-a-boolean-at-all"` whenever the stored property carried no dataType.
  
  - `@ifc-lite/ids`: the new failure type `PROPERTY_DATATYPE_UNKNOWN` holds under every optionality, `prohibited` included, so "cannot verify" is never a pass. It has messages in both formatters and in en/de/fr. Only a property flagged `dataTypeMixed` (an `IfcPropertyTableValue`, whose columns differ in type by design) is exempt, and it defers to the value match, as upstream ifctester does. The property overlay resolver no longer manufactures `''` for a correction created without a dataType. `PropertySetInfo` properties now type `dataType` as `string | undefined` and gain `dataTypeMixed`. A predefined property set's attributes (`IfcDoorPanelProperties.PanelOperation`, …) take their declared EXPRESS type as their dataType.
  - `@ifc-lite/parser`: `IfcPropertyListValue` and `IfcPropertyEnumeratedValue` carry the one `dataType` their members share, and a table sets `dataTypeMixed`. The new export `getAttributeTypeForSchema` returns an attribute's declared EXPRESS type.
  - `@ifc-lite/data`: `Property` gains `dataTypeMixed`.
  - `@ifc-lite/server-client`: `Property` gains `data_type_mixed`, decoded from the server's new `data_type_mixed` column (data-model payload v7).

- [#5281](https://github.com/LTplus-AG/ifc-lite/pull/5281) [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412) Thanks [@louistrue](https://github.com/louistrue)! - Add `isCompleteStepNumericLiteral(token)`, the single STEP REAL/INTEGER grammar check shared by every STEP token reader. `parseStepValue` now uses it, so a corrupted literal such as `1.52.3` (a dropped comma) comes back as its raw token rather than silently truncated to `1.52`.

## 5.0.0

### Major Changes

- [#4958](https://github.com/LTplus-AG/ifc-lite/pull/4958) [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157) Thanks [@louistrue](https://github.com/louistrue)! - `EntityTable` gains `getNameOrUndefined(expressId)`, a display-neutral sibling of `getName` that returns `undefined` for an entity whose `Name` attribute is genuinely absent (STEP `$`) instead of folding it into `''` the way `getName` still does for every existing display caller. **Major, not minor**: `getNameOrUndefined` is a REQUIRED interface member (not optional), so any downstream implementation of `EntityTable` (a typed mock, a third-party table) that doesn't already provide it fails to compile — a source-breaking change, not an additive one. `EntityTableBuilder.add`'s `name` parameter now accepts `string | undefined` so a builder can record that distinction in the first place, and the columnar parser (`@ifc-lite/parser`) now passes a real `undefined` through for an absent `Name` instead of coercing it to `''` before the entity table ever sees it ([#4930](https://github.com/LTplus-AG/ifc-lite/issues/4930)).

### Minor Changes

- [#5009](https://github.com/LTplus-AG/ifc-lite/pull/5009) [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43) Thanks [@louistrue](https://github.com/louistrue)! - Index every schema-resolvable `IfcRelationship` subtype as an exact typed edge, expose exact inbound/outbound relationship rows through the SDK, MCP, and viewer, and allow `related()` queries for every indexed `IfcRel*` name. Bump the cache format so graphs cached before the expanded indexing are reparsed instead of silently omitting the new edge buckets. `@ifc-lite/parser` also exports `resolveEffectiveEntityRecord`, the one place a read model folds a queued retype (name-based re-layout), named and positional edits into an entity record exactly as export writes it; the CLI, MCP and viewer read surfaces use it.

- [#4957](https://github.com/LTplus-AG/ifc-lite/pull/4957) [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77) Thanks [@louistrue](https://github.com/louistrue)! - `EntityTable.getTypeName()` returns the literal string `'Unknown'`, not `null`/`undefined`, for rows it can't resolve, so `getTypeName(id) || fallback` silently kept `'Unknown'` instead of falling back — breaking element duplication on imported models ([#4933](https://github.com/LTplus-AG/ifc-lite/issues/4933)) among other call sites. Added `resolvedTypeName()` to `@ifc-lite/data` (returns `undefined` for the sentinel) and switched every affected lookup in `create`/`parser`/`cli`/`mcp` to use it.

- [#4991](https://github.com/LTplus-AG/ifc-lite/pull/4991) [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c) Thanks [@louistrue](https://github.com/louistrue)! - Add distinct relationship graph edge types for IFC structural activity, member, eccentricity, and IFC2X3 structural-element connections.

## 4.5.0

### Minor Changes

- [#4924](https://github.com/LTplus-AG/ifc-lite/pull/4924) [`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `collectSpatialAncestors` (`@ifc-lite/data`) — the shared upward-traversal resolver for the IfcOpenShell selector's `parent=` construct, walking both spatial containment (`IfcRelContainedInSpatialStructure`) and aggregation (`IfcRelAggregates`) edges to any depth, cycle-safe against a malformed file.
  
  The viewer's selector adapter (`selector-to-rules.ts`) and Filter tab now support `parent=Foo` as a new `parent` `FilterRule` kind instead of refusing it: an element matches when any spatial ancestor's `Name` satisfies the operator (bare, regex, `!=`), and a name no ancestor has reads as an empty result, not "no filter". `query:` value queries remain refused, now documented as deliberately out of scope rather than "not supported yet".

- [#4889](https://github.com/LTplus-AG/ifc-lite/pull/4889) [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940) Thanks [@louistrue](https://github.com/louistrue)! - Let element charts bind to an exact IFC attribute or property, persist the field interpretation, normalize scalar values for aggregation, and report missing sum contributions. Resolve named attributes across every bundled IFC schema so IFC2X3-only and IFC4X3-only classes participate too (`EntityNode.allAttributes()` now consults the store's own schema version). On-demand property extraction reports a property's explicit `Unit` as `unit` plus `unitSiScale`; an unresolvable unit reference is reported as `#<id>` with no scale instead of being dropped.

## 4.4.0

### Minor Changes

- [#4672](https://github.com/LTplus-AG/ifc-lite/pull/4672) [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `extractRelFast`'s hand-written per-STEP-keyword branch ladder (`packages/parser/src/columnar-parser-relationships.ts`) is replaced by a single schema-derived algorithm: for any `IfcRelationship` subtype, the relating (single-reference) and related (reference-or-list) attribute positions are read straight from the codegen-generated schema registries, keyed by the `Relating*`/`Related*` EXPRESS naming convention, not a hand-typed table. `HIERARCHY_REL_TYPES` (the gate that decides which STEP keywords ever reach relationship extraction) is derived the same way, from every concrete `IfcRelationship` subtype across the bundled IFC2X3/IFC4/IFC4X3 registries, replacing an enumeration that [#3964](https://github.com/LTplus-AG/ifc-lite/issues/3964), [#3237](https://github.com/LTplus-AG/ifc-lite/issues/3237) and [#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075) each landed because it was missing one more class.
  
  17 previously wholly-unindexed relationship classes (`IfcRelAssignsToActor`, `IfcRelAssignsToResource`, `IfcRelAssignsToProcess`, `IfcRelAssignsToControl`, `IfcRelAssociatesConstraint`, `IfcRelAssociatesApproval`, `IfcRelAssociatesLibrary`, `IfcRelDeclares`, `IfcRelInterferesElements`, `IfcRelCoversBldgElements`, `IfcRelCoversSpaces`, `IfcRelServicesBuildings`, `IfcRelProjectsElement`, `IfcRelFlowControlElements`, `IfcRelSequence`, and the IFC4X3-only `IfcRelPositions`/`IfcRelAdheresToElement`) each get their own `RelationshipType` enum member and edge, instead of being invisible to the relationship graph. `RelationshipType`-keyed name maps in `relationship-graph.ts`, `parquet-exporter.ts`, `cache/sections/relationships.ts` and `duckdb-integration.ts` were extended for exhaustiveness; the last of those was also converted from a non-exhaustive `Record<number, string>` to `Record<RelationshipType, string>` (it had silently been missing `ConnectsPortToElement`, `ConnectsPorts` and `AssociatesDocument` since they were added).
  
  A handful of concrete relationship subtypes (`IfcRelDefinesByObject`, `IfcRelDefinesByTemplate`, `IfcRelConnectsStructuralActivity`, `IfcRelConnectsStructuralMember`, `IfcRelConnectsWithEccentricity`, `IfcRelConnectsWithRealizingElements`, `IfcRelSpaceBoundary1stLevel`/`2ndLevel`, plus ten IFC2X3-legacy classes such as `IfcRelAssignsTasks`) now pass the schema-derived gate but still have no dedicated `RelationshipType`/edge — a deliberately scoped remainder, not a regression, tracked against [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205).

### Patch Changes

- [#4725](https://github.com/LTplus-AG/ifc-lite/pull/4725) [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `EntityFlags.HAS_GEOMETRY` (and `entities.hasGeometry()`) now reflects an `IfcProduct` descendant's own `Representation` attribute presence instead of a class-bucket guess. Previously every entity of a class in the geometry bucket (`IfcElement`, `IfcSpace`, `IfcSite`, …) was stamped `HAS_GEOMETRY` unconditionally, so a placement-only stub — e.g. an `IfcBuildingElementProxy` authored with `Representation` set to `$` — reported geometry it did not have ([#4666](https://github.com/LTplus-AG/ifc-lite/issues/4666)). The flag still does not cover geometry contributed only by aggregated (`IfcRelAggregates`) children: a container whose own Representation is `$` reads `false` even when its aggregated parts have geometry.

## 4.3.0

### Minor Changes

- [#4504](https://github.com/LTplus-AG/ifc-lite/pull/4504) [`3af8c93`](https://github.com/LTplus-AG/ifc-lite/commit/3af8c938050373cf95c09502573dead0fd425467) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `EntityNode.containedIn()` now resolves duplicate containment against the same reachable-node set `elementToStorey` uses, so the two APIs agree.
  
  When an element is duplicate-declared in more than one `IfcRelContainedInSpatialStructure` edge (a malformed file naming the same element from two different storeys) and the first-declared storey is itself an orphan with no `IfcRelAggregates` edge back to `IfcProject`, `containedIn()` used to return that orphan while `SpatialHierarchyBuilder`'s `elementToStorey` fell through to the reachable, later-declared storey — two APIs answering "which storey is this element on" with a present but different value.
  
  `SpatialHierarchy` gains an optional `reachableSpatialNodes` set, which `SpatialHierarchyBuilder` fills from the `computeReachableSpatialNodes` call it already made when resolving `elementToStorey`, and which survives the worker transport. `containedIn()` reads that set rather than deciding reachability for itself, so the two answers come from one computation and cannot drift. First-declared still wins among reachable containers, and `containedIn()` falls back to the first-declared candidate when no candidate is reachable or the store carries no spatial hierarchy, so a disconnected spatial tree never turns a present answer into `null`.

## 4.2.1

### Patch Changes

- [`1120b6a`](https://github.com/LTplus-AG/ifc-lite/commit/1120b6a3acbbbb579a4e454083b862ed1d445200) Thanks [@louistrue](https://github.com/louistrue)! - `escapeStepString` now encodes ASCII control characters (the C0 range and DEL) as `\X2\00HH\X0\` directives instead of one space each, so a newline in a header field or a serialized string value survives a write-and-read round trip. The record still stays on one line (no raw byte below 32 is written). Shared with the Rust `escape_step_string` through the cross-language vector file both are pinned to.

## 4.2.0

### Minor Changes

- [#4496](https://github.com/LTplus-AG/ifc-lite/pull/4496) [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two of the relationship-graph folds named in [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) that lost information at parse time:
  
  - `IfcRelNests` was indexed onto the exact same `RelationshipType.Aggregates` edge as `IfcRelAggregates`, with no way to tell a nesting edge apart from a real decomposition edge once indexed. It now also lands on a distinct `RelationshipType.Nests` edge (in addition to the existing `Aggregates` edge, so every current consumer — spatial hierarchy, decomposition, the IDS `partOf`/ancestors bridge — is unaffected).
  - `IfcRelAssignsToGroupByFactor` was indexed onto the same `RelationshipType.AssignsToGroup` edge as a plain `IfcRelAssignsToGroup`, and its `Factor` attribute was unreachable from the relationship graph. It now also lands on a distinct `RelationshipType.AssignsToGroupByFactor` edge, and `extractGroupAssignmentFactorOnDemand(store, groupId, memberId)` resolves the `Factor` value (`undefined`, not `0`, when the assignment is plain or absent).
  
  This is a narrow fix for the two folds the issue calls out as live defects, not the full schema-derived relationship-edge migration [#4205](https://github.com/LTplus-AG/ifc-lite/issues/4205) also scopes — the hand-written 17-value `RelationshipType` enum and the hand-written relating/related attribute slots are unchanged.
  
  Two follow-up fixes for consumers that don't filter by relationship type and so double-counted or mislabeled the new secondary edges:
  
  - `ParquetExporter`'s `Metadata.json` `statistics.relationshipCount` counted raw graph edges, so a model with `IfcRelNests`/`IfcRelAssignsToGroupByFactor` relationships reported one extra per such relationship (the new secondary edge counted alongside its broad-bucket edge). It now counts distinct `IfcRel*` records instead.
  - The DuckDB-backed `relationships` SQL table (`@ifc-lite/query`) rendered `rel_type` as `'Unknown'` for both new types — its type→string map was missed when the other three were updated. Added, with the same display strings as those three maps.

## 4.1.0

### Minor Changes

- [#4356](https://github.com/LTplus-AG/ifc-lite/pull/4356) [`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Surface ambiguous direct storey containment as a detectable signal ([#4311](https://github.com/LTplus-AG/ifc-lite/issues/4311)), a follow-up to the first-declared-wins tie-break from [#4248](https://github.com/LTplus-AG/ifc-lite/issues/4248)/[#4310](https://github.com/LTplus-AG/ifc-lite/issues/4310).
  
  An element can be named by more than one `IfcRelContainedInSpatialStructure` edge pointing at different storeys — a malformed-but-real shape both `elementToStorey` and `containedIn()` silently resolved to a single answer, with no way for a caller to tell the containment was contested in the source file.
  
  - `SpatialHierarchy` (`@ifc-lite/data`) gains an optional `ambiguousStorey: Set<number>` field: the element ids whose direct storey containment named more than one distinct storey. `SpatialHierarchyBuilder.build()` / `buildFromCache()` (`@ifc-lite/parser`) always populate it (empty when nothing was ambiguous); it also round-trips through the parser worker transport.
  - `EntityNode.containedInAmbiguous()` (`@ifc-lite/query`) answers the same question per-call, for callers using `containedIn()` instead of the parser's aggregate hierarchy.
  
  Neither `elementToStorey`'s nor `containedIn()`'s existing resolution changes — both still return a single winner. Detection reuses the direct-containment lists (`byStorey` / inverse `ContainsElements` edges) each already builds, so it costs no extra graph traversal.

- [#4376](https://github.com/LTplus-AG/ifc-lite/pull/4376) [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb) Thanks [@louistrue](https://github.com/louistrue)! - Add shared live spatial lookups so worker and server hydration retain spatial-node identity and authored containment changes.

## 4.0.0

### Major Changes

- [#3606](https://github.com/LTplus-AG/ifc-lite/pull/3606) [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `QuantityTable.getForEntity` silently merging two distinct `IfcElementQuantity` instances into one when they share a literal name, misattributing the second instance's quantities to the first instance's GlobalId — the quantity-side counterpart of the same fix on `PropertyTable`.
  
  An entity can carry two rows whose `qsetName` is identical but whose `qsetGlobalId` (the real quantity-set identity) differs — a federated merge of two files, or an exporter that emits the same `Qto_` set twice on one element, both produce this. `getForEntity` grouped rows into a `Map<string, QuantitySet>` keyed on `qsetName` alone, so the second instance's rows landed in the first instance's bucket. `getForEntity` now groups on `(qsetName, qsetGlobalId)`, so two same-named-but-distinct instances stay separate while rows that genuinely belong to one instance still merge exactly as before.
  
  `QuantityTable`/`QuantityTableColumns` gain a `qsetGlobalId: Uint32Array` column (mirroring `PropertyTable.psetGlobalId`), and `QuantitySet` gains an optional `globalId?: string` field reporting the resolved identity. The row-builder field is optional (`qsetGlobalId?: string`, defaulting to `''`), so every existing `QuantityTableBuilder.add(...)` call site in the repo keeps compiling unchanged; two rows that both omit it still merge as before.
  
  This is a MAJOR bump: `QuantityTableColumns` and `quantityTableFromColumns` are pre-existing public exports, and the new `qsetGlobalId: Uint32Array` column is required — an external caller rebuilding a table from its own column data (the deserialization pattern `@ifc-lite/cache` itself uses) no longer compiles until it supplies the column. Only `QuantityTableBuilder.add(...)`'s row field is optional.
  
  The `(qsetName, qsetGlobalId)` grouping loop is now a new exported `groupQuantitySetsByInstance` helper (mirroring `groupPropertySetsByInstance` on the property side), so `@ifc-lite/cache`'s cache-rehydrated `readQuantities` can call the identical algorithm instead of carrying its own copy.

### Minor Changes

- [#3378](https://github.com/LTplus-AG/ifc-lite/pull/3378) [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The STEP string escaper (`escapeStepString`) existed twice in TypeScript: once, private, in `@ifc-lite/data`'s `step-serializers.ts`, and again, exported, in `@ifc-lite/export`'s `step-serialization.ts`. The two bodies were identical — same backslash/quote doubling, same `\X2\`/`\X4\` non-ASCII directive thresholds, same one-space-per-control-character rule. `@ifc-lite/export` already depends on `@ifc-lite/data` with no cycle, so there was no reason for the second copy.
  
  `@ifc-lite/data` now exports `escapeStepString` as the single implementation; `@ifc-lite/export`'s `step-serialization.ts` re-exports it instead of keeping its own copy, so every existing call site is unaffected. The Rust implementation, `ifc_lite_export::step_text::escape`, stays separate — sharing it with TypeScript would need a wasm adapter, which is a bigger change than this one — and continues to be pinned by a hand-kept vector test rather than shared code.
  
  A prior fix ([#3284](https://github.com/LTplus-AG/ifc-lite/issues/3284)) added a test in each of the two TypeScript files asserting that both matched the Rust half's output on the same inputs; with only one TypeScript implementation left, that duplication is gone and the coverage lives once, in `@ifc-lite/data`'s `step-serializers.test.ts`.

- [#3609](https://github.com/LTplus-AG/ifc-lite/pull/3609) [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed `@ifc-lite/export`'s own GLB reader (`parseGLBToMeshData`, published from the package root and shown in the exporting guide) copying `pbrMetallicRoughness.baseColorFactor` straight into `MeshData.color`, the same defect just fixed in `@ifc-lite/cache`'s GLB reader. `baseColorFactor` is defined in LINEAR colour space (glTF 2.0 spec), while the mesh-colour pipeline is sRGB — after the exporter fix that emits linear factors, this reader (unlike `@ifc-lite/cache`'s) still read them as sRGB and rendered a re-imported mesh about 2.3x too dark. It now applies the same inverse IEC 61966-2-1 encode (linear → sRGB) to the R/G/B channels only, clamped to [0, 1]; alpha passes through untouched.
  
  The linear→sRGB conversion (`linearToSrgb`) moved to `@ifc-lite/data` — a package both `@ifc-lite/cache` and `@ifc-lite/export` already depend on — so the two GLB readers share one implementation instead of drifting again.

- [#3408](https://github.com/LTplus-AG/ifc-lite/pull/3408) [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `viewer_isolate` (and the same gap in `viewer_hide`/`viewer_show`/`viewer_colorize`) resolving a `global_id`/`global_ids`/`express_id`/`express_ids` selector by direct lookup only, with no `IfcRelAggregates` expansion. An `IfcElementAssembly` (or any other decomposition container — a wall's `IfcBuildingElementPart`s, a stair used as a container, …) carries no mesh of its own; its parts do. `packages/viewer`'s renderer keys every color/visibility override off actually-rendered mesh ids, so an unexpanded container id in `viewer_isolate` matched nothing, and every rendered entity got dimmed to near-invisible — isolating a geometry-less assembly appeared to blank the whole model. `viewer_hide`/`viewer_show`/`viewer_colorize` had the quieter version of the same bug: a silent no-op on the container id.
  
  `packages/mcp`'s viewer tools now expand any ref with `IfcRelAggregates` children into itself plus every decomposition descendant before it reaches the viewer. A plain element id with no decomposition children passes through unchanged.
  
  `@ifc-lite/data` gains `getAggregatedChildren` and `collectAggregatedDescendants`, the `IfcRelAggregates` traversal this expansion is built on — moved out of `apps/viewer`'s `utils/aggregation.ts` (which re-exports them under their existing names) so both that app and `packages/mcp` share one traversal instead of each carrying its own copy.

- [#3603](https://github.com/LTplus-AG/ifc-lite/pull/3603) [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `PropertyTable.getForEntity` silently merging two distinct `IfcPropertySet` instances into one when they share a literal name, misattributing the second instance's properties to the first instance's GlobalId.
  
  An entity can carry two rows whose `psetName` is identical but whose `psetGlobalId` (the real property-set identity) differs — a federated merge of two files, or an exporter that emits the same `Pset_` twice on one element, both produce this. `getForEntity` grouped rows into a `Map<string, PropertySet>` keyed on `psetName` alone, so the second instance's rows landed in the first instance's bucket and the returned `PropertySet.globalId` answered the wrong pset for them — a silent identity mix-up, not a crash. `getForEntity` now groups on `(psetName, psetGlobalId)`, so two same-named-but-distinct instances stay separate while rows that genuinely belong to one instance still merge exactly as before.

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

- [#3403](https://github.com/LTplus-AG/ifc-lite/pull/3403) [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Test-infrastructure change only, no behaviour change: `escapeStepString`'s coverage in `packages/data/src/step-serializers.test.ts` no longer carries a hand-written literal table asserting it matches the Rust escaper's (`ifc_lite_export::step_text::escape`) output on the same inputs. That table, and the Rust side's own hand-written table pinning the TypeScript output, are replaced by one shared vector fixture (`rust/export/tests/fixtures/step_escape_vectors.json`), consumed by both `packages/data/src/step-escape.parity.test.ts` and `rust/export/tests/step_escape_parity.rs`. This follows the precedent set for the CSV-cell escaper (`csv_cell_vectors.json`) — two independently hand-kept copies of the same expected behaviour can drift apart silently ([#3284](https://github.com/LTplus-AG/ifc-lite/issues/3284) shipped exactly that way), where one shared fixture cannot.
  
  A new `check:step-escapers` script (mirroring `check:csv-escapers`) fails CI if a third full implementation of the escaper appears outside the two canonical ones.

- [#3461](https://github.com/LTplus-AG/ifc-lite/pull/3461) [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the default `FILE_NAME` `time_stamp` written by `generateHeader` (used by every STEP export that does not pass an explicit `timeStamp`) and by `IfcCreator.toIfc()`'s header. Both stamped the current instant as `new Date().toISOString().replace(/[-:]/g, '').split('.')[0]` — e.g. `20260829T140835` — instead of the ISO 8601 date-time (`2026-08-29T14:08:35`) ISO 10303-21's `time_stamp` calls for and every other stamp in this codebase already uses. The stamp stays a UTC instant written without a `Z` designator; only the separators come back.
- Updated dependencies [[`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`82343f7`](https://github.com/LTplus-AG/ifc-lite/commit/82343f75dd2e6029946cbcd0990d3f8fd38a26ad), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c)]:
  - @ifc-lite/encoding@2.2.0

## 3.5.1

### Patch Changes

- [#3325](https://github.com/LTplus-AG/ifc-lite/pull/3325) [`111b733`](https://github.com/LTplus-AG/ifc-lite/commit/111b733b21915522cf9678fb05d4595ac4a8906e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - The Parquet `Type` column now names the IFC class the file declares, instead of the class its `IfcTypeEnum` value coalesces to.
  
  `IfcTypeEnum` maps several STEP class names onto one value on purpose, so the viewer's scope chips show one chip per family: `IfcDoorStandardCase` shares `IfcDoor`, `IfcSlabStandardCase` shares `IfcSlab`, and `IfcDistributionFlowElement` and `IfcDistributionControlElement` both share `IfcDistributionElement`. `EntityTable.getTypeName` resolves through that enum and only falls back to the parsed name when the enum says `Unknown`, so a known-but-coalesced class never reached the fallback and `ParquetExporter` wrote the coalesced name. A nine-entity model exported `IfcDoor` twice for one `IFCDOOR` and one `IFCDOORSTANDARDCASE` line, `IfcDistributionElement` three times for three different classes, and `IfcSlab` for an `IFCSLABSTANDARDCASE` — while `IfcWallStandardCase` came through intact only because it happens to hold its own enum value. The class is unrecoverable once written, and the archive disagreed with `StepExporter`, which re-emits every class verbatim.
  
  `EntityTable` gains an optional `getExactTypeName`, read through the new `exactTypeName(entities, expressId)` helper, which answers the declared class and falls back to `getTypeName` for table shapes that track no parsed names (a pre-v15 cache section, whose bytes never carried the column). Both table builders that keep their own columns now implement the accessor from one shared row reader, `exactNameOfRow`, also newly exported — so a model loaded from the server exports the same class as the same model parsed locally, rather than the coalesced one. `getTypeName` itself is unchanged, so the ~90 grouping, search and display callers that depend on the coalescing — the scope chips among them — keep the answer they had.
  
  CSV, JSON and ifcx exports read the class through other paths and still report the coalesced name; those are not addressed here.

- [#3321](https://github.com/LTplus-AG/ifc-lite/pull/3321) [`758ed93`](https://github.com/LTplus-AG/ifc-lite/commit/758ed93f24d48dd0067568a1e4b62f9380e9d131) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Three IFC classes are no longer reported as a different IFC class.
  
  `IfcTypeEnum` covers a fraction of the schema, so the table behind `IfcTypeEnumFromString` deliberately coalesces some classes onto a coarser one — `IFCDOORSTANDARDCASE` resolves to `IfcDoor`, which is lossy but sound because a door standard case is a door. Three rows pointed somewhere else entirely:
  
  - `IfcTendonAnchor` → `IfcTendon` — siblings under `IfcReinforcingElement`.
  - `IfcFastener` → `IfcMechanicalFastener` — the key's own child, so a plain fastener was reported as the narrower mechanical one.
  - `IfcCableCarrierSegment` → `IfcCableSegment` — siblings under `IfcFlowSegment`; the tray was reported as the cable it holds.
  
  `entities.getTypeName()` returned the wrong class for all three, which the Parquet exporter writes into its `Type` column. The rows are removed, so those classes fall through to the raw parsed name and keep their own spelling. A new test sweeps the whole table against the bundled IFC2X3/IFC4/IFC4X3 registries and fails any row whose key is not the class it resolves to or one of that class's ancestors, so this cannot come back under a different spelling.

## 3.5.0

### Minor Changes

- [#3249](https://github.com/LTplus-AG/ifc-lite/pull/3249) [`c2885ef`](https://github.com/LTplus-AG/ifc-lite/commit/c2885ef575fe57d9bc8e1960bb0ea31cb02f0665) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Recognise `IfcMarinePart` and `IfcFacilityPartCommon` as spatial structure elements.
  
  `SPATIAL_STRUCTURE_TYPE_ENUMS` is the single source of truth for "does this entity belong in the spatial tree". It listed twelve of the fourteen concrete `IfcSpatialStructureElement` subtypes IFC4X3 defines: `IfcMarineFacility` was there but its part type was not, and the generic `IfcFacilityPartCommon` was missing too. `IfcTypeEnum` had no member for either, so `EntityTable.getTypeEnum` answered `Unknown` for them and `isSpatialStructureType` answered `false`.
  
  `SpatialHierarchyBuilder.addSpatialChild` only recurses into a child that `isSpatialStructureType` accepts, so an `IfcMarinePart` or `IfcFacilityPartCommon` aggregated under its facility produced no node at all — the part and every element it contained were absent from the spatial hierarchy, and therefore from the viewer's Hierarchy panel, while the sibling `IfcRoadPart` / `IfcBridgePart` / `IfcRailwayPart` rows appeared normally. A port or quay model built out of `IfcMarinePart` berths showed an empty facility.
  
  Both types now have an `IfcTypeEnum` member with entries in the STEP-name and display-name maps, and both join `SPATIAL_STRUCTURE_TYPE_ENUMS`. The new enum ids are additive (321, 322); no existing id moves.
  
  `spatial-types.test.ts` no longer re-types the entity names by hand. It derives the expectation from `ENTITIES_IFC4X3` — the table generated from buildingSMART's own `SchemaInfo.*.g.cs` — walking the `parent` chain for every non-abstract `IfcSpatialStructureElement` descendant, and asserts in both directions: every such entity is recognised by name AND resolves through the STEP-name map, and nothing in the list is an entity the schema does not call spatial (`IfcProject`, the tree root, and `IfcSpatialZone`, an `IfcSpatialElement` carried deliberately since [#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075), are the documented exceptions). An anti-vacuity assertion pins the derived list so a broken traversal cannot pass over an empty set.

### Patch Changes

- [#3294](https://github.com/LTplus-AG/ifc-lite/pull/3294) [`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - STEP string escaping: a run of control characters now becomes one space per character, not one space for the whole run, matching `ifc_lite_export::step_text::escape`. Both TS escapers used `/[\x00-\x1F\x7F]+/g`, so `"a\t\t\tb"` was written as `'a b'` by TypeScript and `'a   b'` by Rust while each escaper's doc comment claimed it matched the other. ISO 10303-21 6.3.3.4 permits either (it only bars the control byte from a literal); preserving the count loses no information.

- [#3323](https://github.com/LTplus-AG/ifc-lite/pull/3323) [`329008d`](https://github.com/LTplus-AG/ifc-lite/commit/329008d2324204ff39d2ac4a0423add6a60e8907) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `IFC_ENTITY_NAMES` now spells 282 keys it silently omitted, including `IfcWallElementedCase`, `IfcSlabElementedCase`, `IfcBuildingElement`, `IfcDoorStyle`, `IfcWindowStyle` and every `*StandardCase` except `IfcWallStandardCase`, which was the only one of that family already listed.
  
  The map was a hand-maintained literal of 880 entries whose header named a regenerator, `scripts/generate-entity-names.ts`, that has never existed in this repository. The only thing pinning it was a test comparing it against `IfcTypeEnum`, a 128-member subset of the schema, so the other 1000-odd names could go missing unnoticed — and 282 had. Every caller doing `IFC_ENTITY_NAMES[upper] ?? upper` fell through to the raw UPPERCASE STEP keyword for those, so `IFCWALLELEMENTEDCASE` displayed as `IFCWALLELEMENTEDCASE` instead of `IfcWallElementedCase` in the CLI's info/diff output, the MCP query/diff/validation/discovery tools, the parquet export and the viewer's retype path.
  
  It is now emitted by `packages/data/scripts/emit-entity-names.ts` from the `ifc-schema/generated/entities-*.ts` tables, in the same `pnpm --filter @ifc-lite/data run generate:ifc-schema` command that regenerates those tables from the vendored buildingSMART dumps, so a schema bump carries the names along and there is no second list to fall behind. Not every added key is an entity: the dumps also carry defined types, so `IfcLengthMeasure`, `IfcLabel`, `IfcBoolean` and `IfcGloballyUniqueId` are now spelled too. That is harmless at every call site — all of them are indexed `?? upper` lookups and no consumer iterates the map — and it makes the lookup answer for tokens it previously left uppercase. `IfcSolidStratum`, `IfcVoidStratum` and `IfcWaterStratum` are reachable through `IfcTypeEnum` but absent from the dumps, so the emitter adds them by name.
  
  The map is emitted as a literal rather than built at load from the `ENTITIES_*` arrays: a runtime loop over those arrays is not tree-shakable, so it kept all three alive in every bundle that touches a name lookup. Measured with esbuild, minified, on an entry importing only `EntityTableBuilder`: 49,405 bytes (12,932 gzipped) before this change, 681,999 (70,740) built at load, 63,283 (16,780) as a literal — so the 282 recovered names cost ~3.8 KB gzipped instead of ~58 KB. `@ifc-lite/data` is published, so a browser consumer would have paid that for a string map.
  
  `ifc-entity-names.schema-parity.test.ts` re-derives the expectation from `entities-*.ts` and checks it in both directions plus a named required list, so the failure mode a committed artefact introduces — a schema bump that regenerates `entities-*.ts` and leaves `entity-names.ts` behind — fails there instead of degrading display names silently. The emitter itself refuses to write when any source array is empty, rather than emitting a partial map and exiting 0.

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

## 3.4.1

### Patch Changes

- [#3018](https://github.com/LTplus-AG/ifc-lite/pull/3018) [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `scripts/generate-ifc-schema.ts` (the buildingSMART-sourced psets/entities table generator) silently emitting an empty or corrupted table when a `SchemaInfo.*.g.cs` section marker doesn't match — instead of failing the run. `parseProperties`, `parsePartOfRelations` and `parseAttributes` each scanned their upstream source for a per-version marker (`GetPropertiesIFC4x3`, `IfcSchemaVersions.Ifc4x3`, `GetAttributesIFC4x3`) and silently `continue`d past a missing one, unlike the sibling `parseSchemas` which already throws in this case. A renamed or reformatted marker in the upstream C# snapshot therefore produced a syntactically valid but empty table for that version (and, for `parseProperties`, corrupted the *adjacent* version's table too, since its end-of-section boundary is the same marker) — with no error, so the wrong output could be committed and go unnoticed indefinitely, matching a prior real incident where only one schema was regenerated. Verified against real upstream data first (regeneration is still byte-identical to the committed `src/ifc-schema/generated/*` tables), then reproduced the silent-corruption failure by renaming the IFC4X3 properties marker: `psets-ifc4x3.ts` emitted a valid empty array and `psets-ifc4.ts` silently absorbed the rest of the file. All three now throw the same `Could not find <marker> in <file>` error `parseSchemas` already used. `parseObjectTypes`'s missing-marker `continue` for IFC2X3 is kept — verified against upstream that IFC2X3 genuinely has no `GetRelationTypesIFC2x3` section, so an empty result there is correct, not silent failure.
  
  Also make those markers match as whole tokens. The lookups used a bare `indexOf`, and the per-version markers prefix-alias: `GetPropertiesIFC4` is a prefix of `GetPropertiesIFC4x3`, `IfcSchemaVersions.Ifc4` of `IfcSchemaVersions.Ifc4x3`, `GetRelationTypesIFC4` of `GetRelationTypesIFC4x3`. A renamed or removed IFC4 marker therefore resolved onto the IFC4X3 one instead of reporting -1, so the missing-marker throws above could not fire for it. Reproduced by renaming `GetPropertiesIFC4` in the vendored `SchemaInfo.Properties.g.cs`: the generator printed `IFC2X3 725 psets | IFC4 760 psets` (against a 317/408 baseline) — IFC2X3 absorbing the whole IFC4 block and `psets-ifc4.ts` becoming a copy of IFC4X3 — rewrote both tables and exited 0 with `Done.`. The same rename of `GetRelationTypesIFC4` silently gave IFC4 IFC4X3's 154 obj→type pairs instead of its own 132. All per-version marker lookups now go through one `indexOfMarker` helper that requires the next character not to continue an identifier, and `parseObjectTypes` throws for a missing IFC4/IFC4X3 marker while keeping its documented exemption for IFC2X3, which genuinely has no `GetRelationTypesIFC2x3` section upstream. Regeneration remains byte-identical to the committed `src/ifc-schema/generated/*` tables.
  
  Also refuse an upstream whose markers are duplicated or out of order. Making a missing marker read as missing was only half the hazard: the block slicing additionally assumed each marker occurs exactly once and that the markers run in the order the versions are listed, and with either assumption broken the START lookup still succeeded, so nothing threw. Reproduced against the real vendored data both ways. Adding a second `GetPropertiesIFC4` ahead of the definitions — the shape a dispatcher or a doc reference takes — resolved IFC4's start onto it, and `psets-ifc4.ts` was emitted with 725 psets against a 408 baseline (the whole IFC2X3 block absorbed), printing `Done.` and exiting 0. Moving the IFC4X3 method above the IFC4 one made every end-of-section lookup miss it, because each searches forward from its own section's start: IFC2X3 ran to the IFC4X3 marker (1077 psets) and IFC4X3 ran to end of file (1168), again exit 0. All five parsers now resolve their boundaries through one `sectionBounds` helper that throws naming the count on a duplicate and naming the pair on an inversion, and ends each block where the next present one begins — which also retires the per-parser end-marker scans and their `-1 means the next version throws later` reasoning, which was true only while the order held. `parseObjectTypes` keeps its documented IFC2X3 exemption. Regeneration remains byte-identical to the committed `src/ifc-schema/generated/*` tables.

- [#3101](https://github.com/LTplus-AG/ifc-lite/pull/3101) [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `EntityTableBuilder.build()` producing a `typeRanges` entry that does not contain every row of its type when an IFC stream interleaves types.
  
  A type's range is a SPAN — `[firstRow, lastRow + 1]` — which is what `entityTableFromColumns` derives when a caller omits the map (worker-transport rebuild, cache load). The builder instead computed `start + rowCount`, the row COUNT, so for rows 0/2/4 of one type it emitted `[0, 3)` and left row 4 outside the type's own range. The two producers sit in the same module and nothing made them agree; they coincide for every contiguous type, which is what every fixture was, so the divergence was invisible. Both now emit the same span.

- [#2987](https://github.com/LTplus-AG/ifc-lite/pull/2987) [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the STEP/IFC exporter writing non-ASCII characters (accented Latin, Cyrillic, CJK, emoji, etc.) as raw UTF-8 bytes instead of ISO 10303-21 `\X2\`/`\X4\` control directives.
  
  ISO 10303-21 6.3.3.4 restricts a string literal's plain-text bytes to the basic graphic range 32-126; every other character must be a control directive, never a raw byte. A consumer that treats the file's bytes as ISO-8859-1 — the byte encoding the base standard and most real-world IFC tooling assumes for IFC2X3/IFC4/IFC4X3 — turned any name, label, or description carrying a non-ASCII character into mojibake or a broken parse. `escapeStepString` (in both `@ifc-lite/export` and `@ifc-lite/data`, the two copies that back the STEP writer and the shared header/entity serializer) now encodes such characters as `\X2\HHHH\X0\` (BMP) or `\X4\HHHHHHHH\X0\` (non-BMP), matching what our own reader already decodes and what real IFC tools expect.

- [#3008](https://github.com/LTplus-AG/ifc-lite/pull/3008) [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `parseStepValue`/`parseStepList` corrupting a STEP list whose string member contains a literal comma.
  
  `parseStepList` split at every top-level comma while tracking paren/bracket nesting but not quote state, so a string list member with a comma inside it — legal STEP content, and exactly what an `IfcLabel`/`IfcText` value (a description, an address line, ...) is free to contain — split mid-string: `('a,b','c')` came back as `["'a", "b'", "c"]` instead of `['a,b', 'c']`. `@ifc-lite/parser`'s `source-header.ts` had already solved this exact problem for STEP header fields with a quote-aware `splitTopLevel` and documented why a quote-blind splitter mis-splits; this generic list parser — re-exported as the public `parseStepValue` from both `@ifc-lite/data` and `@ifc-lite/parser` — had the same gap. `parseStepList` now tracks single-quoted string state (with `''` escapes) the same way, so parens/brackets and commas inside a quoted member no longer perturb the split.
- Updated dependencies [[`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330)]:
  - @ifc-lite/encoding@2.1.0

## 3.4.0

### Minor Changes

- [#2753](https://github.com/LTplus-AG/ifc-lite/pull/2753) [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2) Thanks [@mpancera](https://github.com/mpancera)! - Index `IfcRelConnectsPortToElement` and `IfcRelConnectsPorts`, so plant topology is traversable.
  
  The ports themselves were always parsed — they are `IfcProduct` subtypes and land in the `EntityTable` like any other product — but neither relationship was in the index, so nothing recorded which element a port belonged to or which port it was joined to. A distribution system therefore read as a set of unrelated parts, and there was no way to answer "what is this pump connected to" from the store.
  
  - `RelationshipType` gains `ConnectsPortToElement = 44` and `ConnectsPorts = 45`, keeping the existing 40-range grouping for connection relationships.
  - Both need their own branch in `extractRelFast`: their two ends are single references at attributes 4 and 5, which neither existing branch reads. The default branch takes attribute 5 as a list, and the `IfcRelConnectsElements` branch skips one attribute first because that entity carries an optional `ConnectionGeometry` ahead of its ends.
  - `IfcRelConnectsPorts.RealizingElement` (the optional element that realises a connection, e.g. a length of duct) is deliberately not read. It is a third party to the connection rather than one of its two ends, and treating it as one would invent an edge between a port and that element.
  
  A plant is walked as element → `ConnectsPortToElement` inverse → its ports → `ConnectsPorts` → the opposite ports → `ConnectsPortToElement` forward → their elements.

### Patch Changes

- [#2904](https://github.com/LTplus-AG/ifc-lite/pull/2904) [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Corrected the `towgs84` Helmert-transform rotation signs for EPSG:31370 (Belgian Lambert 72) and EPSG:3021 (Sweden RT90), and added the missing `towgs84` clause for EPSG:2065 (S-JTSK (Ferro) / Krovak) in the bundled EPSG index. epsg.io's `.proj4` output is not consistent about the Position Vector vs. Coordinate Frame rotation convention, and a rotation triplet published under the wrong convention is syntactically valid but silently mispositions the transform by tens to hundreds of metres.

## 3.3.0

### Minor Changes

- [#2564](https://github.com/LTplus-AG/ifc-lite/pull/2564) [`02079a6`](https://github.com/LTplus-AG/ifc-lite/commit/02079a66042a6e446b9f83f656685f6056020718) Thanks [@louistrue](https://github.com/louistrue)! - One constant for the IFCX header version, exported as `IFCX_VERSION` from `@ifc-lite/data` and re-exported by `@ifc-lite/ifcx`.

  Seven call sites hardcoded this string and they did not agree: six said `ifcx_alpha`, and `@ifc-lite/ifcx`'s own `IfcxWriter` said `IFCX-1.0`. Nothing caught it because `parseIfcx` matches case-insensitively on the substring `ifcx`, so both parse. The same forgiving read is why the Rust exporter could write the version under `header.version` for its entire life while every file it produced was rejected by our own parser ([#2556](https://github.com/LTplus-AG/ifc-lite/issues/2556)).

  **Behaviour change:** `IfcxWriter` / `exportToIfcx` now stamp `ifcx_alpha` instead of `IFCX-1.0`, matching every other writer here and buildingSMART's own reference files. Readers accepting either value are unaffected, and no internal caller was relying on the old string. Layer content addresses are unaffected — the layer paths already wrote `ifcx_alpha`.

## 3.2.4

### Patch Changes

- Updated dependencies [[`b4b3e0c`](https://github.com/LTplus-AG/ifc-lite/commit/b4b3e0cfa8ffa9185e96dc266dd6fdc3fef34797)]:
  - @ifc-lite/encoding@2.0.0

## 3.2.3

### Patch Changes

- [#2497](https://github.com/LTplus-AG/ifc-lite/pull/2497) [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171) Thanks [@louistrue](https://github.com/louistrue)! - `parseStepValue` decodes ISO 10303-21 backslash directives, and the decoder that does it now lives in one place ([#2490](https://github.com/LTplus-AG/ifc-lite/issues/2490)).

  **What changes for a caller.** `@ifc-lite/data`'s `parseStepValue` un-doubled the two lexical doublings (`''` and `\\`) with a directive-blind pair of regexes and stopped there, so a string literal taken from a real IFC file came back with its directives intact: `'\X2\00FC\X0\'` returned those nine characters where the shared decoder returns `ü`, and `'\X2\00FC\X0\\'` returned `\X2\00FC\X0\` where it should return `ü\`. `\X\HH`, `\S\x` and `\Px\` were equally untouched, and the same gap applied inside a list, since `parseStepList` recurses through the same function. All of those now decode. Values written by this module's own escaper are unaffected — it emits non-ASCII raw and never emits a directive, so every `\\` it produces really is a doubled reverse solidus and the round trip was, and remains, exact. That is why this was invisible from inside the package: the reader was the exact inverse of the writer, and only a literal from somewhere else could tell them apart. `parseStepValue` is a public export, so that is a supported way to reach it.

  **Why the escaper does not move with it.** The pair is still closed. Emitting non-ASCII raw stays valid against the new reader — there are no backslashes to double and nothing to decode — and the directive-precedence rule in the shared scan is what keeps a value that merely LOOKS like a directive round-tripping as literal text: `\X2\00FC\X0\` written out as `\\X2\\00FC\\X0\\` reads back as those characters rather than decoding to `ü`. Switching the writer to emit `\X2\` directives would also round-trip, and is a separate decision about output bytes rather than a correctness fix.

  **One decoder instead of two.** The implementation is now `decodeStepStringLiteral`, exported from `@ifc-lite/encoding` (the additive API, hence the minor there). `packages/parser/src/source-header.ts` had written the same scan privately in [#2486](https://github.com/LTplus-AG/ifc-lite/issues/2486) after its own directive-blind regex corrupted non-ASCII header fields on round trip; that copy is deleted and both readers call the shared one. Its behaviour is unchanged — the code moved verbatim — so header parsing is byte-for-byte what it was. Two independent copies of a decoder this subtle is exactly how the second directive-blind regex survived, and the resolution is genuinely not two passes: a doubling pass run first eats a directive's own terminator whenever an escaped backslash follows it (`\X2\00FC\X0\` + `\\` ends in three backslashes), leaving an unterminated `\X2\` that never decodes.

  **A new dependency edge, `@ifc-lite/data` -> `@ifc-lite/encoding`.** It is acyclic — `@ifc-lite/encoding` has no dependencies of its own and imports nothing from `@ifc-lite/data` — and free in practice: every package that consumes `@ifc-lite/data` (parser, export, sdk, bcf, create, lists) already installs `@ifc-lite/encoding`. Released as a patch for `@ifc-lite/data`: no exported API changes, and the behavioural difference is a decode that was missing.

- Updated dependencies [[`eb39b27`](https://github.com/LTplus-AG/ifc-lite/commit/eb39b27f5eba186b23b3a683c25fff2c60084d9c), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/encoding@1.16.0

## 3.2.2

### Patch Changes

- [#2233](https://github.com/LTplus-AG/ifc-lite/pull/2233) [`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `EntityTable.setTypeOverride` storing a UI retype's class name in whatever casing the caller passed instead of canonicalising it.

  A "change class" retype hands `setTypeOverride` a raw UPPERCASE IFC class token (e.g. `IFCBUILDINGSTOREY`), and `getTypeName` echoed the override straight back unchanged. `isSpatialStructureTypeName` — and any other case-sensitive `*Name` predicate built off `IfcTypeEnumToString`'s PascalCase output — matches against the PascalCase form only, so a retyped entity's new class silently stopped being recognised as part of the spatial tree, even though the case-insensitive `isStoreyLikeSpatialTypeName` correctly saw it. `setTypeOverride` now canonicalises the incoming name to PascalCase before storing it, so `getTypeName` and every name-based predicate agree regardless of the casing a caller passes in.

  `EntityTable` has three independent implementations — the columnar table in `@ifc-lite/data`, the cache-restored table in `@ifc-lite/cache`, and the server-backed table in `apps/viewer` — and all three stored the override verbatim. Fixing only one would have left the same retype behaving differently depending on whether the model came from a fresh parse, a cache restore, or the server, which is harder to diagnose than the original bug. All three now canonicalise identically.

- [#2319](https://github.com/LTplus-AG/ifc-lite/pull/2319) [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add the four entities missing from `IFC_ENTITY_NAMES` — `IfcProxy`, `IfcSolidStratum`, `IfcVoidStratum`, `IfcWaterStratum`. All four are representable in `IfcTypeEnum`/`IfcTypeEnumToString`, but were absent from the UPPERCASE→PascalCase table, so any direct `IFC_ENTITY_NAMES[upper] ?? upper` lookup fell through to the raw UPPERCASE STEP keyword instead of the PascalCase name. That affects `@ifc-lite/mcp`'s `query`/`diff`/`validation`/`discovery` tools and `@ifc-lite/cli`'s `info`/`diff` commands whenever a model contains one of these types — and `IFCPROXY` in particular is minted by `schema-converter.ts` itself when downgrading IFC4X3 entities to IFC4, so it is not an exotic case.

  The file's header claimed it was auto-generated and must not be edited by hand, naming `scripts/generate-entity-names.ts` as the way to regenerate it. That script does not exist anywhere in the repository and is referenced nowhere else, so the table is in practice maintained by hand and no regeneration path was available to fix the drift. The header now says so, rather than directing the next maintainer to a command that cannot be run.

  A completeness test (`ifc-entity-names.test.ts`) now pins every `IfcTypeEnum` member with a known PascalCase spelling against `IFC_ENTITY_NAMES`, so future drift — including a regeneration that drops entries again — fails loudly instead of silently degrading display names.

- [#2241](https://github.com/LTplus-AG/ifc-lite/pull/2241) [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095) Thanks [@louistrue](https://github.com/louistrue)! - Cap the `safeUtf8Decode` scratch buffer so an oversized one-off decode no longer retains its full allocation for the lifetime of the realm.

  The scratch grew by doubling to the largest subarray ever decoded and was never released. That is the right trade for the 50-500 byte per-entity reads the helper was written for, but a single whole-source decode pushed it to the next power of two above the file size and kept it there: a 342 MB model pinned 512 MB, measured as 30% of the viewer's main-thread heap ([#2183](https://github.com/LTplus-AG/ifc-lite/issues/2183)).

  Decodes at or under 4 MiB keep the existing reused buffer unchanged. Larger ones now get a throwaway buffer, since reuse only pays off for a buffer that is hit repeatedly and a one-off giant decode never is.

- [#2179](https://github.com/LTplus-AG/ifc-lite/pull/2179) [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `QuantityTable.sumByType` from silently ignoring its declared `elementType` filter.

  `sumByType(quantityName, elementType?)` declares an optional element-type filter, but two of the three implementations were arity-1 closures that dropped it: the columnar table in `@ifc-lite/data` and the cache-restored table in `@ifc-lite/cache`. The third — the server-backed table in `apps/viewer` — honours it for real, resolving ids through `entities.getByType`. So three implementations of one interface disagreed, and a caller holding the interface type had no way to tell which behaviour it would get.

  The failure mode mattered more than the type-level inaccuracy: a dropped filter returns a total over _every_ element rather than an error, and in a quantity context a plausible wrong number is worse than a loud failure. No caller passes the second argument today, so nothing changes for existing code.

  Neither implementation can honour the filter as written — both see only `entityId` per row, with the entity-type mapping living in `EntityTable`. Rather than leave the contract lying, both now throw when `elementType` is passed, naming the supported route (resolve ids via `entities.getByType(elementType)` and total the matching rows). The interface doc records why.

## 3.2.1

### Patch Changes

- [#2100](https://github.com/LTplus-AG/ifc-lite/pull/2100) [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop four package-level failures from being reported as ordinary results.

  - `@ifc-lite/data` / `@ifc-lite/cache`: a List-typed property with no value
    came back as `[]` — a real empty list — because the NULL string sentinel
    resolved to `''` and the resulting `JSON.parse` throw was swallowed. NULL
    now reads as `null`, matching the string branch beside it, and a genuinely
    unparseable list value logs once (latched) before falling back to `[]`.
  - `@ifc-lite/create`: `extractWallSegmentsForStorey` silently defaulted to a
    metre length-unit scale when unit extraction threw, mis-scaling every
    extracted wall segment on a millimetre model. It now warns with the error,
    matching `resolveSpatialAnchor` / `resolveDuplicateSource`.
  - `@ifc-lite/cli`: `ifc-lite schema` printed a reduced built-in schema as if
    it were the full SDK surface when `@ifc-lite/sandbox/schema` could not be
    loaded; it now says so on stderr and exits non-zero (stdout is still pure
    JSON, unchanged shape), so a piping caller that discards stderr still sees
    the failure. `--version` no longer reports a hard-coded `0.4.0` when
    `package.json` is unreadable — it reports `0.0.0-unknown` and explains why
    on stderr.
  - `@ifc-lite/geometry`: the shard and finalise paths that fall back from a
    SharedArrayBuffer view to a materialised (file-sized) copy now say so once
    per worker, matching the streaming-prepass path that already did.

## 3.2.0

### Minor Changes

- [#2031](https://github.com/LTplus-AG/ifc-lite/pull/2031) [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275) Thanks [@louistrue](https://github.com/louistrue)! - **schema**: `isKnownType` and `normalizeIfcTypeName` now answer for every bundled IFC schema (IFC2X3 + IFC4 + IFC4X3), not just the IFC4_ADD2_TC1 codegen pin (issue [#2003](https://github.com/LTplus-AG/ifc-lite/issues/2003)).

  Both read `isKnownEntity` / `getEntityMetadata`, which are generated from the pin and answer "unknown" for any class it does not carry. Measured on the bundled tables: 251 real classes, including 100 `IfcObjectDefinition` ones — the IFC2X3 classes IFC4 dropped (`IfcMove`, `IfcScheduleTimeControl`, `IfcSpaceProgram`, `IfcServiceLife`, `IfcOrderAction`, …) and the IFC4X3 infrastructure classes it never had (`IfcRoad`, `IfcSignal`, `IfcAlignment`, `IfcRailway`, `IfcMarineFacility`, …). `normalizeIfcTypeName` had the same blind spot from the other side: it fell through to "preserve as-is", so `'IFCROAD'` stayed `'IFCROAD'` instead of canonicalizing to `'IfcRoad'`.

  Both now resolve against the schema union first and fall back to the pin, the same order `getInheritanceChainAcrossSchemas` uses.

  `isKnownType` is still a guard, not a pass-through. Typos (`IfcWal`, `IfcRoadd`), vendor extensions, and the 138 EXPRESS _defined types_ the upstream SchemaInfo tables carry as entity rows are all still rejected — 132 named by the cross-schema `IFC_DATA_TYPES` table (`IfcLengthMeasure`, `IfcBoolean`, `IfcCountMeasure`, …) and 6 more that only the pin's own `SCHEMA_REGISTRY.types` map names (`IfcBinary`, `IfcArcIndex`, `IfcLineIndex`, `IfcComplexNumber`, `IfcCompoundPlaneAngleMeasure`, `IfcPropertySetDefinitionSet`). None of the 776 pinned classes appears in either table, so no IFC4 answer changes.

  It answers known-ness, not instantiability: abstract supertypes (`IfcProduct`, `IfcRoot`) are real IFC classes and still answer `true`, exactly as they did before. Rejecting those is a separate, pre-existing question — `main` already accepts 123 of them — tracked in [#2035](https://github.com/LTplus-AG/ifc-lite/issues/2035).

  **data**: exports `IFC_DATA_TYPES`, the raw bundled defined-type table, for the same reason the `ENTITIES_*` tables are exported: a synchronous guard deciding "is this a class I may instantiate?" has to subtract the defined types, and the existing `findDataType` is async.

## 3.1.0

### Minor Changes

- [#1935](https://github.com/LTplus-AG/ifc-lite/pull/1935) [`9a7b5a2`](https://github.com/LTplus-AG/ifc-lite/commit/9a7b5a2fc1bb85ce60e954ccf7819829e43431d6) Thanks [@louistrue](https://github.com/louistrue)! - fix(query): make `whereProperty` actually filter STEP-parsed models

  `EntityQuery.whereProperty()` returned `[]` for every `.ifc` (STEP) model, for
  any property-set name, silently — no error, no warning. `applyPropertyFilters`
  only consulted `store.properties.findByProperty`, but a STEP parse deliberately
  leaves the columnar property/quantity tables empty and routes reads through the
  on-demand maps (issue [#577](https://github.com/LTplus-AG/ifc-lite/issues/577)), so that lookup could only ever return nothing. The
  read path (`EntityNode.property`, `QueryResultEntity.getProperty`) resolved the
  same data correctly, so a model that plainly carried the property still filtered
  to nothing. [#577](https://github.com/LTplus-AG/ifc-lite/issues/577) / [#578](https://github.com/LTplus-AG/ifc-lite/issues/578) fixed this class on the read path and left the filter
  path behind; this is that other half.

  `whereProperty` now picks a strategy per store. When the property table reports
  an explicit zero row count it resolves the surviving candidates through
  `store.getProperties` / `store.getQuantities`, the same accessors the read path
  uses; otherwise it answers off the table's name indices as before. Only an
  explicit zero selects the fallback — a duck-typed store whose table omits the
  optional `count` keeps the indexed path, because every store written before
  `count` existed implements `findByProperty` for real. The fallback is
  candidate-scoped, and each entity is resolved at most once _per source_ across
  all filters: property sets and quantity sets have separate caches, so an entity
  reached by both sides costs one `getProperties` and one `getQuantities`, never
  one per filter.
  Nothing is materialised onto `store.properties`, so IDS keeps reading the richer
  on-demand property shape.

  Quantity sets are folded into the same call on every store, making the
  documented `whereProperty('Qto_WallBaseQuantities', 'NetSideArea', '>', 10)`
  form work; previously a `Qto_` filter matched nothing on any path.

  Matching is ANY-match: an entity passes when any property of that name, in any
  set of that name, satisfies the operator. That is what
  `PropertyTable.findByProperty` already did, so the two strategies agree with
  each other. It deliberately differs from the single-value read path, which
  returns the first match — the two disagree only for an entity carrying the same
  property twice, and that divergence is pinned by a test.

  `@ifc-lite/data` gains two additive optional interface members and one new
  export: `QuantityTable.findByQuantity` (the quantity mirror of `findByProperty`,
  answered off the quantity-name index), `count` on `IfcStoreBase`'s property and
  quantity tables, and `comparePropertyValues` — the definition of property-filter
  comparison semantics shared by the store-level property tables (same-type only,
  `null` never matches, `==` aliases `=`). `@ifc-lite/cache` and the viewer's
  server-converted store now use
  `comparePropertyValues` instead of local copies: the cache copy had no boolean
  branch, so a cache-restored `findByProperty('IsExternal', '=', true)` silently
  returned `[]`, and the server copy ignored the operator entirely and compared
  with `===`, so `'>' 60` answered `= 60`.

  **Cost.** Filtering a STEP model is now real work where it used to be an instant
  wrong answer. The shape of that work: the filter resolves property sets **per
  candidate**, so cost is proportional to how many entities reach the filter, not
  to how many carry the property. Scope with `ofType(...)` / `onStorey(...)` before
  `whereProperty(...)` — an unscoped `query.all().whereProperty(...)` resolves
  every entity in the model. The guide and the package README now say so.

  This per-candidate path covers more than a fresh `.ifc` parse. A cache written
  from a STEP parse serialises the empty property table verbatim, so a
  cache-restored `.ifc` model reports `count === 0` and takes the same fallback;
  the viewer's server-converted store reports `count: 0` too. What decides the
  path is the store rather than the file format: a store carrying table rows is
  answered from the index, and one reporting no rows resolves per candidate.

  Those indexed stores are deliberately kept off the per-candidate path: folding
  quantities by resolving every candidate would have made a `Qto_` filter cost
  them per candidate as well, so the quantity side goes through the new
  `findByQuantity` name index instead. Where an indexed store's cost moves at all
  it is because the query is answered rather than silently returning nothing — a
  `Qto_` filter that used to match zero entities now matches the real set.

## 3.0.0

### Major Changes

- [#1864](https://github.com/LTplus-AG/ifc-lite/pull/1864) [`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7) Thanks [@louistrue](https://github.com/louistrue)! - Remove `EntityTable.getGlobalIdMap()`.

  It was added alongside `getExpressIdByGlobalId()` for BCF integration and never
  used — the BCF lookup, tier-0 scan, export adapter, embed handler and CLI
  diagnostics all call `getExpressIdByGlobalId()` (point lookups). No caller ever
  needed the materialized map.

  Carrying it had a real cost: every implementation returned
  `new Map(globalIdToExpressId)`, a full defensive copy that would have doubled the
  peak memory of the largest string-keyed structure in the table the moment anyone
  called it, and it froze a `Map` return type into the canonical interface that
  three builders had to keep satisfying in lockstep.

  Migration: use `getExpressIdByGlobalId(globalId)` for GlobalId → expressId, and
  the existing `getGlobalId(expressId)` column accessor for the reverse. Both are
  unchanged.

### Minor Changes

- [#1857](https://github.com/LTplus-AG/ifc-lite/pull/1857) [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f) Thanks [@louistrue](https://github.com/louistrue)! - Add the canonical storey-elevation definitions (`findStoreyByElevation`, `STOREY_ELEVATION_MATCH_TOLERANCE_M`, `IFC_BUILDING_STOREY_ELEVATION_INDEX`, `IFC_BUILDING_STOREY_PLACEMENT_INDEX`) next to the `SpatialHierarchy` interface they implement, so every path resolves a storey from a Z the same way (issue [#1841](https://github.com/LTplus-AG/ifc-lite/issues/1841)).

  `getStoreyByElevation` had four implementations and three of them disagreed with the fourth: `SpatialHierarchyBuilder` returned `null` beyond a 1m band, while the worker-transport rehydration in `@ifc-lite/parser`, the IFCX hierarchy builder, and the viewer's server-loaded path all snapped to the nearest storey unconditionally. The same Z could therefore resolve to a different storey depending on entry path, and even on which side of the worker boundary the store was read. All four now call the shared resolver; behaviour follows the tolerance-bounded rule.

### Patch Changes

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

## 2.8.0

### Minor Changes

- [#1800](https://github.com/LTplus-AG/ifc-lite/pull/1800) [`3441fb9`](https://github.com/LTplus-AG/ifc-lite/commit/3441fb9e902daea8ed7d6f1a692e75618bbecb7e) Thanks [@louistrue](https://github.com/louistrue)! - Preserve the STEP token kind (Enum vs quoted String) through the columnar parser ([#1799](https://github.com/LTplus-AG/ifc-lite/issues/1799)). `EntityExtractor` now records which top-level attributes were bare enumeration tokens (`.USERDEFINED.`) in a new optional `IfcEntity.enumAttrIndices` side channel — the value representation is unchanged (enums are still stored as dotted strings), so existing consumers are unaffected. `extractRootAttributesFromEntity` rejects enum tokens on the unknown-type fixed-index fallback by token KIND instead of the [#1779](https://github.com/LTplus-AG/ifc-lite/issues/1779) dotted-string shape heuristic: a quoted string that merely looks like an enum (`'.USERDEFINED.'`) now survives, exactly matching the Rust server path's `AttributeValue::String` / `AttributeValue::Enum` split, while a bare `PredefinedType` enum landing on a fallback slot (e.g. IFC4X3 `IfcAlignment` attr 7) is still blanked.

## 2.7.0

### Minor Changes

- [#1769](https://github.com/LTplus-AG/ifc-lite/pull/1769) [`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Demesher: selective per-element mesh simplification with lightweight IFC re-export ([#1767](https://github.com/LTplus-AG/ifc-lite/issues/1767)). `@ifc-lite/export` gains `DemeshSession` — pick elements (usually the heaviest, see `heaviest(n)`), escalate simplification one level per `simplify()` call (levels 1-4 = internal-cavity removal + vertex-clustering decimation at target ratios 0.5/0.25/0.10/0.03, level 5 = bounding-box collapse) with render-ready replacement meshes for live scene updates, then export a lighter IFC separately via `exportIfc()`, which authors `IfcTriangulatedFaceSet` geometry and prunes the replaced representation subgraphs (IFC2X3 input auto-upconverts to IFC4). Also exported: `applySimplifiedGeometry` and the supporting types.

  `@ifc-lite/geometry` gains `GeometryProcessor.simplifyMeshes()` backed by the new wasm `simplifyMeshes` API (`SimplifiedMeshes`). `@ifc-lite/cli` gains `ifc-lite simplify <file.ifc> --level 1..5 [--ids ...] --out light.ifc [--json]` for dev/testing. `@ifc-lite/data` / `@ifc-lite/mutations` widen `IfcAttributeValue` with a write-only `{ real: number }` marker (serialized by `stepReal()` in `@ifc-lite/export`) so tessellation coordinates always carry a decimal point.

- [#1785](https://github.com/LTplus-AG/ifc-lite/pull/1785) [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90) Thanks [@louistrue](https://github.com/louistrue)! - IDS validation on server-parsed models now matches candidate values for multi-valued properties (enumerated / bounded / list / table), for INSTANCE-attached properties, identically to the in-browser path ([#1766](https://github.com/LTplus-AG/ifc-lite/issues/1766)). The server emits the same `values[]` candidate array `parsePropertyValue` produces — enumerated/list members, bounded lower/upper/setPoint (deduped), table defining-then-defined values — as a JSON-encoded nullable `values_json` column (data-model cache v4 → v5, sparse: only multi-value rows). The decoder parses it, `convertServerDataModel`'s `materializeProp` attaches it to the property entry, and the existing IDS bridge (`projectProperty` → facet `candidateValues`) consumes it unchanged, so a facet passes when the constraint matches ANY candidate (not just the joined display value). `@ifc-lite/data`'s `Property` gains an optional `values?: string[]`.

## 2.6.0

### Minor Changes

- [#1778](https://github.com/LTplus-AG/ifc-lite/pull/1778) [`564a800`](https://github.com/LTplus-AG/ifc-lite/commit/564a800e997322d863aac84127497ef4f8310ac3) Thanks [@louistrue](https://github.com/louistrue)! - Server-parse path now resolves the Lists attribute columns `Description`, `ObjectType`, `PredefinedType`, and `Tag` identically to the in-browser (WASM) path ([#1765](https://github.com/LTplus-AG/ifc-lite/issues/1765)). The server extracts them at the SAME schema-registry positions the WASM path resolves attribute names against — via a Rust index table generated from `@ifc-lite/parser`'s `SCHEMA_REGISTRY` (`scripts/generate-server-attr-indices.mjs`) — so the traps hold on both paths: `IfcSite` attr 7 (LongName) never surfaces as Tag, `IfcWallType` attr 4 (ApplicableOccurrence) never surfaces as ObjectType, and `CompositionType` enums never leak into PredefinedType. Data-model payload bumped to v4 with nullable `description`/`object_type`/`tag`/`predefined_type` entity columns; `@ifc-lite/data`'s `EntityTable` gains optional `getTag`/`getPredefinedType` accessors (server-parsed stores implement them; the WASM path keeps its on-demand source extraction).

- [#1772](https://github.com/LTplus-AG/ifc-lite/pull/1772) [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7) Thanks [@louistrue](https://github.com/louistrue)! - Fix STEP REAL serialization and string-attribute quoting.

  `toStepReal` / `serializePropertyValue` (export) and `serializeValue` (data) appended a bare `.` to JavaScript's exponent notation, emitting invalid ISO-10303-21 literals (`5e-8` -> `5e-8.`, `1e21` -> `1e+21.`) and leaving a nonconforming lowercase `e` (`1.5e-7`). A single shared `formatStepReal` helper now performs the mantissa/`E` rewrite (`5.E-8`, `1.E+21`, `1.5E-7`), and `toStepRealScaled` reuses it.

  `serializeAttributeValue` (export) now always emits a quoted+escaped STEP string when the edited attribute's source token is a quoted string, so user free-text like `[#12](https://github.com/LTplus-AG/ifc-lite/issues/12)`, `$`, `*`, or `.FOO.` can no longer be reinterpreted as an entity reference, null/derived marker, or enum.

### Patch Changes

- [#1772](https://github.com/LTplus-AG/ifc-lite/pull/1772) [`cc92f17`](https://github.com/LTplus-AG/ifc-lite/commit/cc92f171661eb8e27170bcc0360336df819f9ab7) Thanks [@louistrue](https://github.com/louistrue)! - Fix deterministic GlobalId first character and STEP header escape round-trip.

  `deterministicGlobalId` masked its first output character with the full 6-bit alphabet, but a valid 22-char IFC GlobalId encodes only 2 bits in its first character (128 = 2 + 21\*6). The id is now stamped from the hash's 128-bit state MSB-first exactly like `uuidToIfcGuid`'s compression, so it always decodes to a well-formed 128-bit UUID and re-encodes bit-exactly. This also fixes a severe entropy loss in the previous stamping: it read each state word's LOW 6 bits while evolving it with a 32-bit multiply (which never propagates high bits downward), leaving ~24 bits of effective entropy and real collisions at ~10k seeds; the full-state stamping is collision-free across 100k adversarial seeds.

  Header string round-trip no longer corrupts ISO-10303-21 escapes: `parseSourceHeader` now decodes `\X2\`, `\X\`, `\S\` and `\Px\` directives to real Unicode (via the canonical `decodeIfcString`) instead of leaving them for the writer's backslash-doubling escaper to mangle (`Tr\X2\00FC\X0\mpler` no longer becomes `Tr\\X2\\00FC\\X0\\mpler`), and collapses the `\\` escape to a single literal backslash first, so `C:\temp` is byte-stable across repeated write/read cycles instead of growing backslashes. The shared STEP string escaper (data) also collapses control characters to a space so a header/attribute value can never inject a physical line break.

## 2.5.3

### Patch Changes

- [#1700](https://github.com/LTplus-AG/ifc-lite/pull/1700) [`422d47d`](https://github.com/LTplus-AG/ifc-lite/commit/422d47dde37c7168ce4a547fc0a4f966649c1762) Thanks [@louistrue](https://github.com/louistrue)! - Harden the immediate-Container spatial level ([#1591](https://github.com/LTplus-AG/ifc-lite/issues/1591) follow-up):

  - The spatial hierarchy now records an aggregated-descendant containment walk for ANY spatial container node, not just storeys, via a new optional `SpatialHierarchy.elementToContainer` map (also carried across data-store transport). A part nested through an IfcElementAssembly under an IfcBridgePart / IfcRoadPart / IfcSpatialZone now resolves that container instead of a blank cell. Storey-only `elementToStorey` semantics are unchanged.
  - The list engine matches the spatial level string case-insensitively, so a hand-edited / imported list carrying `container` resolves the Container level rather than silently falling back to the storey name. An empty or unrecognised level still defaults to Storey.

## 2.5.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

## 2.5.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

## 2.5.0

### Minor Changes

- [#1642](https://github.com/LTplus-AG/ifc-lite/pull/1642) [`d758460`](https://github.com/LTplus-AG/ifc-lite/commit/d758460dce1a564286a9af5579b0a2ba72dfa81d) Thanks [@louistrue](https://github.com/louistrue)! - Carry a spatial node's IFC `LongName` through the hierarchy so the spatial structure can show both the short code and the descriptive label, e.g. "01" + "Main Residence" (issue [#1634](https://github.com/LTplus-AG/ifc-lite/issues/1634)):

  - `@ifc-lite/data`: `SpatialNode` gains an optional `longName?: string` (the descriptive name, kept only when present and distinct from `name`). Additive and optional; existing consumers are unaffected.
  - `@ifc-lite/parser`: `SpatialHierarchyBuilder` now reads `LongName` off the source record by schema attribute _name_ and populates `SpatialNode.longName`. Resolving by name (not a fixed index) keeps it correct across the IfcRoot family, since `IfcProject` carries `LongName` at a different index than the `IfcSpatialStructureElement` subtypes; the lookup spans the bundled schema union (2X3 + 4 + 4X3) via the new `getAttributeNamesAcrossSchemas`, so IFC4.3 facility/infra containers (`IfcFacility`, `IfcBridge`, `IfcRoad`, …) outside the parser's IFC4 codegen pin resolve too. When `Name` is empty it falls back to `LongName` for the primary label. The source-less `buildFromCache` path leaves it undefined, exactly like storey elevation. `data-store-transport` serializes the new field so the worker→main transfer preserves it.
  - `@ifc-lite/ifcx`: the IFCX/IFC5 hierarchy builder populates `SpatialNode.longName` from `bsi::ifc::prop::LongName` for parity.

## 2.4.0

### Minor Changes

- [#1580](https://github.com/LTplus-AG/ifc-lite/pull/1580) [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47) Thanks [@louistrue](https://github.com/louistrue)! - Plumb the IFC measure type through the property pipeline so consumers can show units (issue [#1573](https://github.com/LTplus-AG/ifc-lite/issues/1573)):

  - `@ifc-lite/data`: `Property` gains an optional `dataType?: string` carrying the raw IFC measure value type (e.g. `"IFCVOLUMETRICFLOWRATEMEASURE"`) of a typed nominal value. Additive and optional; existing consumers are unaffected.
  - `@ifc-lite/mutations`: the `PropertyExtractor` function type now carries the same optional `dataType?` per property, and `MutablePropertyView.getForEntity` preserves it through the base and mutation-merge paths, so a property's measure type survives the merge for unit display.
  - `@ifc-lite/mcp`: `geometry_volume` / `geometry_area` now resolve the volume/area symbol from the file's declared `IfcUnitAssignment` (via `@ifc-lite/parser`'s `extractProjectUnits`) instead of hardcoding `m³` / `m²`, and report the resolved symbol in a new `unit` response field. Falls back to the SI default when the store has no source buffer or declares no such unit.

## 2.3.0

### Minor Changes

- [#1503](https://github.com/LTplus-AG/ifc-lite/pull/1503) [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229) Thanks [@louistrue](https://github.com/louistrue)! - fix(query): scope `whereProperty` to the named property set

  `EntityQuery.whereProperty(psetName, propName, ...)` recorded the property-set
  name but never passed it to `findByProperty`, so a property matched in _any_
  property set — e.g. filtering `Pset_WallCommon.IsExternal` also returned doors
  whose `Pset_DoorCommon.IsExternal` matched. `findByProperty` gains an optional
  `psetName` argument (honored by the in-memory, cache-restored, and
  server-converted property tables), and `whereProperty` now passes it. An unknown
  pset name matches nothing.

## 2.2.0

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

## 2.1.1

### Patch Changes

- [#1210](https://github.com/LTplus-AG/ifc-lite/pull/1210) [`249761a`](https://github.com/LTplus-AG/ifc-lite/commit/249761ab7f1d51ce46b3058b595a6fad7c26db7e) Thanks [@louistrue](https://github.com/louistrue)! - Accept the IDS `partOf` facet's merged voids/fills relation. The IDS XSD
  enumerates `IFCRELVOIDSELEMENT IFCRELFILLSELEMENT` as a single
  space-separated token (the two relations were merged upstream), but it was
  flagged as an invalid relation on import and silently collapsed to
  voids-only. It is now recognised end-to-end: the parser preserves the
  combined relation, the schema auditor accepts it, and the ancestor walk
  follows both the fills and voids edges so an element reaches its host
  building element through the opening. Fixes [#1205](https://github.com/LTplus-AG/ifc-lite/issues/1205).

## 2.1.0

### Minor Changes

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

- [#1145](https://github.com/LTplus-AG/ifc-lite/pull/1145) [`ddae2b0`](https://github.com/LTplus-AG/ifc-lite/commit/ddae2b0024f071d00f9e6e4b77e0be3965412ec3) Thanks [@louistrue](https://github.com/louistrue)! - Resolve names for IfcGroup-family entities and make zones/systems listable ([#1075](https://github.com/LTplus-AG/ifc-lite/issues/1075) follow-up).

  `IfcZone`, `IfcGroup`, `IfcSystem` and `IfcDistributionSystem` are not `IfcProduct` subtypes, so the columnar parser categorised them as `CAT_SKIP` and never added them to the `EntityTable`. As a result `getName()` returned `''` (the UI showed "Group #<id>"), `getByType()` could not find them (so they were absent from lists), and the "By Zone" lens fell back to an arbitrary first group because `getTypeName()` returned `Unknown`. `IfcSpatialZone` was in the table but its `Name` was never extracted.

  This routes the group family into the `EntityTable` with `Name` (falling back to `LongName` for systems/zones that leave `Name` empty) plus `Description` and `ObjectType` (the system designation), and extracts names for the previously-unnamed "other relevant" products (including `IfcSpatialZone`). New `IfcSystem` / `IfcDistributionSystem` `IfcTypeEnum` entries make systems addressable by `getByType`. Zones, spatial zones and systems are now selectable in the list builder and ship a "Zones & Systems" preset, the relationship card and "By Zone" lens legend show real names (with an `ObjectType` fallback for unnamed systems), and selecting a group surfaces its attributes.

  The cache `FORMAT_VERSION` is bumped (6 → 7) so models cached before the fix re-parse and pick up the resolved names.

## 2.0.3

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Dead-code and dependency hygiene: remove unused internal barrels/shims (clash engine-ts re-exports, collab doc barrel, sdk transport/types) and drop unused dependencies (renderer/cli: @ifc-lite/wasm; cli/mcp: @ifc-lite/encoding; mcp: @types/node out of runtime dependencies; collab: ws devDeps; data: @types/proj4). No public API changes.

## 2.0.2

### Patch Changes

- [#1036](https://github.com/LTplus-AG/ifc-lite/pull/1036) [`0205c4d`](https://github.com/LTplus-AG/ifc-lite/commit/0205c4d50995572ef796ce66877aa389f19c6fbc) Thanks [@louistrue](https://github.com/louistrue)! - Add a `default` condition to every package's exports map. The maps only
  declared `import` + `types`, so any resolver hitting the CJS/default
  condition path (tsx, jest, plain `require`, some bundlers) failed with
  ERR_PACKAGE_PATH_NOT_EXPORTED. The `default` entry points at the same
  ESM dist file; pure ESM consumers are unaffected.

## 2.0.1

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

## 2.0.0

### Major Changes

- [#874](https://github.com/LTplus-AG/ifc-lite/pull/874) [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85) Thanks [@louistrue](https://github.com/louistrue)! - Remove unused public exports that had zero consumers anywhere in the monorepo (coordinated breaking change). Each was verified against internal code, the other apps, the examples, the scaffolding templates, and the docs before removal.

  - **@ifc-lite/geometry**: drop `LODGenerator` / `LODConfig` / `LODMesh` (`lod.ts`), `DEFAULT_MATERIALS` / `getDefaultColor` / `getDefaultMaterialColor` / `MaterialColor` (`default-materials.ts`), and `calculateDynamicBatchSize`.
  - **@ifc-lite/parser**: drop `StyleExtractor` (and its `IFCMaterial` / `StyleMapping` types) and `OpfsSourceBuffer`.
  - **@ifc-lite/data**: drop `isBuildingLikeSpatialTypeName` — the enum-based `isBuildingLikeSpatialType` and the other spatial-type predicates stay.
  - **@ifc-lite/extensions**: drop `slugify` and `suggestedExtensionId`; the sibling id helpers (`suggestedCommandId`, `flavorImportedId`, `flavorMergedId`, `DEFAULT_FLAVOR_ID`) are retained.
  - **@ifc-lite/wasm**: drop the debug-only `debugProcessEntity953` / `debugProcessFirstWall` methods and the never-wired `scanEntityIndexShard` (Path C sharded-scan) export.

  Also removes the dead `ifc-lite-engine` crate (no workspace dependents) and the no-op `serde` feature on `ifc-lite-core` (it gated no code).

## 1.17.0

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

## 1.16.0

### Minor Changes

- [#623](https://github.com/louistrue/ifc-lite/pull/623) [`7c85376`](https://github.com/louistrue/ifc-lite/commit/7c853760ef96e6f0f88ebdc29c17aefae724ff43) Thanks [@louistrue](https://github.com/louistrue)! - Add per-IFC-version schema lookup tables generated from
  buildingSMART/IDS-Audit-tool's `SchemaInfo.*.g.cs` source files (MIT).
  Covers IFC2X3, IFC4 and IFC4X3 (with `IFC4X3_ADD2` aliased to IFC4X3).

  Totals: **2711 entities, 1485 property sets, 7624 properties, 390 IFC
  data types, 2765 attribute rows, 18 partOf relations**.

  New helpers:

  - `getEntities(version)` → entity table (name, parent, abstract,
    predefined types, attributes, source schema, type-entity).
  - `getPropertySets(version)` → pset table (name, applicableEntities,
    properties with `kind` ∈ {single, enumeration, list, bounded,
    reference} + dataType / enumeration values).
  - `getPartOfRelations(version)` → IfcRel\* table (relation, owner,
    member).
  - `getDataTypes(version)` → IFC dataType → backing XSD type
    (e.g. `IFCLABEL → xs:string`, `IFCREAL → xs:double`).
  - `getAttributes(version)` → attribute → simple-value-allowed entities
    vs complex/entity-typed entities.
  - `findEntity` / `findPropertySet` / `findDataType` / `findAttribute`
    for case-insensitive lookups.
  - `getInheritanceChain(version, name)` walks the EXPRESS chain.
  - `isEntitySubtypeOf(version, entity, target)` does subtype tests.
  - `RESERVED_PSET_PREFIXES` constant — `Pset_` and `Qto_`.

  Generator script: `packages/data/scripts/generate-ifc-schema.ts`,
  invokable via `pnpm --filter @ifc-lite/data run generate:ifc-schema`.
  The vendored upstream C# source files and the upstream MIT license live
  in `scripts/upstream/` so the generator can run offline; the README in
  that directory documents the update workflow.

  The async API contract is intentional: even though the seed tables are
  bundled JS modules today, future implementations may dynamically import
  multi-MB JSON dumps without a breaking change.

  This is consumed by `@ifc-lite/ids`'s new `auditIDSDocument`, but the
  helpers are general-purpose — any consumer that needs case-insensitive
  entity/pset lookup, EXPRESS inheritance chains, or subtype tests can
  use them.

## 1.15.2

### Patch Changes

- [#513](https://github.com/louistrue/ifc-lite/pull/513) [`082eadd`](https://github.com/louistrue/ifc-lite/commit/082eaddd10b158d1b3fe6067f9abf949596a0162) Thanks [@louistrue](https://github.com/louistrue)! - Optimize memory usage by adding `CompactEntityIndexBuilder` for streaming entity index construction and `EntityTable.getTypeEnum()` for lightweight type lookups without full attribute extraction.

## 1.15.1

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

## 1.15.0

### Minor Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Add a committed full EPSG CRS index with local exact-code lookup and text search helpers.

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

## 1.14.6

### Patch Changes

- [#432](https://github.com/louistrue/ifc-lite/pull/432) [`113bafc`](https://github.com/louistrue/ifc-lite/commit/113bafc07436c809a8cb24d8682cf63ae5ed99e9) Thanks [@louistrue](https://github.com/louistrue)! - Recognize IFC4.3 facility and facility-part spatial containers when building parser hierarchies so infrastructure models render a usable spatial tree.

## 1.14.5

### Patch Changes

- [#411](https://github.com/louistrue/ifc-lite/pull/411) [`af1ef14`](https://github.com/louistrue/ifc-lite/commit/af1ef1422d41fb4f7bb7f63720cca96ef7fe5515) Thanks [@louistrue](https://github.com/louistrue)! - Fix large model loading with streaming columnar parser, inline scan worker, and improved geometry bridge. Refactor relationship graph for better memory efficiency and add spatial index builder utilities.

## 1.14.4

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

## 1.14.3

## 1.14.2

## 1.14.1

## 1.14.0

## 1.13.0

## 1.12.0

## 1.11.3

## 1.11.1

## 1.11.0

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

## 1.9.0

## 1.8.0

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

## 1.3.0

### Patch Changes

- [#119](https://github.com/louistrue/ifc-lite/pull/119) [`fe4f7ac`](https://github.com/louistrue/ifc-lite/commit/fe4f7aca0e7927d12905d5d86ded7e06f41cb3b3) Thanks [@louistrue](https://github.com/louistrue)! - Fix WASM safety, improve DX, and add test infrastructure

  - Replace 60+ unsafe unwrap() calls with safe JS interop helpers in WASM bindings
  - Clean console output with single summary line per file load
  - Pure client-side by default (no CORS errors in production)
  - Add unit tests for StringTable, GLTFExporter, store slices
  - Add WASM contract tests and integration pipeline tests
  - Fix TypeScript any types and data corruption bugs

## 1.2.1

### Patch Changes

- Version sync with @ifc-lite packages
