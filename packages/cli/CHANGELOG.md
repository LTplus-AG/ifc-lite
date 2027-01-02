# @ifc-lite/cli

## 0.62.0

### Minor Changes

- [#16260](https://github.com/LTplus-AG/ifc-lite/pull/16260) [`1634b9a`](https://github.com/LTplus-AG/ifc-lite/commit/1634b9accf2300f4a035e1a3e8c029a0b7f29106) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite convert --ifcx-mode products` now stops before writing a partial IFC file when a recorded shape is missing, lacks a valid bake marker, is stored at the wrong content path, or fails its checksum. CLI 0.61.0 documented this as a warning that still wrote the remaining products; the command now exits 1 and writes no output. The error names the element and output so you can regenerate the affected geometry.

- [#16213](https://github.com/LTplus-AG/ifc-lite/pull/16213) [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160) Thanks [@louistrue](https://github.com/louistrue)! - Report unreadable IDS inputs and unverifiable bounds as not-evaluated instead of silently passing prohibiting rules:
  
  - `@ifc-lite/ids`: fail closed on unverifiable numeric or unparseable restriction bounds before applying `prohibited` inversion, preserve source STEP reference and unit-context evidence through applicability and requirement evaluation (including nested complex members and type-inherited sets), and expose optional `SpecificationResult.notEvaluated` and `IDSValidationSummary.notEvaluatedSpecifications` while keeping fail-closed `status: 'fail'` compatibility and definite-failure precedence.
  - `@ifc-lite/cli`: exit with code `2` from `ids` when no specification genuinely failed and at least one could not be evaluated, surface unreadable-input details, and report unknown IFC entity or standard property warnings.
  - `@ifc-lite/mcp`: include `notEvaluatedSpecifications` and IDS structure warnings in `ids_validate` results, and honor cancellation signals during validation.
  - `@ifc-lite/bcf`: emit dedicated "could not be checked" topics for incomplete IDS specifications while emitting failure topics only for proven violations when both occur.

- [#16174](https://github.com/LTplus-AG/ifc-lite/pull/16174) [`c6f277e`](https://github.com/LTplus-AG/ifc-lite/commit/c6f277ece83576de7f0a52d3efc4252495947c86) Thanks [@louistrue](https://github.com/louistrue)! - Life cycle assessments now flag conflicting material assignments as unresolved. Matching assignments still count once.
  
  The viewer and CLI flag assumed equal splits without changing totals. LCA rows can report `fractionSource`. CLI reports include `summary.assumedEqualShares` in JSON and `AssumedEqualShares` in CSV.

- [#16175](https://github.com/LTplus-AG/ifc-lite/pull/16175) [`a8e16d3`](https://github.com/LTplus-AG/ifc-lite/commit/a8e16d3b5801ce8a1a90a967e50b2eb6173c0196) Thanks [@louistrue](https://github.com/louistrue)! - Support `ifc-rattle` v0.3.0 (`ifc-schema-check`) alongside `ifc-certify` from earlier releases, and handle v0.3.0 exit status `65` (`NOT SUPPORTED`) as `not-evaluated` while keeping the pre-check and checksum pinning intact.

- [#16218](https://github.com/LTplus-AG/ifc-lite/pull/16218) [`edd6cf7`](https://github.com/LTplus-AG/ifc-lite/commit/edd6cf7f0bba875464fa41f1c3728898fd6ad64d) Thanks [@louistrue](https://github.com/louistrue)! - `volumeM3` in the retained JSON report can now be `null` where a number stood.
  
  For non-layer parts, `volumeM3` is `null` unless every edge is used once in each direction, counted on the placed corner coordinates as in the native comparison (missing faces, reversed faces, doubled or non-manifold edges, repeated-corner triangles, and two closed bodies in one part that touch along a whole edge report `null`). A product containing such a part also gets `null` (even where `main` stopped with `Nonfinite retained volume`), while its shape is still exported to OBJ. In mixed products, ordinary parts are checked one by one and wall-layer bands keep their own pre-cut `cappedVolumeM3` and assembled product volume; empty products return `0`. Closed bodies turned completely inside out (same size as before), a doubled single triangle (keeps `0`), an inward shell lying outside another closed shell (an inward shell inside a body can be a real hollow; only one outside is wrong), and geometric self-intersections without a repeated edge keep the previous number (an intersection that also repeats an edge can lose its number).

### Patch Changes

- [#16273](https://github.com/LTplus-AG/ifc-lite/pull/16273) [`132ae66`](https://github.com/LTplus-AG/ifc-lite/commit/132ae6602a53ed83cba032d4bae1fa79e1b239e8) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite query --group-by storey` no longer adds different storeys together because they share a name (for example two `"Level 1"` storeys in two buildings), nor unnamed storeys together with elements that have no storey. Matching storeys that share a name get an `#id` in their label, in tables, `--json`, `--count`, `--sum`, `--avg`, `--min` and `--max`. Output stays the same when every matching storey has its own name other than `(no storey)`.

- [#16254](https://github.com/LTplus-AG/ifc-lite/pull/16254) [`926c626`](https://github.com/LTplus-AG/ifc-lite/commit/926c626743ca69955c1b4ef79f9fb8f6c952ada3) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite derive-structural`, `ifc-lite generate-spaces`, and `ifc-lite storey` now report STEP export warnings instead of discarding them. Each warning is printed to stderr as `Warning: ...`, also under `--json`, whose document on stdout is unchanged.

- [#16255](https://github.com/LTplus-AG/ifc-lite/pull/16255) [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038) Thanks [@louistrue](https://github.com/louistrue)! - Headless `bim.store.removeEntity` (`openModel`, `HeadlessBackend`, CLI scripts, and MCP `script_run_mutate`) now logs one `console.warn` when deleting a product other than a spatial element (an assembly, or an alignment with its segments) leaves `IfcRelAggregates` or `IfcRelNests` parts in the model without a living parent, naming the deleted element, how many parts stay behind (up to 10 ids), and how to collect them with `bim.decomposes(ref)` before deleting the parent and remove each with `bim.store.removeEntity(part.ref)`. Only deletions, reparenting, or undo performed before the next timer turn or session close suppress the warning; the browser viewer, MCP `entity_delete`, and direct `StoreEditor` / `@ifc-lite/create` calls do not emit it. `@ifc-lite/parser`'s effective relationship overlay now also resolves bracketed STEP reference lists in named list attribute edits, matching the STEP exporter.

- [#16177](https://github.com/LTplus-AG/ifc-lite/pull/16177) [`d640cb6`](https://github.com/LTplus-AG/ifc-lite/commit/d640cb6feeefbc02916a66b8d5b80e0f9f0888e8) Thanks [@louistrue](https://github.com/louistrue)! - With ifcx-param 0.6.1, composing takes less time and memory when many nodes inherit the same attributes. Results, errors and limits are the same as in 0.6.0.
- Updated dependencies [[`341dfa0`](https://github.com/LTplus-AG/ifc-lite/commit/341dfa06774d8146c836c8f6e5467cf4d5f4c52f), [`94a5907`](https://github.com/LTplus-AG/ifc-lite/commit/94a5907ee3348eecffb732b94d21baf8c9190959), [`a730f5c`](https://github.com/LTplus-AG/ifc-lite/commit/a730f5c909f7d04fee74762120486e73d1afe9f1), [`355a83e`](https://github.com/LTplus-AG/ifc-lite/commit/355a83eb2a10e01f2dc309fc71aac06aab44556b), [`6445e50`](https://github.com/LTplus-AG/ifc-lite/commit/6445e50363a87033bdcc0735e7b2d2ab01fb01f0), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`1634b9a`](https://github.com/LTplus-AG/ifc-lite/commit/1634b9accf2300f4a035e1a3e8c029a0b7f29106), [`a5e59ff`](https://github.com/LTplus-AG/ifc-lite/commit/a5e59ffb452adb4c67e217b551853d6dc0cd27f0), [`0aef830`](https://github.com/LTplus-AG/ifc-lite/commit/0aef830d0d845a10997649c6129c6f1cdb02597d), [`25c8d59`](https://github.com/LTplus-AG/ifc-lite/commit/25c8d59b2ccc1feaab2a9b7510a228e19640b659), [`b6fa3ea`](https://github.com/LTplus-AG/ifc-lite/commit/b6fa3eaf2e3902487a03db5d4676918f170a0538), [`7e600c7`](https://github.com/LTplus-AG/ifc-lite/commit/7e600c7e4d67e57b628afa44131efac38f79e0e9), [`f180c18`](https://github.com/LTplus-AG/ifc-lite/commit/f180c1882d596b499635b803302d13078e8a66ab), [`92f1b84`](https://github.com/LTplus-AG/ifc-lite/commit/92f1b84390f697812318ce4dad009cd55d429038), [`808cf96`](https://github.com/LTplus-AG/ifc-lite/commit/808cf96c3fe1ec21b89fd5cd8e5c9428b1a91160), [`d640cb6`](https://github.com/LTplus-AG/ifc-lite/commit/d640cb6feeefbc02916a66b8d5b80e0f9f0888e8), [`9750176`](https://github.com/LTplus-AG/ifc-lite/commit/975017682cb7959580816970a2b4cfcb60fb6e65), [`c6f277e`](https://github.com/LTplus-AG/ifc-lite/commit/c6f277ece83576de7f0a52d3efc4252495947c86), [`0012ff1`](https://github.com/LTplus-AG/ifc-lite/commit/0012ff130fe9513b84e14bb59d5b5cdeb5dc81c7), [`2806c1e`](https://github.com/LTplus-AG/ifc-lite/commit/2806c1eab62dcb48fad1d3aa81f3b6d189c77a2e), [`c2a17f4`](https://github.com/LTplus-AG/ifc-lite/commit/c2a17f4048db8e46c511d3e836a6dec72e4d8c9a), [`f180c18`](https://github.com/LTplus-AG/ifc-lite/commit/f180c1882d596b499635b803302d13078e8a66ab), [`c602d6e`](https://github.com/LTplus-AG/ifc-lite/commit/c602d6e73acb701b47d12f41aa942b416f0c0e0a), [`03a906c`](https://github.com/LTplus-AG/ifc-lite/commit/03a906cd9917ddb6e571dced8074c9df5ee00d0f), [`ff2bfaf`](https://github.com/LTplus-AG/ifc-lite/commit/ff2bfaf3e76584997826a5c6ee2837ce923bb5b3), [`24946ed`](https://github.com/LTplus-AG/ifc-lite/commit/24946edddb81645d1ac2848771bb757859cc43b8), [`b042ee7`](https://github.com/LTplus-AG/ifc-lite/commit/b042ee7da034374f677c896a5034a99fc1a442bb), [`22475ea`](https://github.com/LTplus-AG/ifc-lite/commit/22475eacaf0675de8a8c780843e992e23972b81f), [`10de019`](https://github.com/LTplus-AG/ifc-lite/commit/10de019dbaa44b74035e31f4f02defeb8f821b8a), [`a8e16d3`](https://github.com/LTplus-AG/ifc-lite/commit/a8e16d3b5801ce8a1a90a967e50b2eb6173c0196), [`5be7952`](https://github.com/LTplus-AG/ifc-lite/commit/5be7952e7bf8df7db4c2d25e6b153b2b3c1616fb), [`fa7e86f`](https://github.com/LTplus-AG/ifc-lite/commit/fa7e86ff30524bebac14e32f75b2102733bc039c), [`7877dd7`](https://github.com/LTplus-AG/ifc-lite/commit/7877dd796afd7b896b06eea9c37a8e1b9bad1deb), [`4234a9e`](https://github.com/LTplus-AG/ifc-lite/commit/4234a9ee81b2f279dd2e4dfa68b28d374f50daa6), [`7916059`](https://github.com/LTplus-AG/ifc-lite/commit/7916059a4ea36503732ae9b5ba228d6ffc9d3db2), [`10e2113`](https://github.com/LTplus-AG/ifc-lite/commit/10e2113c512d6184c9a0e282568fa182b28ced54), [`3f26f1c`](https://github.com/LTplus-AG/ifc-lite/commit/3f26f1c8dce23ed20eada24c9e7afa4c9b1e1057), [`6fa9bc4`](https://github.com/LTplus-AG/ifc-lite/commit/6fa9bc4fad2718014ccec25a6fa171c7ed0af4e9), [`adb2dcf`](https://github.com/LTplus-AG/ifc-lite/commit/adb2dcf7b4ba0da123f9bef6a6353fa8769dbd05), [`fb2ec73`](https://github.com/LTplus-AG/ifc-lite/commit/fb2ec736371ba368f05678897d53ae5308f03d99)]:
  - @ifc-lite/parser@11.10.1
  - @ifc-lite/bcf@6.3.0
  - @ifc-lite/wasm@20.1.1
  - @ifc-lite/geometry@12.2.0
  - @ifc-lite/ifcx@8.0.2
  - @ifc-lite/create@12.0.1
  - @ifc-lite/mutations@8.0.1
  - @ifc-lite/sdk@16.0.1
  - @ifc-lite/export@13.0.1
  - @ifc-lite/mcp@0.47.0
  - @ifc-lite/ids@5.2.0
  - @ifc-lite/lca@0.4.0
  - @ifc-lite/geodata-ch@0.4.2
  - @ifc-lite/georef-check@0.6.1
  - @ifc-lite/ids-authoring@0.4.11
  - @ifc-lite/query@3.1.3
  - @ifc-lite/viewer-core@0.3.10
  - @ifc-lite/validate@0.5.0
  - @ifc-lite/rules@0.11.1
  - @ifc-lite/diff@0.13.23

## 0.61.0

### Minor Changes

- [#15986](https://github.com/LTplus-AG/ifc-lite/pull/15986) [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87) Thanks [@louistrue](https://github.com/louistrue)! - `addIfcElementQuantity` (and `ifc-lite create --qset`) now refuses a negative length, area, volume, count, weight or time, which the IFC schemas forbid. On refusal it throws before adding the set, so nothing of the set stays in the file; IFC4X3 `IfcQuantityNumber` may still be negative.
  
  Error message: `Quantity 'NetVolume': -1 is negative, and IfcQuantityVolume must be at least 0`
  
  Migration (`@ifc-lite/create` 11 → 12): validate physical quantities are `>= 0` and omit unknown/sentinel values instead of passing `-1` (or use `IfcQuantityNumber` in IFC4X3 for signed dimensionless values):
  
  ```ts
  const quantities = raw.filter((q) => q.Kind === 'IfcQuantityNumber' || q.Value >= 0);
  if (quantities.length > 0) {
    creator.addIfcElementQuantity(wallId, { Name: 'BaseQuantities', Quantities: quantities });
  }
  ```

- [#15986](https://github.com/LTplus-AG/ifc-lite/pull/15986) [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87) Thanks [@louistrue](https://github.com/louistrue)! - Edited STEP and IFCX exports now refuse negative lengths, areas, volumes, counts, weights and times: negative additions are omitted and negative edits keep the original file value, while untouched file values stay as they were and IFC4X3 `IfcQuantityNumber` remains signed.
  
  Warning format: `Element #<id>, set 'BaseQuantities': Quantity 'NetVolume': -1 is negative, and IfcQuantityVolume must be at least 0` (for set edits, in STEP `stats.warnings` and IFCX `stats.quantitiesLeftOut[].warning`) or `entity #<id>: attribute CountValue not written - -1 is negative, and IfcQuantityCount must be at least 0` (for direct STEP attribute edits).
  
  Migration (`@ifc-lite/export` 12 → 13): validate physical quantities are `>= 0` before editing (omit unknown values instead of `-1`) and inspect export warnings for rejected edits:
  
  ```ts
  if (value >= 0) view.setQuantity(wallId, 'BaseQuantities', 'NetVolume', value, QuantityType.Volume);
  const exported = new StepExporter(store, view).export({ schema: 'IFC4' });
  if (exported.stats.warnings.length > 0) console.warn(exported.stats.warnings);
  ```

- [#16065](https://github.com/LTplus-AG/ifc-lite/pull/16065) [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite git merge` refuses a merge (`unit-mismatch`) when a project of the file declares other units on one side than on the base, also when the file as a whole still declares the same units, for example because two projects traded theirs. It accepted such a merge before and wrote lengths in the wrong unit.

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

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` now leaves a file open when it contains characters that the check does not support yet. This search is ordinary code in the CLI and in `@ifc-lite/validate`, not part of the programs. The file gets exit code `2`, no finding, and a message that says what to do. A CI job that expects `0` can start to fail for such files. Please update if you rely on `--verified`, and check your files again.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified --rattle-docker` now checks the entity `WHERE` rules and the attribute types. It never read the rule tables that the image carries, so a file that breaks such a rule was reported as valid. The tables are copied out of a container that is created but never started, and `--rattle-verify-sums` covers them.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `--rattle-verify-sums` now checks the programs of a Docker image too. Before, together with `--rattle-docker` it compared at most the rule tables, never the programs, and the report still gave the hashes of the manifest as those of the programs. Results of such runs say nothing about which programs ran. Now the programs and tables are copied out of the image and compared before any program starts. A difference or a missing entry is an error.
  
  `attestation.binariesUsed` holds only hashes computed from the programs' own bytes, also without a manifest; it was `docker:<image>` before. The new `attestation.dockerImageId` names the image that was checked. Every program runs from this id, so a tag that moves in the meantime has no effect, and an `ENTRYPOINT` in the image is ignored.

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` reads the strings in the file header. The check programs do not, so a malformed string there gave `0` before. Now it is an open check (`STEP header strings`) with its record, its bytes and its text, and the file gives exit code `2`. The check also stays open when the end of the header is not found.
  
  In the header, a character that is written directly in UTF-8 is a note (`headerNote`) that leaves the file valid. With level `4;1` to `4;3` in `FILE_DESCRIPTION`, it is accepted there without a note.
  
  A string in the DATA section whose only fault is a line break, a tab or another control character other than a zero byte is no longer reported as an error. It is an open check (`STEP strings`), and the file gives exit code `2` unless it has another error.
  
  For IFC4 and IFC4X3, `attestation.notCovered` now names each type, rule and limit that the check programs do not check, such as the 255 characters of `IfcLabel`, instead of whole rule families.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` reports each malformed STEP string in the DATA section, such as `'a\b'`, as a finding with the rule `string-syntax`, its record, its bytes and its text. The file gives exit code `1`. This covers IFC2X3 and any file that is checked against an EXPRESS schema passed by the caller, where such a string gave `0` before. Without `ifc-certify`, or without the schema for IFC2X3, the strings are listed as an open check.
  
  A string whose only fault is a character written directly in UTF-8, such as `ü` instead of `\X2\00FC\X0\`, is not reported as an error. `ifc-certify` does not accept these characters, so the strings are an open check that names the character and its escape, and the file gives exit code `2` unless it has another error.

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate`, with and without `--express`, now answers `NOT EVALUATED` with exit code `2` for a file that it cannot read completely: when the file contains characters that the checks do not support yet, or when records were skipped. The answer names the reason and the way out. Until now only `--express` and `--verified` used the code `2`. Scripts that accept only `0` stop on such a file. In JSON, `entityCount` can be `null` when the whole file stays open.
  
  In `ifc-lite delivery`, unsupported characters or skipped records give every declared check on that model an `error` with the reason. This includes IDS and rule sets even when the structural check is off. The overall verdict is `fail` and the exit code is `1`.
  
  `@ifc-lite/encoding` exports `ambiguityOf`, `sourceAmbiguity`, the type `Ambiguity`, and the messages `AMBIGUITY_REASONS` and `OPEN_FILE_REASONS`.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` can now exit with `2` where it exited with `0` before. A CI job that expects `0` can start to fail without a change to its files, and always does for IFC2X3 files.
  
  - `1`: a confirmed error, that is a finding or a structural error. It now comes before open checks; such a file could give `2` before.
  - `2`: no confirmed error, but a check or rule gave no answer. The report says "not fully checked" and names each one: a rule with the result UNKNOWN, an IFC4 rule without a compiled program that applies to the file, and a check that no program makes or whose program or rule table is missing.
  - `0`: only a file without an error that was fully checked. No IFC2X3 file reaches this today, because `--verified` does not cover all of its `INVERSE`, `UNIQUE` and `WHERE` rules and attribute types. Use `--express` there if a job needs `0`.
  
  `report.valid` of `validateWithRattle` follows the same rule, and `report.notEvaluated` lists the open checks and rules. `--json` gains a top-level `status` (`valid`, `invalid`, `not-evaluated`) for `--verified`, which always matches the exit code. The text no longer says "Verified: valid". With `--fallback`, the first line says "(not verified)"; its exit codes stay those of `--express`.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` no longer calls a file valid when a rule is broken that the check programs do not check, such as 99 minutes in `IfcSite.RefLatitude` or a `FILE_NAME` author that is not a list. The ordinary TypeScript checker now checks those rules in the same run. It is not proved, so a rule that it finds broken, cannot decide or fails on is an open check: exit code `2` instead of `0`, never `1`. A confirmed error still gives `1`.
  
  The first line of a clean file now says `VALID (not everything proved)`, and a `Not proved` line says what the ordinary checker did. The JSON gains `verified.ordinary`. In `@ifc-lite/validate/rattle`, `validateWithRattle` lists these rules in `notEvaluated` with the owner `@ifc-lite/validate` and gains `report.ordinary`; `ordinaryChecks: false` turns this off.
  
  Large files take longer and need more memory. If the memory is not enough, this part stays open and the message says how to raise the limit.

### Patch Changes

- [#16066](https://github.com/LTplus-AG/ifc-lite/pull/16066) [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09) Thanks [@louistrue](https://github.com/louistrue)! - Temperatures in degrees Celsius are now compared in kelvin with their zero point. 20 °C and 293.15 K count as the same temperature in the model comparison of the viewer, the CLI and the MCP server, and 20 °C no longer counts as 20 K. The same holds for rules that compare in SI, for rules that compare two temperatures, and for a temperature limit written to IDS, also in degrees Fahrenheit. Degrees Celsius with an SI prefix get their zero point too, also in IDS checks, in the IFC5 export and in the display units of the viewer. Values per degree, such as a thermal transmittance, are unchanged.

- [#16078](https://github.com/LTplus-AG/ifc-lite/pull/16078) [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5) Thanks [@louistrue](https://github.com/louistrue)! - The model comparison takes a large value in two units as one value up to about 2.7e11 in SI: 260.958 GPa against 260958000000 Pa could count as a change. Above that, a converted number no longer holds the fourth decimal reliably, so one value in two units can still count as a change, and a difference in the last decimals can be missed.
  
  The change details of the viewer and `git-diff` also list a change when a property or quantity set has the same name twice, and they say `(range)` or `(list)` when one became a single value. The viewer now shows a changed classification and another class of the assigned type, no longer lists a type without a name that only got a new GlobalId, and shows labels in quotes where two of them would read like a single one with a comma.

- [#16093](https://github.com/LTplus-AG/ifc-lite/pull/16093) [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b) Thanks [@louistrue](https://github.com/louistrue)! - A save says so when a deleted `IfcProject` leaves its contents behind in another length unit ([#16082](https://github.com/LTplus-AG/ifc-lite/issues/16082)).
  
  - Deleting an `IfcProject` keeps its elements and its map conversion in the file. Readers then take their numbers in the length unit of a project that is left, so between metres and millimetres they are 1000 times too large or too small. Both STEP exporters now warn, with the deleted project, both units, the number of elements and the factor. The viewer shows the warning in every language, and the SDK, the CLI and the MCP server report it like the other warnings of a save.
  - The new warning codes of `@ifc-lite/export` are `deletedProjectElements` and `deletedProjectMap`, and `deletedProjectUnknownUnit` and `deletedProjectMapUnknownUnit` where a unit cannot be read.
  - The written file is the same as before. There is no warning if the units are equal or nothing of the project is left.
  - `@ifc-lite/parser` exports `projectLengthUnitScale` and `propertySetOwnerProject`.

- [#16006](https://github.com/LTplus-AG/ifc-lite/pull/16006) [`4d9fa96`](https://github.com/LTplus-AG/ifc-lite/commit/4d9fa96e367cf847f58ca953ffedac00671bdc71) Thanks [@louistrue](https://github.com/louistrue)! - `diff --by-content --geometry --json` and `git-diff --json` print only JSON on stdout. The engine's log lines for models with openings now go to stderr.

- [#16006](https://github.com/LTplus-AG/ifc-lite/pull/16006) [`4d9fa96`](https://github.com/LTplus-AG/ifc-lite/commit/4d9fa96e367cf847f58ca953ffedac00671bdc71) Thanks [@louistrue](https://github.com/louistrue)! - `diff --by-content --geometry` and `git-diff` no longer report unchanged elements of a model at map coordinates as changed when another element was added, removed or moved, and `git-merge` pairs elements with new GlobalIds in such a model. Files that are compared are now meshed against the same offset.

- [#16078](https://github.com/LTplus-AG/ifc-lite/pull/16078) [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5) Thanks [@louistrue](https://github.com/louistrue)! - `git-diff` lists every changed property and says how its two sides differ. An empty text against no value, `true` against the text `'true'`, or the text `'2'` against the number 2 counted as a change before, but had no row. Two units with one name and different sizes now show the value in SI. A quantity whose unit cannot be read shows the number from the file instead of `NaN -> NaN`, and is listed only when it changed. In `--json`, the side whose unit cannot be read keeps `null` in `from` or `to`, and the new field `fromText` or `toText` has its number.

- [#16058](https://github.com/LTplus-AG/ifc-lite/pull/16058) [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5) Thanks [@louistrue](https://github.com/louistrue)! - Files that hold projects in different units are read in each project's own units outside the 3D view too: section and floor plan lines, mapped plan symbols, door and window frames in drawings, grid lines and annotations of files opened out of core, alignment sampling, extrusion definitions, authored quantities, costs, structural glyphs and derivation, storey levels, walls and rooms read by the authoring tools, the site elevation used for sun position, section, LOD0, simplified-mesh, Honeybee, Dragonfly, Rhino and Radiance exports, the rebar schedule, and the placements, storey heights and material layer thicknesses in data rows. Before, a later project in millimetres after a first one in metres came out 1000 times too large. Drawing annotations are written in the unit of the project that has the storey. Merging another model into such a file no longer puts its elements on a storey of a project with other units. A material layer set or type is assigned only to elements whose project has the same length unit. Appearance editing leaves out elements of a later project with other units and says so, and the flood check refuses a file with different length units (`mixed-length-units`). Files with one project are unchanged.
  
  For files with projects in different length units only, these calls now refuse where they returned a value:
  
  - `@ifc-lite/sdk`: assigning a type or a material layer set, and adding a layer set usage, throws `ProjectUnitRefusalError` when the thicknesses are in another unit than the element.
  - `@ifc-lite/create`: fitting a wall or column to a storey throws when the length unit of that storey cannot be read, and window sizes and stair dimensions of an element in another unit are not returned.
  - `@ifc-lite/flood-check`: the check throws `mixed-length-units`.

- [#16071](https://github.com/LTplus-AG/ifc-lite/pull/16071) [`94f35c4`](https://github.com/LTplus-AG/ifc-lite/commit/94f35c43c1076b3607cbd7a7f13d64773f7b9cc8) Thanks [@louistrue](https://github.com/louistrue)! - The viewer's model comparison and the details of `git-diff` read a property in its own unit. 2.5 m against 2500 mm is no change, and 2.5 m against 2.5 mm is one, which the viewer missed before. The details list what the comparison counts as a change: one temperature or length in two units no longer shows as a change there, and where the units differ, they stand next to the values. `git-diff` still lists quantities in SI, without a unit.

- [#16158](https://github.com/LTplus-AG/ifc-lite/pull/16158) [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` no longer stops on a sign error whose EXPRESS rule it did not recognise, such as a negative `IfcColourRgb.Red`. It ended with exit code `2` and lost every other finding of the file. Rules with a range (`IfcNormalisedRatioMeasure`, `IfcDimensionCount`) and the derived scales of `IfcCartesianTransformationOperator` are now named, and the exit code is `1`. An error of the field ledger that has no name yet stays a confirmed error: rule `field-ledger`, with its record and attribute.

- [#16076](https://github.com/LTplus-AG/ifc-lite/pull/16076) [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8) Thanks [@louistrue](https://github.com/louistrue)! - The model comparison no longer reads small values as 0. An expansion coefficient of 1.2e-5 and one of 2.4e-5 counted as the same, and so did two very small areas. Small values below 0.1 (in SI units) are now compared with 4 significant digits, so more small differences can appear. A length below 1e-6 m still counts as 0, and so do an area, volume, angle or temperature below 1e-9 in SI and a number without a unit below 1e-15, because such a value can come out of computing. Any other value is 0 only when it is exactly 0. From 0.1 upwards values are compared with 4 decimals as before; only a value exactly halfway between two of them can now be rounded the other way.
  
  The viewer's details of a change compare the same values: there, two small values that differ get a row, and the two sides of a row never read the same. An attribute with a number, such as the height of a door, no longer gets a row that reads `-0 -> 0` when it only differs from 0 by noise.
  
  `roundToScale` takes the unit type as an optional second argument. Fingerprints that were stored outside ifc-lite have to be built again before they are compared with new ones.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified` ends at once when Docker or one of the check programs cannot be started. It printed its error before, but then kept running until the ten-minute time limit. A custom `DockerSpawnFn` no longer receives `timeout` and `killSignal`: the transport stops the program itself.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - `validate --verified --rattle-verify-sums` accepts the `SHA256SUMS` of rattle-ifc v0.2.0. It refused the file because of the model view tables in the `mvd/` folder of that release.

- [#16034](https://github.com/LTplus-AG/ifc-lite/pull/16034) [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2) Thanks [@louistrue](https://github.com/louistrue)! - When the check programs are missing, `validate --verified` names their public download and says that they need Linux on x86-64 with AVX2. The message and the guide no longer offer the npm package, which is not public.
- Updated dependencies [[`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`61d92e4`](https://github.com/LTplus-AG/ifc-lite/commit/61d92e4192870b22de658c17cccfa8f0df4faa88), [`71ae2a1`](https://github.com/LTplus-AG/ifc-lite/commit/71ae2a14acd7365e2a4a470e3e63813f273d41c5), [`ca1d2ba`](https://github.com/LTplus-AG/ifc-lite/commit/ca1d2baa8182cd5f5e2584ef13b1afce8a422ab0), [`ed0a93f`](https://github.com/LTplus-AG/ifc-lite/commit/ed0a93f3c66a5a07df3071337a1adbeb5db3ec09), [`3705139`](https://github.com/LTplus-AG/ifc-lite/commit/3705139f2165e9c16b9ee1fc78e623692d6afd12), [`ff3329e`](https://github.com/LTplus-AG/ifc-lite/commit/ff3329e0d91341e6779e94ba6caa89d029b65d5f), [`c7af50b`](https://github.com/LTplus-AG/ifc-lite/commit/c7af50b1c7dd58a31ce6430bdbed80c37296da56), [`0029001`](https://github.com/LTplus-AG/ifc-lite/commit/00290016c2ac661d411d499709830c548c3d44d5), [`2d66614`](https://github.com/LTplus-AG/ifc-lite/commit/2d6661483be51b586cbf62bc76450a07df09fe77), [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87), [`31189e7`](https://github.com/LTplus-AG/ifc-lite/commit/31189e713cddb08f074b8486e9868da3f17c761b), [`4e66832`](https://github.com/LTplus-AG/ifc-lite/commit/4e66832f9e68fc57843e3bbb94977b1887a69c87), [`b07b81c`](https://github.com/LTplus-AG/ifc-lite/commit/b07b81c1ada1c768e4b305f9f9a03915f72caa7b), [`aed9b8a`](https://github.com/LTplus-AG/ifc-lite/commit/aed9b8a3cf0bf7aae3d95cdcfc5270fac4f302d9), [`1de5762`](https://github.com/LTplus-AG/ifc-lite/commit/1de5762829525e4891f6f00231edcee706040da7), [`c7f1704`](https://github.com/LTplus-AG/ifc-lite/commit/c7f1704a6a56fe1a9276f18aaa8d2dbec920dc87), [`9a71542`](https://github.com/LTplus-AG/ifc-lite/commit/9a71542cbc2e358cbcce01bbf5e2bc6da83f35f4), [`e486338`](https://github.com/LTplus-AG/ifc-lite/commit/e4863383b6c854a309ab99531a9daad582258282), [`4276efe`](https://github.com/LTplus-AG/ifc-lite/commit/4276efe2c494131734a7b36cc440b2d6c57fede2), [`82846b8`](https://github.com/LTplus-AG/ifc-lite/commit/82846b80a24a5cfb0a22c89440635627ebecc538), [`4d01c58`](https://github.com/LTplus-AG/ifc-lite/commit/4d01c58028e5e7fa7b3286f188b1cde244ffb8c4), [`5bd429e`](https://github.com/LTplus-AG/ifc-lite/commit/5bd429e0ed91cf17fe503633eece23e31d8e2dc3), [`dd822ac`](https://github.com/LTplus-AG/ifc-lite/commit/dd822ace61ecd65b0e8d8f108d8c075942d275aa), [`5015ecc`](https://github.com/LTplus-AG/ifc-lite/commit/5015ecc04499bf1bf5e34449221ef511c02d6bcc), [`c071f02`](https://github.com/LTplus-AG/ifc-lite/commit/c071f020384cb04e8e9fdcd35f1425c09bb0d58a), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`dba7f5f`](https://github.com/LTplus-AG/ifc-lite/commit/dba7f5ffbb063258bb64cfb411b0c308b97352ee), [`608c05c`](https://github.com/LTplus-AG/ifc-lite/commit/608c05c6b13836d316f04b45daa7919609c1e2c3), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd), [`1c63484`](https://github.com/LTplus-AG/ifc-lite/commit/1c63484344f2651c5b6f1ecc6206e1634bc362a7), [`4a446d8`](https://github.com/LTplus-AG/ifc-lite/commit/4a446d8ed8cb28e8a8566e17a488338c0ab33d6d), [`41f00ae`](https://github.com/LTplus-AG/ifc-lite/commit/41f00aee7dd9d397c16e2eaa100d23b7aa2a4a05), [`37f1b7e`](https://github.com/LTplus-AG/ifc-lite/commit/37f1b7e72da511a3d2342b0c695031618b4cf5e5), [`5e863a8`](https://github.com/LTplus-AG/ifc-lite/commit/5e863a857b83eee694bfe5718d007104a8105d71), [`1d17720`](https://github.com/LTplus-AG/ifc-lite/commit/1d177203b38152686b12755a6eac945e03f31a7e), [`dce6287`](https://github.com/LTplus-AG/ifc-lite/commit/dce6287519cdd1755c572fa77dfbece559ac9f04), [`53cdabf`](https://github.com/LTplus-AG/ifc-lite/commit/53cdabf78f9a21e202144cfe8a3fe33c8c1f819c), [`47a8f21`](https://github.com/LTplus-AG/ifc-lite/commit/47a8f216071fa422551aedca68606581c1e2e203), [`2b4a0f4`](https://github.com/LTplus-AG/ifc-lite/commit/2b4a0f465ed2d9fda341c3c27d87a70a711e3aaa), [`fc760b2`](https://github.com/LTplus-AG/ifc-lite/commit/fc760b2cbc374b6d159eb8fae57de431d1439c48), [`415fddc`](https://github.com/LTplus-AG/ifc-lite/commit/415fddc1564bcd6cf69e576f22b6f395b848b2ff), [`ff41cbc`](https://github.com/LTplus-AG/ifc-lite/commit/ff41cbcfe006425bcdcea2b4824a1d313d550f83), [`8027c5f`](https://github.com/LTplus-AG/ifc-lite/commit/8027c5f6264858987861475b96b150b4ace9963a), [`8027c5f`](https://github.com/LTplus-AG/ifc-lite/commit/8027c5f6264858987861475b96b150b4ace9963a), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd), [`849fbe2`](https://github.com/LTplus-AG/ifc-lite/commit/849fbe292624097cf249c1fc46986bc80ad50999), [`3609b4e`](https://github.com/LTplus-AG/ifc-lite/commit/3609b4e650a86af5a5cd375f2639f9d9d3c3ee25), [`41e1202`](https://github.com/LTplus-AG/ifc-lite/commit/41e120227c4a8928f7ac9ea76f59c5cf36ed3829), [`98155fe`](https://github.com/LTplus-AG/ifc-lite/commit/98155fea1143a407825c65c7127bb24573e70bf9), [`3f310c6`](https://github.com/LTplus-AG/ifc-lite/commit/3f310c69ac7d00b31ef5343ee2732c79f4009323), [`b8aeffb`](https://github.com/LTplus-AG/ifc-lite/commit/b8aeffba62f855d0def51d4f34913b1dbf8a32df), [`d852a63`](https://github.com/LTplus-AG/ifc-lite/commit/d852a639e3e53cfd4328cc7d26b7c8bf4f87a279), [`9ba5663`](https://github.com/LTplus-AG/ifc-lite/commit/9ba5663ea54b3e36ddd15b89d19d6311099815e2), [`17b699c`](https://github.com/LTplus-AG/ifc-lite/commit/17b699cbd1312cc6d86edf3a1f9ca35fe92e967d), [`fdc6fa8`](https://github.com/LTplus-AG/ifc-lite/commit/fdc6fa859a7f44808203b6037f50f0db4b37ddb8), [`c830733`](https://github.com/LTplus-AG/ifc-lite/commit/c8307334b77b89c53875d63855cbdca5b8bbd469), [`781b19a`](https://github.com/LTplus-AG/ifc-lite/commit/781b19a86b7a17c1fdd585dedd85b51fb5dde15b), [`2c9236a`](https://github.com/LTplus-AG/ifc-lite/commit/2c9236a9a81a3866e8e0a0634fc73dc5d718544a), [`f2cfeec`](https://github.com/LTplus-AG/ifc-lite/commit/f2cfeecac8b43be7319a810cde069a0aea332abc), [`031d74d`](https://github.com/LTplus-AG/ifc-lite/commit/031d74d893a945aae34bce88ee2cb49633d906cf), [`c24b060`](https://github.com/LTplus-AG/ifc-lite/commit/c24b0604d3542818f722e7f42ef3edd8d3bfb255), [`e59763b`](https://github.com/LTplus-AG/ifc-lite/commit/e59763ba6838628d404c892c0112529e5ccdc345), [`af91365`](https://github.com/LTplus-AG/ifc-lite/commit/af913652f18c7f9cc35982d9956d0ff06b566e03), [`3d82582`](https://github.com/LTplus-AG/ifc-lite/commit/3d825823c83f5f37e72de63f01e88202065472d2), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`72412d3`](https://github.com/LTplus-AG/ifc-lite/commit/72412d36a2323ca228670010aa561a2c55b419dd), [`d9e1960`](https://github.com/LTplus-AG/ifc-lite/commit/d9e1960277876b967d6b861d3ae3e7e1a08b5deb), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`e7ca32e`](https://github.com/LTplus-AG/ifc-lite/commit/e7ca32e194e1aaeacb0eb815fa32442a3519d3f2), [`c75eb81`](https://github.com/LTplus-AG/ifc-lite/commit/c75eb815fb0e10334c5819d3bf12787e968d2d3b), [`7cab5a5`](https://github.com/LTplus-AG/ifc-lite/commit/7cab5a54fcc72268b211605704042ea22d22b633)]:
  - @ifc-lite/rules@0.11.0
  - @ifc-lite/bcf@6.2.4
  - @ifc-lite/geometry@12.1.4
  - @ifc-lite/wasm@20.1.0
  - @ifc-lite/parser@11.10.0
  - @ifc-lite/mcp@0.46.1
  - @ifc-lite/ids@5.1.4
  - @ifc-lite/export@13.0.0
  - @ifc-lite/create@12.0.0
  - @ifc-lite/sdk@16.0.0
  - @ifc-lite/site-context@0.7.0
  - @ifc-lite/ifcx@8.0.1
  - @ifc-lite/georef-check@0.6.0
  - @ifc-lite/validate@0.4.0
  - @ifc-lite/geo@0.4.3
  - @ifc-lite/data@7.6.1
  - @ifc-lite/encoding@2.7.0
  - @ifc-lite/diff@0.13.22
  - @ifc-lite/ids-authoring@0.4.10
  - @ifc-lite/ai@0.2.10
  - @ifc-lite/flow-nodes@0.17.4
  - @ifc-lite/sandbox@4.5.2
  - @ifc-lite/viewer-core@0.3.9
  - @ifc-lite/flow@0.11.2

## 0.60.0

### Minor Changes

- [#15977](https://github.com/LTplus-AG/ifc-lite/pull/15977) [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f) Thanks [@louistrue](https://github.com/louistrue)! - Use ifcx-param 0.6.0 in the CLI, viewer, MCP and geometry runtime. Batch output and evaluated drafts record the effective bake profile. Readers check stored geometry against the project profile and report missing material nodes. Regenerate older language-1.0 bakes from their original inputs before using the product exporter.

### Patch Changes

- Updated dependencies [[`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`bc0a223`](https://github.com/LTplus-AG/ifc-lite/commit/bc0a223f43c2de974a0263c077138306d0c47d16), [`681c1d9`](https://github.com/LTplus-AG/ifc-lite/commit/681c1d9dfee260ef6ee95ba1d4fc217bac484ded), [`bbc961c`](https://github.com/LTplus-AG/ifc-lite/commit/bbc961c9b2ae11c5c3bd26504625816a4f5dd482), [`ae521cc`](https://github.com/LTplus-AG/ifc-lite/commit/ae521cc3e6d3dccc21f8e86355d08e8a04bed4e3), [`4465a78`](https://github.com/LTplus-AG/ifc-lite/commit/4465a782a990900207e846e85e3e6fc0537034b4), [`5f329ff`](https://github.com/LTplus-AG/ifc-lite/commit/5f329ff03501563633cae95ba2b8d174260fa4aa), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`db10412`](https://github.com/LTplus-AG/ifc-lite/commit/db104120b628741e72de0f877b0e04147300209f), [`8ca0070`](https://github.com/LTplus-AG/ifc-lite/commit/8ca007069c8b9976ce1b06e27bb0009d3995409f), [`1d40742`](https://github.com/LTplus-AG/ifc-lite/commit/1d40742efc4a271bc77aeb7607b497ca86694b3a), [`afe1804`](https://github.com/LTplus-AG/ifc-lite/commit/afe180406a2ec804b0e760c721e2f2840253dc5a), [`1cc973e`](https://github.com/LTplus-AG/ifc-lite/commit/1cc973edee06ffb8c86aadc0dcdbe3c1bb208186), [`bbfeebe`](https://github.com/LTplus-AG/ifc-lite/commit/bbfeebe3c95715bc3974c17202410f7203d9a83f), [`7a1ab56`](https://github.com/LTplus-AG/ifc-lite/commit/7a1ab56699792dcc05fe06dcd0df5368c0a46abd), [`8248ba5`](https://github.com/LTplus-AG/ifc-lite/commit/8248ba51964bafb89c345433abae16a9fd343988)]:
  - @ifc-lite/wasm@20.0.0
  - @ifc-lite/ifcx@8.0.0
  - @ifc-lite/mcp@0.46.0
  - @ifc-lite/create@11.1.0
  - @ifc-lite/mutations@8.0.0
  - @ifc-lite/sdk@15.0.0
  - @ifc-lite/export@12.0.1
  - @ifc-lite/parser@11.9.1
  - @ifc-lite/clash@4.0.5
  - @ifc-lite/diff@0.13.21
  - @ifc-lite/geometry@12.1.3
  - @ifc-lite/semantic@0.3.4
  - @ifc-lite/viewer-core@0.3.8
  - @ifc-lite/merge@0.5.7
  - @ifc-lite/flow-nodes@0.17.3
  - @ifc-lite/rules@0.10.2
  - @ifc-lite/sandbox@4.5.1
  - @ifc-lite/ids@5.1.3
  - @ifc-lite/ids-authoring@0.4.9

## 0.59.0

### Minor Changes

- [#15844](https://github.com/LTplus-AG/ifc-lite/pull/15844) [`812d3e3`](https://github.com/LTplus-AG/ifc-lite/commit/812d3e3c9567a5c335a9ef1e831b6e345569b61d) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite convert` can write IFCX files with ifcx-param data as IFC4 or IFC4X3 products.
  
  `--ifcx-mode products` writes product types with shared geometry, ports, catalogue data and typed properties as IFC entities, and reports omissions. The default `--ifcx-mode embed` still stores the native IFCX document so converting back restores it.

- [#15522](https://github.com/LTplus-AG/ifc-lite/pull/15522) [`357763c`](https://github.com/LTplus-AG/ifc-lite/commit/357763c4fe993aaf0df79c75649f6c5241e244ab) Thanks [@louistrue](https://github.com/louistrue)! - Add `ifc-lite param batch`, which writes the rows of a data package for a parametric definition (ifcx-param) as products in an IFCX file: for each row a type and one placed object with its geometry, side by side. The definition and the package are in the file, so it needs nothing from outside. A row that does not evaluate is refused and reported, never written in part. A catalogue that does not fit into one file goes on in a next one. Definitions of ifcx-param 1.0 without nested products, slots, supplied meshes, lookup packages, a context or inputs that each occurrence sets are supported.

- [#15843](https://github.com/LTplus-AG/ifc-lite/pull/15843) [`4461f67`](https://github.com/LTplus-AG/ifc-lite/commit/4461f677060a9263897ac54290875239a138e6d7) Thanks [@louistrue](https://github.com/louistrue)! - Add `ifc-lite param import-etim`, which turns the products of an ETIM xChange V2.0 file into the rows of a data package for a parametric definition (ifcx-param), with a copy of the reference definition for the maker and a report. A row with any fault is refused and never written in part. Readings that ETIM does not settle, such as which end of a valve is the inlet, are asked once and accepted with `--accept`. The licence and the output grant have no default. The importer has not been tested on real manufacturer data.

- [#15895](https://github.com/LTplus-AG/ifc-lite/pull/15895) [`7631ad8`](https://github.com/LTplus-AG/ifc-lite/commit/7631ad8e0f1c0d9d2789cd0bc468b09edc388dd8) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite param import-etim --split-by` writes a catalogue as several data packages of one family, one for each value of an input of the definition or of an ETIM feature that the maker names. `--part EV000460=stainless-steel` names the part of a value; a value that cannot stand in the id of a package and has no name refuses its row. With `--previous`, the packages of the last release, a row that would move to another part is refused. A product with more changes than the report can list is now refused alone, and the others are written.

- [#15716](https://github.com/LTplus-AG/ifc-lite/pull/15716) [`f84c9e5`](https://github.com/LTplus-AG/ifc-lite/commit/f84c9e557ff1b8c23ae2fd9f4b9fbe53ba13ab6b) Thanks [@louistrue](https://github.com/louistrue)! - New command `ifc-lite verify-receipt <receipt.json> <model.ifc>`. It checks the Ed25519 signature of a receipt from certify.ifclite.dev and that the receipt is about this exact file. The file stays on your computer. `--pubkey` verifies offline or against the key of your own service.

- [#15852](https://github.com/LTplus-AG/ifc-lite/pull/15852) [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21) Thanks [@louistrue](https://github.com/louistrue)! - IFCX files with ifcx-param data are checked against the limits of ifcx-param before they are parsed, and so is every file that is composed with one. Raw bytes must be valid UTF-8 without a leading byte order mark. The limits include 500 MB, 1,000,000 entries, 10,000,000 attributes, 64 levels of nesting, 1,000,000 points in one mesh and 50,000,000 in all, 4 MiB in one embedded document and 64 MiB in all, and no two members of the same name in one object. A file that breaks a rule is refused with an `IfcxIntakeError`, whose `code` and `reason` say which, and the viewer shows the reason. Files without such data are read as before, unless they are composed with one that has it. In the CLI, a ref is not moved to layers that break these limits together. `readIfcxStack` applies the rules to files that are parsed in another way.

- [#15867](https://github.com/LTplus-AG/ifc-lite/pull/15867) [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21) Thanks [@louistrue](https://github.com/louistrue)! - Write extruded and revolved solids in the IFC4 and IFC4.3 export of IFCX files with ifcx-param data.
  
  `exportParametricIfcx` takes an `evaluator`, and `ifcxParamEvaluator` in `@ifc-lite/ifcx` makes one of the package `ifcx-param`. Extrusions, blocks and revolutions become `IfcExtrudedAreaSolid` and `IfcRevolvedAreaSolid`; a body with a cut or union is written as a mesh, as a whole, and a notice names the operation. `ifc-lite convert --ifcx-mode products --ifcx-geometry solids` does the same on the command line. An occurrence that pins another definition than its type is now left out with a report, and a type no longer passes on its name, classification or IFC attributes to its occurrences.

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

- [#15468](https://github.com/LTplus-AG/ifc-lite/pull/15468) [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf) Thanks [@louistrue](https://github.com/louistrue)! - Add Radiance daylight simulation export (`.rad` materials and geometry, CIE clear/overcast/uniform `sky.rad`, per-`IfcSpace` `.pts` workplane sensor grids, and `scene.rif` bundled as a ZIP or directory) across `@ifc-lite/export`, `@ifc-lite/sdk` (`bim.export.radiance`), `@ifc-lite/cli` (`--format radiance`), `@ifc-lite/mcp` (`export_radiance`), and the viewer Energy Model export dialog. Also log in-app edit-baking warnings for HBJSON and DFJSON exports on the CLI backend.

- [#15664](https://github.com/LTplus-AG/ifc-lite/pull/15664) [`dd22590`](https://github.com/LTplus-AG/ifc-lite/commit/dd225903d7b94f06919df2b6540ec86e1ace9cff) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate --verified` checks an IFC file with the formally verified Rattle engine natively on Linux x64, or cross-platform on macOS and Windows via Docker / WSL2 (`--rattle-docker <image>` / `IFC_LITE_RATTLE_DOCKER` running `--network=none --read-only --platform=linux/amd64`). It covers attribute counts, mandatory and derived attributes, sign rules, GlobalId form, `INVERSE`, `UNIQUE`, `IfcShapeModel.WR11`, the single project rule and local placements. With the optional `ifc-where` and `ifc-type` programs it also evaluates 1,403 of 1,404 entity `WHERE` rules of IFC4 and IFC4X3 (651/652 IFC4, 752/752 IFC4X3) and checks every attribute value against its declared type. Each finding carries its byte range, and the report names the file's SHA-256, transport, programs used and the rules outside their coverage. `@ifc-lite/validate/rattle` offers the same engine to Node code alongside `installRattleBinaries`, `verifyRattleManifest`, and `compareWithJsValidator`. Pass `--rattle-verify-sums <SHA256SUMS>` to pin and verify binaries before execution, install the optional `@ifc-lite/rattle-linux-x64` package, or use `--rattle-bin` / `IFC_LITE_RATTLE_BIN` / `~/.cache/ifc-lite/rattle-bin`.

### Patch Changes

- [#15720](https://github.com/LTplus-AG/ifc-lite/pull/15720) [`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1) Thanks [@louistrue](https://github.com/louistrue)! - Read each project of a merged IFC file in its own length and angle units in more places. An edited element that is meshed again now carries the project it belongs to, `ifc-lite diff --geometry` and the `ifc-lite view` page mesh each project in its own units when the engine reports them, and unsaved changes to openings, fillings and project declarations count when the owning project of an element is looked up. Files with one project are read as before.

- [#15874](https://github.com/LTplus-AG/ifc-lite/pull/15874) [`13b13fc`](https://github.com/LTplus-AG/ifc-lite/commit/13b13fcdabf37b3b5bba89e65a6ba4e6e49b16d5) Thanks [@louistrue](https://github.com/louistrue)! - Fix a call stack error when `ifc-lite analyze --heatmap` colors large selections. The command now computes the range while reading values and reuses the matched entity IDs.

- [#15891](https://github.com/LTplus-AG/ifc-lite/pull/15891) [`2db3db6`](https://github.com/LTplus-AG/ifc-lite/commit/2db3db62703154a894eaf6d9b5750010030dba2d) Thanks [@louistrue](https://github.com/louistrue)! - Skip quantity lookups for groups outside the requested limit in `ifc-lite query --group-by --json`. Later members of selected groups still contribute to the result.

- [#15871](https://github.com/LTplus-AG/ifc-lite/pull/15871) [`c8f2ae9`](https://github.com/LTplus-AG/ifc-lite/commit/c8f2ae911fecbc5bb2da3d3adf093935867cd90c) Thanks [@louistrue](https://github.com/louistrue)! - Read property and quantity sort keys once per row when running `ifc-lite query --sort`, avoiding repeated model lookups while comparing rows.

- [#15879](https://github.com/LTplus-AG/ifc-lite/pull/15879) [`0dc26b0`](https://github.com/LTplus-AG/ifc-lite/commit/0dc26b072396a14348c15c79b870d422ee14cb4c) Thanks [@louistrue](https://github.com/louistrue)! - Resolve subtotal column positions once per schedule when rendering CSV, Markdown, and HTML. This avoids repeated header searches for every group.

- [#15681](https://github.com/LTplus-AG/ifc-lite/pull/15681) [`39ffe88`](https://github.com/LTplus-AG/ifc-lite/commit/39ffe88639bd75e75d7992d273a8a4ea5097f2a6) Thanks [@louistrue](https://github.com/louistrue)! - Fix `--where` flag normalization/validation and leftmost operator parsing across `mutate`, `export`, `query`, `schedule`, and `analyze`, make `query --unique`, `--property-names`, and `--quantity-names` honor `--storey`/`--select`/`--where`, and disambiguate same-named buildings in `query --spatial` when no storeys exist.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - CLI and MCP content comparisons distinguish 2 m from 2 mm and 2 m² while recognising 2000 mm as 2 m. The parser's scaledPropertyValue accepts an extracted property and its source store to include the dimension in comparisons.

- [#15737](https://github.com/LTplus-AG/ifc-lite/pull/15737) [`431c18a`](https://github.com/LTplus-AG/ifc-lite/commit/431c18a362b4d39cb9b82f8955c29e3d13199ab9) Thanks [@louistrue](https://github.com/louistrue)! - Comparing two versions of a file with several projects now reads each element in the units of its own project. Before, elements of a later project were read in the first project's units, so a width that was only written in another unit was reported as changed, and a real change could be missed. This applies to Compare in the viewer, to `ifc-lite diff --by-content` and `git-diff`, and to the MCP tool `model_diff`. Level markers and storey filters show heights of a later project in its own units too.

- [#15903](https://github.com/LTplus-AG/ifc-lite/pull/15903) [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31) Thanks [@louistrue](https://github.com/louistrue)! - Update package READMEs with setup instructions, usage examples and links to the relevant guides. Package APIs and runtime behavior are unchanged.

- [#15679](https://github.com/LTplus-AG/ifc-lite/pull/15679) [`600fba9`](https://github.com/LTplus-AG/ifc-lite/commit/600fba97dd9706c37ceddac055f81998c78d2a33) Thanks [@louistrue](https://github.com/louistrue)! - `exportIfcx` and `ifc-lite export --format ifcx` keep the `GlobalId`, `Name` and `Description` of the `IfcProject`. Before, the project got a path made from its STEP record number, so projects from different files could share one, and its name and description were missing.
  
  Property values are no longer lost when several property sets of an element use the same property name. Each differing value is also written under the name of its set, `bsi::ifc::v5a::<Pset>::<Name>`. Before, only the last one was in the file.
  
  With `onlyKnownProperties` set to `false`, every property is written under the name of its set, and `bsi::ifc::prop::<Name>` is used only for official IFC5 names, as `Ifc5Exporter` does. Before, a property called `Name` or `Description` replaced the one of the element.

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Expose project length, area and volume units via `bim.model.units(modelId?)` (returning `{ symbol, siScale }` or `{ unresolved: true }` per dimension). Resolve owning-project units in multi-project STEP files, mass and time units in single and federated models, and IFCX stated quantity units without a mutation view. Preserve `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` on quantities returned by `bim.query.quantities()`.
  
  When the project length unit changes during a session, CSV export recalculates the conversion for derived lengths using the new unit if it is readable. Derived areas and volumes become unresolved. Changing only the area or volume unit makes only the corresponding derived quantities unresolved.
  
  In a STEP file with multiple projects, a new element in the second project may use the first project's length unit. If the units differ, the exported length can be scaled incorrectly.
  
  Add optional host-side `targetUnits`, `quantityColumns` (`nameIncludes`, `maxColumns`, `includeOpeningDimensions`), and `onWarnings` on `ExportCsvOptions`, plus optional `QueryBackendMethods.entityUnits(ref)` for per-entity owning-project units (leaving existing `bim.export.csv()` callers byte-identical and falling back to `model.units(modelId)` when `entityUnits` is absent). Planned quantity columns scan all exported entities on the host without re-parsing header text, disambiguate colliding unit symbols by SI scale (such as `(ton, 907.18474 kg)`), keep readable zeros (`0`) and opening-only Door/Window `OverallWidth`/`OverallHeight` fallbacks, and report unreadable, mixed-unit, or `maxColumns`-truncated columns via `onWarnings` (and sandbox script logs).

- [#15855](https://github.com/LTplus-AG/ifc-lite/pull/15855) [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c) Thanks [@louistrue](https://github.com/louistrue)! - Use the same equality and inequality comparisons for `mutate --where` and `query --where` so selecting code `001` leaves walls with code `1` unchanged.
- Updated dependencies [[`8d399b4`](https://github.com/LTplus-AG/ifc-lite/commit/8d399b4ee263c9c7bb76988a591fe4dde37a0215), [`ddd8d7c`](https://github.com/LTplus-AG/ifc-lite/commit/ddd8d7c97e7b4892d0952ba89aac7bd5c1fcc337), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0e99b4a`](https://github.com/LTplus-AG/ifc-lite/commit/0e99b4a1360c9eccf7122121fbd3c2206c8186b6), [`43d3a40`](https://github.com/LTplus-AG/ifc-lite/commit/43d3a402cc5fcbede5732738221a7234c5a180a1), [`bc9125c`](https://github.com/LTplus-AG/ifc-lite/commit/bc9125cefcde552976d88dca51ba8fe281dacb43), [`3d08f7f`](https://github.com/LTplus-AG/ifc-lite/commit/3d08f7f3b390d331e30e8e74a827975491cbdf81), [`0905a74`](https://github.com/LTplus-AG/ifc-lite/commit/0905a741e91fc8969b735627329519dd15413633), [`8cb191f`](https://github.com/LTplus-AG/ifc-lite/commit/8cb191f02c8059cecb31c8b3ff73c4904a95b645), [`d835738`](https://github.com/LTplus-AG/ifc-lite/commit/d835738106d626fdd151690699b2c559efac7afa), [`0ef32f2`](https://github.com/LTplus-AG/ifc-lite/commit/0ef32f220278ab7708e82c0297989ff4c69cb952), [`b61cbd0`](https://github.com/LTplus-AG/ifc-lite/commit/b61cbd0fe907ae734778d44f122642cdd24c6941), [`2e40d9c`](https://github.com/LTplus-AG/ifc-lite/commit/2e40d9c22c82815cccf9afb3a1df7dbc9d78e1cb), [`2676092`](https://github.com/LTplus-AG/ifc-lite/commit/26760924982b8ade68ebab1c2f9fa2b8165f716b), [`acba378`](https://github.com/LTplus-AG/ifc-lite/commit/acba378dd3610d36c85c571f6e7f14467c3a518d), [`0176677`](https://github.com/LTplus-AG/ifc-lite/commit/0176677392886796932f6b1d5c90d70d9993dd56), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`431c18a`](https://github.com/LTplus-AG/ifc-lite/commit/431c18a362b4d39cb9b82f8955c29e3d13199ab9), [`4ea2e00`](https://github.com/LTplus-AG/ifc-lite/commit/4ea2e00873702dc025b67c4417c332d6c0682e8a), [`2b54c6c`](https://github.com/LTplus-AG/ifc-lite/commit/2b54c6cb5e3fcbeaf1eefae313691c6f9def0538), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`80ad353`](https://github.com/LTplus-AG/ifc-lite/commit/80ad353ac9a21ce2fcb3f45a3e571b03f266ce77), [`e234f03`](https://github.com/LTplus-AG/ifc-lite/commit/e234f031957ae43bd3c67582c812069920262025), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`602015c`](https://github.com/LTplus-AG/ifc-lite/commit/602015cee8f2ee01d5065f5d5788fc534142e10a), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`8f42458`](https://github.com/LTplus-AG/ifc-lite/commit/8f4245859768d442623ac960f2775cef2a77901c), [`1e2476c`](https://github.com/LTplus-AG/ifc-lite/commit/1e2476cbc44ca41971d0c0ea72745fe476b04dcc), [`b9e90cb`](https://github.com/LTplus-AG/ifc-lite/commit/b9e90cb6c5f4e66511228925860e694b7652d123), [`1d882f6`](https://github.com/LTplus-AG/ifc-lite/commit/1d882f6332b1539f134c067e1bfd57ecde013ab1), [`7a29d2a`](https://github.com/LTplus-AG/ifc-lite/commit/7a29d2af5b10392aebe59f99e7ecebdf87216573), [`0c5640e`](https://github.com/LTplus-AG/ifc-lite/commit/0c5640e3641873eebe9e8e18f28646b567a4386b), [`7e2b133`](https://github.com/LTplus-AG/ifc-lite/commit/7e2b133e59c2b564ed481c3194161d30b9c918e9), [`76f7732`](https://github.com/LTplus-AG/ifc-lite/commit/76f7732f5f9f6ac408734c05c88c67b9240e7775), [`9d0f943`](https://github.com/LTplus-AG/ifc-lite/commit/9d0f943112a08e7f5de5af95822886ee8b5af071), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9cd836a`](https://github.com/LTplus-AG/ifc-lite/commit/9cd836a552658a42b0c1b7b707d80babd1e66cc4), [`9cd836a`](https://github.com/LTplus-AG/ifc-lite/commit/9cd836a552658a42b0c1b7b707d80babd1e66cc4), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`3a74eed`](https://github.com/LTplus-AG/ifc-lite/commit/3a74eedb44e682aa5f5d335bcae23379701eecc7), [`a1142e8`](https://github.com/LTplus-AG/ifc-lite/commit/a1142e8856063e0f6c90592c5633a45e3afbf163), [`458fe95`](https://github.com/LTplus-AG/ifc-lite/commit/458fe95c42743ddaf71d7fcf8088d82fe3c1a374), [`6695389`](https://github.com/LTplus-AG/ifc-lite/commit/6695389e7baae81c10979dbb6303bf947c4ecefd), [`740dce5`](https://github.com/LTplus-AG/ifc-lite/commit/740dce51780374d24c180c9386a598a46f1fe9b6), [`94702e2`](https://github.com/LTplus-AG/ifc-lite/commit/94702e2e45b50a632e91a8cf81521d27f28adc7d), [`c179423`](https://github.com/LTplus-AG/ifc-lite/commit/c1794239a5a0743b3e537de478a089e825f0ba42), [`ca6fcd6`](https://github.com/LTplus-AG/ifc-lite/commit/ca6fcd6b0f7a005172e9a8d6c7ddd414f87d9adb), [`27c095b`](https://github.com/LTplus-AG/ifc-lite/commit/27c095b31f76f12fd940ebd7fc9b87fd943d6ffb), [`d3fd6cf`](https://github.com/LTplus-AG/ifc-lite/commit/d3fd6cf8a171b6e632011b9f9b8448aaa3128264), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`3e77566`](https://github.com/LTplus-AG/ifc-lite/commit/3e7756676bb2e6381554985a4203ab9380215a3b), [`88486bc`](https://github.com/LTplus-AG/ifc-lite/commit/88486bca5fe153a8e966958a069b3d76a69c995a), [`c68f392`](https://github.com/LTplus-AG/ifc-lite/commit/c68f392a8b26f8ba6cbfcc1acdcad891e99375db), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`9e3a793`](https://github.com/LTplus-AG/ifc-lite/commit/9e3a7939941d5f605b93a1e088f35446dae7c51c), [`8befceb`](https://github.com/LTplus-AG/ifc-lite/commit/8befcebf12836975f6cd2a6137ce0a8e7a8808b2), [`51c33c3`](https://github.com/LTplus-AG/ifc-lite/commit/51c33c37334ab4ad172272e263958d80b8209017), [`4d8aabc`](https://github.com/LTplus-AG/ifc-lite/commit/4d8aabc8f9180eec8635a6e44b8a1e893416fd31), [`58ef165`](https://github.com/LTplus-AG/ifc-lite/commit/58ef16544f60e9087c0c0f8f6816e83a175c0176), [`6f0990e`](https://github.com/LTplus-AG/ifc-lite/commit/6f0990e108c1ae7c56cba14e2cfcfb4b9cb852ce), [`9d3407c`](https://github.com/LTplus-AG/ifc-lite/commit/9d3407c9050d97641162880bef5e20c43f2b1c94), [`cefcef7`](https://github.com/LTplus-AG/ifc-lite/commit/cefcef7a9abc53562170a967fce9d1296cbc9d9b), [`7db3773`](https://github.com/LTplus-AG/ifc-lite/commit/7db3773cefdbdaebff76fedf9b7170742b4ae3bb), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`56a01ca`](https://github.com/LTplus-AG/ifc-lite/commit/56a01ca2281a9f838264e90c989c20a1ef0e759f), [`af03f23`](https://github.com/LTplus-AG/ifc-lite/commit/af03f239adcbb28ca86c7f7ad0122a0e76297b24), [`659f88e`](https://github.com/LTplus-AG/ifc-lite/commit/659f88edf4078a1004b96ba9b87a070efb24c5bd), [`ffd93a4`](https://github.com/LTplus-AG/ifc-lite/commit/ffd93a4c0b1fb4bfc2eb04a283801a181c6c81c7), [`5fd4d61`](https://github.com/LTplus-AG/ifc-lite/commit/5fd4d61ae9d1d429f819bb3d4c904b92d55e3549), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`9d4ba59`](https://github.com/LTplus-AG/ifc-lite/commit/9d4ba593f84e238d8e4d33c59f45a20434637d2f), [`9f81d86`](https://github.com/LTplus-AG/ifc-lite/commit/9f81d86f701060075cd63cd15426aa8eebeac9d0), [`d1eabad`](https://github.com/LTplus-AG/ifc-lite/commit/d1eabad7a89585bcf19810f3b8f7399784c95306), [`6c4fe46`](https://github.com/LTplus-AG/ifc-lite/commit/6c4fe46f301ec2f471a2971c93c62f56c1f5b84d), [`ac1c46d`](https://github.com/LTplus-AG/ifc-lite/commit/ac1c46d9b804eb5beba37953d9024b5d9f9f8ebc), [`c1e379c`](https://github.com/LTplus-AG/ifc-lite/commit/c1e379ca5e84d51922c95dcc382cfe2fb321c786), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`c9fe4ec`](https://github.com/LTplus-AG/ifc-lite/commit/c9fe4ec0d0d5634a9a9994cd8bfcc2a0cfd533b4), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`3af404b`](https://github.com/LTplus-AG/ifc-lite/commit/3af404b165274b05e348a2d468362b99963eac21), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`e577ed4`](https://github.com/LTplus-AG/ifc-lite/commit/e577ed49a5d7ddb58ccf320577b25a35f021fc43), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`c20a82a`](https://github.com/LTplus-AG/ifc-lite/commit/c20a82a81b9596dc4535cc7270335ad579671e05), [`e29066a`](https://github.com/LTplus-AG/ifc-lite/commit/e29066adfcaa909f4adbcc2a3fce797ef46d3b21), [`6e6843b`](https://github.com/LTplus-AG/ifc-lite/commit/6e6843bccb17f8c8b01620e89d5ddba601058349), [`adc7a5e`](https://github.com/LTplus-AG/ifc-lite/commit/adc7a5e82b50d634e6707f220a902441c17778d7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`6de35d2`](https://github.com/LTplus-AG/ifc-lite/commit/6de35d2071aea46d436921b0a55b958d46985542), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`ff0f5c9`](https://github.com/LTplus-AG/ifc-lite/commit/ff0f5c9ad24674833ca060230cb32326d76b0f9c), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`7add43b`](https://github.com/LTplus-AG/ifc-lite/commit/7add43b36e8222a80d8ebf82ef88119b9f18f928), [`ec70aef`](https://github.com/LTplus-AG/ifc-lite/commit/ec70aef9636596560556aaedd080d3356950f459), [`7ed2339`](https://github.com/LTplus-AG/ifc-lite/commit/7ed23395f77d88c0801de5f6570db9e85791e3a1), [`f820040`](https://github.com/LTplus-AG/ifc-lite/commit/f820040bd8eb9fdc3783fad1c1ab529ea6912d34), [`1f93bf9`](https://github.com/LTplus-AG/ifc-lite/commit/1f93bf9c631ce4fbaa805566492b1df609c6a2a7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0f84fc`](https://github.com/LTplus-AG/ifc-lite/commit/e0f84fc3fb350affde38dfdf44b328fa88f10753), [`25377ed`](https://github.com/LTplus-AG/ifc-lite/commit/25377edf50a3c0665188bfb573749759d0366f4b), [`e672bf7`](https://github.com/LTplus-AG/ifc-lite/commit/e672bf705a502b4d084696599599a33aba0a652b), [`024f3eb`](https://github.com/LTplus-AG/ifc-lite/commit/024f3eb2049ee6dd0de37128beb14d50883025e6), [`26ea966`](https://github.com/LTplus-AG/ifc-lite/commit/26ea9661ee1c062a6809a5e2d181c3d16d730513), [`cbc56bb`](https://github.com/LTplus-AG/ifc-lite/commit/cbc56bbc07d6cca2a80b18c9abcbff0b83c9bdaf), [`8a8d73f`](https://github.com/LTplus-AG/ifc-lite/commit/8a8d73fd510555e4d62f233ac129867b164c5202), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f3244ee`](https://github.com/LTplus-AG/ifc-lite/commit/f3244eef1d3800999cfe5e9100f47f40bc48bb73), [`112aa12`](https://github.com/LTplus-AG/ifc-lite/commit/112aa12e48555b55c2a87f6ffd7a3569634ff7bb), [`b319422`](https://github.com/LTplus-AG/ifc-lite/commit/b319422ff9f25de390235bb93b48d84967859d70), [`930fd3b`](https://github.com/LTplus-AG/ifc-lite/commit/930fd3b6fd94a51a0c3498942ce46c8f9ff1dd0f), [`986f6c8`](https://github.com/LTplus-AG/ifc-lite/commit/986f6c87d541d17607c49d07511c77cd75237106), [`b730b8b`](https://github.com/LTplus-AG/ifc-lite/commit/b730b8b0d5c3e022640754f1706e9b885a7e8096), [`957453a`](https://github.com/LTplus-AG/ifc-lite/commit/957453a1779d2bc1db82e68cc3f283a79943fd44), [`466a34a`](https://github.com/LTplus-AG/ifc-lite/commit/466a34aeba0c57f1c997a4f0953a93dcff85032d), [`aebd696`](https://github.com/LTplus-AG/ifc-lite/commit/aebd69673c3731f08f2338f07729eb5c6748e76b), [`e01c396`](https://github.com/LTplus-AG/ifc-lite/commit/e01c396321e2d91d7264b782bfab9bb72dd04834), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`16225c1`](https://github.com/LTplus-AG/ifc-lite/commit/16225c14df18464f44518bd71e29568f62bc586c), [`f0f98ec`](https://github.com/LTplus-AG/ifc-lite/commit/f0f98ecc128e4a4ce39169180972a730f3520fa8), [`231419c`](https://github.com/LTplus-AG/ifc-lite/commit/231419c929e23abc12f7dcaa51d9ececb46e8e7e), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e64e74`](https://github.com/LTplus-AG/ifc-lite/commit/5e64e74b6d3716814addd1672d304261634d2f98), [`b2a9470`](https://github.com/LTplus-AG/ifc-lite/commit/b2a947060ba0460096c82993064d0e2b8fbd2cab), [`4c5d2f2`](https://github.com/LTplus-AG/ifc-lite/commit/4c5d2f2f3ed82b5bc31ac3962e24774eaf78ea37), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`5e8b4fe`](https://github.com/LTplus-AG/ifc-lite/commit/5e8b4fe06d9c56a3676d82e786f5fa8924ab460d), [`f2561e8`](https://github.com/LTplus-AG/ifc-lite/commit/f2561e833ec4509a2ee884202ba82486196ef255), [`b34fbe0`](https://github.com/LTplus-AG/ifc-lite/commit/b34fbe0adc63f52ebe09208a06101334ad4af1f3), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`f8a1fbc`](https://github.com/LTplus-AG/ifc-lite/commit/f8a1fbcb3aa450120a0fa41e223953378e52301c), [`661aa79`](https://github.com/LTplus-AG/ifc-lite/commit/661aa7923e3dee5bdf05a97f0d4fa90586a1c5b9), [`c3c5a3d`](https://github.com/LTplus-AG/ifc-lite/commit/c3c5a3d4b0e4a47d9a42b31ddd3895cc458264e1), [`08fd0c3`](https://github.com/LTplus-AG/ifc-lite/commit/08fd0c3e5b8e6dbc2864e75c7f4ca22a13022da7), [`d3a2665`](https://github.com/LTplus-AG/ifc-lite/commit/d3a2665aa25f49afc9be585d3c78bcd807401cd7), [`e09e13c`](https://github.com/LTplus-AG/ifc-lite/commit/e09e13cc410ed58fcf11538dc2c42e5ec1b0f552), [`c455f64`](https://github.com/LTplus-AG/ifc-lite/commit/c455f64ee986e270fad83bc8d0326527ddc4360d), [`1894317`](https://github.com/LTplus-AG/ifc-lite/commit/189431749a6308c937c38c88d597e55021b4463d), [`d4e70a4`](https://github.com/LTplus-AG/ifc-lite/commit/d4e70a48c70bee14841466c2c9fc45f295235af1), [`e8e2c7d`](https://github.com/LTplus-AG/ifc-lite/commit/e8e2c7d5c88d611740bddd389e6c308452022b71), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4abf916`](https://github.com/LTplus-AG/ifc-lite/commit/4abf91627896de0b0d1c6cf21743f6e12a856fcf), [`70130aa`](https://github.com/LTplus-AG/ifc-lite/commit/70130aae1870d378780de79eff4d2deb4b9e93a7), [`95d6eab`](https://github.com/LTplus-AG/ifc-lite/commit/95d6eabe28d6be07a35c9274185cf2dd20b6ebf9), [`c5e1a5c`](https://github.com/LTplus-AG/ifc-lite/commit/c5e1a5c580df06d7f09617c6d39c953e71e7a4bc), [`df24f99`](https://github.com/LTplus-AG/ifc-lite/commit/df24f997e1c722a090b1f3b6a4bb5b8bd2d10844), [`7f80870`](https://github.com/LTplus-AG/ifc-lite/commit/7f808705da01eda6de7e1c4509c49ecb14f62ee4), [`4562b70`](https://github.com/LTplus-AG/ifc-lite/commit/4562b7067f3c4df40362fbf71351948e9fa5dc7a), [`79991d7`](https://github.com/LTplus-AG/ifc-lite/commit/79991d7bf2a3ed1cfbc382f3d24cca99c1911fce), [`115d3a6`](https://github.com/LTplus-AG/ifc-lite/commit/115d3a6fe4fc874308cdd72172d1672548407760), [`95063e5`](https://github.com/LTplus-AG/ifc-lite/commit/95063e5c8d9102af08dfb336c84040e23c9bac93), [`2b83bc3`](https://github.com/LTplus-AG/ifc-lite/commit/2b83bc37633b73cd7588facf40aab8052f54c3f2), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`45c174c`](https://github.com/LTplus-AG/ifc-lite/commit/45c174cbaa8011887b2a068e1083bf55421914e0), [`1e42db6`](https://github.com/LTplus-AG/ifc-lite/commit/1e42db6eef35dc95a3188551244d4a05306c7ae7), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`2b10da6`](https://github.com/LTplus-AG/ifc-lite/commit/2b10da6a206f1349ebd7b6cf93fabb71f39756cf), [`36ebc4b`](https://github.com/LTplus-AG/ifc-lite/commit/36ebc4be6102bf0d04b41fc1fbdf2488a8b65c78), [`aa37d52`](https://github.com/LTplus-AG/ifc-lite/commit/aa37d52970761d57e82e9b76f2c175b12c57d692), [`47c2a04`](https://github.com/LTplus-AG/ifc-lite/commit/47c2a04d2b9a9abbcdca350e74abc392a1895ffe), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`600fba9`](https://github.com/LTplus-AG/ifc-lite/commit/600fba97dd9706c37ceddac055f81998c78d2a33), [`a168cfb`](https://github.com/LTplus-AG/ifc-lite/commit/a168cfb9e1b7083db6b322402bfb5e49fb90bf78), [`3d2cb76`](https://github.com/LTplus-AG/ifc-lite/commit/3d2cb76b49a4be60ec66bda65f732f6e7b9d4ad3), [`1f988b6`](https://github.com/LTplus-AG/ifc-lite/commit/1f988b688d520d0aa033af1972da007d733d49db), [`4abf804`](https://github.com/LTplus-AG/ifc-lite/commit/4abf8049be202d35d1c9a661f39dba5d07959bd3), [`ffb68df`](https://github.com/LTplus-AG/ifc-lite/commit/ffb68df71f99fb84aabccf61eeb93c41455be835), [`9e6e6ce`](https://github.com/LTplus-AG/ifc-lite/commit/9e6e6cec72502d21a85144671228d5c1177bae56), [`b7f4c1c`](https://github.com/LTplus-AG/ifc-lite/commit/b7f4c1ce993523bd195b85f82e1fe2a7416a31fa), [`e04ea80`](https://github.com/LTplus-AG/ifc-lite/commit/e04ea80e82eb846f18d004bb91e720e628f0a51e), [`e52128a`](https://github.com/LTplus-AG/ifc-lite/commit/e52128a3d4ac309ae817cc5bf44f60a416342397), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1d445ec`](https://github.com/LTplus-AG/ifc-lite/commit/1d445ec839dde1f61bae67ffd69bd0c6d3e71069), [`ce8f7a2`](https://github.com/LTplus-AG/ifc-lite/commit/ce8f7a2bdd938d404e5b516935cd7eeeb3cdacfe), [`0ff86ee`](https://github.com/LTplus-AG/ifc-lite/commit/0ff86ee61c480708eb062b753bf34cd69833b357), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`17acdf0`](https://github.com/LTplus-AG/ifc-lite/commit/17acdf0766431718ea3a2bf6011abfdd08397490), [`af06584`](https://github.com/LTplus-AG/ifc-lite/commit/af06584b38d9e3e43cdbe63b7b66d2268d06a5b4), [`06d0c63`](https://github.com/LTplus-AG/ifc-lite/commit/06d0c6385f8890ddc3d992cf2cdc39be887941d1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`46faa0f`](https://github.com/LTplus-AG/ifc-lite/commit/46faa0f1953de029dc455269f90ad081bbfc1b57), [`6a16d1d`](https://github.com/LTplus-AG/ifc-lite/commit/6a16d1de7bf99102bdbf98e349c64b82f7a7bef0), [`25480b4`](https://github.com/LTplus-AG/ifc-lite/commit/25480b43cb614a95cd06d1d0f633056942642ae8), [`f536402`](https://github.com/LTplus-AG/ifc-lite/commit/f5364020035d89d9ea068fb479110ec631aafb4f), [`5de5bbc`](https://github.com/LTplus-AG/ifc-lite/commit/5de5bbc7ce25995c148bef339e16bb833912434d), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`e0df3cc`](https://github.com/LTplus-AG/ifc-lite/commit/e0df3cc5f359b877100fc4d32dc06ac7d7325ce4), [`789e4f8`](https://github.com/LTplus-AG/ifc-lite/commit/789e4f8ba039e37df249ac693748d3416bc7a728), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`671d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/671d9a4b4d180321fdf04d5c2f0458580904102f), [`285921e`](https://github.com/LTplus-AG/ifc-lite/commit/285921eff886e3127c8454fd0f7ba05c3a680e43), [`75c6dad`](https://github.com/LTplus-AG/ifc-lite/commit/75c6dad9ceb5d2ca213dab0430d8efa4b067f7a2), [`7006a15`](https://github.com/LTplus-AG/ifc-lite/commit/7006a15824369a211440fca5d998f13a6041aec4), [`b1bb697`](https://github.com/LTplus-AG/ifc-lite/commit/b1bb697b12eb949869c508bc1a1b80942ec0d1b6), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`0672451`](https://github.com/LTplus-AG/ifc-lite/commit/06724516d28d5282627a127b6eae535190e26019), [`8258591`](https://github.com/LTplus-AG/ifc-lite/commit/82585918b0ddbb89a49420c973188ecf3ff9b1bf), [`a822ce9`](https://github.com/LTplus-AG/ifc-lite/commit/a822ce95c71c37fcdc615dcb8e0cd326718a08de), [`d2ea5ef`](https://github.com/LTplus-AG/ifc-lite/commit/d2ea5ef9881290029f08809c30e661f63691e223), [`b2b0d37`](https://github.com/LTplus-AG/ifc-lite/commit/b2b0d3789dcd577f9128ab99c7559c308173fc93), [`b90f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/b90f3d3448760e41691335a10a5c21aab4c3688a), [`75b8d93`](https://github.com/LTplus-AG/ifc-lite/commit/75b8d93427c15dd7a4d473105a9a7e8f86198440), [`377ad27`](https://github.com/LTplus-AG/ifc-lite/commit/377ad274c2fe5506c0bfc67808a712072045a459), [`dd22590`](https://github.com/LTplus-AG/ifc-lite/commit/dd225903d7b94f06919df2b6540ec86e1ace9cff), [`e88a995`](https://github.com/LTplus-AG/ifc-lite/commit/e88a9958c9ccfc2f1fcd90a91ae281f2a06e70a1), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c), [`1e519b7`](https://github.com/LTplus-AG/ifc-lite/commit/1e519b73eb04006549e034437aab601a177d3be4), [`e1d7173`](https://github.com/LTplus-AG/ifc-lite/commit/e1d71734ab2f5475c0ce0406df3c90fecd466803), [`ada8dc3`](https://github.com/LTplus-AG/ifc-lite/commit/ada8dc35db4ea9910fc6edc4ce777f0826d6d0b0), [`4a23877`](https://github.com/LTplus-AG/ifc-lite/commit/4a23877a83db9c782ee6db6d748424b9320e837c)]:
  - @ifc-lite/wasm@19.2.0
  - @ifc-lite/mutations@7.0.0
  - @ifc-lite/site-context@0.6.0
  - @ifc-lite/export@12.0.0
  - @ifc-lite/viewer-core@0.3.7
  - @ifc-lite/sdk@14.0.0
  - @ifc-lite/bcf@6.2.3
  - @ifc-lite/geometry@12.1.2
  - @ifc-lite/clash@4.0.4
  - @ifc-lite/ifcx@7.0.0
  - @ifc-lite/mcp@0.45.0
  - @ifc-lite/parser@11.9.0
  - @ifc-lite/create@11.0.0
  - @ifc-lite/data@7.6.0
  - @ifc-lite/flow-nodes@0.17.2
  - @ifc-lite/flow@0.11.1
  - @ifc-lite/sandbox@4.5.0
  - @ifc-lite/validate@0.3.0
  - @ifc-lite/encoding@2.6.1
  - @ifc-lite/ids@5.1.2
  - @ifc-lite/ids-authoring@0.4.8
  - @ifc-lite/rules@0.10.1
  - @ifc-lite/rhino3dm@0.3.2
  - @ifc-lite/query@3.1.2
  - @ifc-lite/semantic@0.3.3
  - @ifc-lite/ai@0.2.9
  - @ifc-lite/diff@0.13.20
  - @ifc-lite/extensions@0.14.3
  - @ifc-lite/geo@0.4.2
  - @ifc-lite/georef-check@0.5.2
  - @ifc-lite/merge@0.5.6

## 0.58.0

### Minor Changes

- [#15262](https://github.com/LTplus-AG/ifc-lite/pull/15262) [`b569855`](https://github.com/LTplus-AG/ifc-lite/commit/b569855541d30a39f55bbc5f94a57f228ff8191f) Thanks [@louistrue](https://github.com/louistrue)! - Add semantic three-way Git merge driver for `.ifc` files (`ifc-lite git-merge`), aligning `base`, `ours`, and `theirs` by `GlobalId` and content, applying copy-on-write isolation for shared property/quantity sets, renumbering merged STEP IDs sequentially from 1, and running an independent post-merge verification pass before writing output (failing closed without modifying the working tree if any checked edit or reference cannot be verified). Standard Git merge-driver exit codes: `0` clean merge, `1` conflict report, `2` fatal input/schema/encoding/unit/limit refusal.

- [#15333](https://github.com/LTplus-AG/ifc-lite/pull/15333) [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07) Thanks [@louistrue](https://github.com/louistrue)! - Add phone-ready USDZ (`.usdz`) export across `@ifc-lite/export`, `@ifc-lite/sdk`, `@ifc-lite/cli`, `@ifc-lite/mcp`, and the viewer's USD export dialog: uncompressed 64-byte-aligned OpenUSD archives with Y-up / centimetres or metres conversion, origin centering (including instanced prototypes while excluding guide meshes), and embedded PNG/JPEG surface textures.

### Patch Changes

- Updated dependencies [[`e3b2404`](https://github.com/LTplus-AG/ifc-lite/commit/e3b2404639d113f366da3576e90c21ace5626cbf), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`b6d413a`](https://github.com/LTplus-AG/ifc-lite/commit/b6d413ac6a7c4222abfb74ca6b1f5813276a0f39), [`614de15`](https://github.com/LTplus-AG/ifc-lite/commit/614de15fef6580f1504ecaf301e6be14433326ef), [`7b3276f`](https://github.com/LTplus-AG/ifc-lite/commit/7b3276fd98fd1d044db69b44155ea50c146641c3), [`6ef634e`](https://github.com/LTplus-AG/ifc-lite/commit/6ef634eae6d44c1caa7d9b2e8cef741e9223cad1), [`6214c8f`](https://github.com/LTplus-AG/ifc-lite/commit/6214c8f1eb50141c2e661e8dcc068613bf19b120), [`3cfe0c5`](https://github.com/LTplus-AG/ifc-lite/commit/3cfe0c5d96272b089541044d1886e7db72e19f72), [`7939000`](https://github.com/LTplus-AG/ifc-lite/commit/79390005aeda8755556832123dc80c171624e528), [`397d063`](https://github.com/LTplus-AG/ifc-lite/commit/397d0635aa38077159e60a9acbc0c363edc6f722), [`b73e565`](https://github.com/LTplus-AG/ifc-lite/commit/b73e565dd15273311d7926b305fb1bff6511ce42), [`5680b61`](https://github.com/LTplus-AG/ifc-lite/commit/5680b61237effa2792d59e8c5a05fa7e665b3f02), [`400d96e`](https://github.com/LTplus-AG/ifc-lite/commit/400d96e029548655b45eefcc3436763e8a4f794f), [`23a5f06`](https://github.com/LTplus-AG/ifc-lite/commit/23a5f06c70bce1ff9f7954b1505cefcd94eec6ff), [`5d02111`](https://github.com/LTplus-AG/ifc-lite/commit/5d02111ed060c91dda248aaf4d408845c81c5283), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`cd1893e`](https://github.com/LTplus-AG/ifc-lite/commit/cd1893eae732cf2b0304ed94a0eed578348fec94), [`73ad887`](https://github.com/LTplus-AG/ifc-lite/commit/73ad88775dfc31422df79eabbbcd5a85ace5ed0f), [`db36709`](https://github.com/LTplus-AG/ifc-lite/commit/db3670920185eef734be2366c3db340698a3f1f8), [`a1c70ab`](https://github.com/LTplus-AG/ifc-lite/commit/a1c70ab08e765604feb2a962903ffa844df2897d), [`3f08e9b`](https://github.com/LTplus-AG/ifc-lite/commit/3f08e9b26d475aeaa7474b22b94919337e90db95), [`971a536`](https://github.com/LTplus-AG/ifc-lite/commit/971a53688aeba02cc71a1afaac49874f962b7b2d), [`262c7d8`](https://github.com/LTplus-AG/ifc-lite/commit/262c7d8ec57288d7a2058e5d63c3b7822ad31b92), [`2f6ea40`](https://github.com/LTplus-AG/ifc-lite/commit/2f6ea40b795a413bb606a71497b477c5200bff07), [`084ad84`](https://github.com/LTplus-AG/ifc-lite/commit/084ad844fcf94142d7bd1db7fb1278f5df629553)]:
  - @ifc-lite/ifcx@6.2.1
  - @ifc-lite/data@7.5.1
  - @ifc-lite/mutations@6.1.0
  - @ifc-lite/create@10.0.1
  - @ifc-lite/export@11.1.0
  - @ifc-lite/parser@11.8.1
  - @ifc-lite/rules@0.10.0
  - @ifc-lite/query@3.1.1
  - @ifc-lite/sdk@13.3.0
  - @ifc-lite/geometry@12.1.1
  - @ifc-lite/flow-nodes@0.17.1
  - @ifc-lite/wasm@19.1.1
  - @ifc-lite/mcp@0.44.0
  - @ifc-lite/viewer-core@0.3.6
  - @ifc-lite/ids@5.1.1
  - @ifc-lite/ids-authoring@0.4.7
  - @ifc-lite/diff@0.13.19

## 0.57.0

### Minor Changes

- [#15270](https://github.com/LTplus-AG/ifc-lite/pull/15270) [`eb600ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb600ceb1e40fc90aaf8820c160ac1c99dc91066) Thanks [@louistrue](https://github.com/louistrue)! - Add AGS 4 ground investigation to IFC4X3 conversion (`parseAgs4`, `ags4ToIfc`, `IfcCreator.geotechnical()`, `bim.create.fromAgs4` / `bim.create.parseAgs4`, and `ifc-lite convert <file.ags>`). Reads AGS 4 boreholes (`LOCA`/`HDIA`), geological layers (`GEOL`), samples (`SAMP`), in-situ and lab tests (`ISPT`, `LNMC`, `LLPL`, `LDEN`, `TRIG`, `TRIT`, `GCHM`, `SCPT`, `IVAN`), water levels (`WSTG`, `WSTD`, `MONG`, `MOND`), and `UNIT`/`TYPE`/`ABBR` rows; writes IFC4X3 `IfcBorehole` and `IfcGeotechnicalStratum` entities with geometry, materials, property sets, base quantities, `IfcProjectedCRS` + `IfcMapConversion` georeferencing, spatial/aggregation links, explicit input limits, and complete unused-group reporting.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - An export to IFC2X3 or IFC4 leaves out `IfcQuantityNumber`, which exists from IFC4X3 on, and says so.
  
  Such a record made the file invalid. This covers quantities added or changed in the session and the conversion of an IFC4X3 file, for elements and types, alone and in a merge. The warning names the set, the quantity, the element and the value. A set that has nothing else in it is left out too. Export to IFC4X3 to keep these quantities.
  
  The warnings of an export now reach the person who runs it: `ifc-lite export` prints them, the viewer shows a notice for scripts that export, and the SDK passes them to the new option `onWarnings` of `bim.export.ifc`, or prints them if it is not set.

- [#15319](https://github.com/LTplus-AG/ifc-lite/pull/15319) [`2c8930c`](https://github.com/LTplus-AG/ifc-lite/commit/2c8930cdb2496674a4395e6a4b6a84dcd983fd86) Thanks [@louistrue](https://github.com/louistrue)! - Add Git external diff driver and setup commands (`ifc-lite git-diff` and `ifc-lite git-setup`) for tracking `.ifc` files in standard Git repositories:
  
  - **`ifc-lite git-diff`**: element-level semantic diff (attributes, properties, quantities, materials, type assignments, classifications, spatial containment, GlobalId content matches, and IFC Z-up geometry/placement) supporting Git's 1/7/9-argument external diff calling conventions and direct two-file comparison, with bounded input/ZIP limits, lossless Latin-1 decoding, and sanitized terminal output.
  - **`ifc-lite git-setup`**: prints `.gitattributes` (`*.ifc diff=ifc`) and Git config (`diff.ifc.command`) snippets by default, and writes them only when `--write` is passed (refusing symlinks, conflicting existing Git `diff` attributes via `git check-attr`, and differing `diff.ifc.command` values unless `--force` is passed).

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Keep a host element and what it hosts together in two more partial exports.
  
  - The visible-only IFCX export now treats openings, projections and surface features as the IFC export does. An isolated element brings them into the file unless they are hidden themselves, and a hidden element no longer leaves them behind. An opening is still not written itself but named in `stats.leftOutElements`, also when it was selected without its host. A changes-only file is not affected: it has the edited elements and nothing of their hosts or features.
  - The anonymized extract now includes the projections (`IfcRelProjectsElement`) and surface features (`IfcRelAdheresToElement`, IFC4X3) of the selected elements, and the host of a selected feature. Switch them off with `IfcRelProjectsElement: false` and `IfcRelAdheresToElement: false` in `collectRelatedEntities`, with `--no-rel-projects-element` and `--no-rel-adheres-to-element` in `ifc-lite anonymize`, or with `exclude_relationships` in the MCP tool `model_anonymize`. The anonymized export dialog has a switch for each.

### Patch Changes

- [#15285](https://github.com/LTplus-AG/ifc-lite/pull/15285) [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite export` without a filter to GLB, glTF, OBJ, OpenUSD, CityJSON, CityJSONSeq, GeoParquet, Rhino 3DM, HBJSON, DFJSON, IFCX, STEP or JSON-LD is up to twice as fast and uses about half the memory. It no longer reads a sound model into the TypeScript tables before it gives the file to the exporter. Output, messages and exit codes stay the same. A model the parser has something to say about is still parsed first.
  
  - `@ifc-lite/parser` adds the small entry point `@ifc-lite/parser/step-input` with `validateStepInput`, `assertParsedEntities` and `plainStepModelBytes`, which returns the bytes of a model that needs no parse to be checked.
  - `@ifc-lite/export` adds the small entry point `@ifc-lite/export/artifact-content` with the functions that count what an exported file holds.

- [#15324](https://github.com/LTplus-AG/ifc-lite/pull/15324) [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e) Thanks [@louistrue](https://github.com/louistrue)! - Start `info`, `props`, `query`, `stats`, `validate` and `ask` faster: they no longer load the authoring, export, geometry and OCI registry modules unless they need them.

- [#15140](https://github.com/LTplus-AG/ifc-lite/pull/15140) [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a) Thanks [@louistrue](https://github.com/louistrue)! - Deleting only the relationship between an opening and its wall now also deletes the opening, as the Rust writer does.
  
  IFC requires each opening, projection and surface feature to belong to an element, so the file was not valid with the relationship alone gone. The feature now goes with its last `IfcRelVoidsElement`, `IfcRelProjectsElement` or `IfcRelAdheresToElement`, and stays while another element still has it. A door or window in the opening stays where it is. One undo brings everything back, and the viewer takes the feature out of the 3D view and the tree ([#14854](https://github.com/LTplus-AG/ifc-lite/issues/14854)).
  
  Deleting an element that has thousands of such features, such as the markings of a road, no longer takes time that grows with the square of their number. A malformed relationship that names another element, such as a wall, as the opening no longer deletes that element.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Deleting an element now also deletes the projections and surface features attached to it.
  
  An opening already went with its wall, but a projection (`IfcRelProjectsElement`) and a surface feature such as a road marking (`IfcRelAdheresToElement`) stayed in the model without the host that IFC requires. They now go with it, with their own shape and placement, and undo brings them all back. A feature that another element also has stays, which is new for openings too. In a file older than IFC4X3, whose schema has no `IfcRelAdheresToElement`, surface features stay. This covers `bim.store.removeEntity`, the MCP `entity_delete` tool, the CLI and the delete in the viewer, where they also leave the 3D view and the tree ([#14626](https://github.com/LTplus-AG/ifc-lite/issues/14626)).
  
  `@ifc-lite/export/step-records` exports `HOST_FEATURE_RELATIONS`, the relationships that tie such a feature to its host.

- [#15007](https://github.com/LTplus-AG/ifc-lite/pull/15007) [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827) Thanks [@louistrue](https://github.com/louistrue)! - Say which whole numbers a STEP export changed.
  
  A value with a fraction in a property that holds whole numbers only is still written rounded (`2.5` as `IFCINTEGER(3)`), and `stats.warnings` now lists every such value with its element and property. Halves go up: `2.5` becomes `3` and `-2.5` becomes `-2`. A property value that cannot be written as a whole number at all (from 1e21, or text that is no number) is written without a value, as before, and is now listed too.
  
  Values set directly on a record follow the same rule, and the line names the record and the attribute:
  
  - A whole number given with its type (`setPositionalAttribute` or `createEntity` with `{ typed: { type: 'IfcInteger', value: 2.5 } }`) is now rounded to `3`. The fraction used to be cut off to `2` without a message.
  - A fraction in an attribute that holds whole numbers only, such as `setAttribute(60, 'CreationDate', '2.5')`, is now rounded. It used to be written as `2.5`, which is not valid there. Lists count too (`RefLatitude` of `IfcSite`, `CoordIndex`). Whole numbers given as text keep all their digits.
  - A type given with the value is read in the schema of the file: `IfcCountMeasure` holds whole numbers only in an IFC4X3 file, so `2.5` is written as `3` there. IFC2X3 and IFC4 files keep the fraction.
  
  `stats.changedValues` holds these changes on their own: `entityId` is the element or type for a property, and the record itself for a value set directly on one. `recordId`, `attribute` and `written` say where the value is and what was written. A merged export lists its changes in `stats.warnings` only, has no `changedValues`, names the model, and leaves out values that are not in the merged file. `ifc-lite mutate` prints the export's warnings.

- [#14999](https://github.com/LTplus-AG/ifc-lite/pull/14999) [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41) Thanks [@louistrue](https://github.com/louistrue)! - A changes-only IFCX file gives an element whose storey or other parent was deleted the place it has in a full export. With `isolatedEntityIds`, it holds the move of an element only if the selection names the element, a relation that places it, or the parent whose removal moved it. An element whose new parent is not in the file and not in its source goes below the closest parent that is, so nothing disappears from the tree.
  
  The messages of the viewer and of `ifc-lite convert` about openings that an IFCX file does not hold as elements no longer claim that the shapes in the file have the holes. For an IFC model, the "Export modified IFC" button explains with the right reason why its georeferencing edits cannot be exported.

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

- [#15167](https://github.com/LTplus-AG/ifc-lite/pull/15167) [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0) Thanks [@louistrue](https://github.com/louistrue)! - IFCX layer files keep every digit of large integers beyond 2^53 ([#15106](https://github.com/LTplus-AG/ifc-lite/issues/15106)). Adds `parseIfcxLayerJson` to `@ifc-lite/ifcx` and updates layer hashing (`canonicalizeLayer` / `computeLayerId`), the CLI layer commands (`layer publish`, `load`, `push`, `bake`), the collab-server layer registry (HTTP and disk store), and the viewer's layer registry client and store to agree on exact JSON integer literals while preserving `blake3` layer ID compatibility with existing stored numeric typed records.

- [#15217](https://github.com/LTplus-AG/ifc-lite/pull/15217) [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes measures in properties in SI units with their type and unit, as it does for quantities. Before, a length property of 3000 in a millimetre file stayed 3000 without a unit, and readers of IFCX take lengths as metres. Lists and ranges are converted number by number, and a range of lengths in metres is written under an official name such as `Height` too. Temperatures become kelvin, and a count keeps its fraction. In a file with several projects the properties of an element are converted with the units of its own project. Units changed in the session count. A value whose unit was named in an edit keeps that unit, and values of an IFCX source keep their type and unit.
  
  `Ifc5ExportResult.stats.propertiesLeftOut` lists each property left out because of its unit or value and why: a measure whose unit is not known, a table, a range or group that would lose a bound or a unit, or a value under an official name that stands for something else, such as a plain number called `Height`. That includes a number without a type or unit that is added to an IFCX model under an official name; such values already in the file stay as they are. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. A property read from an IFCX file in the SI unit of its measure now has the size of that unit (`unitSiScale`).
  
  A `changesOnly` export removes the old value of an edited property from its source if the new one is not in the file under the same key.
  
  The parser reads the unit of an enumerated value from its `IfcPropertyEnumeration`. Before, the value counted as one in the unit of the project. `readCurrentProjectUnits` can be asked for the currency alone (`MONETARYUNIT`), so that a unit of another kind that cannot be read does not hide it.

- [#15078](https://github.com/LTplus-AG/ifc-lite/pull/15078) [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export writes the quantities as the session shows them. New elements now have their quantities in the file. A value edited on the quantity's own record, or an edited project unit, counts; before, the file kept the value from before that edit. This also holds for the quantity sets a type names itself, and for a session that reads only the file.
  
  What cannot be written is named, and nothing else is lost with it. A quantity without a value is left out and named; before, the file said 0. An unreadable quantity set costs only its own quantities. After an edit of a project unit, only the quantities that depend on this unit can be left out. `readCurrentProjectUnits`, asked for some unit types only, no longer fails because a unit of another type was deleted.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` also names each `IfcPhysicalComplexQuantity`, which IFCX has no form for, and has two new reasons: `grouped` and `unreadable`. The viewer's export messages and the agent operation `exports.changedModels` say why a quantity could not be written.
  
  A quantity that the session measured again after an edit of the shape keeps its size, also where its number equals the one of the file or the user typed over it. `QuantityBaseRevision` therefore has two new optional fields, which `refreshedBaseQuantitySets` fills: `globalId` of the set, and `measured`, the names of the quantities measured from the shape. Where it stays open which values were measured, a quantity is named instead of written with a guessed size.
  
  SDK, CLI and MCP sessions read an edited quantity record too, for elements and types. `bim.quantities()` returned the value of the file before.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export contains the quantities of the elements. They were left out before, and the export did not say so. With `onlyKnownProperties: false` (also used by "Export modified IFC" and `ifc-lite convert`) every quantity is written with its set, type and unit, and is the same after the file is opened again. By default only the quantities the official IFC5 schema has a name for are written, as for properties. Values from a STEP file are written in SI units, since IFCX has no project units: 3000 mm become 3 m.
  
  `Ifc5ExportResult.stats.quantitiesLeftOut` lists each quantity that is not in the file and why. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. IFCX files read a value of type `IfcQuantityLength`, `IfcQuantityArea` and so on as a quantity of that type, in any set.

- [#15325](https://github.com/LTplus-AG/ifc-lite/pull/15325) [`b057848`](https://github.com/LTplus-AG/ifc-lite/commit/b05784870eef53ddbab4a827e88f6f35e98717c7) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export of a file with several projects writes each quantity in the units of the project its element belongs to. Before, the units of the first project counted for all of them, so a length of 3000 in a second project in millimetres was written as 3000 m and not as 3 m. A quantity of an element without a project is left out and named in `stats.quantitiesLeftOut` where the projects have different units.
  
  For a model without its source text, areas, volumes, weights and times are left out and named too, unless its units were stated. Before, areas and volumes were worked out from the length unit, although the file may have declared another unit for them. A model that a server opened in metres keeps its areas and volumes. Its weights and times are left out and named like those of any other server model, because the server does not state their unit.
  
  A `changesOnly` export now removes the old properties and quantities of an element that left its project where their units are no longer known. Before, laying it over its source kept them.

- [#15002](https://github.com/LTplus-AG/ifc-lite/pull/15002) [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5) Thanks [@louistrue](https://github.com/louistrue)! - An IFCX export says which elements belong to a system or zone. The members were lost before, from an IFC file as well as from an IFCX one. A `changesOnly` file holds the systems of an element when the session changed them.
  
  IFCX has no way to state the members of other groups, such as an `IfcGroup` or `IfcAsset`. `stats.groupMembersLeftOut` lists those groups, and the viewer and `ifc-lite convert --schema IFC5` name them.

- [#15043](https://github.com/LTplus-AG/ifc-lite/pull/15043) [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd) Thanks [@louistrue](https://github.com/louistrue)! - Extracting part of a damaged IFC file (`extract-entities`, `model_extract`) no longer writes relations with references to records that the file does not have. An assembly keeps the parts, and an element the openings, projections and surface features, that are there. An `OwnerHistory` that is missing in the file is written as `$`. IFC2X3 requires one: there the relation gets the `OwnerHistory` of its host, or keeps `$` if the host has none, and a warning says so (`Subset.warnings`, stderr of the CLI, `warnings` of `model_extract`).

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
- Updated dependencies [[`d6eebe9`](https://github.com/LTplus-AG/ifc-lite/commit/d6eebe981128376d80fc36e2c5c3713c3571ed56), [`9a6894c`](https://github.com/LTplus-AG/ifc-lite/commit/9a6894c5d801618bd8509c6d2a415d6cd21cecc1), [`8dc85ec`](https://github.com/LTplus-AG/ifc-lite/commit/8dc85ecc8138d5b57b471331b8762b4091e63f67), [`eb600ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb600ceb1e40fc90aaf8820c160ac1c99dc91066), [`a15b6cb`](https://github.com/LTplus-AG/ifc-lite/commit/a15b6cb4f1ada9a8650c9b21a0c6b12b7eb1ce62), [`3defc16`](https://github.com/LTplus-AG/ifc-lite/commit/3defc16930b8c5e7c453e479391b59a4113c7a7e), [`fce2033`](https://github.com/LTplus-AG/ifc-lite/commit/fce20337a004e60845eca33eae3fae7aaeb73153), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`0318b68`](https://github.com/LTplus-AG/ifc-lite/commit/0318b6889a6d77555740d700b190fbc1e90de893), [`eba0cf0`](https://github.com/LTplus-AG/ifc-lite/commit/eba0cf0a5f35c9a36ff80eebf8cc73ad542afa31), [`8f224c9`](https://github.com/LTplus-AG/ifc-lite/commit/8f224c927bee6e777538318f7ea97ffa8fc72df4), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`167dde4`](https://github.com/LTplus-AG/ifc-lite/commit/167dde45e1bc9a5565b7ed7d5a0cb8ffa861a9f2), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`d09038f`](https://github.com/LTplus-AG/ifc-lite/commit/d09038fb1de9de55077253a1fa30e5656a8a639c), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`f68601b`](https://github.com/LTplus-AG/ifc-lite/commit/f68601b313734f448a5893c2b06c5a43a44c997a), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`144e3da`](https://github.com/LTplus-AG/ifc-lite/commit/144e3da5b2460bc0389113fe80050fffa05c7ff6), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`7eac730`](https://github.com/LTplus-AG/ifc-lite/commit/7eac73074eff025c2c90b1cc073f2afde64341bf), [`4ac5bb0`](https://github.com/LTplus-AG/ifc-lite/commit/4ac5bb01bda6775d398ff47dfcc04359cc479e68), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b196318`](https://github.com/LTplus-AG/ifc-lite/commit/b196318f4eefde227a0ce38dbd4be42fb9a5049f), [`e6e00be`](https://github.com/LTplus-AG/ifc-lite/commit/e6e00be9da52d6fd46c55114201a595b0bba5b31), [`585a218`](https://github.com/LTplus-AG/ifc-lite/commit/585a218f5e222faa76812e835555912444fb1067), [`19b4682`](https://github.com/LTplus-AG/ifc-lite/commit/19b468269bb203514d7f782680088e94660bce6f), [`51c7e9f`](https://github.com/LTplus-AG/ifc-lite/commit/51c7e9f2ec56b1acdaa722bc6c384894fed1a44e), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`52e9bef`](https://github.com/LTplus-AG/ifc-lite/commit/52e9bef0909b3aa1a58ec54d41a8fc4e71408a69), [`57641a9`](https://github.com/LTplus-AG/ifc-lite/commit/57641a912261435ce9e38e528bc7479b8870b962), [`bf69a6c`](https://github.com/LTplus-AG/ifc-lite/commit/bf69a6c79b8318d965ac8abf3c2fbb9e0e0b52bb), [`529aa81`](https://github.com/LTplus-AG/ifc-lite/commit/529aa814367332bf3c1479892e5bbdd18dee6e32), [`4d5a27c`](https://github.com/LTplus-AG/ifc-lite/commit/4d5a27c3bfb9c12720d8c79cfa91ea206ccddc6b), [`137d2c4`](https://github.com/LTplus-AG/ifc-lite/commit/137d2c4c73d24351f67b5921aa9f02845edce7eb), [`7c36e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7c36e6b62b8364b529535c97a406f7e4b176a5fb), [`147b7b1`](https://github.com/LTplus-AG/ifc-lite/commit/147b7b1bc0a2dbf1b5bbc912f8e14bb78d4a583b), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`2221947`](https://github.com/LTplus-AG/ifc-lite/commit/2221947e014c798534558c4c40fe6ed7b8ad1c7e), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`0847da9`](https://github.com/LTplus-AG/ifc-lite/commit/0847da9ac2c863aea6dc478c1e1a784b986daab7), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`7204068`](https://github.com/LTplus-AG/ifc-lite/commit/720406841cea4ed3728ee479889bc15a1ebde17a), [`d6a0144`](https://github.com/LTplus-AG/ifc-lite/commit/d6a01442799d73da299dafa02b6319a0c0690f11), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`ab9fe96`](https://github.com/LTplus-AG/ifc-lite/commit/ab9fe968ef7f5173c0988ec939787530cf7736cb), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`26ea119`](https://github.com/LTplus-AG/ifc-lite/commit/26ea119d488633443fa8281048d63eb2f889e6d0), [`6b8a864`](https://github.com/LTplus-AG/ifc-lite/commit/6b8a8640ef28133cd4543821271fdb7b0ec40832), [`d8f61cf`](https://github.com/LTplus-AG/ifc-lite/commit/d8f61cf6d048996427e35553ebb2cc9ceced1f98), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`b057848`](https://github.com/LTplus-AG/ifc-lite/commit/b05784870eef53ddbab4a827e88f6f35e98717c7), [`3203f2c`](https://github.com/LTplus-AG/ifc-lite/commit/3203f2c14a696aba24b4a766f2cd384c53b336d7), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`43be9b6`](https://github.com/LTplus-AG/ifc-lite/commit/43be9b6ddcce68b4236f74f1e796736ca3ef6bf5), [`865816a`](https://github.com/LTplus-AG/ifc-lite/commit/865816a51cf0cce2382e4cc6841c639f0c9d38cf), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbdf4fc`](https://github.com/LTplus-AG/ifc-lite/commit/cbdf4fc1fb6e258e37048441b788ec6dd4a5c1f6), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`56bb5ed`](https://github.com/LTplus-AG/ifc-lite/commit/56bb5ed989d262d5ddc771d118588e80532648be), [`3b4e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/3b4e7d92d4cd02eafd33e27eed855c889007fe7b), [`21734a9`](https://github.com/LTplus-AG/ifc-lite/commit/21734a9a2ddfebc429b4b45b344bb4f5ff4d01c3), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7d03fe1`](https://github.com/LTplus-AG/ifc-lite/commit/7d03fe1415dd7d304dd0618413ef7f04abe1be16), [`0491374`](https://github.com/LTplus-AG/ifc-lite/commit/049137406bcbe3d730e03c25bb681b7bd21f0973), [`fac36fe`](https://github.com/LTplus-AG/ifc-lite/commit/fac36fe8cccce6c77f1dcddf477e197014d97996), [`0d2cc4c`](https://github.com/LTplus-AG/ifc-lite/commit/0d2cc4cb82f885282005204fe358fb379830d33d), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`c8f6daf`](https://github.com/LTplus-AG/ifc-lite/commit/c8f6daf4387e960d1144ac17618a8e2d69c13068), [`cbce77a`](https://github.com/LTplus-AG/ifc-lite/commit/cbce77a4c9667401a50f8ed36f8a6c414de4a8e0), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`fdf7758`](https://github.com/LTplus-AG/ifc-lite/commit/fdf7758268ed1efa3d6e802db54f6f0920381827), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`0c90a20`](https://github.com/LTplus-AG/ifc-lite/commit/0c90a206a3e62735b21632eb83d97a994918745f), [`4988e11`](https://github.com/LTplus-AG/ifc-lite/commit/4988e11be21471e4d0cc22302142a5a6624b2718), [`a7290bc`](https://github.com/LTplus-AG/ifc-lite/commit/a7290bc1fab0e7edcecb4cbc0ff512eac3edb60e), [`868eeb7`](https://github.com/LTplus-AG/ifc-lite/commit/868eeb731cfd602c4ed3b50d3247f1836397f302), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`7bc40b1`](https://github.com/LTplus-AG/ifc-lite/commit/7bc40b1c5d22732aed84fe5d973654e5a8461fc5), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`b3a4cdf`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4cdf4c7c5bd0cc9f4ea8cef9d00d2710157c6), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`43dd4c7`](https://github.com/LTplus-AG/ifc-lite/commit/43dd4c70c4b735f1d8003a3031737a51a24acc29), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`91abf09`](https://github.com/LTplus-AG/ifc-lite/commit/91abf09a707f30f6f4370313000728d7721e1d41), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`9372206`](https://github.com/LTplus-AG/ifc-lite/commit/937220639ed15ddb47c5d13f6bcab53fb400ac80), [`8db63ef`](https://github.com/LTplus-AG/ifc-lite/commit/8db63ef05c3411d1828d6cade51b25302d836ba1), [`fce959e`](https://github.com/LTplus-AG/ifc-lite/commit/fce959ee7bda6b72ed60725e575c1b51279a47f7), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`aacd855`](https://github.com/LTplus-AG/ifc-lite/commit/aacd855edb4e10df02fcde0effa69a280917df79), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`1e89d19`](https://github.com/LTplus-AG/ifc-lite/commit/1e89d19e3e34fb1787f5a49beca95d773a890ba9), [`c840877`](https://github.com/LTplus-AG/ifc-lite/commit/c840877bd2897968801e161c0f5c828b703a0221), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba91ba6`](https://github.com/LTplus-AG/ifc-lite/commit/ba91ba6033565a2fe85ba10b574324039de414b8), [`4fd67d7`](https://github.com/LTplus-AG/ifc-lite/commit/4fd67d703c3baaefc5536a92c2c4628ecca67d83), [`085123c`](https://github.com/LTplus-AG/ifc-lite/commit/085123c98a1add6dab8f24fc45bf5eef89e6798e), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`fc8c5b9`](https://github.com/LTplus-AG/ifc-lite/commit/fc8c5b91755af1f8ab0e27bfc76bd9d74aa88009), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`b2fbbb9`](https://github.com/LTplus-AG/ifc-lite/commit/b2fbbb91476b3cd629d129e29355133dc9045878), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`842c240`](https://github.com/LTplus-AG/ifc-lite/commit/842c2408eaf232f609792ce28f8d236a7f7e3744), [`d470be0`](https://github.com/LTplus-AG/ifc-lite/commit/d470be08b2351ad1e5ddd93b40c5a6e417ecfbcb), [`21f862c`](https://github.com/LTplus-AG/ifc-lite/commit/21f862c7ef4e66963bff8c11f8a97b64baa487de), [`af735f2`](https://github.com/LTplus-AG/ifc-lite/commit/af735f246752947fc81b971eecac8bafbe383ffd), [`a0029a8`](https://github.com/LTplus-AG/ifc-lite/commit/a0029a8d41e7fdfb54adc4cfc827614bbcb3cc7a), [`0678e1a`](https://github.com/LTplus-AG/ifc-lite/commit/0678e1a4611eb97f3fa516ce07f1b5ebee78543c), [`fac36fe`](https://github.com/LTplus-AG/ifc-lite/commit/fac36fe8cccce6c77f1dcddf477e197014d97996), [`e54311a`](https://github.com/LTplus-AG/ifc-lite/commit/e54311a4feb9927c533b359fc09626910470020e), [`48ca409`](https://github.com/LTplus-AG/ifc-lite/commit/48ca4095f4708bd3c4e5c1417140e2b8a30c42fa), [`0a90675`](https://github.com/LTplus-AG/ifc-lite/commit/0a90675e1c55bad04a6a8dc4a0aa3d09eac758cf), [`f0526e8`](https://github.com/LTplus-AG/ifc-lite/commit/f0526e86d4d225a5b19d576fae776b4fec234c8f), [`2c264ea`](https://github.com/LTplus-AG/ifc-lite/commit/2c264ea4ebc57f12c15b1fc6516b239c5767a10e), [`8ce3954`](https://github.com/LTplus-AG/ifc-lite/commit/8ce3954f5feceed4776371eb1d59a69872b031b2), [`e6631c0`](https://github.com/LTplus-AG/ifc-lite/commit/e6631c0433f63ddcd031911d3ad43bdc4b3da29a), [`e56bc95`](https://github.com/LTplus-AG/ifc-lite/commit/e56bc95956a2323f141da7f5c7ddab97690edb53), [`cfa7f04`](https://github.com/LTplus-AG/ifc-lite/commit/cfa7f04016ee9b2a9b65e076a9aafefe024e75b3), [`3b0854a`](https://github.com/LTplus-AG/ifc-lite/commit/3b0854aab0df4ef5e4962c0d5dea984428ec72ab), [`17d099b`](https://github.com/LTplus-AG/ifc-lite/commit/17d099bd492202262e99eebfdc3c32f9d30e5a4e), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`43efe71`](https://github.com/LTplus-AG/ifc-lite/commit/43efe717016e8ff8bcef7ef1aa5a744c9969aae6), [`9815f5e`](https://github.com/LTplus-AG/ifc-lite/commit/9815f5ea70637884205e064a739dab7349719075), [`a5a04ba`](https://github.com/LTplus-AG/ifc-lite/commit/a5a04bab03c9ccbf5ca9b39d5d4069990a8993e3), [`335167a`](https://github.com/LTplus-AG/ifc-lite/commit/335167a3690fbf47868981fa30bd9fdc58f7a660), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`63b274b`](https://github.com/LTplus-AG/ifc-lite/commit/63b274b94ed6faf0668ce848ad483e107d78beab), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`82dc066`](https://github.com/LTplus-AG/ifc-lite/commit/82dc0669508826ab0792fc144e76ffcc17c29f72), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`ba7983e`](https://github.com/LTplus-AG/ifc-lite/commit/ba7983e2289d9be35426dd05f8d32fd38a2bd98e), [`16c03bb`](https://github.com/LTplus-AG/ifc-lite/commit/16c03bbe6469228e8827ed43e9e67cd0ca739086), [`672a827`](https://github.com/LTplus-AG/ifc-lite/commit/672a827211e3052ffa88a785ac68cb91ba7adecf), [`f807341`](https://github.com/LTplus-AG/ifc-lite/commit/f807341476ded78c225f86d478d8d2271f2119bd), [`f088688`](https://github.com/LTplus-AG/ifc-lite/commit/f088688ca67967c17b632277ecb579c844c01c42), [`5e4044b`](https://github.com/LTplus-AG/ifc-lite/commit/5e4044b9656911b5593af75ec5532ca82665e95f), [`e9de7e2`](https://github.com/LTplus-AG/ifc-lite/commit/e9de7e2f2fcb4207ae0f22c9b91c589a5f20bb19), [`86adde9`](https://github.com/LTplus-AG/ifc-lite/commit/86adde94ea934c743ba304bd9521e53c568de2e5), [`ba321c7`](https://github.com/LTplus-AG/ifc-lite/commit/ba321c752743bec09856e2580ba3fbd64557a0e7), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`f7930e9`](https://github.com/LTplus-AG/ifc-lite/commit/f7930e9cd9d95d5a31b7f40d1d0c9f8c10a40878), [`660691c`](https://github.com/LTplus-AG/ifc-lite/commit/660691c7eae62aa37b6aebf006eee7c0fb322b17), [`3da1bf3`](https://github.com/LTplus-AG/ifc-lite/commit/3da1bf3531d3ba8c956a7c3cb041b5d5c09f35e1), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`d0dabad`](https://github.com/LTplus-AG/ifc-lite/commit/d0dabadc69cf3b1d8376878723e054ae8d2fa128), [`442f74c`](https://github.com/LTplus-AG/ifc-lite/commit/442f74cf0671a6285ba8a90ca183f2cf5382f350), [`5eadd13`](https://github.com/LTplus-AG/ifc-lite/commit/5eadd1368101e92f0a94975296b94f55f1bfd1bb), [`f7a7189`](https://github.com/LTplus-AG/ifc-lite/commit/f7a7189dadbdeea4989f741cbc19a2639f688ecd), [`ed4e1d6`](https://github.com/LTplus-AG/ifc-lite/commit/ed4e1d659a9ec4178009ccbaf95b5ac920fa8167), [`8160a2d`](https://github.com/LTplus-AG/ifc-lite/commit/8160a2d80eafbc9e155ac67734747dc65a50e08f), [`6506f88`](https://github.com/LTplus-AG/ifc-lite/commit/6506f885609303e10dd1bf707a37e537de9987e5), [`1732bc0`](https://github.com/LTplus-AG/ifc-lite/commit/1732bc0d70d067d880424f8af034de0a79d18191), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`f6b417b`](https://github.com/LTplus-AG/ifc-lite/commit/f6b417b99f964b0f6591a092b5245ad38187667a), [`aa12f19`](https://github.com/LTplus-AG/ifc-lite/commit/aa12f19f3677c87deef4f2f4941696bc8bead852), [`391a82e`](https://github.com/LTplus-AG/ifc-lite/commit/391a82e142d97d0ba9babe2c9fe73006adbd199a), [`f661f4c`](https://github.com/LTplus-AG/ifc-lite/commit/f661f4c856a08bdde513de960e1bd40855b639c5), [`646bcf0`](https://github.com/LTplus-AG/ifc-lite/commit/646bcf01f3f5a3132d00b87473df4e6ff7479a9f), [`0f48367`](https://github.com/LTplus-AG/ifc-lite/commit/0f48367f2333bb0c291ef5da864375619fb00847), [`0411e5a`](https://github.com/LTplus-AG/ifc-lite/commit/0411e5a21c1014af70bf78f7fb9f9653e7932a2e)]:
  - @ifc-lite/site-context@0.5.0
  - @ifc-lite/mutations@6.0.0
  - @ifc-lite/data@7.5.0
  - @ifc-lite/parser@11.8.0
  - @ifc-lite/export@11.0.0
  - @ifc-lite/create@10.0.0
  - @ifc-lite/sdk@13.2.0
  - @ifc-lite/bcf@6.2.2
  - @ifc-lite/flow-nodes@0.17.0
  - @ifc-lite/clash@4.0.3
  - @ifc-lite/wasm@19.1.0
  - @ifc-lite/mcp@0.43.0
  - @ifc-lite/geometry@12.1.0
  - @ifc-lite/extensions@0.14.2
  - @ifc-lite/sandbox@4.4.0
  - @ifc-lite/rules@0.9.0
  - @ifc-lite/flow@0.11.0
  - @ifc-lite/geo@0.4.1
  - @ifc-lite/georef-check@0.5.1
  - @ifc-lite/ids@5.1.0
  - @ifc-lite/ids-authoring@0.4.6
  - @ifc-lite/ifcx@6.2.0
  - @ifc-lite/query@3.1.0
  - @ifc-lite/merge@0.5.5
  - @ifc-lite/ai@0.2.8
  - @ifc-lite/diff@0.13.18

## 0.56.0

### Minor Changes

- [#14885](https://github.com/LTplus-AG/ifc-lite/pull/14885) [`c3cd210`](https://github.com/LTplus-AG/ifc-lite/commit/c3cd210a18dff47eeaac6f8780b0cbaa08e19000) Thanks [@louistrue](https://github.com/louistrue)! - Write a quantity count with a fraction as the IFC version allows, when creating IFC files.
  
  `addIfcElementQuantity` no longer rounds an `IfcQuantityCount`. IFC2X3 and IFC4 allow a fraction, so `2.5` is now written as `2.5` instead of `3`. This also applies to `ifc-lite create --qset`, which writes IFC4.
  
  Breaking are these refusals, which now throw:
  
  - A count with a fraction in IFC4X3, which allows whole numbers only: `2.5` was written as `3`.
  - A `Kind` that is not a quantity class of the IFC version. Such text was written into the file as it was. Upper and lower case and outer blanks do not matter.

- [#14780](https://github.com/LTplus-AG/ifc-lite/pull/14780) [`0709363`](https://github.com/LTplus-AG/ifc-lite/commit/0709363622ed58c60469de554cf2586c5e3680eb) Thanks [@louistrue](https://github.com/louistrue)! - Write text under a numeric property type as a number when creating IFC files.
  
  `addIfcPropertySet` and `ifc-lite create --pset` wrote the text `"12.5"` declared as `IfcReal` as `IFCREAL('12.5')`, which is not valid IFC. It is now `IFCREAL(12.5)`, blank text is written as no value (`$`), and any other text, a fraction such as `"2.5"` under `IfcInteger` included, is refused with an error that names the property and its type. A whole number given as text keeps every digit under an integer type, and also under `IfcCountMeasure` and `IfcNumericMeasure`. A refused value leaves nothing of its property set in the file. A number under another integer type than `IfcInteger`, for example `IfcPositiveInteger`, is now written without a decimal point. Very small property values, given as text or as a number, are no longer written as zero: `1e-11` was written as `IFCREAL(0.0)` and is now `IFCREAL(1.E-11)`.
  
  Breaking is the refusal: under a numeric type, text that is no number now throws. Under an integer type, so do text with a fraction, NaN (real types refused it already), and numbers or text with an exponent from 1e21; a whole number written out in plain digits may be longer. `ifc-lite create --pset` then ends with exit code 1 and writes no file.

- [#14836](https://github.com/LTplus-AG/ifc-lite/pull/14836) [`b83225c`](https://github.com/LTplus-AG/ifc-lite/commit/b83225c82750bd37ad829754ae5c6ccdeefecd6d) Thanks [@louistrue](https://github.com/louistrue)! - Write element quantities whole or not at all, and refuse numbers that cannot be written as declared, when creating IFC files.
  
  A quantity that `addIfcElementQuantity` refuses no longer leaves the quantities before it in the file. Small lengths, areas, volumes, weights and times (below 0.000001) keep their value: `1e-11` was written as `0.0` and is now `1.E-11`.
  
  Breaking are these refusals, which now throw:
  
  - A quantity count that is not a finite number, like the other quantities. `NaN` was written as `NaN`, which is not valid IFC, `null` was written as `0`, and a count given as text (`"5"`) was accepted.
  - A quantity count from 1e21, which cannot be written as a whole number here.
  - A number with a fraction under an integer type in a property set: `2.5` as `IfcInteger` was written as `IFCINTEGER(3)`. A whole number such as `2.0` is still written, and `IfcCountMeasure` and `IfcNumericMeasure` keep their fraction.
  
  `ifc-lite create` with such a value in `--qset` or `--pset` then ends with exit code 1 and writes no file.

### Patch Changes

- [#14710](https://github.com/LTplus-AG/ifc-lite/pull/14710) [`baf8747`](https://github.com/LTplus-AG/ifc-lite/commit/baf8747b57b9ddd3bdc294f2fae25e9933adc929) Thanks [@louistrue](https://github.com/louistrue)! - Nothing changes for users: `ifc-lite --help` and the help of every command print the same text as before. Internally, the help text is now split into smaller files.
- Updated dependencies [[`c60805f`](https://github.com/LTplus-AG/ifc-lite/commit/c60805f608389bcb040bac2029cb7afd0cc7fd6e), [`c3cd210`](https://github.com/LTplus-AG/ifc-lite/commit/c3cd210a18dff47eeaac6f8780b0cbaa08e19000), [`0709363`](https://github.com/LTplus-AG/ifc-lite/commit/0709363622ed58c60469de554cf2586c5e3680eb), [`b83225c`](https://github.com/LTplus-AG/ifc-lite/commit/b83225c82750bd37ad829754ae5c6ccdeefecd6d), [`6c895bc`](https://github.com/LTplus-AG/ifc-lite/commit/6c895bcc2fe2f4e817d0d2f389a3c417dc5002de), [`0d25913`](https://github.com/LTplus-AG/ifc-lite/commit/0d25913e29930a8403dae6febfbb195e8c14d41d), [`3323af9`](https://github.com/LTplus-AG/ifc-lite/commit/3323af9283564b8355b33d81c4c63366fc873886), [`848a551`](https://github.com/LTplus-AG/ifc-lite/commit/848a551853995e747e9df92df6fe4df7645acb65), [`b851dac`](https://github.com/LTplus-AG/ifc-lite/commit/b851dac810a39147b296e44e4494057799ebd0b1), [`1f31fe9`](https://github.com/LTplus-AG/ifc-lite/commit/1f31fe977fe2b3ed5e3cff4c19de0148e4de2dff), [`0dcf3fb`](https://github.com/LTplus-AG/ifc-lite/commit/0dcf3fb5310375f1f0309543cab599305fe72667), [`72406e2`](https://github.com/LTplus-AG/ifc-lite/commit/72406e20ced15ef280a66a0f99b562ca656c6237), [`c7e8937`](https://github.com/LTplus-AG/ifc-lite/commit/c7e8937f3d954f5d0f9db2a9b6603bf7fb7e9eb0), [`9d42934`](https://github.com/LTplus-AG/ifc-lite/commit/9d42934790783609e063fc4eb2f67469bcf31950), [`baf8747`](https://github.com/LTplus-AG/ifc-lite/commit/baf8747b57b9ddd3bdc294f2fae25e9933adc929), [`050c929`](https://github.com/LTplus-AG/ifc-lite/commit/050c929e7366487f6e65f4e73194ffe37eab2b8f), [`a8a673c`](https://github.com/LTplus-AG/ifc-lite/commit/a8a673cb53dd0650ff84532d005e98ad7e90729b)]:
  - @ifc-lite/create@9.0.0
  - @ifc-lite/data@7.4.2
  - @ifc-lite/wasm@19.0.1
  - @ifc-lite/georef-check@0.5.0
  - @ifc-lite/sdk@13.1.0
  - @ifc-lite/geometry@12.0.1
  - @ifc-lite/mutations@5.4.0
  - @ifc-lite/parser@11.7.0
  - @ifc-lite/export@10.0.1
  - @ifc-lite/mcp@0.42.1
  - @ifc-lite/ids@5.0.3
  - @ifc-lite/ids-authoring@0.4.5
  - @ifc-lite/rules@0.8.20
  - @ifc-lite/diff@0.13.17

## 0.55.0

### Minor Changes

- [#14497](https://github.com/LTplus-AG/ifc-lite/pull/14497) [`f3dfb98`](https://github.com/LTplus-AG/ifc-lite/commit/f3dfb98411b1ec59ab88d03e9c3115e0fd46f10f) Thanks [@louistrue](https://github.com/louistrue)! - Compute cut and fill volumes for grading pads on a terrain mesh through the context WASM runtime, site-context API and CLI. Optionally return a graded mesh and export a LandXML 1.2 surface. The volumes cover the pads; the slopes around them are reported separately. When the context core refuses a request, the promise now rejects with an `Error` that carries the reason instead of a plain string.

### Patch Changes

- [#14495](https://github.com/LTplus-AG/ifc-lite/pull/14495) [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57) Thanks [@louistrue](https://github.com/louistrue)! - `diagnose-geometry --product` and `--type` no longer suggest that a product without a worst-host row has no failures. The row list holds only the top products with failed openings; the counts above it are not limited to openings.
- Updated dependencies [[`dc41e85`](https://github.com/LTplus-AG/ifc-lite/commit/dc41e85bae53e80737bd45190633a53acbc4aae8), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`9680385`](https://github.com/LTplus-AG/ifc-lite/commit/96803856f2cec6334b03d58940fbbcd227c5d40e), [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`30a5bb3`](https://github.com/LTplus-AG/ifc-lite/commit/30a5bb3effa8b11024363a1d7ffb86426b96a63b), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`39fd8b6`](https://github.com/LTplus-AG/ifc-lite/commit/39fd8b6056d4401af986fd943695449981954130), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`937944f`](https://github.com/LTplus-AG/ifc-lite/commit/937944f4ee0945d28587a3f9c68a8735d69f5c1c), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`ed705ee`](https://github.com/LTplus-AG/ifc-lite/commit/ed705ee86f3a3ff82811a324d909b0a70bd04360), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`e38c3e4`](https://github.com/LTplus-AG/ifc-lite/commit/e38c3e4cbfed6ab7984b27fb3f7e645bd9124e20), [`7af8481`](https://github.com/LTplus-AG/ifc-lite/commit/7af84815a51de48faca6f50169a8f290273e064c), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f3dfb98`](https://github.com/LTplus-AG/ifc-lite/commit/f3dfb98411b1ec59ab88d03e9c3115e0fd46f10f), [`9fd9aba`](https://github.com/LTplus-AG/ifc-lite/commit/9fd9aba2a44db61622bea127b233b0ac9f693a28), [`ae6e19c`](https://github.com/LTplus-AG/ifc-lite/commit/ae6e19cb7bd16f81c5106d9b8acf4048db360529), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`c8fb335`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb335df1152d29124f4042efca85e7e3239a0c), [`b7fa513`](https://github.com/LTplus-AG/ifc-lite/commit/b7fa5135d63a83cf61e92de8297e7ee8b57143a2), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`270b781`](https://github.com/LTplus-AG/ifc-lite/commit/270b781d1b8eb750ef6c140fab0dd1139156297a), [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619), [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619), [`0198a4a`](https://github.com/LTplus-AG/ifc-lite/commit/0198a4adbcb9c0482ca66029aca1d02f84186adf), [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619), [`0198a4a`](https://github.com/LTplus-AG/ifc-lite/commit/0198a4adbcb9c0482ca66029aca1d02f84186adf), [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619), [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619), [`74dbace`](https://github.com/LTplus-AG/ifc-lite/commit/74dbacead717ac611c46a34a518680321cf12619), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`00bfd86`](https://github.com/LTplus-AG/ifc-lite/commit/00bfd8660a360b623e5da06932f630ae67ddba0f), [`280a069`](https://github.com/LTplus-AG/ifc-lite/commit/280a069714eee73ddf516ed859f0a19619f82012), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`9034a2f`](https://github.com/LTplus-AG/ifc-lite/commit/9034a2f172ec5024d21ff11839d1eb26d0c29c4f), [`d960252`](https://github.com/LTplus-AG/ifc-lite/commit/d960252e35ed29f043750f6c4754c55f1e913ed9), [`6b538bc`](https://github.com/LTplus-AG/ifc-lite/commit/6b538bc7f6bf435e3d57e931301706924899ac23), [`09ab1d1`](https://github.com/LTplus-AG/ifc-lite/commit/09ab1d13d9ce1530cdd62d1692fd1c4ea8d7b9ab), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9), [`63f8864`](https://github.com/LTplus-AG/ifc-lite/commit/63f88646c1b75ef19b83da4d3e2e40f310ca6ec8), [`6652023`](https://github.com/LTplus-AG/ifc-lite/commit/665202326fb2bc4f297aa6a487e58314238b0c3b), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`e1443da`](https://github.com/LTplus-AG/ifc-lite/commit/e1443da35ab5caa5e03da9ed51c546a4b7b0a8b9), [`7c52c65`](https://github.com/LTplus-AG/ifc-lite/commit/7c52c6577a5d7ff961ce2ebda51046a088340070), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`c441728`](https://github.com/LTplus-AG/ifc-lite/commit/c4417286daacb29af8d5ca99a921c3eba3b05c57), [`95d81c4`](https://github.com/LTplus-AG/ifc-lite/commit/95d81c4c9422668f5570bca58f2c75c5b90594fd), [`7890713`](https://github.com/LTplus-AG/ifc-lite/commit/789071373a038d2a1f1bf813aa56d1cfee113a68), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`0772298`](https://github.com/LTplus-AG/ifc-lite/commit/0772298a11b22e149c79d24c4549d46507f1f1c5), [`7c7dbd9`](https://github.com/LTplus-AG/ifc-lite/commit/7c7dbd96d6f47367873faca5e094a2b65f88e02b), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`09ab1d1`](https://github.com/LTplus-AG/ifc-lite/commit/09ab1d13d9ce1530cdd62d1692fd1c4ea8d7b9ab), [`abb035d`](https://github.com/LTplus-AG/ifc-lite/commit/abb035d6c943f971b45c005c3d38a39de9963ca0), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`f4c8fbe`](https://github.com/LTplus-AG/ifc-lite/commit/f4c8fbe8bc36440e3fb218edd6c7a4aff31bb925), [`831a844`](https://github.com/LTplus-AG/ifc-lite/commit/831a84468ed142ed6f18f03d20cd085f176edce4), [`03c2325`](https://github.com/LTplus-AG/ifc-lite/commit/03c2325c2073d7506909cfe2f452409e79401820), [`0dc1887`](https://github.com/LTplus-AG/ifc-lite/commit/0dc188714b87b063fc35e882a195869b72514933), [`d84c8c1`](https://github.com/LTplus-AG/ifc-lite/commit/d84c8c1a783bc2c9f6afc24cb4fc86043f37faa1), [`c51fccd`](https://github.com/LTplus-AG/ifc-lite/commit/c51fccdf2b60421e3733751f24f6f499434f2d29), [`90d0b37`](https://github.com/LTplus-AG/ifc-lite/commit/90d0b379b5dedb62433dbbf73eb48c8750bd1af6), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`21dd95a`](https://github.com/LTplus-AG/ifc-lite/commit/21dd95a4576447897c05427aab9c30f5df04ae79), [`ed67120`](https://github.com/LTplus-AG/ifc-lite/commit/ed671207c1e5bb787cf21a6f89b83222f9dabb72), [`cb59525`](https://github.com/LTplus-AG/ifc-lite/commit/cb59525d3102c4d2b34841f6d132f34db86f1287), [`b429d4e`](https://github.com/LTplus-AG/ifc-lite/commit/b429d4e4d635b32057d394de094b73080ddeabf8), [`1a8894e`](https://github.com/LTplus-AG/ifc-lite/commit/1a8894e89962f17e7cb0e0801db3bfd713a0a631), [`11a5b11`](https://github.com/LTplus-AG/ifc-lite/commit/11a5b11fa0e9945f934d3589ab30c53c82ce21f9)]:
  - @ifc-lite/wasm@19.0.0
  - @ifc-lite/site-context@0.4.0
  - @ifc-lite/tiles3d@0.4.0
  - @ifc-lite/mutations@5.3.0
  - @ifc-lite/flow@0.10.1
  - @ifc-lite/ids-authoring@0.4.4
  - @ifc-lite/rhino3dm@0.3.1
  - @ifc-lite/sdk@13.0.1
  - @ifc-lite/semantic@0.3.2
  - @ifc-lite/clash@4.0.2
  - @ifc-lite/create@8.0.0
  - @ifc-lite/export@10.0.0
  - @ifc-lite/data@7.4.1
  - @ifc-lite/geo@0.4.0
  - @ifc-lite/geodata-ch@0.4.1
  - @ifc-lite/parser@11.6.0
  - @ifc-lite/mcp@0.42.0
  - @ifc-lite/ifcx@6.1.0
  - @ifc-lite/geometry@12.0.0
  - @ifc-lite/encoding@2.6.0
  - @ifc-lite/validate@0.2.0
  - @ifc-lite/diff@0.13.16
  - @ifc-lite/viewer-core@0.3.5
  - @ifc-lite/rules@0.8.19
  - @ifc-lite/ai@0.2.7
  - @ifc-lite/flow-nodes@0.16.3
  - @ifc-lite/ids@5.0.2
  - @ifc-lite/query@3.0.1

## 0.54.0

### Minor Changes

- [#14401](https://github.com/LTplus-AG/ifc-lite/pull/14401) [`47a6fc9`](https://github.com/LTplus-AG/ifc-lite/commit/47a6fc9a8b5fe4a5e7ab7afa7eccd14b4ad14486) Thanks [@louistrue](https://github.com/louistrue)! - Add `ifc-lite schedule tasks <file.ifc> [--json] [--format table|json|csv]` to report IFC 4D construction schedules through `@ifc-lite/parser`'s canonical `extractScheduleOnDemand` API.
  
  - Surfaces `IfcWorkPlan`, `IfcWorkSchedule`, `IfcWorkCalendar`, `IfcTask` (with effective start/finish timestamps, source attribute attribution, full `IfcTaskTime` data, and unified input/output product assignments), and `IfcRelSequence` dependencies (with lag duration/seconds and per-task predecessors/successors) in table, JSON, and RFC-4180 CSV formats.
  - Preserves CLI input validation, `oci://` and `.ifczip` loading, `--out` refusal, stdout purity, and structured diagnostics for incomplete STEP scans, IFC2X3 partial schedule extraction, and undated tasks without adding a second parser.

- [#14362](https://github.com/LTplus-AG/ifc-lite/pull/14362) [`a55e07e`](https://github.com/LTplus-AG/ifc-lite/commit/a55e07ebefc0abf19c41fa37db1f59d6fbe0550a) Thanks [@louistrue](https://github.com/louistrue)! - Support `--express` on `ifc-lite validate <file> [--express] [--json]` using `@ifc-lite/validate`'s public API (`validateDataStore`).
  
  - Lazily loads `@ifc-lite/validate` only when `--express` is passed, preserving the lightweight default structural check when omitted.
  - Rejects unknown flags and extra positional arguments on `validate` instead of silently ignoring them.
  - Preserves original `FILE_SCHEMA` identifiers, exposes complete structured `express` diagnostics (`status`, `valid`, `schema`, `schemaIdentifiers`, `schemaNote`, `findings`, `notEvaluated`, `stats`, `error`) using the bundled `IFC2X3` (TC1), `IFC4_ADD2_TC1`, and `IFC4X3_DEV_923b0514` tables, and surfaces bounded EXPRESS summaries (with `[evaluation_error]` labeling in text output) in `issues` and error counts.
  - Returns tri-state exit codes under `--express`: `0` when valid, `1` on structural or EXPRESS validation findings, and `2` when requested validation cannot run or complete (unreadable/non-STEP/truncated/unparseable input, unsupported/missing schema, unevaluated rules / `evaluation_error`, or runtime validator failure), never reporting false `valid`.

- [#14364](https://github.com/LTplus-AG/ifc-lite/pull/14364) [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc) Thanks [@louistrue](https://github.com/louistrue)! - Extend `ifc-lite site-context` with offline inspection (`--inspect`), local city-model and footprint massing imports (`--import-city-model`, `--import-footprints --massing`), bounded corridor planning (`--plan-corridor`), neighborhood solar shadow studies (`--solar-shadow`), geodetic control certification (`--certify-controls`), camera trace replay (`--camera-trace`), finite elevation materialization (`--materialize-elevation`), and rights-gated frozen package freeze/verify (`--freeze`, `--verify-frozen`).

- [#14295](https://github.com/LTplus-AG/ifc-lite/pull/14295) [`9de4a90`](https://github.com/LTplus-AG/ifc-lite/commit/9de4a90a10689e047ea6552cac83bb68cbc0335c) Thanks [@louistrue](https://github.com/louistrue)! - Migrate Rhino import and export to the RhinoCommon-generated rhino3dm 9.3 beta bindings. Preserve text after emoji and rare CJK characters in Rhino 7 and 8 archives. The Rhino adapter, CLI and MCP server now require Node.js 22 or later.

- [#14410](https://github.com/LTplus-AG/ifc-lite/pull/14410) [`ddf580f`](https://github.com/LTplus-AG/ifc-lite/commit/ddf580f8b078e59756252315902bd0f9a4479b61) Thanks [@louistrue](https://github.com/louistrue)! - Keep materials, property and quantity sets, types and related metadata when extracting IFC subsets. Shared relationships list only retained objects. Extracts can contain identifying data on spatial ancestors, hosted elements and shared definitions. Review them before sharing.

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

- [#14434](https://github.com/LTplus-AG/ifc-lite/pull/14434) [`558ce6b`](https://github.com/LTplus-AG/ifc-lite/commit/558ce6b4f6790a6f76b56bee880cf6c26b4f2308) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite analyze` now reports a viewer that cannot be reached or that answers with an HTTP error, and exits with code 1. Both used to be ignored. The matches are still printed or written to `--out`.

- [#14486](https://github.com/LTplus-AG/ifc-lite/pull/14486) [`9c6427d`](https://github.com/LTplus-AG/ifc-lite/commit/9c6427dd344c02a4e045efe956a78f80b7e4ed33) Thanks [@louistrue](https://github.com/louistrue)! - Worldwide building footprints now stand in the right place for models in a national grid that needs a datum grid, such as RD New (EPSG:28992) or the British National Grid (EPSG:27700). Before, they were drawn with an approximate shift: about 170 m off in Amsterdam and 2 m in London. The viewer loads the datum grid, and refuses the layer with a reason when the grid is not available.
  
  `contextSnapshotFromFootprintIntermediate`, `createElevationGridSampler` and `readTerrainGround` take an optional CRS engine that can load the grid. Without one they refuse such a target instead of approximating it. `ifc-lite site-context --import-footprints` runs offline and refuses it too; use a UTM zone there.

- [#14357](https://github.com/LTplus-AG/ifc-lite/pull/14357) [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab) Thanks [@louistrue](https://github.com/louistrue)! - Report stored IFCX bake digest failures while retaining the layer. Keep mismatched meshes visible for inspection and separate from geometry available to analysis and export.
  
  Breaking change for IFCX readers. The `meshes` array no longer includes stored geometry that fails its output digest check. To display all geometry, render `displayOnlyMeshes ?? []` alongside `meshes` and use `paramDiagnostics` to warn about affected objects. Keep analysis and export on `meshes` alone.
- Updated dependencies [[`5bafd86`](https://github.com/LTplus-AG/ifc-lite/commit/5bafd861c669af1582ccc421a694cadb7678756c), [`f60c21e`](https://github.com/LTplus-AG/ifc-lite/commit/f60c21ef9b995940e30858d62977807ce9570121), [`bbef76c`](https://github.com/LTplus-AG/ifc-lite/commit/bbef76cb07ec6bab6c6938be9ffadd22a4d25443), [`7bc37f0`](https://github.com/LTplus-AG/ifc-lite/commit/7bc37f0f5cdc23d5cf7f9468544be2bfae305e9b), [`4b0e220`](https://github.com/LTplus-AG/ifc-lite/commit/4b0e2204bb47299d49e4cdff5e4c158ed28bba7f), [`c11c5d7`](https://github.com/LTplus-AG/ifc-lite/commit/c11c5d79ba7e87f6d34b0dd356436f05af36fe14), [`52c495b`](https://github.com/LTplus-AG/ifc-lite/commit/52c495bdfd8b515f263b80722187e631b9780ed2), [`023a7f5`](https://github.com/LTplus-AG/ifc-lite/commit/023a7f58a9c482c0b5dcce8353b587c18b1b6eb3), [`96771b4`](https://github.com/LTplus-AG/ifc-lite/commit/96771b487088fbb666ba8978aa930e50097edbc4), [`728d735`](https://github.com/LTplus-AG/ifc-lite/commit/728d7351158c9c5dea66533ab0e4466b0f5060d8), [`af2d064`](https://github.com/LTplus-AG/ifc-lite/commit/af2d0645c6d243f554e562301215f1012ca8d3b9), [`885759c`](https://github.com/LTplus-AG/ifc-lite/commit/885759ca55bacaed43c7835fbf771cd4420ff879), [`efd0705`](https://github.com/LTplus-AG/ifc-lite/commit/efd070554ff433743ae285cf58da1b148824a4bb), [`5301ed5`](https://github.com/LTplus-AG/ifc-lite/commit/5301ed559bb6eaf90fc1fa41178f62cddc1701ee), [`e6beae0`](https://github.com/LTplus-AG/ifc-lite/commit/e6beae0d423ab3136bb78e40fd59718dabb44134), [`5337a03`](https://github.com/LTplus-AG/ifc-lite/commit/5337a031e5482b72424e042a1232401fca32f160), [`9c065bf`](https://github.com/LTplus-AG/ifc-lite/commit/9c065bf93143cd36728b6f676c804e51de7cc126), [`062185f`](https://github.com/LTplus-AG/ifc-lite/commit/062185faacfab981e22084506e4ed0a79799c47c), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`9c6427d`](https://github.com/LTplus-AG/ifc-lite/commit/9c6427dd344c02a4e045efe956a78f80b7e4ed33), [`4ddc911`](https://github.com/LTplus-AG/ifc-lite/commit/4ddc9118ffdebbce924002dd89466b3c20e1836a), [`b1a6c05`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6c05c1c7a48311bf8fd9a3c75d9a283e9c669), [`38a75ea`](https://github.com/LTplus-AG/ifc-lite/commit/38a75ea47106df8a532815b4e49ed6bd15831f6d), [`f09906a`](https://github.com/LTplus-AG/ifc-lite/commit/f09906a093a610b154fdef157c17bb5ad8a42b59), [`2fc6943`](https://github.com/LTplus-AG/ifc-lite/commit/2fc6943f005f4324db51236bf2b663df10a76930), [`fd8eb9b`](https://github.com/LTplus-AG/ifc-lite/commit/fd8eb9b2a2816e0b436e02f64f54c3641c54f9b4), [`0929b98`](https://github.com/LTplus-AG/ifc-lite/commit/0929b981e46b212780cb4856a7a3ecd6ca26c0ea), [`0b69a20`](https://github.com/LTplus-AG/ifc-lite/commit/0b69a2023495981499b874a19c8129bfaf782108), [`8118776`](https://github.com/LTplus-AG/ifc-lite/commit/81187764515bca89ab16a60282dc583a6fe0754b), [`fc285f1`](https://github.com/LTplus-AG/ifc-lite/commit/fc285f1268b6c574b339b4240279d0ceb75ddb2f), [`52c36b6`](https://github.com/LTplus-AG/ifc-lite/commit/52c36b6ed3864244d463837f57652c86958041d2), [`b4492f3`](https://github.com/LTplus-AG/ifc-lite/commit/b4492f381a94978b819f58e82362807f8fb9788a), [`40fe077`](https://github.com/LTplus-AG/ifc-lite/commit/40fe077b958239d4119ec42db3749da0cc8ec467), [`afb9c14`](https://github.com/LTplus-AG/ifc-lite/commit/afb9c146532c42aa0b8be830def74f3623642773), [`9c7ec9b`](https://github.com/LTplus-AG/ifc-lite/commit/9c7ec9b01590e506c84a940ef5853bfecb8a6125), [`93ef908`](https://github.com/LTplus-AG/ifc-lite/commit/93ef908ca5484e8f7788f1c33b6e84a0d4475498), [`18bded3`](https://github.com/LTplus-AG/ifc-lite/commit/18bded39c271d6d39ed986be95ba06a098b9c4ab), [`53af6b4`](https://github.com/LTplus-AG/ifc-lite/commit/53af6b4f834af08ed6fb925fea7b6d879df75031), [`23cd2b6`](https://github.com/LTplus-AG/ifc-lite/commit/23cd2b6cab06c305f235d36c223f4105a2cbf6d2), [`4c623fc`](https://github.com/LTplus-AG/ifc-lite/commit/4c623fc7db825b71f27dec7901be6a2652710323), [`853884d`](https://github.com/LTplus-AG/ifc-lite/commit/853884d4e86e4a4de78400ae62838b1c18e8d8b1), [`3658eee`](https://github.com/LTplus-AG/ifc-lite/commit/3658eee4b8b5ed4ba0e1630d2304686f30cf7e5c), [`824abc3`](https://github.com/LTplus-AG/ifc-lite/commit/824abc37b7bbaaf46705ba4cb28b5efb010c55d8), [`dfb7eb3`](https://github.com/LTplus-AG/ifc-lite/commit/dfb7eb3dcc21e72ed16d8081bff304cb85bb1d6f), [`1caeaff`](https://github.com/LTplus-AG/ifc-lite/commit/1caeaffa000ac308709bb4b4ced55d2721c53771), [`a29662d`](https://github.com/LTplus-AG/ifc-lite/commit/a29662d6fdf308953c566fb43f0fa52ffc054d61), [`344cbe0`](https://github.com/LTplus-AG/ifc-lite/commit/344cbe0b1d8367af4de8cab7562d20d3ed952933), [`ccb7fdb`](https://github.com/LTplus-AG/ifc-lite/commit/ccb7fdb514d0de9e0110e45325feba1841fe4faf), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`b4ba0fe`](https://github.com/LTplus-AG/ifc-lite/commit/b4ba0fe113ed629f55646795e7c7360ad3de5356), [`82000b1`](https://github.com/LTplus-AG/ifc-lite/commit/82000b159d84657af4af53111fc3c773b01803bf), [`64dde22`](https://github.com/LTplus-AG/ifc-lite/commit/64dde22e39b72c737a7d20242e3c8e1ab2cb77c8), [`2ef7bf9`](https://github.com/LTplus-AG/ifc-lite/commit/2ef7bf911fe350d6500d1c633910534d35bd4a1d), [`1dbc12f`](https://github.com/LTplus-AG/ifc-lite/commit/1dbc12fa70d2533aed33e58d8691b8145e5c1238), [`999d6ed`](https://github.com/LTplus-AG/ifc-lite/commit/999d6ed9a16497b2c085141693b2a91b35b99d0d), [`a4e2a63`](https://github.com/LTplus-AG/ifc-lite/commit/a4e2a63887e7bb2e41d3a5b5439f291dd2120d9e), [`14bebcb`](https://github.com/LTplus-AG/ifc-lite/commit/14bebcbd7d010a206b3ceb89b645db2e1b29fc78), [`6b77815`](https://github.com/LTplus-AG/ifc-lite/commit/6b77815e57c0a7c44bd852276324c7b080f7d428), [`9ffd4db`](https://github.com/LTplus-AG/ifc-lite/commit/9ffd4dbc69df6560832a7cb30816605afd557330), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a), [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc), [`31aa0c0`](https://github.com/LTplus-AG/ifc-lite/commit/31aa0c03fa890c2442b9e38c00899a01813b7dbc), [`7500cd3`](https://github.com/LTplus-AG/ifc-lite/commit/7500cd3d18beecbb981d19183b21ca87fe78a6ba), [`1150105`](https://github.com/LTplus-AG/ifc-lite/commit/11501055d26501c9e135aeffa04f8d6c2bd9837b), [`ee07486`](https://github.com/LTplus-AG/ifc-lite/commit/ee074867ea331e666b101b4bfb3001ec82b0f078), [`7061662`](https://github.com/LTplus-AG/ifc-lite/commit/70616625f8e6fe2a3a824f8b0ba1e9eb7d469c3c), [`d122ee2`](https://github.com/LTplus-AG/ifc-lite/commit/d122ee2e960a87d9b0f2d5dd0e0af1444e64be3a), [`c6d1200`](https://github.com/LTplus-AG/ifc-lite/commit/c6d12004286af228f8b85fabd097852af4ea5317), [`57504c7`](https://github.com/LTplus-AG/ifc-lite/commit/57504c7aeb78650c2727de1da1b9af4d1fedba19), [`c64e524`](https://github.com/LTplus-AG/ifc-lite/commit/c64e5243e39d3afc85873f0af69d89ef59ca8d66), [`05d3576`](https://github.com/LTplus-AG/ifc-lite/commit/05d357677065e403dc92c579b102082e7222d5a0), [`9de4a90`](https://github.com/LTplus-AG/ifc-lite/commit/9de4a90a10689e047ea6552cac83bb68cbc0335c), [`e4d7904`](https://github.com/LTplus-AG/ifc-lite/commit/e4d790488a9511dcc218608f64c2a40963a8a1f9), [`1673e5a`](https://github.com/LTplus-AG/ifc-lite/commit/1673e5a3641ce800f9da1824467c6b95a117d9ff), [`c951ba5`](https://github.com/LTplus-AG/ifc-lite/commit/c951ba5ebb3e2cb3727feb788e6a268f11e2dc09), [`fb5e526`](https://github.com/LTplus-AG/ifc-lite/commit/fb5e52602dd869230e4eafa87bd3841b08eccfe7), [`a60d349`](https://github.com/LTplus-AG/ifc-lite/commit/a60d349896118887c3c18b6f23774c2ca4a9b46e), [`0dc8362`](https://github.com/LTplus-AG/ifc-lite/commit/0dc8362623ad0fa850f79c8421a9f31b283d4125), [`9bc3a06`](https://github.com/LTplus-AG/ifc-lite/commit/9bc3a06314ab20360515881d8a86748af77ad70c), [`4dbcf08`](https://github.com/LTplus-AG/ifc-lite/commit/4dbcf08ec078d028fb864b8af5cfb6df996de46d), [`ba57690`](https://github.com/LTplus-AG/ifc-lite/commit/ba57690444941fa691dae91342b10597191bb9ee), [`a20e344`](https://github.com/LTplus-AG/ifc-lite/commit/a20e344fc968cd8b175ed60d891c81f850f1f379), [`8a6f8dc`](https://github.com/LTplus-AG/ifc-lite/commit/8a6f8dc01860315e59a19a66b06cc000c5da2f0f), [`5c5ff9a`](https://github.com/LTplus-AG/ifc-lite/commit/5c5ff9ab166af4ef950bbf8598440c4a76fd7e08), [`a616b5f`](https://github.com/LTplus-AG/ifc-lite/commit/a616b5fccfa944565b5c9b628cb46391ace8d6ad), [`0a35847`](https://github.com/LTplus-AG/ifc-lite/commit/0a35847b386ac645712a2082f15683b23a11b317), [`dd9b2e0`](https://github.com/LTplus-AG/ifc-lite/commit/dd9b2e0e075e2b6c203477d274c4adaa1cd18d29), [`6988fce`](https://github.com/LTplus-AG/ifc-lite/commit/6988fcecd12a1ac4f47701692c7df04a9bd1a2ce), [`ddf580f`](https://github.com/LTplus-AG/ifc-lite/commit/ddf580f8b078e59756252315902bd0f9a4479b61), [`d125b19`](https://github.com/LTplus-AG/ifc-lite/commit/d125b1962eded60b0eb22f99de809d6a57c61ee0), [`5a58cb8`](https://github.com/LTplus-AG/ifc-lite/commit/5a58cb8a8020d5c5a5cf1fb395afb16987b70373), [`a73b8d0`](https://github.com/LTplus-AG/ifc-lite/commit/a73b8d0dce4640692d8ec2751c86dd0461d766ab), [`0fc28aa`](https://github.com/LTplus-AG/ifc-lite/commit/0fc28aaa561e008341d0855542174659f38c83e7), [`af1ff4f`](https://github.com/LTplus-AG/ifc-lite/commit/af1ff4f827954b9131005539361205833d7a2fc7), [`4091ebb`](https://github.com/LTplus-AG/ifc-lite/commit/4091ebb49cbb6709fb9a4d082747cff54d974c82), [`099359d`](https://github.com/LTplus-AG/ifc-lite/commit/099359d4f316d93b56b61a7a5b45de5a141d4dd7), [`696c409`](https://github.com/LTplus-AG/ifc-lite/commit/696c409348e254603d92625bf90889c78e35383b), [`3550b53`](https://github.com/LTplus-AG/ifc-lite/commit/3550b5322daba3bf69ca67b1fd93aadf35116306), [`5f5ecf4`](https://github.com/LTplus-AG/ifc-lite/commit/5f5ecf49e821c6f03dcd99c5673eb49978b32d2c), [`f48af71`](https://github.com/LTplus-AG/ifc-lite/commit/f48af71d9eb80019c59c0724640e219dbef67af4), [`63559ab`](https://github.com/LTplus-AG/ifc-lite/commit/63559abdc963bff346ec9a18fcc0542196c9c9f7)]:
  - @ifc-lite/geometry@11.3.0
  - @ifc-lite/wasm@18.0.0
  - @ifc-lite/query@3.0.0
  - @ifc-lite/export@9.0.0
  - @ifc-lite/parser@11.5.2
  - @ifc-lite/diff@0.13.15
  - @ifc-lite/mcp@0.41.0
  - @ifc-lite/site-context@0.3.0
  - @ifc-lite/sdk@13.0.0
  - @ifc-lite/ids-authoring@0.4.3
  - @ifc-lite/data@7.4.0
  - @ifc-lite/ifcx@6.0.0
  - @ifc-lite/mutations@5.2.0
  - @ifc-lite/create@7.0.0
  - @ifc-lite/lca@0.3.2
  - @ifc-lite/tiles3d@0.3.0
  - @ifc-lite/geodata-ch@0.4.0
  - @ifc-lite/validate@0.1.4
  - @ifc-lite/geo@0.3.0
  - @ifc-lite/rhino3dm@0.3.0
  - @ifc-lite/sandbox@4.3.0
  - @ifc-lite/clash@4.0.1
  - @ifc-lite/semantic@0.3.1
  - @ifc-lite/viewer-core@0.3.4
  - @ifc-lite/flow-nodes@0.16.2
  - @ifc-lite/ai@0.2.6
  - @ifc-lite/ids@5.0.1
  - @ifc-lite/rules@0.8.18
  - @ifc-lite/merge@0.5.4

## 0.53.0

### Minor Changes

- [#13974](https://github.com/LTplus-AG/ifc-lite/pull/13974) [`1fbceaf`](https://github.com/LTplus-AG/ifc-lite/commit/1fbceafa363e9eceab5250900fb55e04d1f54088) Thanks [@louistrue](https://github.com/louistrue)! - Refuse CLI outputs that would overwrite model inputs, report sources or another output, including through dangling symlinks. Use a separate path for conversions that change the model. Preserve validated IFCX pass-through, in-place BCF comments and same-format diff sidecar updates.

### Patch Changes

- Updated dependencies [[`de3ba1d`](https://github.com/LTplus-AG/ifc-lite/commit/de3ba1ded61d75c7287d5ecc5fd12a3836ae60af), [`2b83102`](https://github.com/LTplus-AG/ifc-lite/commit/2b83102f4c0e3f4b962526581d5b7c33b083c8ff), [`f5a8117`](https://github.com/LTplus-AG/ifc-lite/commit/f5a8117160f591ac054bbfb74fd0ef85a31b92bc), [`2d56233`](https://github.com/LTplus-AG/ifc-lite/commit/2d5623321da7b4437befe49852b1bf760f8244e8), [`fde1d5d`](https://github.com/LTplus-AG/ifc-lite/commit/fde1d5d8767e75b89a90249cc8e39b3eb874381b), [`2565347`](https://github.com/LTplus-AG/ifc-lite/commit/2565347f6097543a7f91f2b6b182a131127c7db1), [`93970b8`](https://github.com/LTplus-AG/ifc-lite/commit/93970b8b55702b387bee30f41d8b62ab68a8f580), [`ecc7967`](https://github.com/LTplus-AG/ifc-lite/commit/ecc7967c39e8bc8336c742e607111994ac4cec40), [`01859c9`](https://github.com/LTplus-AG/ifc-lite/commit/01859c993d05d98973e7e6569d935eadcbe915b2)]:
  - @ifc-lite/extensions@0.14.1
  - @ifc-lite/flow-nodes@0.16.1
  - @ifc-lite/ids@5.0.0
  - @ifc-lite/export@8.0.2
  - @ifc-lite/lca@0.3.1
  - @ifc-lite/create@6.4.2
  - @ifc-lite/data@7.3.1
  - @ifc-lite/geometry@11.2.0
  - @ifc-lite/mcp@0.40.1
  - @ifc-lite/geo@0.2.2
  - @ifc-lite/ids-authoring@0.4.2
  - @ifc-lite/rules@0.8.17
  - @ifc-lite/sdk@12.0.1

## 0.52.1

### Patch Changes

- [#13792](https://github.com/LTplus-AG/ifc-lite/pull/13792) [`08f68bc`](https://github.com/LTplus-AG/ifc-lite/commit/08f68bc8eddec655e80f30949680527e5a3857ce) Thanks [@louistrue](https://github.com/louistrue)! - `export`, `clash`, `lca`, `georef fix` and `diff --by-content` share one check that refuses an output path naming the input file, by path or through a symlink or hard link. `export --out` and `--retained-report` had no such check, and `clash` and the retained OBJ-versus-report check compared paths only.
  
  This means `export m.ifc --format ifc --out m.ifc` no longer rewrites a model in place; write to a new path instead.

- [#13785](https://github.com/LTplus-AG/ifc-lite/pull/13785) [`38738d6`](https://github.com/LTplus-AG/ifc-lite/commit/38738d6117a7676dd06592a6c9006671ef074f30) Thanks [@louistrue](https://github.com/louistrue)! - `lcadataSource` puts the dataset path before a base URL's query or fragment, so a proxy base such as `https://proxy.example/kbob?key=K` requests `/kbob/api/kbob/datasets/<edition>?key=K` instead of burying the path in the query. A proxy that took the whole upstream URL in its query must now be set up to take the path. For `current`, the served `version` must be a full KBOB edition key (such as `2009-1-2022-v9.0`), and `matchesEdition('current', version)` is now false for anything else, so callers never print whatever a server put there. `ifc-lite lca` no longer names a cached dataset's version unless it is such a key.
- Updated dependencies [[`97c87fc`](https://github.com/LTplus-AG/ifc-lite/commit/97c87fc68a4a52ec3bace2b3741e07b0bf1660a7), [`86aeff1`](https://github.com/LTplus-AG/ifc-lite/commit/86aeff14082abd4dc25bb2d91b69c59ab6a52641), [`9a692a9`](https://github.com/LTplus-AG/ifc-lite/commit/9a692a91503697bed8e25f31df784bd29c6db480), [`d545850`](https://github.com/LTplus-AG/ifc-lite/commit/d545850b51cf3a6f959ffe854c94b8abab68736d), [`4e76f07`](https://github.com/LTplus-AG/ifc-lite/commit/4e76f0766ea3c6c2a23dd62d2f534327dd0fb6fd), [`0804524`](https://github.com/LTplus-AG/ifc-lite/commit/0804524a72ff76be829c9be1c32aeb86b8f4b369), [`38738d6`](https://github.com/LTplus-AG/ifc-lite/commit/38738d6117a7676dd06592a6c9006671ef074f30), [`ad84fd5`](https://github.com/LTplus-AG/ifc-lite/commit/ad84fd53540df9bdefde1b442cab7a33b0bcadaa), [`1226330`](https://github.com/LTplus-AG/ifc-lite/commit/12263308bde4c6a106a45c2970c779f7f17cccdc), [`aee26e4`](https://github.com/LTplus-AG/ifc-lite/commit/aee26e4aba3614591f7a9ec29997620c8338a4a6), [`7287b5f`](https://github.com/LTplus-AG/ifc-lite/commit/7287b5ff6b1aa2e70e63e62f6d2e0e5bb178a998), [`2771e2f`](https://github.com/LTplus-AG/ifc-lite/commit/2771e2f6eb9a186fc637ef5e415a693cea3bfb20), [`d88d301`](https://github.com/LTplus-AG/ifc-lite/commit/d88d3018e8290a3287d09df2d214dd7cac3471e3), [`8c2f4c0`](https://github.com/LTplus-AG/ifc-lite/commit/8c2f4c046f38de478e5c902d2f0e2189e4767e40), [`68fef86`](https://github.com/LTplus-AG/ifc-lite/commit/68fef86f208f46b5391bbff38e84986e78e23d14), [`fcdc329`](https://github.com/LTplus-AG/ifc-lite/commit/fcdc329b220cce3d6478f4fea64ba51be1094e30), [`4b8be1f`](https://github.com/LTplus-AG/ifc-lite/commit/4b8be1f7df24d0f0f596f5597b1e9379ae48f4b1)]:
  - @ifc-lite/mcp@0.40.0
  - @ifc-lite/create@6.4.1
  - @ifc-lite/export@8.0.1
  - @ifc-lite/geometry@11.1.0
  - @ifc-lite/ids@4.1.1
  - @ifc-lite/parser@11.5.1
  - @ifc-lite/data@7.3.0
  - @ifc-lite/mutations@5.1.0
  - @ifc-lite/flow-nodes@0.16.0
  - @ifc-lite/wasm@17.1.0
  - @ifc-lite/lca@0.3.0
  - @ifc-lite/ids-authoring@0.4.1
  - @ifc-lite/rules@0.8.16
  - @ifc-lite/diff@0.13.14

## 0.52.0

### Minor Changes

- [#13621](https://github.com/LTplus-AG/ifc-lite/pull/13621) [`facc72e`](https://github.com/LTplus-AG/ifc-lite/commit/facc72e5ce62a1b352378a7b706b96d214f6d652) Thanks [@louistrue](https://github.com/louistrue)! - Publish `@ifc-lite/lca` and add `ifc-lite lca <file>` to calculate per-material and total GWP, UBP, and primary energy impacts against KBOB data with text, JSON, and CSV output. The package ships no KBOB data: `lcadataSource` reads an edition from lcadata.ch (`/api/kbob/datasets/<edition>`, by full key such as `2009-1-2022-v9.0`, KBOB label such as `9.0`, or `current`, over https). The CLI uses KBOB 2009/1:2022 v9.0 (`2009-1-2022-v9.0`) by default, caches it in the user cache directory, and takes `--edition` for another edition and `--dataset <file>` for offline use. Automatic KBOB matches are marked `auto` with their score, and `--assign MATERIAL=CODE` and `--min-score N` override them.

- [#12992](https://github.com/LTplus-AG/ifc-lite/pull/12992) [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa) Thanks [@louistrue](https://github.com/louistrue)! - Split non-cold-load WASM subsystems (exporters, LandXML, clash, scan, PDF vector, appearance, and on-demand 2D/topology/room tools) into a lazy secondary bundle (`@ifc-lite/wasm/extras` / `pkg-extras/ifc-lite-extras_bg.wasm`), remove `serde`/`serde-wasm-bindgen` from the core WASM bundle via exhaustive direct `js_sys::Object` diagnostics serializers, and stitch a transparent lazy bridge into `pkg/ifc-lite.{js,d.ts}` so cold IFC loads never fetch or compile `pkg-extras`.
  
  **Breaking change (browsers):** Browser callers invoking extras-backed exports (`export*`, `exportRustArtifact`, `diagnoseGeometry`, `doorTopology`, `ClashSession`, `SpacePlateHandle`, `meshOutline2d`, `splitMeshByZones`, `Contours2D`, LandXML/scan/PDF/appearance helpers) must call `await initExtras()` (or `await processor.ensureExtras()` / `await ensureWasmExtras()` from `@ifc-lite/geometry`) before first use. Calling them before `initExtras()` now throws an actionable error. Node.js 20.19+/22.12+ can initialize extras synchronously on first call when `require(esm)` is enabled and the package files are installed on disk. The `@ifc-lite/cli` / `@ifc-lite/mcp` / `@ifc-lite/sdk` / async `@ifc-lite/export` helpers / `GeometryProcessor.ensureExtras()` work on Node `>=20.0.0`.
  
  The default initializer's `InitOutput` now contains only the core WASM exports. Callers that consume raw extras exports must initialize `@ifc-lite/wasm/extras` directly and use its returned `InitOutput`.
  
  **Breaking change for `@ifc-lite/clash`**
  
  In browsers, `initClashWasm(coreBytes)` now loads the extras WASM from its default asset URL. If your app does not serve the extras asset there, call `await initClashWasm(coreBytes, extrasBytes)` to supply both binaries directly.
  
  **Breaking changes for SDK, CLI, and MCP**
  
  Keep the matching `pkg-extras` files alongside the core runtime when packaging or deploying these tools. The SDK's `analyzeDoorTopology`, `findDoorTopologyRoute`, `analyzeSpatialTopology`, and `findSpatialTopologyRoute` now reject if extras cannot load. CLI exports backed by Rust and MCP export and native room tools also require extras and report a failure if the runtime is unavailable.

- [#12989](https://github.com/LTplus-AG/ifc-lite/pull/12989) [`ab84a86`](https://github.com/LTplus-AG/ifc-lite/commit/ab84a867f3dbdb1d57765ae40ee956bc9309e95b) Thanks [@louistrue](https://github.com/louistrue)! - Add lossless `IFC4 -> IFCX -> IFC4` round-trip support via `Ifc5Exporter` (`preserveStep: true`) and `exportIfcxToStep`, and update `ifc-lite convert` to emit real IFCX documents for `--schema IFC5` and convert STEP-backed `.ifcx` inputs back to STEP schemas.

- [#13362](https://github.com/LTplus-AG/ifc-lite/pull/13362) [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321) Thanks [@louistrue](https://github.com/louistrue)! - Rename property sets and properties or move properties between sets with `MutablePropertyView.renameProperty` and `ifc-lite mutate --rename`. Use `MutablePropertyView.propertyPathStatus` to check which owners have the source before renaming. Each selection can be undone in one step. The TypeScript `StepExporter` preserves source property records for renames and leaves unselected owners of shared sets unchanged, while the native Rust `step_log` writer refuses logs with rename history as `Unsupported`.

- [#13648](https://github.com/LTplus-AG/ifc-lite/pull/13648) [`081c4a6`](https://github.com/LTplus-AG/ifc-lite/commit/081c4a6583c47ca2184d4c863bedb2128f3cff2d) Thanks [@louistrue](https://github.com/louistrue)! - Require independent invocation or digest-bound host grants before Flow documents can read environment secrets or use requested network destinations. Flow content digests now keep a JSON `__proto__` key as data instead of dropping it.
  
  Migration: a graph that declares `secret.read` or `network.fetch` no longer runs on its own declaration. `ifc-lite flow run`/`resume` exit 1 and `flow validate` exits 2 until each request is passed as `--grant secret.read:NAME` / `--grant network.fetch:HOST`. MCP `run_flow` and its checkpoint resume return PERMISSION_DENIED, and `describe_flow` reports the affected nodes unavailable, until the server starts with `--flow-grant DIGEST=CAPABILITY`; compute DIGEST from the reviewed graph with `ifc-lite flow digest <graph> [--input k=v]...` (`@ifc-lite/cli`). A graph or input containing a JSON `__proto__` key gets a new digest, so a checkpoint saved for one before the upgrade will not resume. Grants are exact: a wildcard or hostless `network.fetch` request can no longer be granted, so such graphs must name their hosts. In `@ifc-lite/flow-nodes`, `validateSecretReferences` and `resolveSecretValues` take a required host-grants argument and `usableSecretNames` a required second one.

- [#13605](https://github.com/LTplus-AG/ifc-lite/pull/13605) [`cbcb578`](https://github.com/LTplus-AG/ifc-lite/commit/cbcb578af0f5e6f317b32043e20ab4acf85278e1) Thanks [@louistrue](https://github.com/louistrue)! - Bind MCP file outputs and flow checkpoints to retained allowed-root directories so parent swaps, leaf symlinks, and hard-link aliases cannot redirect writes outside the configured roots.
  
  `FileCheckpointStore` now refuses a checkpoint whose path is itself a symbolic link (`ELOOP`), including from `ifc-lite flow-review`; this covers a dangling link at a new checkpoint path too. Point it at the real file instead. A checkpoint write whose new revision is on disk is no longer reported as failed when removing its emptied lock fails afterwards. MCP refuses a checkpoint path that is a FIFO or other non-regular file instead of blocking on it. Replacing an existing MCP output now needs a writable parent directory, because the file is swapped in by rename; in a sticky directory such as `/tmp`, another user's file can no longer be replaced. The replaced file keeps its mode but takes the writer's owner and group, and drops ACLs, extended attributes and other hard links. `bcf_export` and `model_save` now create missing parent folders inside the allowed roots, as the other export tools already did, and an existing FIFO, socket or device is refused as a destination. A read-only destination stays refused, and that now includes a read-only sidecar: a GUID map passed to `model_anonymize` or `model_lod` metadata.

- [#13364](https://github.com/LTplus-AG/ifc-lite/pull/13364) [`7bc2e72`](https://github.com/LTplus-AG/ifc-lite/commit/7bc2e72e3808067106b77c618c66cf5ba7c5db8a) Thanks [@louistrue](https://github.com/louistrue)! - New `vegetation` site-context layer: VECTOR25 hedges and tree rows (`ch.swisstopo.vec25-heckenbaeume`, now `VECTOR_LAYERS.hedgesAndTrees` with `© swisstopo` attribution) as 1 m ribbons draped on the terrain. VECTOR25 records lines without width or species, so the ribbon width is a display width and nothing else is inferred; the layer states the data status (1998-2006) and builds at most 2 000 000 triangles, the buildings layer's default cap, reporting itself incomplete when it stops. `ifc-lite site-context --layers` accepts `vegetation`. `SiteContextGeodata.features` is optional; without it the layer reports an error issue. The viewer draws a vegetation layer it is given but does not offer it in the panel yet.

### Patch Changes

- [#13437](https://github.com/LTplus-AG/ifc-lite/pull/13437) [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers and types that nothing outside their module uses, and delete the helpers that have no callers. The public API surface is unchanged.

- [#13592](https://github.com/LTplus-AG/ifc-lite/pull/13592) [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd) Thanks [@louistrue](https://github.com/louistrue)! - Stop exporting internal helpers, constants and types that nothing outside their module uses. The public API surface is unchanged.

- [#13389](https://github.com/LTplus-AG/ifc-lite/pull/13389) [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969) Thanks [@louistrue](https://github.com/louistrue)! - Drop dependencies that nothing imports: `@ifc-lite/spatial` (and a duplicate `@ifc-lite/export` devDependency) from `@ifc-lite/sdk`, `@ifc-lite/cache` from `@ifc-lite/cli`, `@ifc-lite/create` from the viewer HTML package, and unused dev tooling from `@ifc-lite/encoding` and `@ifc-lite/ifcx`. No exports or runtime behaviour change.

- [#13238](https://github.com/LTplus-AG/ifc-lite/pull/13238) [`87317bb`](https://github.com/LTplus-AG/ifc-lite/commit/87317bb9269a02cfdab94016df9e0bb8d93a15fe) Thanks [@louistrue](https://github.com/louistrue)! - Use shared structural BIM types in CLI commands, extract element creation dispatch, and consistently resolve material names from string and object entries.

- [#12712](https://github.com/LTplus-AG/ifc-lite/pull/12712) [`c159e98`](https://github.com/LTplus-AG/ifc-lite/commit/c159e989eaea900f98b67dc88604f8f41b673c86) Thanks [@louistrue](https://github.com/louistrue)! - `analyzeConversionLoss(..., { sourcePrePasses: false })` now also skips the tessellation, structural-carrier and document-link pre-passes for merged, partial or edited exports, so face sets preview as blocked and carrier/document-link values preview as lost, matching what the export does. MCP `model_merge` passes it, so a merge into IFC2X3 with an IfcTriangulatedFaceSet is refused by its pre-check with the type named, instead of failing inside the export. `ifc-lite merge` now runs the same pre-check for each model in another schema and refuses before writing anything. Its `--schema` is read case-insensitively, as `convert` reads it, and a missing or unsupported value other than IFC2X3, IFC4, IFC4X3 or IFC5 is refused.

- [#13001](https://github.com/LTplus-AG/ifc-lite/pull/13001) [`003cc62`](https://github.com/LTplus-AG/ifc-lite/commit/003cc6221ad8c72d6bfaa9067f278b70a9cbf60b) Thanks [@louistrue](https://github.com/louistrue)! - Support native IFCX -> IFC4 STEP -> IFCX semantically lossless round-trip in `exportIfcxToStep` and `Ifc5Exporter({ preserveStep: true })`, writing schema-valid IFC4 STEP entities and native `IfcTriangulatedFaceSet` geometry referenced by `IfcLite_IfcxDocument` without duplicating mesh coordinates.

- [#13546](https://github.com/LTplus-AG/ifc-lite/pull/13546) [`3e0cb19`](https://github.com/LTplus-AG/ifc-lite/commit/3e0cb19ee5ae4c5359402896c2e343e3d1ed57fa) Thanks [@louistrue](https://github.com/louistrue)! - Decompose `commands/ask.ts` and `commands/query.ts` into focused recipe, helper, and inspection modules below the 400-line module budget with no public API or behavior change.

- [#12932](https://github.com/LTplus-AG/ifc-lite/pull/12932) [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb) Thanks [@louistrue](https://github.com/louistrue)! - Add bounded, fuel-metered, memory-capped RDF/SPARQL/SHACL rule evaluation for extensions (`semantic.evaluate` capability, `bim.semantic.evaluate()` sandbox bridge, `@ifc-lite/wasm/semantic` metered Oxigraph WebAssembly payload, bounded SHACL-to-SPARQL compiler and runner in `@ifc-lite/semantic`, and a disposable Web Worker runner in `@ifc-lite/viewer`).

- [#12931](https://github.com/LTplus-AG/ifc-lite/pull/12931) [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858) Thanks [@louistrue](https://github.com/louistrue)! - Add `preserveSource` (`boolean | 'prefer'`) to STEP export options. Whole-file saves to the loaded schema keep the original STEP bytes when there are no edits. A single edit to a privately owned `IfcPropertySingleValue` can keep the original property, set and relationship IDs and change only the `FILE_NAME` timestamp and `NominalValue`. The CLI uses this behavior for unfiltered IFC export, same-schema conversion and eligible property edits. In the viewer, whole-model STEP exports to the source schema use `preserveSource: 'prefer'` (keeping source bytes when eligible and preserving fallback `description`/`application` headers on any regular-writer fallback) and skip schedule splicing when `applyMutations` is `false`.

- [#12514](https://github.com/LTplus-AG/ifc-lite/pull/12514) [`d436691`](https://github.com/LTplus-AG/ifc-lite/commit/d436691397c5dd86fcd8bf0d820da07ab6fdfea1) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `ifc-lite stats` and `model_stats` now convert every area and volume they sum to m2 and m3: by the quantity's own `Unit` when it declares one, else by its owning project's area, volume or length unit (including pending containment edits in live sessions). When a total converts non-SI quantities, `quantities.sourceUnits` (and `materials[].sourceUnits`) record the contributing source units, and the CLI and MCP text summaries state them; a project in square feet prints `9.29 m2 (converted from square foot)` instead of `100 m2`. Distinct quantity members read by the totals whose own `Unit` cannot be read have no known scale: they are left out of the totals and counted in `validation.unresolvedQuantityUnits` (shown in the text output too), rather than summed as written. Models already in SI are unchanged. `QuantityData` gains optional `explicitUnit`, `explicitUnitSiScale`, and `explicitUnitUnresolved`, so a quantity's own unit reaches `bim.quantities()`.
- Updated dependencies [[`ab4b240`](https://github.com/LTplus-AG/ifc-lite/commit/ab4b24066b1ae4e6f40922ed999a33538c7d5a62), [`ac6cded`](https://github.com/LTplus-AG/ifc-lite/commit/ac6cdedb24f4adfe88f5f7afaac56a6ee3eaed43), [`e35c982`](https://github.com/LTplus-AG/ifc-lite/commit/e35c982b7e6ccee56a78beec848b3cc0a6a26ab5), [`96c7527`](https://github.com/LTplus-AG/ifc-lite/commit/96c7527f7363b4653df8a796ffaf30ef15d5b2a5), [`5a2a460`](https://github.com/LTplus-AG/ifc-lite/commit/5a2a460b48e0880d212c94e27343fe38ebab4230), [`68de1db`](https://github.com/LTplus-AG/ifc-lite/commit/68de1db6a3ea4dd40cf5e9b06d2a9275eb52749c), [`c3a7141`](https://github.com/LTplus-AG/ifc-lite/commit/c3a7141436100f8f65964314bee2727ac4c6c5ad), [`22f29a5`](https://github.com/LTplus-AG/ifc-lite/commit/22f29a5990c5902ce99e149e397603dd41bb0d12), [`1634098`](https://github.com/LTplus-AG/ifc-lite/commit/1634098595b550d37751a0a7f3c4395edc444f28), [`3443736`](https://github.com/LTplus-AG/ifc-lite/commit/3443736ac53f3d8210c0368a3396d1202f06f035), [`ecd4a96`](https://github.com/LTplus-AG/ifc-lite/commit/ecd4a9687951f51dba045c17c1ffdbc22ac24fd8), [`1c4eaec`](https://github.com/LTplus-AG/ifc-lite/commit/1c4eaec0e17921a4724d62c45f1decebb8a1d333), [`06dc16f`](https://github.com/LTplus-AG/ifc-lite/commit/06dc16f692b38a03af172122ab2625eb93af766c), [`e06b142`](https://github.com/LTplus-AG/ifc-lite/commit/e06b14237a30e6700456e06b3f2c89a5e1a853ed), [`b16f61e`](https://github.com/LTplus-AG/ifc-lite/commit/b16f61e6e89433f2b7f69945efb275acbff0cdaa), [`eb1485a`](https://github.com/LTplus-AG/ifc-lite/commit/eb1485a01f3a50116f3a3710d5d80dbe344bc89f), [`f15d032`](https://github.com/LTplus-AG/ifc-lite/commit/f15d032ac96f06992497f6b361284d901415804b), [`1d9dc10`](https://github.com/LTplus-AG/ifc-lite/commit/1d9dc10fef74039f2b496a920b94f45868e4799f), [`c217db8`](https://github.com/LTplus-AG/ifc-lite/commit/c217db88fc8b04ec8626b96fe2e7e462d371d434), [`3414034`](https://github.com/LTplus-AG/ifc-lite/commit/34140348e828c38d8953771956d56e002cf933c0), [`50aaa75`](https://github.com/LTplus-AG/ifc-lite/commit/50aaa7596f32a494d99265a533259a9e92588c2b), [`f97ea34`](https://github.com/LTplus-AG/ifc-lite/commit/f97ea3441870a86392d1376063eb88001b5fb7a3), [`3ed793f`](https://github.com/LTplus-AG/ifc-lite/commit/3ed793fe0dd76aa8c4177ce28f63a0e239aebe08), [`00ee529`](https://github.com/LTplus-AG/ifc-lite/commit/00ee5296d1d2488b3b9ceadaa63016c0e58d9b04), [`9fda95c`](https://github.com/LTplus-AG/ifc-lite/commit/9fda95c0c22e4c272ce9d495c6d41638d41a62e1), [`f962255`](https://github.com/LTplus-AG/ifc-lite/commit/f9622553a354954641a91a927d02a0074b5cf328), [`e302532`](https://github.com/LTplus-AG/ifc-lite/commit/e302532b2eeeecb87988eafcc8a24d33724ce6ca), [`0cdbb9f`](https://github.com/LTplus-AG/ifc-lite/commit/0cdbb9ff2d01d10511543741301b1f2d6bd4395d), [`ea0511e`](https://github.com/LTplus-AG/ifc-lite/commit/ea0511e2ae73a48a6c8d48fd03a0492d60729048), [`29297f0`](https://github.com/LTplus-AG/ifc-lite/commit/29297f05a72ecf6c078119a65ac92c0007f12196), [`5a02f88`](https://github.com/LTplus-AG/ifc-lite/commit/5a02f88eb60c55568aab2c1d7c6ae992adac63cd), [`ef5d9a9`](https://github.com/LTplus-AG/ifc-lite/commit/ef5d9a9dc3be07abe5d0c5fcbc3f4d6eebf6bde4), [`bff0800`](https://github.com/LTplus-AG/ifc-lite/commit/bff0800b95581ee5845a7a75d2659cecfdf72969), [`facc72e`](https://github.com/LTplus-AG/ifc-lite/commit/facc72e5ce62a1b352378a7b706b96d214f6d652), [`72ee082`](https://github.com/LTplus-AG/ifc-lite/commit/72ee0821d9909fa3f9bbe601bb714674601de0cd), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`80f0a39`](https://github.com/LTplus-AG/ifc-lite/commit/80f0a39a437326acdfb77f19553a93d0d0180682), [`5097a9c`](https://github.com/LTplus-AG/ifc-lite/commit/5097a9cc671e3f31404ab0899f166dd0224b2c04), [`da541c6`](https://github.com/LTplus-AG/ifc-lite/commit/da541c688eab844da905585e256757ba95fd0df4), [`8934d5c`](https://github.com/LTplus-AG/ifc-lite/commit/8934d5c0cb84518e68749503e4ba9f7f1be9405f), [`93a1eca`](https://github.com/LTplus-AG/ifc-lite/commit/93a1ecaf4d2a8d115299dda99694d161168cc9c1), [`64e223b`](https://github.com/LTplus-AG/ifc-lite/commit/64e223b12ee4742c770c2db24cd2e9223f4868a8), [`c3d727c`](https://github.com/LTplus-AG/ifc-lite/commit/c3d727c5c3d2872a230204a313a742fe6b7400ad), [`3476a41`](https://github.com/LTplus-AG/ifc-lite/commit/3476a414a16f8cd9c801f0b52d61f8e2404db254), [`4d80942`](https://github.com/LTplus-AG/ifc-lite/commit/4d80942c2cd40bb6654bb3ebe172caf6950827e7), [`d9f0893`](https://github.com/LTplus-AG/ifc-lite/commit/d9f089396cfe4429172d852789546bc51b6203d1), [`6b45973`](https://github.com/LTplus-AG/ifc-lite/commit/6b45973e9cd74bfc4ed77430ef04cd966bd9fde5), [`c159e98`](https://github.com/LTplus-AG/ifc-lite/commit/c159e989eaea900f98b67dc88604f8f41b673c86), [`e9268ee`](https://github.com/LTplus-AG/ifc-lite/commit/e9268ee0f580345ec26de020a8a554aa5f2838f8), [`fc7c990`](https://github.com/LTplus-AG/ifc-lite/commit/fc7c9901e9c83a29bfd1bc7a31ca03e66d088742), [`cd8ebfa`](https://github.com/LTplus-AG/ifc-lite/commit/cd8ebfa8ce4507a72f54adcef4dee75b2a8fe5b4), [`1a3a9ea`](https://github.com/LTplus-AG/ifc-lite/commit/1a3a9ea7ce071dd4793c12e5f76a6796b444e62f), [`094908d`](https://github.com/LTplus-AG/ifc-lite/commit/094908dddc57de5013dacdd1fdb1059bf252ddfd), [`84af543`](https://github.com/LTplus-AG/ifc-lite/commit/84af543256f0b100a8755f35d3432c3b2e249140), [`2afcfbe`](https://github.com/LTplus-AG/ifc-lite/commit/2afcfbe552e340e00468cc9fa0be1ede896abf26), [`5b6c587`](https://github.com/LTplus-AG/ifc-lite/commit/5b6c5876bd79e485eb93a719b720acb4cd1c9140), [`4026ec7`](https://github.com/LTplus-AG/ifc-lite/commit/4026ec7f11fd205e08d95090f110728be5d8634b), [`91f2417`](https://github.com/LTplus-AG/ifc-lite/commit/91f2417a3776dd8efc4b2341c818a9b28b3837c9), [`8465c33`](https://github.com/LTplus-AG/ifc-lite/commit/8465c335b4a17ff54a80ffef4696e7c41a1132c8), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`33ad4a7`](https://github.com/LTplus-AG/ifc-lite/commit/33ad4a74d4c75c12971e1fff1e910e425aa2abbe), [`5016881`](https://github.com/LTplus-AG/ifc-lite/commit/5016881b39ccc3c7d772cf5b523ebd3dbeaace84), [`02f52dc`](https://github.com/LTplus-AG/ifc-lite/commit/02f52dc31323094d710c3e3c87cb486af1dc16eb), [`7e6b50a`](https://github.com/LTplus-AG/ifc-lite/commit/7e6b50a0f4d5b2c124fc7c6b9961c1fb88fe999b), [`80872e8`](https://github.com/LTplus-AG/ifc-lite/commit/80872e8cd26d5deb43c7cd66d82ec13ffcecf8cb), [`960c166`](https://github.com/LTplus-AG/ifc-lite/commit/960c166be61401b1cf72e158719116ac86f3ecd6), [`ecfd01c`](https://github.com/LTplus-AG/ifc-lite/commit/ecfd01c3ea9ea0ca67d75f2d58fc9882afa02ec6), [`b4f72e4`](https://github.com/LTplus-AG/ifc-lite/commit/b4f72e4b479e0c8c8da2ebda336f3a12a86c483b), [`866718b`](https://github.com/LTplus-AG/ifc-lite/commit/866718b5b81de1764cd165f2f0913641cb96d7fa), [`43d042c`](https://github.com/LTplus-AG/ifc-lite/commit/43d042cb6c82add0896c99c7eec72410833b61c6), [`2e626dd`](https://github.com/LTplus-AG/ifc-lite/commit/2e626ddaf3c8eecf72e39943fa7da7fb41099927), [`98356b4`](https://github.com/LTplus-AG/ifc-lite/commit/98356b4e96b1dd8158b4113955a09dab1fc49613), [`3ddc22d`](https://github.com/LTplus-AG/ifc-lite/commit/3ddc22dddbe4b91d64ff2e57ca8b0d41d8d20c3b), [`0604175`](https://github.com/LTplus-AG/ifc-lite/commit/0604175a04ff712ec7382f8475ee85083c11764b), [`3a012c8`](https://github.com/LTplus-AG/ifc-lite/commit/3a012c88221ae6c47c01845aaa51bd0cfd60f432), [`ab84a86`](https://github.com/LTplus-AG/ifc-lite/commit/ab84a867f3dbdb1d57765ae40ee956bc9309e95b), [`f5e4ccc`](https://github.com/LTplus-AG/ifc-lite/commit/f5e4ccc449ec74332cd4cd05e29979882dab5982), [`003cc62`](https://github.com/LTplus-AG/ifc-lite/commit/003cc6221ad8c72d6bfaa9067f278b70a9cbf60b), [`140a715`](https://github.com/LTplus-AG/ifc-lite/commit/140a7154484e187ccf91dcd71dcb4d216a65c011), [`0e81087`](https://github.com/LTplus-AG/ifc-lite/commit/0e81087a2068c683a4f2e716d156d11ad76c1ff9), [`9ab8730`](https://github.com/LTplus-AG/ifc-lite/commit/9ab87304a3a72e06cd6be5959408aba342b2dd7b), [`717dd96`](https://github.com/LTplus-AG/ifc-lite/commit/717dd968dec141894f2ff9872ebd21114e34f1d7), [`40725da`](https://github.com/LTplus-AG/ifc-lite/commit/40725daf19908d9a11f1a84ad682c292207bddf8), [`0805bb5`](https://github.com/LTplus-AG/ifc-lite/commit/0805bb548717dcbdf14766af84af5ad06631856c), [`6188b1d`](https://github.com/LTplus-AG/ifc-lite/commit/6188b1d4dd813d7871dfc2cedf1739f9500584b5), [`bfa1229`](https://github.com/LTplus-AG/ifc-lite/commit/bfa122902574f42915c084c5dedd782b07c8002f), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`331e9f3`](https://github.com/LTplus-AG/ifc-lite/commit/331e9f33702e1b932f31ea019a57bbc6578e9a9c), [`40d6d7a`](https://github.com/LTplus-AG/ifc-lite/commit/40d6d7a9291243f26df6c872a881752ae8890420), [`458b062`](https://github.com/LTplus-AG/ifc-lite/commit/458b0626bfa9dff2d569d17f93a37879c921529e), [`c0778da`](https://github.com/LTplus-AG/ifc-lite/commit/c0778da4bb37fa54a3f001441a2d7bc3323fb223), [`41d3089`](https://github.com/LTplus-AG/ifc-lite/commit/41d30898e8fb35dbfc0cd88ca89afdf33f3e0afb), [`643b45f`](https://github.com/LTplus-AG/ifc-lite/commit/643b45f0ff93ae07327bd912b040352de1b12b47), [`5f45282`](https://github.com/LTplus-AG/ifc-lite/commit/5f452826e363c28a3062f3d0933434f0a9b7d609), [`dead1c5`](https://github.com/LTplus-AG/ifc-lite/commit/dead1c51bec3382da8d0d4a8600645cb8dcfca6b), [`30fc397`](https://github.com/LTplus-AG/ifc-lite/commit/30fc3975b284e3ad22c9f9fffe9e882087a1d213), [`5b2721a`](https://github.com/LTplus-AG/ifc-lite/commit/5b2721a0287ebaff6e58e1c2680eefef8beefc83), [`2726dff`](https://github.com/LTplus-AG/ifc-lite/commit/2726dff972967f2d88683524a45c631f78e83d49), [`4bf465e`](https://github.com/LTplus-AG/ifc-lite/commit/4bf465eb86c1f572ea93063cbbb5637b321d2c9a), [`6efea2d`](https://github.com/LTplus-AG/ifc-lite/commit/6efea2ddc17dc679b7dc365c09a2ac41a0bd3f72), [`a44716c`](https://github.com/LTplus-AG/ifc-lite/commit/a44716c3ec0aed90b2dec4f60728578a865add10), [`98e1e10`](https://github.com/LTplus-AG/ifc-lite/commit/98e1e10ca45a0322061d42e3981e0256ec117ccf), [`2c98575`](https://github.com/LTplus-AG/ifc-lite/commit/2c98575596a44ddeae61825518084a8fa7f35132), [`d49bf4e`](https://github.com/LTplus-AG/ifc-lite/commit/d49bf4ec6d77503961e41e29af20f78edb0922d0), [`ccc298a`](https://github.com/LTplus-AG/ifc-lite/commit/ccc298a212be9308c34ed8cb0ee5b3ed701f394d), [`4b7aeb6`](https://github.com/LTplus-AG/ifc-lite/commit/4b7aeb680b5a4ea8f145332aa59848f88fce8819), [`faf9c47`](https://github.com/LTplus-AG/ifc-lite/commit/faf9c477d435685bb12c06e6cb83bf0cdbd520d6), [`ae6d0a4`](https://github.com/LTplus-AG/ifc-lite/commit/ae6d0a4bfbad243141ac6995c90a82ab90cfc6de), [`96b2db5`](https://github.com/LTplus-AG/ifc-lite/commit/96b2db5f61972f322d3064354de9a0db4c67f6c3), [`4e24376`](https://github.com/LTplus-AG/ifc-lite/commit/4e24376d3fc68d44bedb44c7487156467e2b6241), [`63c6987`](https://github.com/LTplus-AG/ifc-lite/commit/63c6987cd1465f3e4a54adb672a6d5084510bbeb), [`80dde27`](https://github.com/LTplus-AG/ifc-lite/commit/80dde2722663041473b7fa08deac023f8c575f33), [`5345761`](https://github.com/LTplus-AG/ifc-lite/commit/5345761377aba4c4bc018980f30603fb2ff4bc59), [`7df6ffe`](https://github.com/LTplus-AG/ifc-lite/commit/7df6ffef0a90920c47b5cd45fd05c459837c7255), [`ceefc5d`](https://github.com/LTplus-AG/ifc-lite/commit/ceefc5db1209db846562f065c308faa57531e8da), [`7be10b1`](https://github.com/LTplus-AG/ifc-lite/commit/7be10b1aa023daf6f4597d9d093fb36f17c55b91), [`627c213`](https://github.com/LTplus-AG/ifc-lite/commit/627c213d30d9b6b216499ef3dae9be1bbc9acd3b), [`b6fb54f`](https://github.com/LTplus-AG/ifc-lite/commit/b6fb54f4b368af9da1e9eb130ab889c2847a2309), [`129a296`](https://github.com/LTplus-AG/ifc-lite/commit/129a296fb19fc5aa707f9611a71bbe177876f248), [`e9b889a`](https://github.com/LTplus-AG/ifc-lite/commit/e9b889a5e861d06418a4ec406f12a53168848273), [`5b968e3`](https://github.com/LTplus-AG/ifc-lite/commit/5b968e324892b0be230d575911470136f2046f3e), [`71d7953`](https://github.com/LTplus-AG/ifc-lite/commit/71d7953d17f21b9178d7ac4e2cb0a871ae27a382), [`7d20620`](https://github.com/LTplus-AG/ifc-lite/commit/7d2062021244410358f173f1389451a197b81e9f), [`a6a01e5`](https://github.com/LTplus-AG/ifc-lite/commit/a6a01e59368cc9e11bd5d5ecf162a503f8c26d63), [`9d709ca`](https://github.com/LTplus-AG/ifc-lite/commit/9d709cafa721b778658bb682c13f5c614c0dea4f), [`87be167`](https://github.com/LTplus-AG/ifc-lite/commit/87be167b54badc92a0c3cc936ac6f10c8a9a6e6e), [`84f3825`](https://github.com/LTplus-AG/ifc-lite/commit/84f3825611681739cb11a851b3ee56541a6e833b), [`dfee76a`](https://github.com/LTplus-AG/ifc-lite/commit/dfee76a6d44f81b6c69bbc6c6a568e6c8d798393), [`b762f15`](https://github.com/LTplus-AG/ifc-lite/commit/b762f15a12192ee176a7fcee62e02400ba04da3c), [`ebe76c2`](https://github.com/LTplus-AG/ifc-lite/commit/ebe76c291781b8a194642c0c01bcecc9edf13b50), [`33f57c0`](https://github.com/LTplus-AG/ifc-lite/commit/33f57c0f139f4e03473e979ecb78a29652f2ccb5), [`d9e1d84`](https://github.com/LTplus-AG/ifc-lite/commit/d9e1d84bf650e4637d96a87ddb4b11e7f3d88813), [`07a4ae0`](https://github.com/LTplus-AG/ifc-lite/commit/07a4ae010216a8692680e1864097926adabf87dd), [`7b676e7`](https://github.com/LTplus-AG/ifc-lite/commit/7b676e729a2077785ba76a0944f6f38970e7a88b), [`8be849f`](https://github.com/LTplus-AG/ifc-lite/commit/8be849f268b72a6d7b698f1d289a23556c84d34e), [`9eb8a85`](https://github.com/LTplus-AG/ifc-lite/commit/9eb8a850a76cd4971ec2e207693941abaa61934d), [`6c4592c`](https://github.com/LTplus-AG/ifc-lite/commit/6c4592c09228bb4832037577b2704905a53a2b33), [`2a19b85`](https://github.com/LTplus-AG/ifc-lite/commit/2a19b85b871efddf36aace666d41e2a5af37477d), [`934389b`](https://github.com/LTplus-AG/ifc-lite/commit/934389b13777ada41bd2a980d5991c710dd88ac8), [`f64a15f`](https://github.com/LTplus-AG/ifc-lite/commit/f64a15f21c1ca687bfc19e472489598309759a1e), [`08ca21d`](https://github.com/LTplus-AG/ifc-lite/commit/08ca21d119cb93d26516d854367f03f339f8ce04), [`9ce555c`](https://github.com/LTplus-AG/ifc-lite/commit/9ce555c823bff035e286d2e70847c715db5ba26a), [`a2e0f9d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e0f9d1076cda1c6d1f4c19a7e040bee942a051), [`313e2c4`](https://github.com/LTplus-AG/ifc-lite/commit/313e2c43aef7194cf71d3af8418fbdde25010b16), [`5d0dac3`](https://github.com/LTplus-AG/ifc-lite/commit/5d0dac3c6fb74b97c873fe82a1ef522e1c61d040), [`f2e7911`](https://github.com/LTplus-AG/ifc-lite/commit/f2e7911a34cf3d905f7628766aa192ce5e6d54cd), [`0b6243f`](https://github.com/LTplus-AG/ifc-lite/commit/0b6243fdeaae63e5ede1f5497e795422045b0b50), [`dd3c4e8`](https://github.com/LTplus-AG/ifc-lite/commit/dd3c4e85742142e7a0522416ef22d308a544be61), [`b68bc05`](https://github.com/LTplus-AG/ifc-lite/commit/b68bc05164d897732fd1258ecf30764aa6a3a474), [`aac5344`](https://github.com/LTplus-AG/ifc-lite/commit/aac5344c696ecc0929bb66bdd44ddd7eab49768f), [`6c17d9a`](https://github.com/LTplus-AG/ifc-lite/commit/6c17d9a1c8e0ac2bba997cc444e58d68f8315321), [`61bd629`](https://github.com/LTplus-AG/ifc-lite/commit/61bd6293381daede1407a2f04377a643e3840617), [`081c4a6`](https://github.com/LTplus-AG/ifc-lite/commit/081c4a6583c47ca2184d4c863bedb2128f3cff2d), [`cbcb578`](https://github.com/LTplus-AG/ifc-lite/commit/cbcb578af0f5e6f317b32043e20ab4acf85278e1), [`ccb8d60`](https://github.com/LTplus-AG/ifc-lite/commit/ccb8d60dc8fd5cd85a5823a2a11aea9bbb099ceb), [`3d09589`](https://github.com/LTplus-AG/ifc-lite/commit/3d09589346142e95cd25ae8d6a4e25188602c858), [`556af23`](https://github.com/LTplus-AG/ifc-lite/commit/556af23f51f1182f0253fa1b45eb1b250eb6b0de), [`ced5aa8`](https://github.com/LTplus-AG/ifc-lite/commit/ced5aa8e690343194a68f43ced842bf352452813), [`7bc2e72`](https://github.com/LTplus-AG/ifc-lite/commit/7bc2e72e3808067106b77c618c66cf5ba7c5db8a), [`d436691`](https://github.com/LTplus-AG/ifc-lite/commit/d436691397c5dd86fcd8bf0d820da07ab6fdfea1), [`147bdb2`](https://github.com/LTplus-AG/ifc-lite/commit/147bdb28d5468bd1114b9f0da4b0a7456ea919b0), [`5f3c901`](https://github.com/LTplus-AG/ifc-lite/commit/5f3c9012a0e495a96698c142ff3d19bd62ab209d), [`0babe61`](https://github.com/LTplus-AG/ifc-lite/commit/0babe613778a5f8d5948732b8e1d5d9bafa4e78a), [`109a856`](https://github.com/LTplus-AG/ifc-lite/commit/109a85609c9d8d04f195f10d735c30e9594ffd3f), [`7406b3f`](https://github.com/LTplus-AG/ifc-lite/commit/7406b3fa6a29cb55f2a7842025690e14b0d33bdb), [`ca1572f`](https://github.com/LTplus-AG/ifc-lite/commit/ca1572ffbfa47a59b67b29e8d7f0385d6fa9639a), [`24135e8`](https://github.com/LTplus-AG/ifc-lite/commit/24135e882b7790c3a27b38027ddfa4cdbf722307), [`dd649a8`](https://github.com/LTplus-AG/ifc-lite/commit/dd649a8092dd7ecca37985368ced162667cefda4), [`01da177`](https://github.com/LTplus-AG/ifc-lite/commit/01da177ee0df416b95ee027bfaca08b6925230e4), [`4cd1427`](https://github.com/LTplus-AG/ifc-lite/commit/4cd1427c4cb8deed2da5ede2d40b356351a976be), [`4749f3f`](https://github.com/LTplus-AG/ifc-lite/commit/4749f3f5cae11a5c3868161524c137feaeb23f07), [`b78fbdf`](https://github.com/LTplus-AG/ifc-lite/commit/b78fbdffdb7ab1b62bbc8fb4b33d5a168db96ea9)]:
  - @ifc-lite/wasm@17.0.0
  - @ifc-lite/create@6.4.0
  - @ifc-lite/export@8.0.0
  - @ifc-lite/mutations@5.0.0
  - @ifc-lite/viewer-core@0.3.3
  - @ifc-lite/geometry@11.0.0
  - @ifc-lite/sandbox@4.2.0
  - @ifc-lite/extensions@0.14.0
  - @ifc-lite/mcp@0.39.0
  - @ifc-lite/query@2.5.9
  - @ifc-lite/bcf@6.2.1
  - @ifc-lite/clash@4.0.0
  - @ifc-lite/ids@4.1.0
  - @ifc-lite/ifcx@5.0.0
  - @ifc-lite/parser@11.5.0
  - @ifc-lite/sdk@12.0.0
  - @ifc-lite/georef-check@0.4.0
  - @ifc-lite/site-context@0.2.0
  - @ifc-lite/flow-nodes@0.15.0
  - @ifc-lite/data@7.2.1
  - @ifc-lite/geo@0.2.1
  - @ifc-lite/oci@0.3.1
  - @ifc-lite/rhino3dm@0.2.1
  - @ifc-lite/semantic@0.3.0
  - @ifc-lite/tiles3d@0.2.1
  - @ifc-lite/geodata-ch@0.3.0
  - @ifc-lite/ai@0.2.5
  - @ifc-lite/flow@0.10.0
  - @ifc-lite/ids-authoring@0.4.0
  - @ifc-lite/rules@0.8.15
  - @ifc-lite/lca@0.2.0
  - @ifc-lite/encoding@2.5.1
  - @ifc-lite/diff@0.13.13
  - @ifc-lite/merge@0.5.3

## 0.51.2

### Patch Changes

- [#12686](https://github.com/LTplus-AG/ifc-lite/pull/12686) [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db) Thanks [@louistrue](https://github.com/louistrue)! - The 2D plan symbol extraction now reads a representation in a `Plan` context, or of type `Annotation2D`, whatever its identifier. Bonsai writes a window's plan symbol as `'Body'` / `Annotation2D` in a Plan subcontext, so those symbols were skipped and the windows drew no authored symbol. Representations identified Plan, Annotation, FootPrint or Axis are read as before.
- Updated dependencies [[`c3da06e`](https://github.com/LTplus-AG/ifc-lite/commit/c3da06e7ec70bb257ce966855afdf7419fe93ded), [`ae898f2`](https://github.com/LTplus-AG/ifc-lite/commit/ae898f2fb996365d5ab48f54f5823382a1b04419), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`dbad45b`](https://github.com/LTplus-AG/ifc-lite/commit/dbad45bbd8fdbb873722ddfc760528a5655ebc32), [`94d4861`](https://github.com/LTplus-AG/ifc-lite/commit/94d48617f9f29998f77c783cba8f48d812dbb603), [`14b59ed`](https://github.com/LTplus-AG/ifc-lite/commit/14b59ed48d274cf0bffa54f4e56fe3ef909d10ad), [`aaf26a4`](https://github.com/LTplus-AG/ifc-lite/commit/aaf26a4ce266a007b436ea52d4272e2b32ca34db), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`c286451`](https://github.com/LTplus-AG/ifc-lite/commit/c286451bff3d40af45a54409a4207beed4c2bc3a), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`08a5b50`](https://github.com/LTplus-AG/ifc-lite/commit/08a5b50f6e4c7651c55c5ac9891029e1f6b426e3), [`2ae7138`](https://github.com/LTplus-AG/ifc-lite/commit/2ae71385c834ecd399d72a5e1fad4ffc5b1618c6)]:
  - @ifc-lite/cache@3.9.0
  - @ifc-lite/geometry@10.1.0
  - @ifc-lite/parser@11.4.3
  - @ifc-lite/sdk@11.2.0
  - @ifc-lite/wasm@16.0.0
  - @ifc-lite/mcp@0.38.0
  - @ifc-lite/ifcx@4.8.1
  - @ifc-lite/export@7.2.0
  - @ifc-lite/mutations@4.2.3
  - @ifc-lite/ids@4.0.10
  - @ifc-lite/ids-authoring@0.3.18
  - @ifc-lite/rules@0.8.14
  - @ifc-lite/clash@3.2.4
  - @ifc-lite/diff@0.13.12
  - @ifc-lite/viewer-core@0.3.2

## 0.51.1

### Patch Changes

- [#12367](https://github.com/LTplus-AG/ifc-lite/pull/12367) [`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02) Thanks [@petruconduraru](https://github.com/petruconduraru)! - An IFC2X3 `IfcDiscreteAccessoryType`, `IfcFastenerType` or `IfcMechanicalFastenerType` converted to IFC4 or IFC4X3 now gets `.NOTDEFINED.` in `PredefinedType`, which those schemas require, instead of `$`. The slot did not exist in IFC2X3, so the source offers no value, and `ElementType` and every other carried value are unchanged. The TypeScript and Rust converters read one generated table of required slots whose enum has `NOTDEFINED`, so no other type changes.

- [#12528](https://github.com/LTplus-AG/ifc-lite/pull/12528) [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d) Thanks [@petruconduraru](https://github.com/petruconduraru)! - Deleting a wall, door or other product no longer leaves records that only it
  used, each invalid in the exported file. Its shape, its placement, an opening
  that voided it (with that opening's own shape and placement) and a material
  layer set usage that only it was associated with are removed with it. A door
  or window that filled the removed opening stays and only loses its fill
  relationship. Undo of the delete restores every one of those records and redo
  removes them again. `bim.store.removeEntity`, the MCP `entity_delete` tool, the
  CLI and the viewer delete all go through the new `removeProductInStore`.

- [#12390](https://github.com/LTplus-AG/ifc-lite/pull/12390) [`3962fed`](https://github.com/LTplus-AG/ifc-lite/commit/3962fed44dbbe7aaf0a7f6d3f21afa0f81431c90) Thanks [@louistrue](https://github.com/louistrue)! - `layer log` no longer crashes on a layer from another tool whose provenance
  manifest has no author or a principal that is not a string. Such a layer, and
  one with a blank principal, is listed with the author `unknown`; a missing
  `created` or `intent` prints as `-`, and a null manifest as `(no manifest)`.

- [#12404](https://github.com/LTplus-AG/ifc-lite/pull/12404) [`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2) Thanks [@louistrue](https://github.com/louistrue)! - New `readProvenance` returns a `StoredProvenance`: the stored manifest as
  it can actually be read. A layer from another tool or older history could
  lack an author, store a principal that is not a string, or omit `created`
  or `intent`, and every reader crashed with `Cannot read properties of
  undefined`. With `readProvenance`, `author` is always present with `kind`
  and `principal` set to `undefined` when unreadable, `created` and `intent`
  are optional, and a `null` or non-object manifest reads as no manifest.
  Fields that gate merges read fail-closed: an unreadable check reads as
  failing, a declared base never reads as baseless (an id with no readable
  kind is kept as a layer base, an unreadable id matches nothing), an
  unreadable scope claim is kept as text that matches nothing, and a merge
  record naming its candidate stays a merge record. `readProvenance` returns
  the fields the v1 schema declares, and only those: a valid manifest's
  declared fields read back unchanged, and a key the schema does not declare
  (such as an extra author key) is not returned. `getProvenance` is unchanged
  and now deprecated: it returns the stored value unchecked, including any
  undeclared key. Stored files are not rewritten. No existing exported type
  changes shape, so this is a minor bump.
  
  Readers moved to `readProvenance`:
  - CLI `layer log` keeps its output from [#12390](https://github.com/LTplus-AG/ifc-lite/issues/12390) and reads through
    `readProvenance`. `layer rebase` authors the rebased layer as the rebaser
    when the stored principal names nobody, and as `agent` when the stored kind
    is unreadable, so the approval gate still applies. When rebase keeps the
    stored principal, it copies the raw author record, including undeclared keys.
  - `@ifc-lite/merge`: a candidate with no readable author kind or with a
    missing, empty, or whitespace-only author principal needs approval on a
    `requireHumanApproval` ref, like a manifest-less one.
  - MCP `add_review_feedback` and `respond_to_review` work on such a layer.
  - Collab server: an authenticated push of a manifest with no author is
    refused with 403, and review approval and merge of a stored author-less
    layer answer 200 / 403 instead of 500. The push gate still validates the
    manifest as pushed. At the protected-ref merge gate and the self-approval
    check, a blank or whitespace principal counts as no author, so such a
    layer is refused at merge like an author-less one (before, it merged).
  - Viewer provenance panel shows such a layer with an unknown author instead
    of a "malformed manifest" notice.

- [#12398](https://github.com/LTplus-AG/ifc-lite/pull/12398) [`1c7b954`](https://github.com/LTplus-AG/ifc-lite/commit/1c7b95444303cbab253d893201c8d0420d9effa0) Thanks [@louistrue](https://github.com/louistrue)! - Structural curve members whose edge sits in an `IfcShapeRepresentation` typed `Edge` now vote for the RTC offset, so an analysis-only model written that way keeps its tubes at national-grid coordinates. A mapped source whose raw coordinates the model RTC leaves far away, because its `MappingTarget` or placement moves or turns it, is now rebased by its own anchor in f64, so mapped member tubes and mapped faces keep their precision near 5,000,000 m. Textured mapped face sets are not covered yet.

- [#12519](https://github.com/LTplus-AG/ifc-lite/pull/12519) [`6a05149`](https://github.com/LTplus-AG/ifc-lite/commit/6a05149fb003b5aeafaef6817ac0cfb4ee2b07bb) Thanks [@petruconduraru](https://github.com/petruconduraru)! - A property or quantity defined on an element's type (`IfcRelDefinesByType`, then the type's `HasPropertySets`, `IfcElementQuantity` included) now reaches `export` and `schedule` columns, `query --where`, `--sum` and the other aggregations, sorting and grouping, and `props`. Before, only what the element itself carried was read, so `export --type IfcSlab --columns Name,Pset_SlabCommon.SurfaceSpreadOfFlame` printed an empty cell where the slab's type held `A2 s1 d0`. The merge is per property and per quantity, and the element's own value wins over the type's.
  
  `TypePropertiesData` gains an optional `quantities` field: the type's quantity sets, filled by the headless backend (so `props` and `query --type-props` show them too). The headless backend's query filters (`.where()`, `.select()`, and so `export --where` and `query --select`) read the same merged sets, so they return the rows `query --where` does. `bim.properties()` and `bim.quantities()` are unchanged and still answer for the element alone.
- Updated dependencies [[`aec2897`](https://github.com/LTplus-AG/ifc-lite/commit/aec289770a2ffaaac560050f4f52131a64748102), [`2630abe`](https://github.com/LTplus-AG/ifc-lite/commit/2630abef38182a8589632956772926b6b84b8c5e), [`4b387c4`](https://github.com/LTplus-AG/ifc-lite/commit/4b387c4b9c16f99a8f987cfb002dabf7c4937e02), [`4eb903f`](https://github.com/LTplus-AG/ifc-lite/commit/4eb903f5b5ffe1652ead315b66e706f3f438543d), [`676905f`](https://github.com/LTplus-AG/ifc-lite/commit/676905fd9a217a1490781674d21820ac946caca0), [`973dd61`](https://github.com/LTplus-AG/ifc-lite/commit/973dd61a7974e28902fe8d3004ac477cc88254ac), [`ec8c968`](https://github.com/LTplus-AG/ifc-lite/commit/ec8c968baeb3940eef9ed2af3ac060c7cb286ca7), [`ca9ba3a`](https://github.com/LTplus-AG/ifc-lite/commit/ca9ba3ad41aeafb7b2e0a94e2de9f8b91d4d5ffc), [`3c22a74`](https://github.com/LTplus-AG/ifc-lite/commit/3c22a746c353155c3b82bb3e62765941716f2d3c), [`0fd9dc4`](https://github.com/LTplus-AG/ifc-lite/commit/0fd9dc43e7be1bc0c9f1cbbf99d105b1e7bef543), [`63b0cef`](https://github.com/LTplus-AG/ifc-lite/commit/63b0cef669d38ea692e49db9d21bd16734caa2c3), [`4af85d0`](https://github.com/LTplus-AG/ifc-lite/commit/4af85d056317dadf2b0195efc1a8423299b16747), [`eb2d009`](https://github.com/LTplus-AG/ifc-lite/commit/eb2d0097de9069e2707271655540fa9a3fb144c2), [`e6cc118`](https://github.com/LTplus-AG/ifc-lite/commit/e6cc11838c97d853929ff8ef6e2fd445efb03da7), [`1c7b954`](https://github.com/LTplus-AG/ifc-lite/commit/1c7b95444303cbab253d893201c8d0420d9effa0), [`899f3d3`](https://github.com/LTplus-AG/ifc-lite/commit/899f3d3e7c5c2c4594972a13dcf199bcf654d767), [`6a05149`](https://github.com/LTplus-AG/ifc-lite/commit/6a05149fb003b5aeafaef6817ac0cfb4ee2b07bb), [`2611bea`](https://github.com/LTplus-AG/ifc-lite/commit/2611bea37407cc2bdff9365e888d8d857df43632), [`36e5633`](https://github.com/LTplus-AG/ifc-lite/commit/36e5633a6d31a36a79c34c769ab2dd4d4586c515), [`fa1fd8a`](https://github.com/LTplus-AG/ifc-lite/commit/fa1fd8ab4678ee426fecb15ee6ec151e810cebee)]:
  - @ifc-lite/extensions@0.13.0
  - @ifc-lite/ids@4.0.8
  - @ifc-lite/sandbox@4.1.0
  - @ifc-lite/sdk@11.1.0
  - @ifc-lite/export@7.1.2
  - @ifc-lite/wasm@15.0.0
  - @ifc-lite/create@6.3.0
  - @ifc-lite/mcp@0.37.0
  - @ifc-lite/parser@11.4.1
  - @ifc-lite/geometry@10.0.0
  - @ifc-lite/query@2.5.8
  - @ifc-lite/ifcx@4.8.0
  - @ifc-lite/merge@0.5.2
  - @ifc-lite/mutations@4.2.2
  - @ifc-lite/flow-nodes@0.14.2
  - @ifc-lite/semantic@0.2.6
  - @ifc-lite/ids-authoring@0.3.16
  - @ifc-lite/rules@0.8.12
  - @ifc-lite/clash@3.2.3
  - @ifc-lite/diff@0.13.11
  - @ifc-lite/viewer-core@0.3.1
  - @ifc-lite/cache@3.8.4

## 0.51.0

### Minor Changes

- [#12361](https://github.com/LTplus-AG/ifc-lite/pull/12361) [`0668e66`](https://github.com/LTplus-AG/ifc-lite/commit/0668e66165a5913d6e321b5c56d8905814645f6e) Thanks [@louistrue](https://github.com/louistrue)! - The GeoParquet footprint export (`ifc-lite export --format geoparquet`, `@ifc-lite/wasm/geoparquet`, and the `.bos` `Entities.parquet`) writes the resolved EPSG CRS as full PROJJSON in `geo.columns.Footprint.crs`, so GDAL, DuckDB spatial and GeoPandas read the footprints in that CRS. It had always been `null`. Definitions are bundled for the UTM zones of WGS 84, ETRS89 and NAD83 and for 15 further projected CRSs (among them EPSG:2056, 21781, 27700, 28992, 32119, 2154 and 3857). A compound CRS, a non-metre map unit or a code without a bundled definition keeps `crs: null` (unknown), now with a warning; the code is still reported as before.

### Patch Changes

- [#12269](https://github.com/LTplus-AG/ifc-lite/pull/12269) [`23df7ec`](https://github.com/LTplus-AG/ifc-lite/commit/23df7ecd68c4eeb5621a0f933eacc3464eee7e96) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `query --spatial --storey <name>` now resolves the name like `query --storey` does: a name that matches no storey is refused, and a real one narrows the spatial tree to that storey. It used to ignore the flag, so a mistyped storey printed the whole tree and exited 0.
  
  `export --storey <name>` now uses the same resolver. It refuses a name that matches no storey and refuses a substring that matches differently named storeys. It also exports every storey that shares an exact Name, where it used to export only the first match.
  
  In `query --spatial` and its `--summary`, storeys that share a Name are now listed separately as `Name #<expressId>`. They used to overwrite each other, so one storey's elements were dropped.

- [#12295](https://github.com/LTplus-AG/ifc-lite/pull/12295) [`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b) Thanks [@louistrue](https://github.com/louistrue)! - Georeferencing now reads the IFC4X3 coordinate operations carried as property sets in IFC2x3 and IFC4 files: `ePset_MapConversionScaled`, `ePset_RigidOperation` and `ePset_GeographicCRS` (any casing), with the entity attribute names as property names. They are read after the IFC4 entities, where `ePset_MapConversion` already was.
  
  - `ePset_MapConversionScaled` places the model like `IfcMapConversionScaled`, FactorX/Y/Z included. Beside an `ePset_MapConversion` it supplies the factors, and `ePset_MapConversion` wins where both name a property.
  - `ePset_RigidOperation` (FirstCoordinate, SecondCoordinate, Height) is a pure translation, like `IfcRigidOperation`. It is refused in the same cases: mixed or untyped coordinates, plane angles without a geographic CRS, lengths against one, or an angle unit that cannot be resolved. The viewer shows it read-only.
  - `ePset_GeographicCRS` declares a lon/lat CRS. Plane-angle coordinates use its `AngleUnit` label (DEGREE, RADIAN, GRAD), else the project's plane-angle unit.
  
  All three report the `ePSetMapConversion` source, so their offsets are read in the project length unit as before. FactorX/Y/Z are now also read from an `ePset_MapConversion` that carries them, and refuse the placement when out of range, like its other members.
  
  An `ePset_RigidOperation` is treated like an `IfcRigidOperation` downstream: the SDK's `bim.georef.get()` reports it as `RigidOperation` and `update` refuses it, georef-check labels it (and an `ePset_GeographicCRS`) as the rigid operation and geographic CRS it carries, and `ifc-lite site-context` refuses it as no map conversion. `bim.georef` counts the three new sets as convention sets when the reader uses them: `update` refuses while one is present (it does not edit them), and `remove` and `set` with `replace` delete every convention copy and list it. While one is present, a property edit makes `get()` report the file's own reading as `untrusted`, with a map unit no write carries. A set the reader ignores (an `ePset_GeographicCRS` beside an `ePset_ProjectedCRS`) neither georeferences the model nor blocks a write.
  
  A normalized merge (`unitReconciliation: 'normalize'`) keeps an `ePset_RigidOperation` model where it was: its coordinates stay as written when the CRS set names a MapUnit, and are rescaled as project lengths otherwise.
- Updated dependencies [[`141b44e`](https://github.com/LTplus-AG/ifc-lite/commit/141b44e8f10dd84c0f07c04266c640c6f4d3b1a3), [`0668e66`](https://github.com/LTplus-AG/ifc-lite/commit/0668e66165a5913d6e321b5c56d8905814645f6e), [`aa3e7d9`](https://github.com/LTplus-AG/ifc-lite/commit/aa3e7d9aecfd08eff2068f0118c4f1fbcb5a711b)]:
  - @ifc-lite/wasm@14.3.0
  - @ifc-lite/parser@11.4.0
  - @ifc-lite/sdk@11.0.2
  - @ifc-lite/georef-check@0.3.1
  - @ifc-lite/export@7.1.1
  - @ifc-lite/diff@0.13.10
  - @ifc-lite/ids@4.0.7
  - @ifc-lite/ids-authoring@0.3.15
  - @ifc-lite/rules@0.8.11

## 0.50.0

### Minor Changes

- [#12231](https://github.com/LTplus-AG/ifc-lite/pull/12231) [`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite export <file> --format geoparquet --out footprints.parquet` writes a GeoParquet 1.1
  file: one row per entity with its plan footprint as WKB (`Footprint`) and `FootprintBbox`, in map
  coordinates when the model's `IfcMapConversion` resolves to an EPSG CRS, else IFC world metres.
  The CRS, or a warning saying why there is none, goes to stderr. A model with no footprint is
  refused. The writer is the Rust BOS footprint exporter, shipped as its own on-demand wasm
  (`@ifc-lite/wasm/geoparquet`, `exportGeoParquet`) and exposed as `exportGeoParquet` in
  `@ifc-lite/geometry`; the default engine and the `@ifc-lite/wasm/rhino` export payload are
  unchanged.

- [#12267](https://github.com/LTplus-AG/ifc-lite/pull/12267) [`8988193`](https://github.com/LTplus-AG/ifc-lite/commit/898819309d497bdbea7e9fcb32146e4311c80d52) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `ifc-lite export --format csv --separator '\t'` now writes a tab-separated file. The shell hands `\t` over as backslash and `t`, which became the file's two-character "delimiter", so a TSV reader saw one column per row. A CSV separator that is not one character, or is a quote or a line break, is now refused with a clear error instead of writing a file no CSV parser can split.

### Patch Changes

- [#12203](https://github.com/LTplus-AG/ifc-lite/pull/12203) [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314) Thanks [@louistrue](https://github.com/louistrue)! - A blank user ('' or whitespace only) is no longer treated as a person. The library functions treat one as absent and never throw for it; the app boundaries (CLI flags, MCP tool inputs, viewer operations) refuse it with a clear error.
  
  - `@ifc-lite/mcp`: `MCPServer` drops a blank `AuthScope.user`, so the caller is anonymous. Remote BCF publication refuses it (`PERMISSION_DENIED`) instead of opening a journal for it, it no longer matches a blank reviewer entry (its reviews are unowned, like any caller without a user), and layer provenance records `mcp-agent` instead of the blank name. `request_review` refuses a blank reviewer, and the BCF tools refuse a blank `author` / `modified_by` (`INVALID_INPUT`).
  - `@ifc-lite/bcf`: `createBCFTopic`, `createBCFComment` and `updateTopicStatus` record the default author `ifc-lite` when given a blank one, and `createBCFFromIDSReport` uses its default author; none of them throw. New export `namesAuthor(author)` is that rule, for callers that want to refuse a blank author themselves. Reading an archive is unchanged: a BCF 2.1 file's own blank author is still kept as written.
  - `@ifc-lite/ifcx`: `createProvenanceManifest` records a blank `author.principal` as `unknown` instead of keeping the blank name (an empty one used to throw). Stored manifests are not rewritten.
  - `@ifc-lite/cli`: `bcf create` and `bcf add-comment` exit with a usage error on a blank `--author`, and `layer publish`, `merge`, `revert` and `rebase` on a blank `--principal`. `layer rebase` of a layer whose stored principal is blank authors the result as `--principal` (or the default principal) instead of keeping the blank name, and the default principal skips a blank `USER`/`USERNAME`.
  - `@ifc-lite/viewer`: the `bcf.author` operation and the MCP playground's BCF tools refuse a blank author, Flow publish treats a stored blank layer author as absent, a blank author saved earlier falls back to the default, and a layer review exported with a blank topic author is written as `anonymous`.
  - `@ifc-lite/collab`, `@ifc-lite/merge`: a published, merge or revert layer's header `author` now comes from its manifest, so a blank principal reads `unknown` in both.

- [#12244](https://github.com/LTplus-AG/ifc-lite/pull/12244) [`e23a9a3`](https://github.com/LTplus-AG/ifc-lite/commit/e23a9a348db54df90ad85c78dda410bccfa37dcd) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `diagnose-geometry --product <GlobalId>` now refuses a GlobalId that names no entity even when the file has no geometry diagnostics to report. It used to print `null` (or the no-diagnostics line) and exit 0, as if the id had been looked up.

- [#12268](https://github.com/LTplus-AG/ifc-lite/pull/12268) [`c334722`](https://github.com/LTplus-AG/ifc-lite/commit/c3347222544ad3bd09963752141c5aa4236c2424) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `props --id`, `mutate --id` and `anonymize --id` now accept only an express ID (`42` or `[#42](https://github.com/LTplus-AG/ifc-lite/issues/42)`). They used to read the leading digits of anything, so a GlobalId such as `3WWq...` or a typo such as `42x` printed, rewrote or exported a different, real entity ([#3](https://github.com/LTplus-AG/ifc-lite/issues/3), [#42](https://github.com/LTplus-AG/ifc-lite/issues/42)) and exited 0. A value that is not an express ID is now refused.

- [#12274](https://github.com/LTplus-AG/ifc-lite/pull/12274) [`2a32d9b`](https://github.com/LTplus-AG/ifc-lite/commit/2a32d9bf70d3859843fc24ac287cc03c46422cf3) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `mutate --set Name=Zürich` (and `Description` / `ObjectType`) no longer writes the
  raw UTF-8 bytes of a non-ASCII value into the STEP file. A reader that takes the
  file as ASCII, as ISO 10303-21 says it is, saw two stray Latin-1 characters in
  place of `ü`. The value now goes through the same string encoder the property
  path uses: non-ASCII text is written as `\X2\` / `\X4\` directives, control
  characters and newlines as directives rather than raw, and `\` and `'` are
  still doubled.

- [#12165](https://github.com/LTplus-AG/ifc-lite/pull/12165) [`cf3ab5a`](https://github.com/LTplus-AG/ifc-lite/commit/cf3ab5a906075a181887f0a6603421e724170593) Thanks [@louistrue](https://github.com/louistrue)! - `query`, `props`, `schedule`, `clash` and `ext init` no longer read a flag's
  value as their input when the flag comes first: `query --type IfcWall m.ifc`
  tried to open `IfcWall` as the model, and `props --id 5 m.ifc` read `5`. Each
  now skips the values of its own value flags when finding the input.

- [#12292](https://github.com/LTplus-AG/ifc-lite/pull/12292) [`5806945`](https://github.com/LTplus-AG/ifc-lite/commit/5806945a89d946147dbad842ce32e68bccfaa017) Thanks [@petruconduraru](https://github.com/petruconduraru)! - `ifc-lite convert` now prints the exporter's warnings, as `anonymize` and `merge` already did: a value
  the target schema has no spelling for (for example an `IfcOwnerHistory` `ChangeAction` of `.NOTDEFINED.`
  in IFC2X3 output) is reported on stderr as `Warning: ...`, and as a `warnings` field with `--json`. The
  written file is unchanged.

- [#12194](https://github.com/LTplus-AG/ifc-lite/pull/12194) [`dc1dafb`](https://github.com/LTplus-AG/ifc-lite/commit/dc1dafbba863b4f4894645741c4e78b44a6b7baf) Thanks [@louistrue](https://github.com/louistrue)! - Structural curve and surface members whose topology is placed through an `IfcMappedItem` (`MappedRepresentation`) now mesh like directly represented ones: a curve member's edge becomes its tube and a surface member's face its slab, placed by the mapping once. The member's `Axis` and `Thickness` are read in the member's frame, so a rotated or uniformly scaled mapping no longer turns the tube's sides or changes the slab's thickness. A non-uniformly scaled mapping takes its mean scale. Georeferenced mapped surface members now anchor the model's RTC offset like direct ones.

- [#12230](https://github.com/LTplus-AG/ifc-lite/pull/12230) [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44) Thanks [@louistrue](https://github.com/louistrue)! - A STEP file whose DATA section has content but no record the parser can read is now refused instead of loading as an empty model. `parseModel` (and so the SDK's `openModel`) and `parseAuto`'s STEP branch throw `IfcInputError` with code `MISSING_DATA`, and the new `assertParsedEntities(store, bytes, label)` applies the same rule to a store from the tolerant `IfcParser.parseColumnar`. The CLI loader uses it, so every command that loads a model (`info`, `query`, `export`, …) now exits 1 with the reason on a file whose DATA section is only `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=garbage;` or a stray line, instead of printing `Entities: 0`; `check` and `delivery` report it as an error entry. A store with no entity from a file that has no `END-ISO-10303-21;` terminator is refused as `TRUNCATED_STEP`, the code `parseModel` gives it, so `parseAuto` and `delivery` no longer accept a file cut off inside DATA as empty. An empty DATA section (only whitespace or comments, as a delta export with no changes writes) still loads as an empty model. `oci push`, which checks the envelope without parsing, and the MCP recovery loader are unchanged.

- [#12201](https://github.com/LTplus-AG/ifc-lite/pull/12201) [`f87680d`](https://github.com/LTplus-AG/ifc-lite/commit/f87680dd8d2b8784811bdf532a525232d8de9895) Thanks [@louistrue](https://github.com/louistrue)! - Structural curve members in georeferenced models keep their 10 cm tube. At coordinates near 5,000,000 m the tube's corners were narrowed to f32 at world magnitude, where f32 spacing is 0.5 m, so the tube collapsed to a flat strip. Its edge points are now rebased by the model's RTC offset in f64 before narrowing, as structural faces already were, including for a member whose edge is reached through a mapped item (with the offset taken into the mapped source's frame). A curve member whose edge sits in an `IfcTopologyRepresentation` with its georeference in the edge coordinates (origin placement) now also votes in RTC detection, so such an analysis-only model gets an offset. A curve member whose edge or map sits in an `IfcShapeRepresentation` does not vote yet.
- Updated dependencies [[`501e0b5`](https://github.com/LTplus-AG/ifc-lite/commit/501e0b5589a73a4959063da2fabc1fedbb0a44e8), [`e6d073b`](https://github.com/LTplus-AG/ifc-lite/commit/e6d073bb4ba6130bba0d0475ba4f1284506cf314), [`1266f4d`](https://github.com/LTplus-AG/ifc-lite/commit/1266f4dbd392ba7a5f374d3ae6d2c82497fe37a6), [`f961878`](https://github.com/LTplus-AG/ifc-lite/commit/f96187893032cea9f8dd5ff9e4d05d64f742dae8), [`8fc9e9f`](https://github.com/LTplus-AG/ifc-lite/commit/8fc9e9ff3efeb1a5aa2f4929211afadeeaa9ba71), [`587149c`](https://github.com/LTplus-AG/ifc-lite/commit/587149c4c155dfdad56a14fa4798e2a001bf0b41), [`dc1dafb`](https://github.com/LTplus-AG/ifc-lite/commit/dc1dafbba863b4f4894645741c4e78b44a6b7baf), [`1080897`](https://github.com/LTplus-AG/ifc-lite/commit/10808974b893aa570c5934b9fb445ac279a8eb0c), [`37b1b19`](https://github.com/LTplus-AG/ifc-lite/commit/37b1b19008d5d8bc7c5d9b960278f685610705f1), [`f69ef87`](https://github.com/LTplus-AG/ifc-lite/commit/f69ef87384d482bf19de0e80693491cec7151d44), [`f87680d`](https://github.com/LTplus-AG/ifc-lite/commit/f87680dd8d2b8784811bdf532a525232d8de9895), [`8a195ae`](https://github.com/LTplus-AG/ifc-lite/commit/8a195ae3c5839a8ed7aec300fe168032c8088488)]:
  - @ifc-lite/export@7.1.0
  - @ifc-lite/bcf@6.2.0
  - @ifc-lite/ifcx@4.7.2
  - @ifc-lite/mcp@0.36.0
  - @ifc-lite/merge@0.5.1
  - @ifc-lite/geometry@9.1.0
  - @ifc-lite/wasm@14.2.0
  - @ifc-lite/data@7.2.0
  - @ifc-lite/parser@11.3.0
  - @ifc-lite/rules@0.8.10
  - @ifc-lite/ids@4.0.6
  - @ifc-lite/clash@3.2.2
  - @ifc-lite/cache@3.8.3
  - @ifc-lite/mutations@4.2.1
  - @ifc-lite/sdk@11.0.1
  - @ifc-lite/diff@0.13.9
  - @ifc-lite/ids-authoring@0.3.14

## 0.49.4

### Patch Changes

- [#11971](https://github.com/LTplus-AG/ifc-lite/pull/11971) [`fd38ecf`](https://github.com/LTplus-AG/ifc-lite/commit/fd38ecf0965f47b7e4e388e66597674aa6f5fd97) Thanks [@louistrue](https://github.com/louistrue)! - Geometry and colour now follow the IFC definitions in several places where they did not:
  
  - `IfcSweptDiskSolid` corners get a half-angle mitre, so bars and pipes keep their full section on both legs instead of tapering towards each bend. Near-reversals (rebar hooks and stirrups) are skipped or capped locally.
  - A style on the `FirstOperand` of an `IfcBooleanResult` / `IfcBooleanClippingResult` colours the result. Clipped Revit walls and beams show their authored colour instead of the material or type default.
  - Body selection follows the representation identifier: `Body` wins, `Body-FallBack` is used when there is no usable `Body`, and `Clearance`, `Box` and `Reference` are never drawn as body. `AdvancedSurface`, `SurfaceOrSolidModel` and `SectionedSurface` representations are drawn.
  - Raw-coordinate opening cutters (B-reps, face sets, surface models) are applied far from the origin in the native pass, with the local frame on or off.
  - Curved B-spline faces are trimmed to their bounds, faces on `IfcSurfaceOfLinearExtrusion` are meshed on the surface, and `IfcCurveBoundedPlane`, `IfcRectangularTrimmedSurface` and `IfcCurveBoundedSurface` body items are drawn.
  
  Mesh output changes for models that use these constructs.
  
  Rust: `TypeGeometryPlan::retain_decodable_products` keeps its signature and behaviour; the new `retain_decodable_body_products` also narrows each type's maps to Body.
- Updated dependencies [[`fd38ecf`](https://github.com/LTplus-AG/ifc-lite/commit/fd38ecf0965f47b7e4e388e66597674aa6f5fd97)]:
  - @ifc-lite/wasm@14.1.1
  - @ifc-lite/diff@0.13.8

## 0.49.3

### Patch Changes

- [#12139](https://github.com/LTplus-AG/ifc-lite/pull/12139) [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75) Thanks [@louistrue](https://github.com/louistrue)! - Numeric flags are read whole ([#12129](https://github.com/LTplus-AG/ifc-lite/issues/12129)). `ifc-lite create` and `ifc-lite generate-spaces`
  refuse a value that is not exactly a decimal number (`--height 3,5`, `--elevation 12abc`,
  `--snap ""`, an empty `--position` component, a `--color` component that is not a number, a `--wall-id` that is not a whole number)
  with an error naming the flag (a numeric flag given last with no value is refused too, not defaulted), instead of writing the value its leading digits spell
  (or 0) into the IFC file. `ifc-lite analyze --where` compares against the whole
  threshold: `>3,5` used to compare against 3; an unreadable threshold now warns and
  matches nothing, and a rule colour with an unreadable component falls back to red.

- [#12139](https://github.com/LTplus-AG/ifc-lite/pull/12139) [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite lod --level 0 --json` without `--out` now prints one JSON document on
  stdout, the LOD0 geometry. It used to print that document followed by a second
  summary document, which no JSON parser accepts.

- [#12139](https://github.com/LTplus-AG/ifc-lite/pull/12139) [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75) Thanks [@louistrue](https://github.com/louistrue)! - Commands that take `--out` now refuse an `--out` that cannot be what was meant,
  with exit 1 and nothing written: no path (`export m.ifc --out`, which wrote to
  stdout), an empty path (`--out "$UNSET"`, which also wrote to stdout), a path
  that is the next flag (`--out --type IfcWall`, which wrote a file named
  `--type` and dropped the filter; any value starting with `-` counts as the
  next option, including a global flag such as `--out --quiet x.ifc`), and a
  repeated `--out`, which kept the first. Previously all of these exited 0.
  `storey --json` reports these refusals as JSON, like its other refusals.
  `--help`/`-h` and `--version`/`-v` are still answered first wherever they
  appear, so `--out -v` prints the version and writes nothing.
  
  `--out=path` now means `--out path`: it used to be ignored, so `--out=x.csv`
  wrote to stdout and created nothing. `ext keygen`, `ext pack`, `ext sign` and
  `layer bake` accept their documented `--out` instead of refusing it; the other
  `ext`/`layer` subcommands still refuse it, as they write no file. `lod`,
  `convert`, `mutate`, `simplify`, `anonymize`, `diagnose-geometry`,
  `generate-spaces`, `delivery`, `create`, `bcf` and `ext keygen|pack|sign` no
  longer read a flag's value as their input when the flag comes first
  (`convert --out new.ifc m.ifc` read `new.ifc`, `create --out w.ifc wall` read
  `w.ifc` as the element type); the other commands that take `--out` already
  skipped value flags.

- [#12080](https://github.com/LTplus-AG/ifc-lite/pull/12080) [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242) Thanks [@louistrue](https://github.com/louistrue)! - Files declaring an IFC 4.4 draft schema (`IFC4X4_DEV_*`, `IFC4X4_PREVIEW_*`)
  now read as IFC4X3, the family 4.4 extends, instead of IFC4. TS and Rust share
  the rule and its parity vectors. The parser reports a `schema:` diagnostic for
  such files (a warning in the CLI), and re-export without conversion keeps the
  original `FILE_SCHEMA` token. An IDS `ifcVersion` spelled that way maps the
  same way. `schemaFromIdentifier` is now exported from `@ifc-lite/parser`.

- [#12120](https://github.com/LTplus-AG/ifc-lite/pull/12120) [`b2cf69d`](https://github.com/LTplus-AG/ifc-lite/commit/b2cf69d832a8ee2d4bc2b138d979d4ab031a4953) Thanks [@louistrue](https://github.com/louistrue)! - Retained-engine THIRD_PARTY_NOTICES now name usd-brep 1.0.2 (9701dd0) and carry its updated upstream notices.
- Updated dependencies [[`bba0340`](https://github.com/LTplus-AG/ifc-lite/commit/bba03408b8b8108dd3f339481d57f31bb431503e), [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`12c103b`](https://github.com/LTplus-AG/ifc-lite/commit/12c103b17d792e139a260b973124f0247dbb90a5), [`15a15c6`](https://github.com/LTplus-AG/ifc-lite/commit/15a15c6c3d309794510550dcbbf8d32db132162a), [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`de44ef4`](https://github.com/LTplus-AG/ifc-lite/commit/de44ef4ee5e9aaee8452261029452bbd7e5217c8), [`282fc7d`](https://github.com/LTplus-AG/ifc-lite/commit/282fc7da4fd238969c25b5b39791d1495432c242), [`de8a02d`](https://github.com/LTplus-AG/ifc-lite/commit/de8a02d1c646d9e33bc3f186bbbd5c40e7c1af90), [`54da88c`](https://github.com/LTplus-AG/ifc-lite/commit/54da88c54fc5fd90456cdb927d149778793b68cc), [`f5813dd`](https://github.com/LTplus-AG/ifc-lite/commit/f5813ddc520d451ac9f8bf55d586ae4c6826fd8b), [`40affb8`](https://github.com/LTplus-AG/ifc-lite/commit/40affb80857d2d0ce7562a235c1fc25bb4d22a75), [`7ed3cef`](https://github.com/LTplus-AG/ifc-lite/commit/7ed3cef12e318236109543c00a69cd791cc4684e), [`b2cf69d`](https://github.com/LTplus-AG/ifc-lite/commit/b2cf69d832a8ee2d4bc2b138d979d4ab031a4953), [`4765d03`](https://github.com/LTplus-AG/ifc-lite/commit/4765d03cb2489488aeb7b633090b8c3c47e8cf6b)]:
  - @ifc-lite/bcf@6.1.0
  - @ifc-lite/clash@3.2.1
  - @ifc-lite/mcp@0.35.0
  - @ifc-lite/encoding@2.5.0
  - @ifc-lite/ids@4.0.5
  - @ifc-lite/parser@11.2.0
  - @ifc-lite/export@7.0.1
  - @ifc-lite/wasm@14.1.0
  - @ifc-lite/rules@0.8.9
  - @ifc-lite/flow-nodes@0.14.1
  - @ifc-lite/flow@0.9.1
  - @ifc-lite/ids-authoring@0.3.13
  - @ifc-lite/diff@0.13.7

## 0.49.2

### Patch Changes

- Updated dependencies [[`ea6a034`](https://github.com/LTplus-AG/ifc-lite/commit/ea6a0348dc7b05fd5282be053a59a4fb3b0a13a5)]:
  - @ifc-lite/flow-nodes@0.14.0
  - @ifc-lite/mcp@0.34.2

## 0.49.1

### Patch Changes

- [#11933](https://github.com/LTplus-AG/ifc-lite/pull/11933) [`82ec67a`](https://github.com/LTplus-AG/ifc-lite/commit/82ec67a330192ed20395dedfbf3496a7e4d00fab) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite analyze` no longer takes a `--name` value as the input file when
  `--name <label>` is written before the file path. Positional detection now
  skips the value of every flag `analyze` reads, in any order.
- Updated dependencies [[`11be9e6`](https://github.com/LTplus-AG/ifc-lite/commit/11be9e67c77e4ec58b3d5fd95dda136082120eac), [`136e57c`](https://github.com/LTplus-AG/ifc-lite/commit/136e57c5344406699a0ae715cf34ecf1b85c4c37), [`475783a`](https://github.com/LTplus-AG/ifc-lite/commit/475783a7941d4cf0b656214c8d702565e5de1b9d), [`e04d0e4`](https://github.com/LTplus-AG/ifc-lite/commit/e04d0e4514d26b129318316011364378c53c42ce), [`5faf4ef`](https://github.com/LTplus-AG/ifc-lite/commit/5faf4ef2aed6723e880f185da364d97534e9e5d2), [`82ec67a`](https://github.com/LTplus-AG/ifc-lite/commit/82ec67a330192ed20395dedfbf3496a7e4d00fab)]:
  - @ifc-lite/clash@3.2.0
  - @ifc-lite/ids@4.0.4
  - @ifc-lite/parser@11.1.1
  - @ifc-lite/flow-nodes@0.13.0
  - @ifc-lite/mcp@0.34.1
  - @ifc-lite/ids-authoring@0.3.12
  - @ifc-lite/rules@0.8.8

## 0.49.0

### Minor Changes

- [#11920](https://github.com/LTplus-AG/ifc-lite/pull/11920) [`a3a495b`](https://github.com/LTplus-AG/ifc-lite/commit/a3a495bdf03e23aa29cb3040016a545831089857) Thanks [@louistrue](https://github.com/louistrue)! - **Breaking:** `@ifc-lite/mcp` and `@ifc-lite/cli` now require Node 20 or newer (previously Node 18).
  
  The MCP wire protocol now runs on the official TypeScript SDK (`@modelcontextprotocol/server` 2.x). Tools, scopes, read-only mode, validation and the error envelope are unchanged. Spec-driven differences: a cancelled request gets no response (over HTTP in JSON mode the POST answers -32800; an SSE stream just ends); requests other than `ping` before `initialize` answer -32600 (was -32002; `ping` returns `{}`, and a method the server does not offer still answers -32601); a missing resource answers -32602 with `data.uri` (was -32002; the SDK sends -32602 on every revision, which 2026-07-28 requires and clients SHOULD accept on older ones; and `JsonRpcErrorCode.ResourceNotFound` is gone; `ServerNotInitialized` is now -32600); a request missing required params, or with malformed params, answers -32602 (was -32603); a request whose envelope the SDK refuses (null or fractional id, array params) or whose envelope has extra top-level members answers -32600; requests still in flight when the connection closes answer -32603; members a content block does not define in the spec are dropped from tool results; a method whose capability the server does not advertise answers -32601 (hosts passing a partial `capabilities` lose resources/* or prompts/* they did not list, and resources/subscribe needs `resources.subscribe`); an unknown method answers the SDK's plain "Method not found"; a detached server refuses requests with -32603 until attached again; a server detached and attached starts a new connection (uninitialized, no subscriptions, no log level).

### Patch Changes

- Updated dependencies [[`8121dc1`](https://github.com/LTplus-AG/ifc-lite/commit/8121dc1f7a72090ac32f03f02cbf1e7643381007), [`a3a495b`](https://github.com/LTplus-AG/ifc-lite/commit/a3a495bdf03e23aa29cb3040016a545831089857)]:
  - @ifc-lite/ids@4.0.3
  - @ifc-lite/ids-authoring@0.3.11
  - @ifc-lite/mcp@0.34.0
  - @ifc-lite/rules@0.8.7

## 0.48.0

### Minor Changes

- [#11547](https://github.com/LTplus-AG/ifc-lite/pull/11547) [`c5bd682`](https://github.com/LTplus-AG/ifc-lite/commit/c5bd682380931030daabefc9dd4e9fa27bd2d3e8) Thanks [@louistrue](https://github.com/louistrue)! - Fix the MCP server's command line and read-only mode ([#11534](https://github.com/LTplus-AG/ifc-lite/issues/11534)).
  
  - `model_load` and `model_unload` need `read` scope instead of `mutate`, so `--read-only` servers and read-only tokens can open models. `--allow` still bounds which files. `model_load` refuses an id outside the token's model allowlist.
  - `ifc-lite-mcp --transport http` honours `--allow`. File arguments over HTTP still load nothing (each HTTP session starts empty and loads models with `model_load`), but both entry points now say so on stderr instead of ignoring them silently.
  - `--token` is repeatable as documented, and the new repeatable `--read-only-token` registers tokens with the `--read-only` preset: no model edits, while export and flow-checkpoint tools still write files under the allowed roots. A token cannot use another token's session. A value flag never takes a following argument that starts with `--` (`--token --read-only`, or a misspelled `--read-onli`): that is a usage error. Pass such a value as `--token=--…`.
  - An HTTP server with no token no longer gives every caller `admin` scope. Anonymous callers get `read`, `validate`, `mutate` and `export` (the `--read-only` preset under `--read-only`); `admin` needs a `--token`. stdio is unchanged.
  - Unknown flags print a warning on stderr. `--federate`, which never did anything, now warns too.
  - `ifc-lite mcp` runs the same code as `ifc-lite-mcp` through the new `@ifc-lite/mcp/cli-main` subpath (`runMcpCli`, `mcpHelpText`), so it gains the bridge flags, `--allow-origin` and the new token flags. With no files it starts an empty stdio session when stdin is not a terminal (an MCP client), and still prints help when run bare in a terminal.
  - `--help` prints the Claude Desktop config path for the current OS.
  - `model_unload` is marked `destructiveHint`, and checks the model allowlist before saying whether a model is loaded.
  - `CliOptions` replaces `token` with `tokens` and `readOnlyTokens`, drops `federate` and `bridgeMissingOperand` (a missing bridge value is now in `errors`), and adds `warnings` and `errors`; `bridge` is now required. `MCP_SUBCOMMAND_UNSUPPORTED_FLAGS` and `isMcpValueFlag` are removed. `--port` and `--viewer-port` must be integers from 0 to 65535.
  - The Claude Code plugin runs `@ifc-lite/mcp@0` instead of whatever npm has, so a 1.0 cannot change it underneath. Releases before 0.32.0 ignore `--channel`.
  - `--flag=value` works for every value flag. An unknown `--flag=value` is reported by its name only, and a value on a boolean flag (`--read-only=true`) is a usage error.
  - Files with the same name passed together (`arch/model.ifc struct/model.ifc`) load as `model` and `model_2`; before, the second replaced the first.
  - With `--allow`, files passed on the command line go through the same path policy as `model_load`: real paths, either spelling of a root, and protected home entries. A symlink inside an allowed directory that points outside it is refused. A preload that fails names the argument by position and a reason, such as an errno code (`ENOENT`, `EACCES`...), `outside --allow`, `protected home path` or `not a readable IFC file`, never the path.
  - `model_unload`, and a `model_load` that would replace a model, refuse when that model has unsaved edits and the caller lacks `mutate` (a session narrowed after editing cannot discard the edits). The loader opens files without blocking and refuses anything that is not a regular file, so a FIFO cannot hang a load.

- [#11580](https://github.com/LTplus-AG/ifc-lite/pull/11580) [`bb2d002`](https://github.com/LTplus-AG/ifc-lite/commit/bb2d002b48831d07e9a98201af5de09a960a1eda) Thanks [@louistrue](https://github.com/louistrue)! - New `ifc-lite-mcp install --client <claude-code|claude-desktop|cursor|vscode>` (also `ifc-lite mcp install`). It adds the server to the client's config, merging into an existing file with a backup, or runs `claude mcp add` / `code --add-mcp`. `--dry-run` prints the JSON or command, `--scope project` targets the current directory. Both commands dispatch through the shared MCP CLI runtime.
  
  Claude Code `--force` backs up and atomically updates the selected config file while preserving custom server settings such as `env`.
  
  File-based updates create backups under the installer lock and recheck the config before replacement. The lock coordinates IFClite installers, and concurrent external edits can still race the final rename.

- [#11583](https://github.com/LTplus-AG/ifc-lite/pull/11583) [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f) Thanks [@louistrue](https://github.com/louistrue)! - MCP: add `model_merge`, `model_convert`, `model_extract`, `model_anonymize`, `model_simplify` and `model_lod`, the CLI's model transforms. Each writes to `file_path` (replacing a file already there, never a loaded model's source) and declares a title, annotations and an `outputSchema`; tools can now declare `outputSchema` in `tools/list`.
  
  `@ifc-lite/export` now holds the raw STEP subset engine behind `ifc-lite extract-entities` (`parseStep`, `selectSubsetSeeds`, `buildSubset`, `serializeSubset`, and `SubsetSelectionError` for selectors that match nothing), so the CLI and MCP share one implementation.
  
  `ifc-lite extract-entities --storey` now matches the storey's decoded Name exactly, then its LongName (doubled quotes, `\X2\` escapes and raw UTF-8 included), instead of any quoted text in the record, refuses a name two storeys share, reads a bare number that is no storey id as a name, and selects the storey plus its elements by spatial ownership: contained in it or in a space it aggregates (openings and assembly parts follow their host), with the placement chain deciding only for elements no storey owns. Elements assigned to one storey stay with that storey even if another storey shares its placement. Unassigned elements can match both.
  
  The subset parser treats `/* */` comments as trivia (between records, inside records and around references), finds `DATA;` outside header strings, and reads a record that follows `DATA;` on the same line. Void, fill and projection relations are kept with their host.
  
  The parser exports `detectSchemaVersion` for header-based schema resolution without a full parse. CLI extraction uses this resolver for subtype and placement selection.

- [#11532](https://github.com/LTplus-AG/ifc-lite/pull/11532) [`7917990`](https://github.com/LTplus-AG/ifc-lite/commit/79179903377a4fbd30d21ed867660c444f8c4d22) Thanks [@louistrue](https://github.com/louistrue)! - The local viewer server (`ifc-lite view`, the MCP `--viewer`) listens on 127.0.0.1 only. It refuses requests whose Host is not `localhost`, `127.0.0.1` or `[::1]`, which blocks DNS rebinding, and refuses requests sent from pages on other sites. Opening the viewer page itself from a link or an IDE preview still works, and a `frame-ancestors` policy keeps other sites from framing it (only pages opened as `localhost` or `127.0.0.1`, and desktop VS Code-family preview panes, may embed it; see https://ifclite.dev/docs/guide/viewer-api/). For requests, pages served from any local port count as local, and browsers without Fetch Metadata (Safari before 16.4) can still embed its read routes. Before, it listened on every interface and ran `/api/command`, `/api/create` and `/api/clear-created` for any page that posted to it. The CLI and the MCP server now dial `127.0.0.1` instead of `localhost`, so they still connect where `localhost` resolves to `::1` first.
  
  To open the viewer from another machine, start `ifc-lite view model.ifc --port 3456 --no-open` on the host. From your machine, run `ssh -L 3456:127.0.0.1:3456 host` and open `http://127.0.0.1:3456` locally. A published container port (`docker run -p 3456:3456`) no longer reaches a viewer inside the container, because it listens on the container's own loopback; use host networking (`--network host` on Linux) or forward the port inside the container. A hosted forward such as GitHub Codespaces is refused too, because it sends its own Host name. There is no opt-out yet.

### Patch Changes

- [#10916](https://github.com/LTplus-AG/ifc-lite/pull/10916) [`cfbec1d`](https://github.com/LTplus-AG/ifc-lite/commit/cfbec1d35a0e4b8d732b4250e6f75bfe4a5117a7) Thanks [@louistrue](https://github.com/louistrue)! - Retained meshes now have a canonical topology. The SMLib kernel listed the vertices and triangles of a Boolean result in an order that changed from run to run, could triangulate a flat face differently each time, and its coordinates themselves can differ by about one unit in the last place between runs. The retained adapter now sorts vertices and triangles, starts each triangle at its smallest vertex, and retriangulates every flat face of up to 256 vertices from its outline (a larger flat face keeps the kernel's split, see below). Every ordering and tie-break uses coordinates on a fine grid, so the same model gives the same triangles, vertex order and face keys every run, even when the kernel's last bits differ. The positions themselves are the kernel's and are never rounded, so retained mesh bytes can still differ by those last bits.
  
  The kernel's own triangulation is still kept, so it can still change from run to run, for a curved face other than a cylinder, a cylinder triangle pair whose diagonal the adapter's existing alignment or chord checks leave alone or whose two diagonals are equally long on the adapter's grid (the flip now needs a strictly shorter grid length), and a flat face the retriangulation declines (more than 256 vertices, non-manifold edges, a face whose vertices are not flat to within the coordinates' noise, two-triangle faces included, or a result that does not reproduce its triangle count and area; a warped face marked flat therefore keeps its split). The vertex order of a flat face smaller than the grid step (about 61 µm at a 2.6e6 m georeferenced offset) still follows the kernel. Native and WebAssembly builds can order a mesh differently where their coordinates differ by more than the grid step. A zero-thickness part whose coincident back-to-back flat faces would share one split keeps the kernel's flat-face split, as before, so it is published as before rather than made non-manifold.
  
  Index arrays differ from earlier releases: vertex and triangle order changes, and flat faces can be split along different diagonals. Positions and face keys are unchanged. A flat face is only re-split when all its vertices lie within 16 × machine epsilon × its largest coordinate of one plane (about 9 nm at a 2.6e6 m georeferenced offset), whatever the kernel's split, so a re-split moves at most that slab's thickness (about 18 nm there) times the face's area of volume, however many triangles the face has, and a triangle's normal tilts by at most that thickness over the triangle's smallest height. Per-face areas are unchanged to within 1e-9 relative, or, for a very thin face, to within the noise floor of 2 × machine epsilon × the largest coordinate × the face's diagonal per triangle (about 5e-10 m² per metre of face per triangle at a 2.6e6 m offset). Flat normals are recomputed from the longest of each triangle's three corner cross products, so a thin sliver keeps its true orientation. The default exact engine and default wasm are unchanged.

- [#11563](https://github.com/LTplus-AG/ifc-lite/pull/11563) [`c52d602`](https://github.com/LTplus-AG/ifc-lite/commit/c52d602100f3e412239246b11fa853b7ed9cf1ce) Thanks [@louistrue](https://github.com/louistrue)! - `rekey` reads a CSV table that starts with a UTF-8 byte-order mark, as saved by Excel or the viewer's CSV download, instead of reporting the first column missing.

- [#11825](https://github.com/LTplus-AG/ifc-lite/pull/11825) [`3e4871d`](https://github.com/LTplus-AG/ifc-lite/commit/3e4871d2d31a9cb42d376b752154c67a77077b2a) Thanks [@louistrue](https://github.com/louistrue)! - The `ext` row in `ifc-lite --help` now lists every `ext` subcommand: validate, init, keygen, pack, sign, verify, test and capabilities.

- [#11623](https://github.com/LTplus-AG/ifc-lite/pull/11623) [`96e3cbb`](https://github.com/LTplus-AG/ifc-lite/commit/96e3cbbdc96250426966346a278f75596fcce309) Thanks [@louistrue](https://github.com/louistrue)! - Expose CityJSON, CityJSONSeq, Honeybee, Dragonfly, JSON-LD and binary glTF exports in MCP. Apply storey, property and limit filters on isolating exports. Share Rust export calls between the CLI and MCP.

- [#11621](https://github.com/LTplus-AG/ifc-lite/pull/11621) [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41) Thanks [@louistrue](https://github.com/louistrue)! - Load IFCX files and trusted OCI model references in MCP. Share the IFCX tabular-store adapter with the viewer and the OCI model client with the CLI.

- [#11622](https://github.com/LTplus-AG/ifc-lite/pull/11622) [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56) Thanks [@louistrue](https://github.com/louistrue)! - Expose model statistics, geometry diagnostics and delivery recipes through MCP. Share the calculation and recipe evaluation with the CLI.
- Updated dependencies [[`e3432ad`](https://github.com/LTplus-AG/ifc-lite/commit/e3432ade5063fd9c3d7e5579890b14f64fd8540e), [`6e8b8a0`](https://github.com/LTplus-AG/ifc-lite/commit/6e8b8a0bc0213c76bbc0641862a80413f641039e), [`f9ad478`](https://github.com/LTplus-AG/ifc-lite/commit/f9ad4788b243aec5025e77288592692026261d5c), [`cfbec1d`](https://github.com/LTplus-AG/ifc-lite/commit/cfbec1d35a0e4b8d732b4250e6f75bfe4a5117a7), [`bf3bb2b`](https://github.com/LTplus-AG/ifc-lite/commit/bf3bb2b17a576b74195b6a01dda72f69dcfd7ece), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`8b794d8`](https://github.com/LTplus-AG/ifc-lite/commit/8b794d852d7dafe16eacbd5509c38c145582140d), [`bfd1425`](https://github.com/LTplus-AG/ifc-lite/commit/bfd142593721305eb6ad2485350c8d6b07321782), [`001b137`](https://github.com/LTplus-AG/ifc-lite/commit/001b137c5ebcef02d7653d3a97df718e392716a9), [`2e18fe1`](https://github.com/LTplus-AG/ifc-lite/commit/2e18fe1a48ee4b8833aee757736f5f32f402314d), [`342ea0f`](https://github.com/LTplus-AG/ifc-lite/commit/342ea0f7314e6c193a34220e3b31f33fc2943224), [`b8a0d0f`](https://github.com/LTplus-AG/ifc-lite/commit/b8a0d0f47c152ed38d057d304afef94ddd43c24f), [`a141685`](https://github.com/LTplus-AG/ifc-lite/commit/a141685c39b2a21131d0fcb6a118dede637b64d5), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`85303b7`](https://github.com/LTplus-AG/ifc-lite/commit/85303b7953440b66b43aaa5653aa8dcb0181121a), [`7899ace`](https://github.com/LTplus-AG/ifc-lite/commit/7899ace0390b09956df2c52086d71793d24b1bbe), [`efcdab2`](https://github.com/LTplus-AG/ifc-lite/commit/efcdab2d8927c1e5804ee24fecc45356d66ef72e), [`067f438`](https://github.com/LTplus-AG/ifc-lite/commit/067f43899c99d80373a11d5b61ebfa74cba43595), [`74b0c13`](https://github.com/LTplus-AG/ifc-lite/commit/74b0c13f5ee7c94c991b14c3f649c0a76d28f7a6), [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`52b0440`](https://github.com/LTplus-AG/ifc-lite/commit/52b0440a96cb8af6b0430456e4770d45e4737c8c), [`99ef479`](https://github.com/LTplus-AG/ifc-lite/commit/99ef479bfd922dd2257357a1b59def1c42c5057c), [`b0e48c5`](https://github.com/LTplus-AG/ifc-lite/commit/b0e48c55aecb80f7680ce78064cb4f01c77635e1), [`88a28fe`](https://github.com/LTplus-AG/ifc-lite/commit/88a28fee98fa5b78f127834e8eda952f70b841a3), [`80cf23b`](https://github.com/LTplus-AG/ifc-lite/commit/80cf23b6d390effcd2abc25ec67d5d71212499c0), [`8465f08`](https://github.com/LTplus-AG/ifc-lite/commit/8465f086e3510e903440dbbf6e17acacbfbacd60), [`f69ce23`](https://github.com/LTplus-AG/ifc-lite/commit/f69ce2390b55e107811f51591b7a54fa2639f763), [`c5bd682`](https://github.com/LTplus-AG/ifc-lite/commit/c5bd682380931030daabefc9dd4e9fa27bd2d3e8), [`96e3cbb`](https://github.com/LTplus-AG/ifc-lite/commit/96e3cbbdc96250426966346a278f75596fcce309), [`18ca598`](https://github.com/LTplus-AG/ifc-lite/commit/18ca598650c170bee482979eddc287669f155f41), [`bb2d002`](https://github.com/LTplus-AG/ifc-lite/commit/bb2d002b48831d07e9a98201af5de09a960a1eda), [`bd51038`](https://github.com/LTplus-AG/ifc-lite/commit/bd5103847a0fa5b2ae928ac4c34ce19a954c9c56), [`9b9980f`](https://github.com/LTplus-AG/ifc-lite/commit/9b9980f0718a68e95a7a435b8d82355cbd92892f), [`c7f4de5`](https://github.com/LTplus-AG/ifc-lite/commit/c7f4de53eb26e495ee0c74b299aa9c5ed2651844), [`04845b6`](https://github.com/LTplus-AG/ifc-lite/commit/04845b6a6cd04c5bd5ddebf5535647944837defa), [`4db4f62`](https://github.com/LTplus-AG/ifc-lite/commit/4db4f6258bc22927a4d51bd4b787c459797859c0), [`33c3ffa`](https://github.com/LTplus-AG/ifc-lite/commit/33c3ffaa92a2f4895e204174f791c6e1ddfa6b71), [`fe3af00`](https://github.com/LTplus-AG/ifc-lite/commit/fe3af00f03370c5e979ab68a7f0e256d46776eae), [`0f03408`](https://github.com/LTplus-AG/ifc-lite/commit/0f0340808f474c498d462889a4d5b8874622638b), [`2d8aea8`](https://github.com/LTplus-AG/ifc-lite/commit/2d8aea843a38cc7c9f6e3aeab7926c3e9f92725d), [`4a3cc54`](https://github.com/LTplus-AG/ifc-lite/commit/4a3cc54080f81d1ddd6e291661d4ae503e013f4d), [`5b10823`](https://github.com/LTplus-AG/ifc-lite/commit/5b108238fd16733b401dc080b744fc51e522ca6a), [`3dfc9d0`](https://github.com/LTplus-AG/ifc-lite/commit/3dfc9d0be7fb8c0c4fdd639afdfbd0d1252af092), [`44a4c34`](https://github.com/LTplus-AG/ifc-lite/commit/44a4c34bb16d90c54cfa4d2fb445e3e02abe9d24), [`8d1fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/8d1fbf13e6a7b5182113139b401f4df8c937bae0), [`73932d9`](https://github.com/LTplus-AG/ifc-lite/commit/73932d9ef6e2798f35fdbe9234f1d4303eb5d9be), [`19390b0`](https://github.com/LTplus-AG/ifc-lite/commit/19390b0bc5754707cf303bfbfbfe467c6933bcb6), [`1933a79`](https://github.com/LTplus-AG/ifc-lite/commit/1933a79c74a9bc218d39241fdfe8eb719fb9d0d7), [`650d7ab`](https://github.com/LTplus-AG/ifc-lite/commit/650d7abe64d9726670ecbf882332b69f7a02a01f), [`d5f0c37`](https://github.com/LTplus-AG/ifc-lite/commit/d5f0c3780bf12d2f85b6b8c561bd6d35cb73bd0c), [`740054e`](https://github.com/LTplus-AG/ifc-lite/commit/740054e2e8c4a4671cbe341e881c8db2205270f9), [`484fcab`](https://github.com/LTplus-AG/ifc-lite/commit/484fcab6ce70466ba0d1a5ddca38fb8485187785), [`cc4f47c`](https://github.com/LTplus-AG/ifc-lite/commit/cc4f47cc58963e7e3662d1d618b8b6917e7de3fe), [`907fdea`](https://github.com/LTplus-AG/ifc-lite/commit/907fdea1aac6bef209635d7dee2ba0cb8c283dad), [`7f1c9e9`](https://github.com/LTplus-AG/ifc-lite/commit/7f1c9e9e528a6eeab0c17014253a1eaea9697b16), [`b87ec15`](https://github.com/LTplus-AG/ifc-lite/commit/b87ec15fc30de65d3802e2f02ef94a4d21f75839), [`fd6e711`](https://github.com/LTplus-AG/ifc-lite/commit/fd6e711848eb8a1bb73ecacbab23ab796c0cdb90), [`1895d1f`](https://github.com/LTplus-AG/ifc-lite/commit/1895d1f6e95295ff9d04562ecf196153d1bae5be), [`7917990`](https://github.com/LTplus-AG/ifc-lite/commit/79179903377a4fbd30d21ed867660c444f8c4d22), [`b36e49c`](https://github.com/LTplus-AG/ifc-lite/commit/b36e49c3ec69dc6d5fda3be3624fc6e456eb0909), [`a3c9e30`](https://github.com/LTplus-AG/ifc-lite/commit/a3c9e30b544db1fb3958615077b3da550d56a9ce)]:
  - @ifc-lite/mcp@0.33.0
  - @ifc-lite/bcf@6.0.0
  - @ifc-lite/wasm@14.0.0
  - @ifc-lite/clash@3.1.0
  - @ifc-lite/geometry@9.0.0
  - @ifc-lite/create@6.2.0
  - @ifc-lite/sandbox@4.0.0
  - @ifc-lite/ids-authoring@0.3.8
  - @ifc-lite/mutations@4.2.0
  - @ifc-lite/export@7.0.0
  - @ifc-lite/sdk@11.0.0
  - @ifc-lite/ids@4.0.0
  - @ifc-lite/oci@0.3.0
  - @ifc-lite/parser@11.1.0
  - @ifc-lite/data@7.1.0
  - @ifc-lite/rules@0.8.4
  - @ifc-lite/semantic@0.2.5
  - @ifc-lite/viewer-core@0.3.0
  - @ifc-lite/flow-nodes@0.12.6
  - @ifc-lite/diff@0.13.5
  - @ifc-lite/cache@3.8.2
  - @ifc-lite/query@2.5.7
  - @ifc-lite/ai@0.2.4

## 0.47.1

### Patch Changes

- Updated dependencies [[`f048b75`](https://github.com/LTplus-AG/ifc-lite/commit/f048b753065778f6f6e304d0efcb945005e1bd57), [`0a5bc3b`](https://github.com/LTplus-AG/ifc-lite/commit/0a5bc3b1b60697c789ed9e248bccba5f44cce80c), [`515ba8a`](https://github.com/LTplus-AG/ifc-lite/commit/515ba8a310958d2b934a0eeeaceb93d6e788964d), [`0842da2`](https://github.com/LTplus-AG/ifc-lite/commit/0842da279c4dc942d167647bf6c427a2eb34edaa), [`2ae4a57`](https://github.com/LTplus-AG/ifc-lite/commit/2ae4a57762b360271a295b6be4bd6ecbfbf59104), [`a9483ae`](https://github.com/LTplus-AG/ifc-lite/commit/a9483ae86580d34d0cdc3cc1f67484736a7c1a8a), [`7c5a170`](https://github.com/LTplus-AG/ifc-lite/commit/7c5a170d0fbd392c34726445c306a7f36f96b50e), [`4d5c3c6`](https://github.com/LTplus-AG/ifc-lite/commit/4d5c3c652634dfb32ec4bd32bcf878a26fa6b119), [`c1eeb86`](https://github.com/LTplus-AG/ifc-lite/commit/c1eeb86bbda4adbd17ffb6de6758ef5e90085af9), [`bc0ed4e`](https://github.com/LTplus-AG/ifc-lite/commit/bc0ed4ea86766bd88806f4f1bc448591bde74613), [`690dc7d`](https://github.com/LTplus-AG/ifc-lite/commit/690dc7d0b19bac9104d11402a5ca95f6e2462011), [`d5f096a`](https://github.com/LTplus-AG/ifc-lite/commit/d5f096a1bb97139e68fd9a35a9cc2f8d92c8e165), [`b899ebb`](https://github.com/LTplus-AG/ifc-lite/commit/b899ebbcd2e5d8f4a048bcb129448ba1ecd06c7e), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`6330892`](https://github.com/LTplus-AG/ifc-lite/commit/6330892f5e5a1e3e92e1868c2951c19ce63b240b), [`f21465f`](https://github.com/LTplus-AG/ifc-lite/commit/f21465fa926def147ec1019be816d4620c9028bc), [`fc89b27`](https://github.com/LTplus-AG/ifc-lite/commit/fc89b27342853551e36dbd4577c7374ff1d251c6), [`f871ca3`](https://github.com/LTplus-AG/ifc-lite/commit/f871ca39f33775921e90647a6fad49f2e8b4f1a6), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`7e86803`](https://github.com/LTplus-AG/ifc-lite/commit/7e86803e82b335f308e101e8d14151de3139fc57), [`21fc7f9`](https://github.com/LTplus-AG/ifc-lite/commit/21fc7f9f521356b7e5ec4fc02aed75a1f4af1ec6), [`36885cd`](https://github.com/LTplus-AG/ifc-lite/commit/36885cd9d173483553b88a1c5588b165eedc37f9), [`3b7eea5`](https://github.com/LTplus-AG/ifc-lite/commit/3b7eea519cf52430a7ee3b0127297866fbe4ca11), [`a38f750`](https://github.com/LTplus-AG/ifc-lite/commit/a38f7508502f6437d0abe76f0ea49f5858e7525a), [`5027560`](https://github.com/LTplus-AG/ifc-lite/commit/50275600faef3de250131acb2741bd1707421807), [`3b7d64c`](https://github.com/LTplus-AG/ifc-lite/commit/3b7d64c04a9aecdc3ef7aa2b4481b3486b731980), [`5b6ff10`](https://github.com/LTplus-AG/ifc-lite/commit/5b6ff10e17a202e3212a511f6a1285d010ab3b81), [`c7615d0`](https://github.com/LTplus-AG/ifc-lite/commit/c7615d02921fada12dec05c21693b88154d44289), [`356ece7`](https://github.com/LTplus-AG/ifc-lite/commit/356ece76880b114fa7bc3a8f85779c927bea1885), [`0a30e5f`](https://github.com/LTplus-AG/ifc-lite/commit/0a30e5f97446b06068b9f80fbff7bc4484e0d708)]:
  - @ifc-lite/bcf@5.2.3
  - @ifc-lite/export@6.0.0
  - @ifc-lite/wasm@13.1.0
  - @ifc-lite/cache@3.8.1
  - @ifc-lite/geometry@8.4.0
  - @ifc-lite/ids@3.5.2
  - @ifc-lite/mcp@0.32.0
  - @ifc-lite/viewer-core@0.2.31
  - @ifc-lite/parser@11.0.1
  - @ifc-lite/sandbox@3.1.0
  - @ifc-lite/sdk@10.2.0
  - @ifc-lite/flow@0.9.0
  - @ifc-lite/ai@0.2.3
  - @ifc-lite/create@6.1.1
  - @ifc-lite/flow-nodes@0.12.5
  - @ifc-lite/diff@0.13.4
  - @ifc-lite/ids-authoring@0.3.7
  - @ifc-lite/rules@0.8.3

## 0.47.0

### Minor Changes

- [#10756](https://github.com/LTplus-AG/ifc-lite/pull/10756) [`1fcb54a`](https://github.com/LTplus-AG/ifc-lite/commit/1fcb54aa475c40a336e18fe1b07accbf2088de76) Thanks [@louistrue](https://github.com/louistrue)! - Include per-record conversion loss groups in convert --json while preserving entry summaries.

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

- [#10673](https://github.com/LTplus-AG/ifc-lite/pull/10673) [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c) Thanks [@louistrue](https://github.com/louistrue)! - Report which linked curve members the structural movement and axis-drift rules compared ([#10640](https://github.com/LTplus-AG/ifc-lite/issues/10640)). `structuralConsistencyReport(store, options)` returns the issues plus `coverage`: the linked curve member count and each skipped member with its reason per rule. `ifc-lite validate` reports skipped members as `structural-unchecked-member`, in text and JSON. The viewer's analysis model check lists them from the same report, with one row per member and all applicable reasons.

### Patch Changes

- [#10552](https://github.com/LTplus-AG/ifc-lite/pull/10552) [`1d6fccf`](https://github.com/LTplus-AG/ifc-lite/commit/1d6fccf36771a30dfee6d67ac04a320accc47b7e) Thanks [@louistrue](https://github.com/louistrue)! - `derive-structural` guesses fewer supports on flat members at the lowest level. When at least two bearing points hold a flat run (apart, and not all on one line unless the run is), only they get supports, so a truss tie rests on its heels and its overhangs stay cantilevers. A column drawn from a ground beam's top face (more than the tolerance above the lowest level) does not make its node a bearing point. If two other bearing points hold the beam and nothing holds that node from below, the node gets no guessed support. Check columns on ground beams.

- [#10671](https://github.com/LTplus-AG/ifc-lite/pull/10671) [`79a3e8c`](https://github.com/LTplus-AG/ifc-lite/commit/79a3e8cd0a3998cbb674b7f25457f20f3b355fb8) Thanks [@louistrue](https://github.com/louistrue)! - `ExistingAnalysisModel` (in a structural derivation plan's `existingAnalysisModels`) carries `memberIds`, the structural members the analysis model groups, read from the live session. `ifc-lite derive-structural --json` reports them too.

- [#9386](https://github.com/LTplus-AG/ifc-lite/pull/9386) [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef) Thanks [@louistrue](https://github.com/louistrue)! - Report representation work-budget refusals separately from unsupported or failed geometry, including the budget, limit, demand and affected product/source identity.
- Updated dependencies [[`3b2e398`](https://github.com/LTplus-AG/ifc-lite/commit/3b2e3985a97d3d21b44337a33cc8fe7aef477c91), [`cf65b36`](https://github.com/LTplus-AG/ifc-lite/commit/cf65b3686136786a72b3bfabf0f1222ab211e675), [`327a733`](https://github.com/LTplus-AG/ifc-lite/commit/327a733e8acd386c5b2252cc605117175f9c8c20), [`73a0edd`](https://github.com/LTplus-AG/ifc-lite/commit/73a0eddfae97a8376a7cb706010b43479c99be0e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef), [`b95d529`](https://github.com/LTplus-AG/ifc-lite/commit/b95d529e4fe1fcc2cf25dd75809ef79bd57b7d20), [`e7109e7`](https://github.com/LTplus-AG/ifc-lite/commit/e7109e7c927c738b2d7dbd63a18692c8beaf612e), [`eceb4ca`](https://github.com/LTplus-AG/ifc-lite/commit/eceb4ca09d73900802ca045dc695acbd133cd90e), [`054569a`](https://github.com/LTplus-AG/ifc-lite/commit/054569a4f3719b4bff505a45d1cbed4eb6520192), [`1a933af`](https://github.com/LTplus-AG/ifc-lite/commit/1a933af1c00a82b706a180f4b23e3e083e5b0514), [`ef4d13e`](https://github.com/LTplus-AG/ifc-lite/commit/ef4d13e83c98b0a19c0be44e96973705151099e1), [`1d6fccf`](https://github.com/LTplus-AG/ifc-lite/commit/1d6fccf36771a30dfee6d67ac04a320accc47b7e), [`0eab51c`](https://github.com/LTplus-AG/ifc-lite/commit/0eab51ce15ae5bfed2520b890e63d7e16298108c), [`c4b9047`](https://github.com/LTplus-AG/ifc-lite/commit/c4b9047de2125c5d6010719f2c05676440220ab7), [`1c90760`](https://github.com/LTplus-AG/ifc-lite/commit/1c9076074d07eea0811a713d227f3839a4fe9756), [`d4c8cf4`](https://github.com/LTplus-AG/ifc-lite/commit/d4c8cf47a8734084f69e661ac1aa1c33f1908adb), [`0ae24d5`](https://github.com/LTplus-AG/ifc-lite/commit/0ae24d5d962c5604ea957942a21b64a956aab4bf), [`bc8fd0c`](https://github.com/LTplus-AG/ifc-lite/commit/bc8fd0c4bac2c94f4e1ad5085ded2f6080c08d9b), [`7053690`](https://github.com/LTplus-AG/ifc-lite/commit/7053690af8cd5e2c0c6853a8a9e7215fe4f69db3), [`cedc6c4`](https://github.com/LTplus-AG/ifc-lite/commit/cedc6c4e595d2065aaf96a1133dd4b211c309b97), [`38ef050`](https://github.com/LTplus-AG/ifc-lite/commit/38ef050d9585a468132f11c4ec822ceaf157d6b2), [`f3e347e`](https://github.com/LTplus-AG/ifc-lite/commit/f3e347ead2176f7120d5a2e0ffc572c141bfa7ad), [`5669c62`](https://github.com/LTplus-AG/ifc-lite/commit/5669c625b64fb2b9c5f58f006e9197ff4e363c1d), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`073de01`](https://github.com/LTplus-AG/ifc-lite/commit/073de014d989c750e5930b205cc35d87d8570a0c), [`809ff80`](https://github.com/LTplus-AG/ifc-lite/commit/809ff8091ab3d2de47e7989eb51a8bce72e361d5), [`d17f7cc`](https://github.com/LTplus-AG/ifc-lite/commit/d17f7cc862444e00c5bd6e9e060a19e32200e57e), [`089bcb5`](https://github.com/LTplus-AG/ifc-lite/commit/089bcb526e1ed474058ee7c75fa8abfffd13e2a6), [`80f01cc`](https://github.com/LTplus-AG/ifc-lite/commit/80f01cc596cd541237c8083f7b17b9e62b068f44), [`25de928`](https://github.com/LTplus-AG/ifc-lite/commit/25de928d55302ac75b40d2d241a13e819b0aea51), [`57b3409`](https://github.com/LTplus-AG/ifc-lite/commit/57b34097c81a8819715065bfaef71078d3478806), [`90889b7`](https://github.com/LTplus-AG/ifc-lite/commit/90889b75e6e7063c2a120ee1eacdcb9a5aa863cd), [`fe05a51`](https://github.com/LTplus-AG/ifc-lite/commit/fe05a5174d8bb63e87dddbe7e68295eb8d1bd035), [`4e1436b`](https://github.com/LTplus-AG/ifc-lite/commit/4e1436bb25b66d68cd63916a4c6211f82b65c61b), [`c535b22`](https://github.com/LTplus-AG/ifc-lite/commit/c535b221a0c0ed237e7ec83637df5fb308c0138b), [`ab86fcb`](https://github.com/LTplus-AG/ifc-lite/commit/ab86fcbcc5ec3bf9b6b86137684bc7dd1a3b89be), [`2088a50`](https://github.com/LTplus-AG/ifc-lite/commit/2088a50fbd535bf22d580ad3a8e05a13204cd967), [`0cf8a22`](https://github.com/LTplus-AG/ifc-lite/commit/0cf8a229c97224f4fde2afea554cd46ce1afcd81), [`4ae69dc`](https://github.com/LTplus-AG/ifc-lite/commit/4ae69dce625587b3b87826cb32247acd4408ebf8), [`a1c2588`](https://github.com/LTplus-AG/ifc-lite/commit/a1c25887acfaba313db68b556059c357c72283e1), [`b888736`](https://github.com/LTplus-AG/ifc-lite/commit/b8887367aaa740c5e0584138d4273ce98ca5d9a5), [`60f75bf`](https://github.com/LTplus-AG/ifc-lite/commit/60f75bf1f8418cf4f1598c8cc570de55209ee268), [`70568d4`](https://github.com/LTplus-AG/ifc-lite/commit/70568d4e0ea03c785bc0ed7d3338f354a361b347), [`97de03a`](https://github.com/LTplus-AG/ifc-lite/commit/97de03ad7c9a2ed240e744aee19d9b911338466b), [`6c2ece6`](https://github.com/LTplus-AG/ifc-lite/commit/6c2ece6857c330cc37b44386181c2a2022df1864), [`b0639bb`](https://github.com/LTplus-AG/ifc-lite/commit/b0639bba6b01401b222f70bbec54f006a732ab4e), [`1ad48ac`](https://github.com/LTplus-AG/ifc-lite/commit/1ad48ac88d255d9bcc6b5986072fdf4021ca247c), [`1264e71`](https://github.com/LTplus-AG/ifc-lite/commit/1264e71f714ef36e347b658b897e09a22294b3d2), [`79a3e8c`](https://github.com/LTplus-AG/ifc-lite/commit/79a3e8cd0a3998cbb674b7f25457f20f3b355fb8), [`d96b53a`](https://github.com/LTplus-AG/ifc-lite/commit/d96b53a32480683d51c6137f586385e123c93421), [`306b41c`](https://github.com/LTplus-AG/ifc-lite/commit/306b41cb17c43557c416b1d498a68de727fe125c), [`469ec7d`](https://github.com/LTplus-AG/ifc-lite/commit/469ec7d4750c1c47290aa7f6c8ffaba0d929751e), [`8c30d45`](https://github.com/LTplus-AG/ifc-lite/commit/8c30d455cf70cbfb45a83a813d9d3c40e92bcdef), [`0dc2c3a`](https://github.com/LTplus-AG/ifc-lite/commit/0dc2c3a52bf09c7f83ff04af9135a7032ba6ed29), [`e0637f1`](https://github.com/LTplus-AG/ifc-lite/commit/e0637f1d90f1ae8432ca413e386c203449eacb74), [`dcd0ae7`](https://github.com/LTplus-AG/ifc-lite/commit/dcd0ae7a56f177735abe0075a24aa8a246b02974), [`ca88662`](https://github.com/LTplus-AG/ifc-lite/commit/ca886626e182f59d518a3f6a64798ef88041ebca), [`d706d3b`](https://github.com/LTplus-AG/ifc-lite/commit/d706d3b345155c06028a372bc27533fe7e492267), [`40dd89f`](https://github.com/LTplus-AG/ifc-lite/commit/40dd89f534f021f5ebfa6dca0ede28274adf168a)]:
  - @ifc-lite/export@5.0.0
  - @ifc-lite/bcf@5.2.2
  - @ifc-lite/wasm@13.0.0
  - @ifc-lite/geometry@8.3.0
  - @ifc-lite/mcp@0.31.0
  - @ifc-lite/clash@3.0.1
  - @ifc-lite/mutations@4.1.0
  - @ifc-lite/create@6.1.0
  - @ifc-lite/sdk@10.1.0
  - @ifc-lite/georef-check@0.3.0
  - @ifc-lite/parser@11.0.0
  - @ifc-lite/ifcx@4.7.1
  - @ifc-lite/geo@0.2.0
  - @ifc-lite/ai@0.2.2
  - @ifc-lite/flow-nodes@0.12.4
  - @ifc-lite/diff@0.13.3
  - @ifc-lite/viewer-core@0.2.30
  - @ifc-lite/rules@0.8.2
  - @ifc-lite/ids@3.5.1
  - @ifc-lite/ids-authoring@0.3.6
  - @ifc-lite/query@2.5.6
  - @ifc-lite/site-context@0.1.1

## 0.46.0

### Minor Changes

- [#10388](https://github.com/LTplus-AG/ifc-lite/pull/10388) [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d) Thanks [@louistrue](https://github.com/louistrue)! - Export a model's buildings as CityJSON 2.0 or CityJSONSeq, the first GIS-native export. Each `IfcBuilding` becomes a `Building` (an `IfcBuilding` decomposing another becomes a `BuildingPart`). It gets an LoD0 footprint, the exact outline of its elements' vertical projection, and an LoD1 block extruded from it, a closed `Solid` with ground, roof and wall semantics. Storeys become `BuildingStorey`, spaces `BuildingRoom`, and elements `BuildingConstructiveElement`, `BuildingInstallation` or `BuildingFurniture`; rooms and elements carry their IFC body geometry at LoD3. Attributes carry `GlobalId`, `Name`, the IFC class, common property sets, `measuredHeight`, `yearOfConstruction`, and Swiss `EGID` / `EGRID` identifiers when a property set holds them.
  
  With one `IfcMapConversion` to an EPSG-named `IfcProjectedCRS`, coordinates are written in that CRS through the full conversion (offsets, rotation, scale, IFC4X3 per-axis factors), and `metadata.referenceSystem` names it. Otherwise the model is written in local metres with a warning and no reference system. Vertices are integers on a millimetre grid by default. A model without an `IfcBuilding` is refused with `CITYJSON_REFUSED:`.
  
  All lengths (coordinates, `measuredHeight`, storey `Elevation`) are in the output CRS's unit. Same-named property sets on one object are merged, with a warning on a conflicting property. A footprint ring that touches itself is split into valid rings instead of dropped. A millimetre project with a metre map unit and no `IfcMapConversion.Scale` stays local, and the warning (shared with the LandXML terrain export) names both units and the `Scale` to set.
  
  The writer ships in the separate export payload (`@ifc-lite/wasm/rhino`, loaded on first use like the Rhino scene builder), so the default engine wasm does not grow. The whole document is built in memory; very large models (around 10 million triangles) will not export.
  
  New: `exportCityJson(bytes, { scale, elementGeometry, sequence })` in `@ifc-lite/geometry` and on `@ifc-lite/wasm/rhino`, `CITYJSON_REFUSED`, `cityJsonRefusalReason`, the `CityJsonExport` and `CityJsonExportOptions` types, and `ifc-lite export --format cityjson|cityjsonseq [--scale STEP] [--blocks-only]`.

- [#9774](https://github.com/LTplus-AG/ifc-lite/pull/9774) [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32) Thanks [@louistrue](https://github.com/louistrue)! - Derive a structural analysis model from the physical one ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). Beams, columns and members become curve members on their axis; slabs and walls become surface members on their mid-plane; member ends within a tolerance (default 0.05 m) share a node; a free member end moves along its own axis to meet another member's axis within a reach (default half that member's section plus the tolerance), and a member met in its interior is split, so beam-column joints on centroid axes become shared nodes; the report lists every moved end and every free end; footings and piles carry supports, or the nodes at the lowest level of the whole load-bearing structure do when no footing exists, flagged as guessed. Every member and node is linked to its physical element with `IfcRelAssignsToProduct`, and elements that already have a structural counterpart are skipped, so a second run writes nothing. `@ifc-lite/create` exports the three steps (`readStructuralDerivationFacts`, `planStructuralDerivation`, `applyStructuralDerivation`); `bim.store.planStructuralDerivation` and `bim.store.deriveStructuralAnalysisModel` are wired in the headless backend (`ifc-lite eval` and `run` scripts); the CLI adds `ifc-lite derive-structural`. A model that already has an analysis model is refused unless `whenAnalysisModelExists: 'add'` (CLI `--analysis-model-exists add`) derives the missing members into a new one. The plan carries that refusal (`plan.refusal`), so a caller can report it before applying. Apply checks the whole plan before its first write and writes in one atomic edit, so a refused plan writes nothing. Works on IFC2X3, IFC4 and IFC4X3. `@ifc-lite/parser` exports `effectiveStructuralView(store, view)`, the one adapter from an editable overlay to the structural read model, now shared by the viewer and the derivation. It also exports `effectiveStoreyResolver(store, context)`, which resolves the storeys of many products under one set of session edits without rebuilding the edited parent maps per product.

- [#9027](https://github.com/LTplus-AG/ifc-lite/pull/9027) [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5) Thanks [@louistrue](https://github.com/louistrue)! - GLB export can name element nodes by `GlobalId` ([#9011](https://github.com/LTplus-AG/ifc-lite/issues/9011)). With the new opt-in option, each IFC element becomes one node directly under the scene, named by its `GlobalId`, with that element's mesh parts as its children. A window's frame and glass, or a layered wall, are then one named node instead of several unrelated siblings, so tools that identify objects by node name (as IfcConvert's `--use-element-guids` output allows) can map a picked or loaded object back to its element. Each element node carries a copy of the scene root's translation and site rotation, so every part lands exactly where it does without the option, and geometry, accessors, materials and the binary chunk are unchanged. An element without a usable `GlobalId` keeps its own node, unnamed.
  
  The option is off by default, and output without it is unchanged. Turn it on with `ifc-lite export model.ifc --format glb --name-by-global-id --out model.glb`, the new trailing `nameByGlobalId` parameter of `GeometryProcessor.exportGlb`, the new wasm method `exportGlbNamedByGlobalId` (same parameters as `exportGlb`, whose signature is unchanged), or `GltfOptions::with_name_by_global_id(true)` in Rust. It applies to the in-memory GLB, the bounded large-model GLB and the multi-buffer `.gltf` alike.
  
  The glTF guide's metadata example no longer shows a node `name`: before this option, exported nodes never carried one.

- [#10116](https://github.com/LTplus-AG/ifc-lite/pull/10116) [`ecaaed7`](https://github.com/LTplus-AG/ifc-lite/commit/ecaaed785ff78e3ee65ea6640dd0538032560714) Thanks [@louistrue](https://github.com/louistrue)! - Expose storey-add planning, top constraints and copy-to-storeys through MCP and CLI, with canonical plan details, persisted constraints and per-floor copy notices.

- [#9482](https://github.com/LTplus-AG/ifc-lite/pull/9482) [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b) Thanks [@louistrue](https://github.com/louistrue)! - Export Rhino .3dm from the CLI (`--format 3dm`) and MCP (`export_3dm`). The scene builder ships as the separate `@ifc-lite/wasm/rhino` payload, loaded by `@ifc-lite/geometry`'s `exportRhinoScene` on first use, so the default engine wasm does not grow.

- [#9356](https://github.com/LTplus-AG/ifc-lite/pull/9356) [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5) Thanks [@louistrue](https://github.com/louistrue)! - Roofs by footprint ([#9296](https://github.com/LTplus-AG/ifc-lite/issues/9296)). `addRoofToStore` and `bim.store.addRoof` take `EdgeSlopes` (radians, one per footprint edge; 0 is a gable end) and `Overhang` (metres) on the rectangle and polygon forms. A hip, gable, mono-pitch, L-, T- or U-shaped roof is built from a weighted straight skeleton of the footprint: one `IfcRoof` with a plumb-cut solid per plane and its `HIP_ROOF`, `GABLE_ROOF`, `SHED_ROOF` or `FREEFORM` type. Each sloped edge is a pivot line at the base height. Footprints that are neither convex nor rectilinear are refused with a reason, as are slopes over 85° and overhangs that cross the eaves. The definition is recorded as `IfcLite_RoofFootprint`, and the planes report `Qto_RoofBaseQuantities`. New: `editFootprintRoofInStore` (`bim.store.editRoof`) changes one edge's slope, all slopes, the overhang or the thickness and rebuilds the planes as one atomic, undoable edit. The flat rectangle and polygon forms are unchanged.
  
  Angles are radians. Values above π/2 receive a degree-conversion hint; smaller numbers intended as degrees cannot be distinguished from radians.

- [#10480](https://github.com/LTplus-AG/ifc-lite/pull/10480) [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be) Thanks [@louistrue](https://github.com/louistrue)! - The site context's `buildings` layer: neighbouring swissBUILDINGS3D buildings around the site, read through `@ifc-lite/tiles3d`'s swisstopo preset (injectable `reader`, `fetch` and `cache` under the new `buildings` option), converted to the site frame, wound outward with flat normals, and split into `roof` and `wall` parts (`SiteContextMesh.parts`). Each building is an `IfcBuilding` feature with attributes in `IfcLite_SiteContextBuilding` (`BUILDING_SET`); the model's own building is marked `subject: true` by EGID or footprint overlap (`SUBJECT_MIN_OVERLAP`). Ids are unique (`building:egid:<EGID>`, with `:uuid:<UUID>` added where the tiles split one building into several objects), every object of the subject is marked and kept past the caps, and the height check covers the kept buildings only. Whole buildings touching the site are kept, capped with reported truncation. The GLB carries parts, the subject flag and layer provenance as optional format-1 extras, so older files still decode. `summarizeSiteContext` reports buildings. CLI: `--layers terrain,parcel,buildings`, `--subject-egid`, `--tile-requests`, a subject footprint from the model's element placements, an on-disk tile cache, and buildings in the JSON summary. The document states what H0 is (`originHeight`: the terrain height at the centre, or `null` with the reason when no terrain was read; H0 is then 0 as a frame offset), also in the GLB and the summary. The CLI's subject footprint for a model in another CRS (e.g. UTM) converts every corner to EPSG:2056 instead of adding offsets at the converted origin.

- [#10480](https://github.com/LTplus-AG/ifc-lite/pull/10480) [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be) Thanks [@louistrue](https://github.com/louistrue)! - New `@ifc-lite/site-context`: swissALTI3D terrain and the cadastral parcel around a georeferenced Swiss site as one document in a local frame stated in EPSG:2056 / EPSG:5728 (`buildSiteContext`), written and read back exactly as a self-describing GLB (`encodeSiteContextGlb` / `decodeSiteContextGlb`), with attribution, issues and completeness per layer. New CLI command `ifc-lite site-context <model.ifc> --radius M --out context.glb [--json]` takes the centre from the model's map conversion (or `--centre E,N` / `--egrid CH…`), caches responses on disk and supports `--offline`. Every request goes through `swisstopoOnlyFetch` (also exported with `isAllowedSwisstopoUrl`, `SiteContextHostRefused` and `SWISSTOPO_HOSTS`): only swisstopo hosts, https, no redirects. A map unit that reads as metres is reported as assumed, because an unreadable `MapUnit` reads the same.

- [#9121](https://github.com/LTplus-AG/ifc-lite/pull/9121) [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f) Thanks [@louistrue](https://github.com/louistrue)! - Storey authoring from the CLI and scripts ([#9025](https://github.com/LTplus-AG/ifc-lite/issues/9025), follow-up to [#9013](https://github.com/LTplus-AG/ifc-lite/issues/9013)). `ifc-lite storey <file> list|add|rename|edit|delete` lists storeys, adds them with the neighbours' naming and spacing, re-levels them (`--elevation` or `--floor-height`), and deletes them (`--move-to` or `--delete-contents`), with `--dry-run` and `--json`. It runs the same `bim.store` path as the viewer and MCP, so geometry follows storeys and every refusal is reported before anything is written. `bim.store.suggestStorey` exposes the neighbour-based defaults, and MCP `storey_add` now uses it. Scripts in the viewer's sandbox get the storey methods, typed in the generated `bim` globals, and the assistant's store method list includes them.

- [#9922](https://github.com/LTplus-AG/ifc-lite/pull/9922) [`b117518`](https://github.com/LTplus-AG/ifc-lite/commit/b117518c6af79ccf8d06bbe0feee4c15d53b6075) Thanks [@louistrue](https://github.com/louistrue)! - Add a read-only structural command with JSON analysis records, applied loads and physical links, and document structural workflows and coverage.

- [#9773](https://github.com/LTplus-AG/ifc-lite/pull/9773) [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate` reports where the physical model and the structural analysis model in one file disagree ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)), as warnings naming each entity by express id and `GlobalId`: a load-bearing beam, column, member, slab, wall, footing or pile with no structural item assigned (`structural-unlinked-element`; validate lists the first 50 and counts the rest in one summary), a structural member or connection with no physical element (`structural-unlinked-item`), and a curve member on a slab or wall or a surface member on a beam, column or member (`structural-class-mismatch`). `ValidationIssue` gains optional `globalId` and `targetGlobalId`. `@ifc-lite/parser` exports the checks as `structuralConsistencyIssues(store, options)`, which returns every finding uncapped. An element whose `LoadBearing` is missing or not a boolean counts as load bearing unless `unsetLoadBearing: false`.

- [#9930](https://github.com/LTplus-AG/ifc-lite/pull/9930) [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4) Thanks [@louistrue](https://github.com/louistrue)! - Two more structural model checks ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)). `structural-unconnected-member` reports a structural member with no `IfcRelConnectsStructuralMember`, in a file where other members are connected; `ifc-lite validate` now lists it too. `structural-axis-drift` reports a curve member whose end lies more than `axisDriftTolerance` (default 0.05 m, `DEFAULT_AXIS_DRIFT_TOLERANCE`) off the axis of the physical element it is assigned to, with the `distance` in metres. It runs when `structuralConsistencyIssues(store, { physicalAxes })` is given each element's axis; `@ifc-lite/create` reads them with `structuralPhysicalAxes(store)`, by the structural derivation's rules.

- [#9430](https://github.com/LTplus-AG/ifc-lite/pull/9430) [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec) Thanks [@louistrue](https://github.com/louistrue)! - Include model-qualified matched objects in rule coverage so object quality gates count federated models without conflating equal GlobalIds.
  
  Keep clash findings for distinct objects whose exporter repeated a GlobalId, while preserving self-pair suppression for geometry parts sharing the same source object reference.
  
  Breaking change: clash IDs involving repeated GlobalIds now include entity references to distinguish those objects. Comparisons against runs saved with the previous IDs may report resolved and added findings; establish a new baseline after upgrading. Ordinary identifiers retain their previous IDs; reserved-prefix and whitespace-containing keys, model IDs and rule IDs are escaped to prevent collisions.
  
  Tag and escape ambiguous identities so literal keys cannot collide with reference-qualified keys. Repeated-key endpoints carry `keyAmbiguous`; review decisions and element-pair exclusions distinguish their entity references, and portable analysis runs preserve and validate that marker. Decisions for ambiguous objects require renewal if their references are renumbered. `clashElementIdentity` exposes the same decision key to integrations.
  
  The SDK review adapter uses these keys for finding lineages and revision comparison. SDK consumers must also establish a new clash baseline after upgrading; the SDK release is major for this behavior change.
  
  CLI JSON, MCP clash rows, and sandbox `bim.clash` results also expose the changed IDs. Their releases carry the same compatibility migration (major for sandbox; minor for the pre-1.0 CLI and MCP packages). Re-establish baselines and stored ID-based references after upgrading these integrations.
  
  The viewer also declares a major release: saved element-pair exclusions whose keys require escaping (reserved prefix or whitespace) must be renewed using the new identity encoding. Existing repeated-key exclusions likewise require renewed review to avoid transferring decisions between distinct objects.

### Patch Changes

- [#9406](https://github.com/LTplus-AG/ifc-lite/pull/9406) [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b) Thanks [@louistrue](https://github.com/louistrue)! - Join coincident wall-chain endpoints automatically, carry grid-bound products when their grid moves, and enable native edge alignment in the headless CLI.
  
  Keep implicit wall joins best-effort: refused joins leave the wall added and report notices on the returned SDK entity reference. Explicit joins still refuse atomically.
  
  Share finite schema-name snapshots while indexing wall endpoints and reading a wall, and reuse the creation anchor for implicit joins to reduce cold overhead when no walls join.
  
  Discover implicit wall joins through a session endpoint index rather than rereading every wall for each addition. Commit index additions with their owning SDK/viewer transaction and invalidate on other model edits.
  
  When sliding a joined wall, extend or trim neighbours on their existing axes instead of rotating them. Recompute end cuts against the moved face; refuse parallel, non-finite, collapsed or reversed intersections atomically with an explanatory error. Rotations retain their existing corner carry.
  
  Maintain wall endpoints during public raw creation so the first ordinary wall addition does not rescan a raw-authored session. Incomplete geometry and intervening edits invalidate the cache.

- [#9246](https://github.com/LTplus-AG/ifc-lite/pull/9246) [`46f0026`](https://github.com/LTplus-AG/ifc-lite/commit/46f0026937c3f3274ed3e4954ea9feac3b5c3ee2) Thanks [@dependabot](https://github.com/apps/dependabot)! - Refresh bundled third-party notices to match the locked Cargo dependency closure and preserve the corresponding upstream licence texts.

- [#9832](https://github.com/LTplus-AG/ifc-lite/pull/9832) [`25d868a`](https://github.com/LTplus-AG/ifc-lite/commit/25d868a507f3d582fcfbdab2bf879a3025bbfd26) Thanks [@louistrue](https://github.com/louistrue)! - Structural derivation ([#9668](https://github.com/LTplus-AG/ifc-lite/issues/9668)): every member whose axis passes through a joint is split there, not only the one a free end met, so beams crossing at a column both end on its node; a member running along the joining one is not split. Apply refuses a hand-edited plan whose member starts and ends on the same node, or whose end points are not its nodes' positions, and writes nothing. `ifc-lite derive-structural` can report more curve members than before on models with crossing beams.

- [#8912](https://github.com/LTplus-AG/ifc-lite/pull/8912) [`eb08c09`](https://github.com/LTplus-AG/ifc-lite/commit/eb08c09ac7aeabaa06a09c916c957f979a57cecf) Thanks [@louistrue](https://github.com/louistrue)! - Avoid the Node 24 V8 WASM code-reclamation crash during retained exports by disabling code GC in the short-lived export process. Contain retained OBJ export crashes in a child process and publish staged output only after successful termination. Report process failures with their signal or exit code while preserving existing destination files.

- [#9540](https://github.com/LTplus-AG/ifc-lite/pull/9540) [`94ca2db`](https://github.com/LTplus-AG/ifc-lite/commit/94ca2db4d6a13771a837cc9d342729ca9cfaefc6) Thanks [@louistrue](https://github.com/louistrue)! - When saving a Flow review checkpoint encounters a legacy lock file, explain that an older writer left it, require upgrading all writers sharing the directory together, and instruct users to stop and verify all writers before manually removing only that lock file. Preserve unrelated write errors and leave the legacy lock untouched.
  
  Unrecognized lock directories (including future owner formats or unrelated entries) get separate preservation and inspection guidance, never the legacy-file removal instructions.

- [#10518](https://github.com/LTplus-AG/ifc-lite/pull/10518) [`165704a`](https://github.com/LTplus-AG/ifc-lite/commit/165704a9df87ab035dddc88b75b028da067c6308) Thanks [@louistrue](https://github.com/louistrue)! - Carry physical through-openings, including plan-box profiles extruded in the wall plane, into derived analytical surface members, reporting unsupported openings in the plan. Support validated inner face bounds through the surface member builder's Openings parameter.
  
  Keep rejected openings separate from skipped physical elements in report counts, CLI output and viewer review. Accept opening standard cases, respect derive tolerance at the true plate faces, and exclude carried holes when checking member contact.

- [#9883](https://github.com/LTplus-AG/ifc-lite/pull/9883) [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2) Thanks [@louistrue](https://github.com/louistrue)! - Rhino .3dm export stamps the layers that stand for the project and the spatial structure (site, building, storey) with `IFC::GlobalId` and `IFC::Class` layer user text, and storeys with `IFC::Elevation` in metres, so a reader can rebuild the IFC spatial tree from the layer table. `RhinoLayer` in the scene manifest gains a required `userStrings` field, which `writeRhino3dm` writes with `Layer.setUserString`.

- [#9423](https://github.com/LTplus-AG/ifc-lite/pull/9423) [`e885a5e`](https://github.com/LTplus-AG/ifc-lite/commit/e885a5e05e4f72048077c0f47245bd8b02627c26) Thanks [@louistrue](https://github.com/louistrue)! - Compute generated room areas inside joined wall faces and keep their outlines and quantities with moved boundaries in one undo operation. Derive door, window, grid column, stair and curtain wall base quantities; read opening schedule dimensions from OverallWidth and OverallHeight when quantities are absent.
  
  Retain custom room detection settings across reopen, pair gross and net perimeters with their respective areas, reject unsupported quantity derivations, and measure mesh wall thickness perpendicular to its live axis. Opening dimension fallback is shared by schedule and export columns.
  
  SDK CSV/JSON exports also fall back to native opening dimensions when quantities are absent, while keeping explicit quantities. Retain an explicitly zero room snap tolerance during boundary updates.
  
  Wall transforms own their atomic draft and return notices when generated rooms must be retained after topology changes. Opening schedules, SDK exports and quantity derivation include StandardCase subtypes.

- [#10354](https://github.com/LTplus-AG/ifc-lite/pull/10354) [`d5c76f8`](https://github.com/LTplus-AG/ifc-lite/commit/d5c76f857247401e6df13703d4dfa702f96fcb6e) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate` caps `structural-unconnected-member` rows at 50 with a count of the rest, as it does for unlinked elements, and now runs the `structural-axis-drift` rule.
- Updated dependencies [[`b64317e`](https://github.com/LTplus-AG/ifc-lite/commit/b64317e8f60788b1c1b2b103a9ee279e41adfca7), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`a6a6331`](https://github.com/LTplus-AG/ifc-lite/commit/a6a63314fa4c5da2696e394c727e57dee461ba66), [`53c9f6c`](https://github.com/LTplus-AG/ifc-lite/commit/53c9f6c7a7e2a163a4ba64278a2cb9701d3a33b2), [`d4b54b4`](https://github.com/LTplus-AG/ifc-lite/commit/d4b54b4a2a71e54a2aaf281db127a5c96507966c), [`6cc7178`](https://github.com/LTplus-AG/ifc-lite/commit/6cc717869ad47c6fe540544a2ac3d5fb85fca8c0), [`449a837`](https://github.com/LTplus-AG/ifc-lite/commit/449a837b9846c5a978493d6f6297955f59607236), [`206e3f5`](https://github.com/LTplus-AG/ifc-lite/commit/206e3f5dcc2aac68e8a4641312bb6debcb2d294b), [`c9dba2f`](https://github.com/LTplus-AG/ifc-lite/commit/c9dba2ff4c2dd4bae8fd8651d50c0f56870b3395), [`b1a6ba7`](https://github.com/LTplus-AG/ifc-lite/commit/b1a6ba7be976b9eb47e9a5587a1016e931fc170b), [`dee6005`](https://github.com/LTplus-AG/ifc-lite/commit/dee60058bb0c8d864c06c3a641afba72acced3a6), [`46f0026`](https://github.com/LTplus-AG/ifc-lite/commit/46f0026937c3f3274ed3e4954ea9feac3b5c3ee2), [`3a8747b`](https://github.com/LTplus-AG/ifc-lite/commit/3a8747b6f6fa9eeef5941c27acae0024cc700b40), [`4cdd5b7`](https://github.com/LTplus-AG/ifc-lite/commit/4cdd5b731a363bda133530ce40614987614fa07d), [`aca42e7`](https://github.com/LTplus-AG/ifc-lite/commit/aca42e7780691e2b6325e77ada6736233a739b1e), [`d0be5a6`](https://github.com/LTplus-AG/ifc-lite/commit/d0be5a6e959e9c8714793ef4e1e5d0c3b6156247), [`94ca2db`](https://github.com/LTplus-AG/ifc-lite/commit/94ca2db4d6a13771a837cc9d342729ca9cfaefc6), [`89c7356`](https://github.com/LTplus-AG/ifc-lite/commit/89c7356f2338a6fda31923a423d547418085688e), [`6cbd92c`](https://github.com/LTplus-AG/ifc-lite/commit/6cbd92c9cd0dc6669c2429c80c9fed354ecee192), [`63a0246`](https://github.com/LTplus-AG/ifc-lite/commit/63a0246ffaebf32c0a5f26a158f0214a87c3b5bc), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`34ea288`](https://github.com/LTplus-AG/ifc-lite/commit/34ea288d47295a7f03dbbc7008a618c9826f73fc), [`6f123aa`](https://github.com/LTplus-AG/ifc-lite/commit/6f123aa059aaf1552f578f0ecabcf108e82a21e2), [`d1c04bb`](https://github.com/LTplus-AG/ifc-lite/commit/d1c04bb65dec24294dacf04f5dbd21dc10c6d64b), [`b792acf`](https://github.com/LTplus-AG/ifc-lite/commit/b792acf540770dad934bc7c96a205428d959f445), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`036a655`](https://github.com/LTplus-AG/ifc-lite/commit/036a655955bfde75720b4fc23e6f667240162d9e), [`e1b78b6`](https://github.com/LTplus-AG/ifc-lite/commit/e1b78b6a4d1eb2aa85a09eefcf26f103f287cb32), [`25d868a`](https://github.com/LTplus-AG/ifc-lite/commit/25d868a507f3d582fcfbdab2bf879a3025bbfd26), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`e33f11b`](https://github.com/LTplus-AG/ifc-lite/commit/e33f11b6dc49f869f016ee2fb31215772ae2eef9), [`b085c65`](https://github.com/LTplus-AG/ifc-lite/commit/b085c65b50c4355e5d0db202f4f486f5703b48c9), [`0121719`](https://github.com/LTplus-AG/ifc-lite/commit/0121719da77ba42a813fbda4e1bf9f4ec281564c), [`a3f3704`](https://github.com/LTplus-AG/ifc-lite/commit/a3f37041083ce2441d5bc38bdf55b6baaf22c84f), [`9a9b5b0`](https://github.com/LTplus-AG/ifc-lite/commit/9a9b5b035326bd70c0421588bf4a9a5db8d47323), [`9505c27`](https://github.com/LTplus-AG/ifc-lite/commit/9505c2734a8061b62277f034a1bb87ba822a025f), [`358d4bf`](https://github.com/LTplus-AG/ifc-lite/commit/358d4bf05c9a723b169fb93b250c59f7366f0ea9), [`41a22de`](https://github.com/LTplus-AG/ifc-lite/commit/41a22de54b9e0a44340b7de08cfe878511bc7acd), [`7449ade`](https://github.com/LTplus-AG/ifc-lite/commit/7449ade0e8ea5f9d336bb173df4fb68281348ce0), [`74c9c09`](https://github.com/LTplus-AG/ifc-lite/commit/74c9c09a7f98abb8fdc87755d26e2c469d04781a), [`7a98150`](https://github.com/LTplus-AG/ifc-lite/commit/7a98150d8512c300595606bfaad2c71fe17cad56), [`a3fc186`](https://github.com/LTplus-AG/ifc-lite/commit/a3fc1869c457a2262033cb42f72a5157f173fe49), [`26ffc5e`](https://github.com/LTplus-AG/ifc-lite/commit/26ffc5e1d926193843c7d052285cf2fbb188cd54), [`94dc7b6`](https://github.com/LTplus-AG/ifc-lite/commit/94dc7b6920513087abc48e573884ec9e02c523a4), [`e15f582`](https://github.com/LTplus-AG/ifc-lite/commit/e15f5824cb0747471e0f2dc15c16ef47972fcb89), [`f78f7e0`](https://github.com/LTplus-AG/ifc-lite/commit/f78f7e0b7a346981030ad5a1d7b7c951fb0e1c27), [`28d08de`](https://github.com/LTplus-AG/ifc-lite/commit/28d08de68add73c94d99f57879cd3e1f0c2827b3), [`c8fb366`](https://github.com/LTplus-AG/ifc-lite/commit/c8fb36659a84574f83240abaa2e61dfe967fdaa3), [`575b0c3`](https://github.com/LTplus-AG/ifc-lite/commit/575b0c34f4175b257d21ec69beae02fd0a7e610a), [`428b14c`](https://github.com/LTplus-AG/ifc-lite/commit/428b14cbc58781b065e647076bc420f2c0ed8b27), [`42254b8`](https://github.com/LTplus-AG/ifc-lite/commit/42254b8676dda36be70b678924744b97f91c9ee8), [`05c5553`](https://github.com/LTplus-AG/ifc-lite/commit/05c55534daaad7d96265e7cfc5fa246f81aa8b73), [`0d85a69`](https://github.com/LTplus-AG/ifc-lite/commit/0d85a693a5245da8f05a7e257fa44de94158f2c5), [`6a109eb`](https://github.com/LTplus-AG/ifc-lite/commit/6a109eb861a66aafec75b544320e64f2ad246167), [`dfe517f`](https://github.com/LTplus-AG/ifc-lite/commit/dfe517f05880005f4865f784c5b9b38feebf0705), [`fc03027`](https://github.com/LTplus-AG/ifc-lite/commit/fc0302759de14482ad4cfa1a4c6d68666d296b49), [`23c730d`](https://github.com/LTplus-AG/ifc-lite/commit/23c730d90bc545dc9c5bfe083bceaf63d56eafe7), [`d23dc72`](https://github.com/LTplus-AG/ifc-lite/commit/d23dc7247717cda9a2cd357ab052a7fa742d3ddd), [`e53841c`](https://github.com/LTplus-AG/ifc-lite/commit/e53841cc077c8567f3869a508459817c04ffbce7), [`23f2f05`](https://github.com/LTplus-AG/ifc-lite/commit/23f2f0562aa2c60d7114769b39431d73d5661f02), [`055ca50`](https://github.com/LTplus-AG/ifc-lite/commit/055ca50e382e00b6fdda6e82ad13b70b85692fc0), [`d9bf99e`](https://github.com/LTplus-AG/ifc-lite/commit/d9bf99efb34c77cf9f2dab2c1d42d91dc62f1a85), [`41b84b0`](https://github.com/LTplus-AG/ifc-lite/commit/41b84b0e834b0fe52b5fa9f85ec739e20270f50a), [`07c3fd7`](https://github.com/LTplus-AG/ifc-lite/commit/07c3fd73b4b46e144ba477109e442d4686e090c4), [`6c8cdee`](https://github.com/LTplus-AG/ifc-lite/commit/6c8cdee71b36d120f17bbb2907715695f4952ff8), [`22777ff`](https://github.com/LTplus-AG/ifc-lite/commit/22777ff1da1b15770b42f890d0e1abb587e5a62d), [`5558939`](https://github.com/LTplus-AG/ifc-lite/commit/55589392fb1f67b89f79283996668eebcb867bb3), [`354a85d`](https://github.com/LTplus-AG/ifc-lite/commit/354a85d6cf4182c874bbd302bb6329dbf31f70ca), [`3b677d4`](https://github.com/LTplus-AG/ifc-lite/commit/3b677d4613b21c0d5ca2d07c5e5dd96c24a176bb), [`d3ae509`](https://github.com/LTplus-AG/ifc-lite/commit/d3ae509dee0051a686a6ec216c18c68d3e8659fa), [`dc3f936`](https://github.com/LTplus-AG/ifc-lite/commit/dc3f936c51cd990838399df9557fe1b20e6c5833), [`ecaaed7`](https://github.com/LTplus-AG/ifc-lite/commit/ecaaed785ff78e3ee65ea6640dd0538032560714), [`6ec3730`](https://github.com/LTplus-AG/ifc-lite/commit/6ec373081daff0b0455a596e0c3d49c6058bb331), [`0121719`](https://github.com/LTplus-AG/ifc-lite/commit/0121719da77ba42a813fbda4e1bf9f4ec281564c), [`ee3786b`](https://github.com/LTplus-AG/ifc-lite/commit/ee3786b45a038e2ad727879eb47bb13aad1022b2), [`5b881f3`](https://github.com/LTplus-AG/ifc-lite/commit/5b881f35e0dee96e34aaa6a47c260c90d4c29b31), [`dded228`](https://github.com/LTplus-AG/ifc-lite/commit/dded228fd11fa6a7c514be1f6525f9b3906a0a7c), [`cc09e65`](https://github.com/LTplus-AG/ifc-lite/commit/cc09e65d6c747b100bc48239f22ebe14c3327b00), [`f6d9905`](https://github.com/LTplus-AG/ifc-lite/commit/f6d9905e0b7b1f94ae467e57c3b9b53b8baf3637), [`a1a7d46`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7d46abf4b1c795c735a8d211503ae0f0c6486), [`6b14db9`](https://github.com/LTplus-AG/ifc-lite/commit/6b14db99d3404cc12088f629bda6c4e6e1b5df6a), [`b59fe4a`](https://github.com/LTplus-AG/ifc-lite/commit/b59fe4a9e87bff5a2c84e466ac0a978604082dd0), [`cde9160`](https://github.com/LTplus-AG/ifc-lite/commit/cde9160046c5c91437d4865c70a51b64fda5f12b), [`5a505d8`](https://github.com/LTplus-AG/ifc-lite/commit/5a505d8580cff60b8eddc7b7f3975bf66c80283e), [`9a8ef4c`](https://github.com/LTplus-AG/ifc-lite/commit/9a8ef4c2412c926c16beaae7b2b8be387bd25cc6), [`d315fd3`](https://github.com/LTplus-AG/ifc-lite/commit/d315fd340c41a18090b68cc856234765a88b7cbd), [`11c5359`](https://github.com/LTplus-AG/ifc-lite/commit/11c53595dab256d758e8c3af8c944c3c01279be8), [`13ab690`](https://github.com/LTplus-AG/ifc-lite/commit/13ab690f111eeebe7dd2ac28a944feadc98fd5c4), [`165704a`](https://github.com/LTplus-AG/ifc-lite/commit/165704a9df87ab035dddc88b75b028da067c6308), [`d6729e3`](https://github.com/LTplus-AG/ifc-lite/commit/d6729e3cf2e9b5fd3bafc8a15371e9eb4f3ad968), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`32beee3`](https://github.com/LTplus-AG/ifc-lite/commit/32beee3664f839e5a629d0c1428596cffe1f2baa), [`5af1f4b`](https://github.com/LTplus-AG/ifc-lite/commit/5af1f4bd53d22d354bc5a01fcae14231c83b83a5), [`235d679`](https://github.com/LTplus-AG/ifc-lite/commit/235d67987352f8aeceea1fb4eefebca0aec2bca5), [`cd4af81`](https://github.com/LTplus-AG/ifc-lite/commit/cd4af8155f5b42ed8e4710d3c0846a2b7326c252), [`1cf1510`](https://github.com/LTplus-AG/ifc-lite/commit/1cf15109f8085a0b807989f4aaae5041233769cd), [`71b590a`](https://github.com/LTplus-AG/ifc-lite/commit/71b590aaed61180398e55155663215164cbde1e3), [`8ec8262`](https://github.com/LTplus-AG/ifc-lite/commit/8ec82628d0563497ee09aba60a0f961c66c241d6), [`3568c01`](https://github.com/LTplus-AG/ifc-lite/commit/3568c01859e37b7aaac3e081b9951d46353a7815), [`942d565`](https://github.com/LTplus-AG/ifc-lite/commit/942d56555fdaf0c0572708516f202df76a0fb6b2), [`d137af4`](https://github.com/LTplus-AG/ifc-lite/commit/d137af41a4fc4e623a50e365fa89ceb0cac0235b), [`51c2a82`](https://github.com/LTplus-AG/ifc-lite/commit/51c2a823c7aab6ce8d8be44257f09c6f0d6f7212), [`281bd10`](https://github.com/LTplus-AG/ifc-lite/commit/281bd10fb6b687f342c2bff3561e81f3b595ed8b), [`3fd7a97`](https://github.com/LTplus-AG/ifc-lite/commit/3fd7a971ee651fffec45421bac3bcf1106d231cf), [`14de48e`](https://github.com/LTplus-AG/ifc-lite/commit/14de48e75922802a99fed061e475e6848d1359b5), [`646946f`](https://github.com/LTplus-AG/ifc-lite/commit/646946f3c1594bf126c29ee2c59d24759304daf5), [`8011ae0`](https://github.com/LTplus-AG/ifc-lite/commit/8011ae0486553f9cda0e605d3354b620ff887237), [`a5504d1`](https://github.com/LTplus-AG/ifc-lite/commit/a5504d1647ae1799b302a2555e7051cb988689ea), [`d8fbc55`](https://github.com/LTplus-AG/ifc-lite/commit/d8fbc550f6d8030ba61663d058fe02063291801a), [`12036e2`](https://github.com/LTplus-AG/ifc-lite/commit/12036e25f9cb157290020131156027751566958f), [`f549c19`](https://github.com/LTplus-AG/ifc-lite/commit/f549c1931835922b866b9a32f095f10af8376b9a), [`019d9b2`](https://github.com/LTplus-AG/ifc-lite/commit/019d9b2e398d0172c44f07a391918ae26708b1cf), [`353d056`](https://github.com/LTplus-AG/ifc-lite/commit/353d0569469242c92b709c7ee21a10d3de342e4b), [`67519f8`](https://github.com/LTplus-AG/ifc-lite/commit/67519f89ef51b53ae6bd1677bec9fd0ef29773f4), [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be), [`059dbfa`](https://github.com/LTplus-AG/ifc-lite/commit/059dbfaa246b52415b1a284b6ee282365207d7be), [`f31ebfe`](https://github.com/LTplus-AG/ifc-lite/commit/f31ebfed250944df593761201b6809d04ca43c8b), [`77e8dab`](https://github.com/LTplus-AG/ifc-lite/commit/77e8dabc11c8e001b6822d95a19ee4afefa33308), [`efbe5f0`](https://github.com/LTplus-AG/ifc-lite/commit/efbe5f0178ff432df384bf045fa561267fc9cfb1), [`067829c`](https://github.com/LTplus-AG/ifc-lite/commit/067829cb713fe5eea47e89ed9341ed7db768f180), [`53730fd`](https://github.com/LTplus-AG/ifc-lite/commit/53730fdab891c3463e18680f4a84f0c5674a25b0), [`99e0b87`](https://github.com/LTplus-AG/ifc-lite/commit/99e0b874ac286aa0c9b4f9a27aa2adea32e6465c), [`baf4bdd`](https://github.com/LTplus-AG/ifc-lite/commit/baf4bdd632727134c1b694bdee8f9e8d2e3b0d2f), [`94b6c80`](https://github.com/LTplus-AG/ifc-lite/commit/94b6c808d4e623af8ff1c16451f65d1ff0f0108b), [`be383fb`](https://github.com/LTplus-AG/ifc-lite/commit/be383fb9d2a91abfc90882dcafdff24ab63179a0), [`a7552b1`](https://github.com/LTplus-AG/ifc-lite/commit/a7552b1dc1b0f699e69a1464824ee65d9915219e), [`91e8816`](https://github.com/LTplus-AG/ifc-lite/commit/91e88161834bebb81d71daef3c5d1b6d28862d8b), [`a166ae0`](https://github.com/LTplus-AG/ifc-lite/commit/a166ae0372029c365bcbbef639f80871a9ec5b69), [`b8a6eb2`](https://github.com/LTplus-AG/ifc-lite/commit/b8a6eb271d723d30895d10b99715dc2b2dd50924), [`f7c35e3`](https://github.com/LTplus-AG/ifc-lite/commit/f7c35e31174a16d997fd5363e678b5859ff1926f), [`8eed486`](https://github.com/LTplus-AG/ifc-lite/commit/8eed4868e31bdb5f376373f405a94f20f4238229), [`02d151e`](https://github.com/LTplus-AG/ifc-lite/commit/02d151ec5117d5c484f7d4171284b720c4401e52), [`180c3f9`](https://github.com/LTplus-AG/ifc-lite/commit/180c3f9d7f132a7a23f1980b17a124c8c47724f3), [`d02a0a0`](https://github.com/LTplus-AG/ifc-lite/commit/d02a0a014ceba83c105c1b3d8281f99b1f75d836), [`3909896`](https://github.com/LTplus-AG/ifc-lite/commit/390989671617e681fbd650ca0b2fc0e2d381337f), [`46c2836`](https://github.com/LTplus-AG/ifc-lite/commit/46c2836224d8bcbaec3080fd06cb34a1208b1d4a), [`8ac4b63`](https://github.com/LTplus-AG/ifc-lite/commit/8ac4b630e17e53b892c144d27f1da9a7c93f70e1), [`6ed9cf3`](https://github.com/LTplus-AG/ifc-lite/commit/6ed9cf34f592342b2fd4f62e59fcd2754019256b), [`ee11e04`](https://github.com/LTplus-AG/ifc-lite/commit/ee11e04a06be16ea819ca421bb0f1c6ef55e03c4), [`edb8173`](https://github.com/LTplus-AG/ifc-lite/commit/edb8173bdf50262ae99376294dc6034cc486077a), [`1ec41c0`](https://github.com/LTplus-AG/ifc-lite/commit/1ec41c05b5e3a6d4f23ac7805aa8823d16d0a643), [`23dbe53`](https://github.com/LTplus-AG/ifc-lite/commit/23dbe53840ef02091a53afe2b2bd0e5a131a9770), [`539aa5b`](https://github.com/LTplus-AG/ifc-lite/commit/539aa5b5030d7b8fca70ef183633f93941ae80c8), [`644894b`](https://github.com/LTplus-AG/ifc-lite/commit/644894bf2b43ec77ecd831906202af25a0602dc9), [`99340ce`](https://github.com/LTplus-AG/ifc-lite/commit/99340cef8f61ef400c62437d51c7c78bd5507799), [`d45ace6`](https://github.com/LTplus-AG/ifc-lite/commit/d45ace6b65a63b2fce1acb6e650e9bc54d8a4bd3), [`3bb5451`](https://github.com/LTplus-AG/ifc-lite/commit/3bb54514c08fa4ee95414687f56ca946c7366a57), [`ef74836`](https://github.com/LTplus-AG/ifc-lite/commit/ef748363a34f40ea69805973372e1476f590218b), [`d136dfb`](https://github.com/LTplus-AG/ifc-lite/commit/d136dfb006619f6c5ad0d0a04abef6bfba66e7ec), [`e885a5e`](https://github.com/LTplus-AG/ifc-lite/commit/e885a5e05e4f72048077c0f47245bd8b02627c26), [`cec09a0`](https://github.com/LTplus-AG/ifc-lite/commit/cec09a0d99e5c098b6c8cb07f3fe10aad9945758), [`9248397`](https://github.com/LTplus-AG/ifc-lite/commit/9248397d96cf61a30142c3c0634a29f8c96cc065), [`3a08e6c`](https://github.com/LTplus-AG/ifc-lite/commit/3a08e6c2ee182a6e45741e7d1773a2e4bdc5b986), [`4877fa5`](https://github.com/LTplus-AG/ifc-lite/commit/4877fa5116e999450190c8bc6ac6b8d0514d17bd), [`a6654c0`](https://github.com/LTplus-AG/ifc-lite/commit/a6654c05850e2a46a12de659aa2b4c581b0d88f7), [`a326e91`](https://github.com/LTplus-AG/ifc-lite/commit/a326e919aeaa416eeeaca15f698eb8117b923a4f), [`16008fa`](https://github.com/LTplus-AG/ifc-lite/commit/16008fa91b391bad93b2b3920b290ac0193a7b50), [`e734ba2`](https://github.com/LTplus-AG/ifc-lite/commit/e734ba2a5b473ec53e3ecff8577ed359f04bb82b), [`b64ba30`](https://github.com/LTplus-AG/ifc-lite/commit/b64ba30c3382bf91c8db11ab3883614f576b8fd0), [`7b15e6b`](https://github.com/LTplus-AG/ifc-lite/commit/7b15e6b08b4529e2ebf422748fb6ba36d47cd196), [`61ada75`](https://github.com/LTplus-AG/ifc-lite/commit/61ada754aaac4adfbacbfd541f63e9b99d34a1c3), [`1ba591b`](https://github.com/LTplus-AG/ifc-lite/commit/1ba591b8b8ca2e232a49c000e285dca154749432), [`ac3bd46`](https://github.com/LTplus-AG/ifc-lite/commit/ac3bd46369194735cee6abc6a304abe967a7c2ea)]:
  - @ifc-lite/create@6.0.0
  - @ifc-lite/export@4.14.0
  - @ifc-lite/mutations@4.0.0
  - @ifc-lite/data@7.0.0
  - @ifc-lite/ids-authoring@0.3.5
  - @ifc-lite/ids@3.5.0
  - @ifc-lite/ifcx@4.7.0
  - @ifc-lite/parser@10.0.0
  - @ifc-lite/rhino3dm@0.2.0
  - @ifc-lite/sdk@10.0.0
  - @ifc-lite/geometry@8.2.0
  - @ifc-lite/mcp@0.30.0
  - @ifc-lite/sandbox@3.0.0
  - @ifc-lite/cache@3.8.0
  - @ifc-lite/wasm@12.3.0
  - @ifc-lite/flow@0.8.0
  - @ifc-lite/geo@0.1.0
  - @ifc-lite/geodata-ch@0.2.0
  - @ifc-lite/ai@0.2.1
  - @ifc-lite/clash@3.0.0
  - @ifc-lite/site-context@0.1.0
  - @ifc-lite/tiles3d@0.2.0
  - @ifc-lite/flow-nodes@0.12.3
  - @ifc-lite/viewer-core@0.2.29
  - @ifc-lite/rules@0.8.1
  - @ifc-lite/query@2.5.5
  - @ifc-lite/semantic@0.2.4
  - @ifc-lite/diff@0.13.2

## 0.45.1

### Patch Changes

- Updated dependencies [[`ec33ac5`](https://github.com/LTplus-AG/ifc-lite/commit/ec33ac54d4f88d535fc0e0fa62b453bf084342a2), [`8eefa8e`](https://github.com/LTplus-AG/ifc-lite/commit/8eefa8ec68c25b595bf3bce92f406b767c3f9f1f)]:
  - @ifc-lite/mcp@0.29.0
  - @ifc-lite/query@2.5.4
  - @ifc-lite/flow-nodes@0.12.2
  - @ifc-lite/sdk@9.6.1

## 0.45.0

### Minor Changes

- [#8382](https://github.com/LTplus-AG/ifc-lite/pull/8382) [`1a8bc00`](https://github.com/LTplus-AG/ifc-lite/commit/1a8bc00ad0d97f053520562a0b86e8961094ffb4) Thanks [@louistrue](https://github.com/louistrue)! - Commands that read an IFC model accept `oci://host/repository[:tag][@sha256:...]` references and pull the model layer from an OCI registry through `@ifc-lite/oci`. Loopback hosts use plain http, every other host https. Credentials come only from `IFC_LITE_OCI_USERNAME`/`IFC_LITE_OCI_PASSWORD` or `IFC_LITE_OCI_TOKEN`; the layer is capped at 1 GiB (`IFC_LITE_OCI_MAX_BYTES`) and verified against its digest. `clash`, `export` and the retained export no longer fall back to re-reading the model path when the parsed store holds no source bytes.

- [#8467](https://github.com/LTplus-AG/ifc-lite/pull/8467) [`b8f45f7`](https://github.com/LTplus-AG/ifc-lite/commit/b8f45f711be0b372427c99dd4616c5547004b4c4) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite oci push` now writes the provisional IFC release profile annotations on the manifest and the layer: `org.buildingsmart.ifc.profile` (`ifc-release/0`) and `org.buildingsmart.ifc.schema` (from the file's `FILE_SCHEMA`). subsoil writes the same keys. They are a working convention, not a buildingSMART standard, and may change. `--annotation` cannot set them.

- [#8414](https://github.com/LTplus-AG/ifc-lite/pull/8414) [`3b063a1`](https://github.com/LTplus-AG/ifc-lite/commit/3b063a106c61c7ebdd4d39a0c2d2976ebf9da94f) Thanks [@louistrue](https://github.com/louistrue)! - New `ifc-lite oci push <oci://host/repository:tag> <model.ifc>` publishes an IFC file to an OCI registry in the layout the ifc-lite viewer publishes: artifact type `application/vnd.ifc-lite.ifc.v1`, the OCI empty config, and one `application/x-step` layer titled with the file name. The file is checked as IFC before any request, an existing tag is refused unless `--overwrite` is passed, `--annotation key=value` adds manifest annotations, and `SOURCE_DATE_EPOCH` makes the manifest reproducible. Credentials come from the same environment variables as `oci://` input. `--json` prints the manifest and layer digests. IFCZIP files are not supported for publishing yet.

- [#8410](https://github.com/LTplus-AG/ifc-lite/pull/8410) [`3cbc311`](https://github.com/LTplus-AG/ifc-lite/commit/3cbc3114e7ce20eb5b9698679187213fac993e19) Thanks [@louistrue](https://github.com/louistrue)! - Retained face sets can now be cut and copied. A Boolean, opening, mirrored or non-uniform copy of an `IfcTriangulatedFaceSet` or `IfcPolygonalFaceSet` stitches a closed solid from its authored triangles, up to 8,192 triangles, and keeps persistent `row(k)` face keys through the cut. An open shell or a larger set refuses `operation_unsupported` there; uncut face sets are unaffected. A retained engine now needs a worker built with the polyhedron capability. The default exact engine and default wasm are unchanged.

- [#8416](https://github.com/LTplus-AG/ifc-lite/pull/8416) [`84d684e`](https://github.com/LTplus-AG/ifc-lite/commit/84d684ee97d29ab58445295f3ae8abb215999659) Thanks [@louistrue](https://github.com/louistrue)! - Retained face sets now publish their `IfcIndexedColourMap` and `IfcIndexedTriangleTextureMap`, also through a cut. A published part carries `palette` (one entry per triangle) and `texture` (source UVs, six per triangle), each taken from the source row its persistent face key names; a new vertex at a cut interpolates its row's authored UVs. The retained viewer splits one mesh per palette colour and textures with exact's V-flipped UVs. A map exact had to repair, an unreadable row, or a texture on an `IfcPolygonalFaceSet` refuses `appearance_unsupported`; nothing publishes as a plain colour in their place. The default exact engine and default wasm are unchanged.

- [#8408](https://github.com/LTplus-AG/ifc-lite/pull/8408) [`37cbaf2`](https://github.com/LTplus-AG/ifc-lite/commit/37cbaf2af4f5ef936379b084d90db33c3321e491) Thanks [@louistrue](https://github.com/louistrue)! - Retained products can now use `IfcTriangulatedFaceSet` and `IfcPolygonalFaceSet` bodies. An uncut face set publishes its authored triangles in full f64 with no kernel call, including open shells, and every triangle carries a persistent face key `row(k)` naming its authored row. Face sets with a texture or indexed colour palette refuse `appearance_unsupported`, and a Boolean, opening or affine copy of a face set still refuses. The default exact engine and default wasm are unchanged.

### Patch Changes

- [#8527](https://github.com/LTplus-AG/ifc-lite/pull/8527) [`a199008`](https://github.com/LTplus-AG/ifc-lite/commit/a1990082d0c3ff5782410faccf41814d6086066a) Thanks [@louistrue](https://github.com/louistrue)! - Record maintainer licence elections and include pinned Emscripten author attribution in the shipped third-party notices.

- [#8553](https://github.com/LTplus-AG/ifc-lite/pull/8553) [`b56274b`](https://github.com/LTplus-AG/ifc-lite/commit/b56274ba60f7a7c4fb7308e30c522bce553e872a) Thanks [@louistrue](https://github.com/louistrue)! - `export --kernel retained` now writes an OBJ or report larger than one JavaScript string. A large model (Holter Tower: 739 MB OBJ, 1.03 GB report) finished its whole run and then failed with `Invalid string length`. The bytes of smaller exports are unchanged.

- [#8370](https://github.com/LTplus-AG/ifc-lite/pull/8370) [`e4c796e`](https://github.com/LTplus-AG/ifc-lite/commit/e4c796e9435c8b67dfb720338eabbce6a6d57e13) Thanks [@louistrue](https://github.com/louistrue)! - Record the maintainer's licence elections for `r-efi` (MIT) and `wide` (Zlib) in the shipped `THIRD_PARTY_NOTICES.txt`.
- Updated dependencies [[`f0d5de0`](https://github.com/LTplus-AG/ifc-lite/commit/f0d5de0aabe911dc42461cc43e48c42065ea4a02), [`fc6eceb`](https://github.com/LTplus-AG/ifc-lite/commit/fc6eceba53a538b826bc05073c2b55bb1a2fef73), [`be22560`](https://github.com/LTplus-AG/ifc-lite/commit/be22560cb4c4c260fb08de8a960990b9f106feee), [`1a3d4a8`](https://github.com/LTplus-AG/ifc-lite/commit/1a3d4a83a79bdad791125eebc64a6a69776c7b42), [`32f8544`](https://github.com/LTplus-AG/ifc-lite/commit/32f8544d1de26a0191d75251313c2d860d910f23), [`b85f83d`](https://github.com/LTplus-AG/ifc-lite/commit/b85f83d63b54a8c9c48094f1892e1f4821f0eaf0), [`36c3379`](https://github.com/LTplus-AG/ifc-lite/commit/36c3379514db92ff58a73cf66bdb7b6399e9bf87), [`2b80af1`](https://github.com/LTplus-AG/ifc-lite/commit/2b80af152da896757b773483275cda569008ef80), [`0684ccc`](https://github.com/LTplus-AG/ifc-lite/commit/0684ccc3fa758b75ef6d8fe9deb8b24e825b5983), [`5585ccc`](https://github.com/LTplus-AG/ifc-lite/commit/5585ccc95bcc9289ae8be4c3355323e926366f79), [`5943cc2`](https://github.com/LTplus-AG/ifc-lite/commit/5943cc28d1b3725ca84dd4d9e7f3e60e867f9fac), [`83ef670`](https://github.com/LTplus-AG/ifc-lite/commit/83ef670305f048f2a236d447a55291606d18d470), [`54ae125`](https://github.com/LTplus-AG/ifc-lite/commit/54ae125d1664c97dbd3f75c24be2b1b0a604c243), [`70c91e8`](https://github.com/LTplus-AG/ifc-lite/commit/70c91e8e617402ea2ca8949117fa2acbe61d97b7), [`29f24db`](https://github.com/LTplus-AG/ifc-lite/commit/29f24dbb5d4877bc8d2efaae4fa3b9e618407dba), [`0d38459`](https://github.com/LTplus-AG/ifc-lite/commit/0d38459eae8f8c7f4a286992597d2db7ec52ffe1), [`3b86b72`](https://github.com/LTplus-AG/ifc-lite/commit/3b86b727288b4d53851b5dd1588d252009c3abff), [`58442c2`](https://github.com/LTplus-AG/ifc-lite/commit/58442c2da84df10227f79d7b2d2c08a7327bebd2), [`87d8fdf`](https://github.com/LTplus-AG/ifc-lite/commit/87d8fdf35987b4e8b1f28df297fc2f43aa39dd53), [`417877f`](https://github.com/LTplus-AG/ifc-lite/commit/417877fe65f881f9c501799d0fb56ff46dee1ed2), [`c7ddb2b`](https://github.com/LTplus-AG/ifc-lite/commit/c7ddb2b9a0aa071d6c67048dfbdf3ba32035e87c), [`f140f2f`](https://github.com/LTplus-AG/ifc-lite/commit/f140f2f0d3bd969d2433abc09312ac04c59ea399), [`a199008`](https://github.com/LTplus-AG/ifc-lite/commit/a1990082d0c3ff5782410faccf41814d6086066a), [`3cbc311`](https://github.com/LTplus-AG/ifc-lite/commit/3cbc3114e7ce20eb5b9698679187213fac993e19), [`84d684e`](https://github.com/LTplus-AG/ifc-lite/commit/84d684ee97d29ab58445295f3ae8abb215999659), [`37cbaf2`](https://github.com/LTplus-AG/ifc-lite/commit/37cbaf2af4f5ef936379b084d90db33c3321e491), [`e4c796e`](https://github.com/LTplus-AG/ifc-lite/commit/e4c796e9435c8b67dfb720338eabbce6a6d57e13), [`2aa7abf`](https://github.com/LTplus-AG/ifc-lite/commit/2aa7abf2e4032783ac9d88fe31339e21013d048b), [`255876e`](https://github.com/LTplus-AG/ifc-lite/commit/255876e0b9ea5e147c3cc19225445bcc40eb03c1), [`d35bc6b`](https://github.com/LTplus-AG/ifc-lite/commit/d35bc6b247f579d6077501625bad19e756c9d5a1), [`de4c89b`](https://github.com/LTplus-AG/ifc-lite/commit/de4c89b83d8c1b5aa0b6e1c589368e80a3de7c31), [`377aad0`](https://github.com/LTplus-AG/ifc-lite/commit/377aad056d5bcaeec5f760d07d9b1afbc2574ca0), [`f7330db`](https://github.com/LTplus-AG/ifc-lite/commit/f7330db71ccf3b3bce6cf690fe17b2660827c650), [`d8f3e69`](https://github.com/LTplus-AG/ifc-lite/commit/d8f3e69228ea51820938f540baf26db9789adbc6)]:
  - @ifc-lite/bcf@5.2.1
  - @ifc-lite/wasm@12.2.0
  - @ifc-lite/rules@0.8.0
  - @ifc-lite/diff@0.13.1
  - @ifc-lite/export@4.13.3
  - @ifc-lite/flow-nodes@0.12.1
  - @ifc-lite/create@5.1.3
  - @ifc-lite/geometry@8.1.0
  - @ifc-lite/semantic@0.2.3
  - @ifc-lite/oci@0.2.0
  - @ifc-lite/parser@9.9.0
  - @ifc-lite/cache@3.7.4
  - @ifc-lite/mcp@0.28.2
  - @ifc-lite/ids@3.4.4
  - @ifc-lite/ids-authoring@0.3.4

## 0.44.0

### Minor Changes

- [#8324](https://github.com/LTplus-AG/ifc-lite/pull/8324) [`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec) Thanks [@louistrue](https://github.com/louistrue)! - Publish retained material bands for eligible straight and circular-axis walls, remove their shared interface caps atomically, and report layer tags, certified band volumes and `layer_caps_unresolved` refusals. Exact geometry output is unchanged.

- [#8285](https://github.com/LTplus-AG/ifc-lite/pull/8285) [`8a7d4ff`](https://github.com/LTplus-AG/ifc-lite/commit/8a7d4ff5bc5d095668d4e9f70cc4e8021176289f) Thanks [@louistrue](https://github.com/louistrue)! - Retained products now publish their resolved appearance. Every published part carries `color`, plus `geometryItemId` when it comes from an authored geometry item (type-map and unbound parts carry none, as in exact) and `materialName` when authored, resolved through the exact engine's own colour resolver, and `IfcAppearance` is discharged, so it is no longer listed in `obligationsUnmet` (with M4, surface normals and persistent faces also discharged, fully proved products publish `final` with no unmet obligations). A binding that carries a texture or an indexed colour palette refuses `appearance_unsupported`. The retained viewer joins the authored metallic/roughness finish. The default exact engine and default wasm are unchanged.

- [#8299](https://github.com/LTplus-AG/ifc-lite/pull/8299) [`ae8a763`](https://github.com/LTplus-AG/ifc-lite/commit/ae8a76355e8cbc167b6c6decc72b4f26a67e6ce9) Thanks [@louistrue](https://github.com/louistrue)! - Add optional retained-only GPU instancing for byte-identical rigid mapped products.
  Retained reports identify candidate instance groups from `instanceKey`; remove the
  unused raw `RetainedShapeProduct.instanceGroup` field. OBJ keeps all occurrences baked.
  Retained-only bounds and first-frame updates use the loaded source kernel; exact
  loads keep their existing shard drain, camera fitting, and milestone timing.

- [#8324](https://github.com/LTplus-AG/ifc-lite/pull/8324) [`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec) Thanks [@louistrue](https://github.com/louistrue)! - Retained products publish as `final` when opening, layer and presentation proofs are complete. Products with remaining obligations retain their shape-only marker. OBJ headers, reports and the viewer reflect the same state; material bands resolve their own appearance through exact’s resolver.

### Patch Changes

- [#8322](https://github.com/LTplus-AG/ifc-lite/pull/8322) [`774052a`](https://github.com/LTplus-AG/ifc-lite/commit/774052abc729411e8b9ba8512aeaada61d9e4cb2) Thanks [@louistrue](https://github.com/louistrue)! - Include the wasm_sync Apache-2.0 licence election and the exact-release source URL template in third-party notices. Retained engine binaries remain separately staged.

- [#8344](https://github.com/LTplus-AG/ifc-lite/pull/8344) [`659f787`](https://github.com/LTplus-AG/ifc-lite/commit/659f7878922efabcbde1879f093d881f554147ea) Thanks [@louistrue](https://github.com/louistrue)! - Initialize the shared diff runtime internally before the content comparison and layer merge operations that call the synchronous Rust facade. Initialization failures propagate and subsequent requests can retry through the shared runtime. Users of this package need no new setup.

- [#8319](https://github.com/LTplus-AG/ifc-lite/pull/8319) [`8303762`](https://github.com/LTplus-AG/ifc-lite/commit/83037622abbc521cbce5764036fb33c44cbdb856) Thanks [@louistrue](https://github.com/louistrue)! - Publish mirrored and scaled retained mapped results atomically, preserving outward winding. Refuse enlarged curved results, and results with partial-arc or oblique swept surfaces, with `incomplete` before any kernel work. Exact remains the default.

- [#8302](https://github.com/LTplus-AG/ifc-lite/pull/8302) [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba) Thanks [@louistrue](https://github.com/louistrue)! - Add an internal-only batch fingerprint entry point for in-repo adapters and compact lossless WASM transport. The internal subpath has no semver guarantee; existing public APIs retain their behavior.
- Updated dependencies [[`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec), [`d3eb48a`](https://github.com/LTplus-AG/ifc-lite/commit/d3eb48a12d3b5982603e023961e0709c5933429d), [`2b62959`](https://github.com/LTplus-AG/ifc-lite/commit/2b629592f6c47cfe8958adc128b5309c0bfcf4e0), [`774052a`](https://github.com/LTplus-AG/ifc-lite/commit/774052abc729411e8b9ba8512aeaada61d9e4cb2), [`7d391e2`](https://github.com/LTplus-AG/ifc-lite/commit/7d391e2ad2e449c9713a02113c0a81a8381673af), [`0ace993`](https://github.com/LTplus-AG/ifc-lite/commit/0ace993cc37265019ad3b3241f863caeb8179de9), [`659f787`](https://github.com/LTplus-AG/ifc-lite/commit/659f7878922efabcbde1879f093d881f554147ea), [`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65), [`2986934`](https://github.com/LTplus-AG/ifc-lite/commit/298693424041c38f0a44433e770e0b3e75b101ec), [`8a7d4ff`](https://github.com/LTplus-AG/ifc-lite/commit/8a7d4ff5bc5d095668d4e9f70cc4e8021176289f), [`ae8a763`](https://github.com/LTplus-AG/ifc-lite/commit/ae8a76355e8cbc167b6c6decc72b4f26a67e6ce9), [`e88b3d4`](https://github.com/LTplus-AG/ifc-lite/commit/e88b3d4a082f03482fe75c8ce5b2ef1084a08eec), [`d6363d7`](https://github.com/LTplus-AG/ifc-lite/commit/d6363d7d5377b2f12620eb7ab9ddfc46a739cb58), [`b46c759`](https://github.com/LTplus-AG/ifc-lite/commit/b46c759601838b5d91dd54e4355feec2fea047af), [`8303762`](https://github.com/LTplus-AG/ifc-lite/commit/83037622abbc521cbce5764036fb33c44cbdb856), [`2d2ee70`](https://github.com/LTplus-AG/ifc-lite/commit/2d2ee702676e6f270fbab498bf975c0c33a9c074), [`c0acc2d`](https://github.com/LTplus-AG/ifc-lite/commit/c0acc2d4ab9f5d6944183fc45fbc6d9154f448c1), [`f2271ec`](https://github.com/LTplus-AG/ifc-lite/commit/f2271ec4fb5b9bd59fedb7802b3438bbdf0b18ba), [`2f028bb`](https://github.com/LTplus-AG/ifc-lite/commit/2f028bb080e8e5a1a0fb89539480de404e425400), [`68c8f8f`](https://github.com/LTplus-AG/ifc-lite/commit/68c8f8fed82fb903b26d45f059e8e1b0a09f0eaf), [`3474815`](https://github.com/LTplus-AG/ifc-lite/commit/347481535c31077ffbd2f39ea0e38fc446778b65)]:
  - @ifc-lite/wasm@12.1.0
  - @ifc-lite/export@4.13.2
  - @ifc-lite/geometry@8.0.2
  - @ifc-lite/mcp@0.28.1
  - @ifc-lite/merge@0.5.0
  - @ifc-lite/ids@3.4.3
  - @ifc-lite/diff@0.13.0
  - @ifc-lite/flow-nodes@0.12.0
  - @ifc-lite/ids-authoring@0.3.3
  - @ifc-lite/rules@0.7.11

## 0.43.0

### Minor Changes

- [#8284](https://github.com/LTplus-AG/ifc-lite/pull/8284) [`1cf390d`](https://github.com/LTplus-AG/ifc-lite/commit/1cf390dc5cdd0b461673693e1f7cbc2734801257) Thanks [@louistrue](https://github.com/louistrue)! - Compute world-space corner normals for retained products, smoothing within each kernel face while preserving sharp creases. Discharge SurfaceNormals and carry the normals into retained viewer meshes and OBJ exports without changing positions or triangles. The default exact engine is unchanged.

- [#8229](https://github.com/LTplus-AG/ifc-lite/pull/8229) [`0218827`](https://github.com/LTplus-AG/ifc-lite/commit/021882742fba0202a8d4532e7f277f5e7e16db62) Thanks [@louistrue](https://github.com/louistrue)! - Include orphan type-product geometry in the opt-in retained model APIs, preserving source map order, MappingOrigin placement and atomic typed refusals. Document instanced and curve-only type exclusions. Files with orphan types now yield additional retained outcomes (one per orphan type, after the product outcomes), so the retained outcome stream grows for those files.

- [#8216](https://github.com/LTplus-AG/ifc-lite/pull/8216) [`91ca463`](https://github.com/LTplus-AG/ifc-lite/commit/91ca46369e02e60ea304910390235929903725a8) Thanks [@louistrue](https://github.com/louistrue)! - Cut supported openings in the opt-in retained geometry path and report typed opening refusals without partial geometry or an exact retry. Completed opening cuts and plan-proven unvoided products discharge OpeningClosure; retained OBJ exports keep the remaining presentation obligations explicit.

- [#8252](https://github.com/LTplus-AG/ifc-lite/pull/8252) [`a772159`](https://github.com/LTplus-AG/ifc-lite/commit/a772159ec7a0f414c0d056f065ddf90896366051) Thanks [@louistrue](https://github.com/louistrue)! - Add optional retained presentation channels and reserve typed appearance/face refusals. Retained shape-only output now reports unmet SurfaceNormals, and the CLI report (still `ifc-lite.retained-report/1`) gains additive, optional per-part channels. OBJ supports optional per-corner normals; scaffold geometry and the default exact engine remain unchanged.

- [#8292](https://github.com/LTplus-AG/ifc-lite/pull/8292) [`e890f5e`](https://github.com/LTplus-AG/ifc-lite/commit/e890f5e7a018403675e3768d8f78eacb0b046d26) Thanks [@louistrue](https://github.com/louistrue)! - Ship a generated THIRD_PARTY_NOTICES.txt in the @ifc-lite/wasm and @ifc-lite/cli
  packages. It is a conservative superset that also covers the opt-in retained
  engine (NVIDIA SMLib, Emscripten runtime); the retained runtime assets themselves
  are still not included in these packages and remain separately deployed. Refs [#7955](https://github.com/LTplus-AG/ifc-lite/issues/7955).
  A retained engine directory staged before this change lacks THIRD_PARTY_NOTICES.txt
  and is rejected with a message naming it; re-stage it with the current
  `scripts/stage-cli-retained-engine.mjs`.

- [#8278](https://github.com/LTplus-AG/ifc-lite/pull/8278) [`a6c07ae`](https://github.com/LTplus-AG/ifc-lite/commit/a6c07ae5defae5016d4df90771db704b9ad03ef1) Thanks [@louistrue](https://github.com/louistrue)! - Retained products now carry persistent IFC face identity: every published triangle has a source key `#item[>#opening]:role` (cap, profile side, disk wall/cap), derived from the product's own authored recipes and cross-checked against the kernel's faces, so `PersistentFaces` is no longer listed as unmet. A product whose faces cannot be proven refuses `face_provenance_unproven` (cause `unattributed` or `ambiguous`) instead of publishing a guess. The CLI report's optional per-part `faces` rows are now populated; retained OBJ geometry lines and the default exact engine are unchanged.

- [#8194](https://github.com/LTplus-AG/ifc-lite/pull/8194) [`07ece4e`](https://github.com/LTplus-AG/ifc-lite/commit/07ece4ebb857cc0371bdd8659ed498a18fbb1971) Thanks [@louistrue](https://github.com/louistrue)! - Add experimental OBJ export with `--kernel retained`, an externally staged engine, and deterministic coverage/refusal reports. Exact remains the default; retained output declares unmet presentation obligations and never falls back to exact geometry.

### Patch Changes

- [#8240](https://github.com/LTplus-AG/ifc-lite/pull/8240) [`e29414b`](https://github.com/LTplus-AG/ifc-lite/commit/e29414bc35f6d137717b464f0379d48939a4e191) Thanks [@petruconduraru](https://github.com/petruconduraru)! - The stdio server no longer writes the geometry engine's `[IFC-LITE]` diagnostic lines to stdout, where they broke clients that parse the JSON-RPC stream strictly. `console.log`, `console.info` and `console.debug` are routed to stderr when the stdio transport owns the process stdout, and both `ifc-lite-mcp` and `ifc-lite mcp` do the same before they load models. The routing is exported as `routeConsoleToStderr`. HTTP transports are unchanged.

- [#8275](https://github.com/LTplus-AG/ifc-lite/pull/8275) [`51f4d47`](https://github.com/LTplus-AG/ifc-lite/commit/51f4d4739199347f3bfc83cee7996755f2b520d4) Thanks [@louistrue](https://github.com/louistrue)! - The 2D plan symbol extraction now falls back to the type's `RepresentationMaps` for a product with no Plan, Annotation, FootPrint or Axis representation of its own. A furniture or sanitary occurrence typed through `IfcRelDefinesByType` whose symbol is held only on its type is drawn, placed by the occurrence's placement composed with the map's `MappingOrigin`. Products that carry their own symbolic representation are unchanged.
- Updated dependencies [[`91664f0`](https://github.com/LTplus-AG/ifc-lite/commit/91664f0d0efbdea31b6c537631431c58a974d512), [`704aa7e`](https://github.com/LTplus-AG/ifc-lite/commit/704aa7e7e108de83e001eeea0e3104ab339c34fe), [`fd67a97`](https://github.com/LTplus-AG/ifc-lite/commit/fd67a97aa9bb4f5019f6430e6795d327fb91b613), [`8d3ffe9`](https://github.com/LTplus-AG/ifc-lite/commit/8d3ffe9d1f6220e1fcf54201a551e94b454c03c0), [`853d7c9`](https://github.com/LTplus-AG/ifc-lite/commit/853d7c9781b34fb41c83425d38de58c39141fc69), [`41f1ed8`](https://github.com/LTplus-AG/ifc-lite/commit/41f1ed8615cf38c37026aebd9dc5b3e924d8f1bc), [`80b18cb`](https://github.com/LTplus-AG/ifc-lite/commit/80b18cbb72f63c4a0d52b23e4c129b70c6c3e054), [`a74ba25`](https://github.com/LTplus-AG/ifc-lite/commit/a74ba259ba0bdf634e7ea3509a1a0b4891651988), [`f713740`](https://github.com/LTplus-AG/ifc-lite/commit/f713740fb5b20dfef563fe99bac28be41f318998), [`87f917e`](https://github.com/LTplus-AG/ifc-lite/commit/87f917e646ee7b9769dfab8b236cfe27432a6196), [`8a268b6`](https://github.com/LTplus-AG/ifc-lite/commit/8a268b6750ed97823654492b708e2d7c801981d5), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`169c75f`](https://github.com/LTplus-AG/ifc-lite/commit/169c75f39ebd52d70e4d80c0fe58a2a4721b8cf0), [`934eb31`](https://github.com/LTplus-AG/ifc-lite/commit/934eb3192eaf6fa3ea685f4e7bdac1c5dba3f622), [`e62a506`](https://github.com/LTplus-AG/ifc-lite/commit/e62a506dd6cacec073c6d4e2f1268141784d3445), [`2b8dd0f`](https://github.com/LTplus-AG/ifc-lite/commit/2b8dd0ff13722c15f19bb720e12df3e5b358ece9), [`af23dac`](https://github.com/LTplus-AG/ifc-lite/commit/af23dac7f84b3bdcc2a179359521600406e07c4e), [`1cf390d`](https://github.com/LTplus-AG/ifc-lite/commit/1cf390dc5cdd0b461673693e1f7cbc2734801257), [`0218827`](https://github.com/LTplus-AG/ifc-lite/commit/021882742fba0202a8d4532e7f277f5e7e16db62), [`e29414b`](https://github.com/LTplus-AG/ifc-lite/commit/e29414bc35f6d137717b464f0379d48939a4e191), [`c7c9b31`](https://github.com/LTplus-AG/ifc-lite/commit/c7c9b3171f8d0281d8a47c4e65f5522abde74400), [`91ca463`](https://github.com/LTplus-AG/ifc-lite/commit/91ca46369e02e60ea304910390235929903725a8), [`a772159`](https://github.com/LTplus-AG/ifc-lite/commit/a772159ec7a0f414c0d056f065ddf90896366051), [`e890f5e`](https://github.com/LTplus-AG/ifc-lite/commit/e890f5e7a018403675e3768d8f78eacb0b046d26), [`a6c07ae`](https://github.com/LTplus-AG/ifc-lite/commit/a6c07ae5defae5016d4df90771db704b9ad03ef1), [`605f9da`](https://github.com/LTplus-AG/ifc-lite/commit/605f9da40f2d430ad48e9b2d990486232e7229fe), [`69e151b`](https://github.com/LTplus-AG/ifc-lite/commit/69e151b7c0573402702a9a3ae8f1d54735e24be0), [`62ae255`](https://github.com/LTplus-AG/ifc-lite/commit/62ae255524a275cf6abc6f931829e1fadc8c6cdf), [`921bceb`](https://github.com/LTplus-AG/ifc-lite/commit/921bceb16a8844f1186355564af894e29c979320), [`70cbe7d`](https://github.com/LTplus-AG/ifc-lite/commit/70cbe7d2428722fc306356adabfa9c8f899731a2), [`8821987`](https://github.com/LTplus-AG/ifc-lite/commit/882198715d5e1a700147c441b0758c174772c217), [`8134e00`](https://github.com/LTplus-AG/ifc-lite/commit/8134e00214d63f4214cb2532f6610666c0859aa8), [`51f4d47`](https://github.com/LTplus-AG/ifc-lite/commit/51f4d4739199347f3bfc83cee7996755f2b520d4), [`e07f142`](https://github.com/LTplus-AG/ifc-lite/commit/e07f142fb7bd9c0f389048d40ffde3eaa140f429)]:
  - @ifc-lite/wasm@12.0.0
  - @ifc-lite/diff@0.12.0
  - @ifc-lite/geometry@8.0.1
  - @ifc-lite/data@6.4.0
  - @ifc-lite/export@4.13.1
  - @ifc-lite/parser@9.8.0
  - @ifc-lite/ifcx@4.6.0
  - @ifc-lite/extensions@0.12.0
  - @ifc-lite/mcp@0.28.0
  - @ifc-lite/semantic@0.2.2
  - @ifc-lite/clash@2.4.7
  - @ifc-lite/viewer-core@0.2.28
  - @ifc-lite/ids@3.4.2
  - @ifc-lite/merge@0.4.9
  - @ifc-lite/ids-authoring@0.3.2
  - @ifc-lite/rules@0.7.10
  - @ifc-lite/flow-nodes@0.11.1
  - @ifc-lite/sandbox@2.12.1

## 0.42.2

### Patch Changes

- Updated dependencies [[`b40187e`](https://github.com/LTplus-AG/ifc-lite/commit/b40187ee85e2a72ed772072b06a22f22594963fe), [`78cb437`](https://github.com/LTplus-AG/ifc-lite/commit/78cb4378af79b998ed1ac4c373dcf2f7adf9254b), [`f2496f8`](https://github.com/LTplus-AG/ifc-lite/commit/f2496f876cfc02c1f79e265e3d7b6475722cdc7e), [`4aff432`](https://github.com/LTplus-AG/ifc-lite/commit/4aff4322c8b789006229103da539f3e311afff46), [`97abc5b`](https://github.com/LTplus-AG/ifc-lite/commit/97abc5bc0124ee3f13b50c3c5ac2d544245d6196), [`ce55b3d`](https://github.com/LTplus-AG/ifc-lite/commit/ce55b3d3df7839acd1986e5d862a39cfa4a1f187), [`1d6aa49`](https://github.com/LTplus-AG/ifc-lite/commit/1d6aa494af31ae62f9ad33611cacdfc1e7483796), [`585c04b`](https://github.com/LTplus-AG/ifc-lite/commit/585c04b8c9f6bb74a88922714a6778989b1a3c76), [`8260d88`](https://github.com/LTplus-AG/ifc-lite/commit/8260d88c72c6857a585f90b816468d227d8e6042), [`2d7ccb7`](https://github.com/LTplus-AG/ifc-lite/commit/2d7ccb7a4bd947dd0485c15de4bbbf2a552d892d), [`86d818c`](https://github.com/LTplus-AG/ifc-lite/commit/86d818cbb3d417f541948d0569099b221c330313), [`eaf210f`](https://github.com/LTplus-AG/ifc-lite/commit/eaf210fe63caa9a96f5a2c7869833b6feef78aa7), [`a656bff`](https://github.com/LTplus-AG/ifc-lite/commit/a656bff6863b177d3fe63a43d8faeb480030aae8), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d), [`14bcd0c`](https://github.com/LTplus-AG/ifc-lite/commit/14bcd0ce9dffb32b9de7a60044394d258a4d2f9d)]:
  - @ifc-lite/wasm@11.0.0
  - @ifc-lite/bcf@5.2.0
  - @ifc-lite/data@6.3.1
  - @ifc-lite/geometry@8.0.0
  - @ifc-lite/parser@9.7.0
  - @ifc-lite/export@4.13.0
  - @ifc-lite/clash@2.4.6
  - @ifc-lite/create@5.1.2
  - @ifc-lite/diff@0.11.1
  - @ifc-lite/mcp@0.27.3
  - @ifc-lite/viewer-core@0.2.27
  - @ifc-lite/ids@3.4.1
  - @ifc-lite/ids-authoring@0.3.1
  - @ifc-lite/rules@0.7.9
  - @ifc-lite/cache@3.7.3
  - @ifc-lite/query@2.5.3
  - @ifc-lite/ifcx@4.5.1

## 0.42.1

### Patch Changes

- Updated dependencies [[`8e2778c`](https://github.com/LTplus-AG/ifc-lite/commit/8e2778ca041f027ab95d59532ce43d18bb42dab6), [`14b0c89`](https://github.com/LTplus-AG/ifc-lite/commit/14b0c894b28e7d7a6f089fadb6a990f3e6cf43ac), [`bc9cc44`](https://github.com/LTplus-AG/ifc-lite/commit/bc9cc44ca449a43b66ea125644f17d362e4b19b2), [`97d8add`](https://github.com/LTplus-AG/ifc-lite/commit/97d8add207104d5801c0c8d62e40fa7066e848f8), [`8e2778c`](https://github.com/LTplus-AG/ifc-lite/commit/8e2778ca041f027ab95d59532ce43d18bb42dab6)]:
  - @ifc-lite/wasm@10.6.2
  - @ifc-lite/diff@0.11.0
  - @ifc-lite/mcp@0.27.2
  - @ifc-lite/merge@0.4.8

## 0.42.0

### Minor Changes

- [#7667](https://github.com/LTplus-AG/ifc-lite/pull/7667) [`56a5f58`](https://github.com/LTplus-AG/ifc-lite/commit/56a5f58c325997c4c7ec460456a9e150437718cd) Thanks [@louistrue](https://github.com/louistrue)! - Add ifc-lite doctor with readable and JSON reports for the CLI runtime, resolved first-party package versions, and WASM binary structure/fingerprint. Load command implementations on demand so diagnostics can run when IFC dependencies are damaged, preserving the executable path and existing command interfaces.

### Patch Changes

- [#7612](https://github.com/LTplus-AG/ifc-lite/pull/7612) [`9870274`](https://github.com/LTplus-AG/ifc-lite/commit/9870274773aa6e8a565c9979abce910c0ea2742c) Thanks [@louistrue](https://github.com/louistrue)! - Warn on stderr when the scan drops or skips records the file declares (an unterminated or unescaped string, an unreadable record, an id too large to index). Every command loaded such a model silently, so `mutate` and `export` wrote files missing those records with nothing said. `mutate --id` now names the dropped records as the likely cause when the id it was given is not found.

- [#8062](https://github.com/LTplus-AG/ifc-lite/pull/8062) [`2997d3d`](https://github.com/LTplus-AG/ifc-lite/commit/2997d3d328d15db123aaed25fab095bf6265f1dc) Thanks [@louistrue](https://github.com/louistrue)! - Preserve untouched type-owned property siblings when CLI mutate, gym, SDK, or MCP edits a type definition. Seed property and quantity overlays from HasPropertySets for schema-declared IfcTypeObject subtypes, including IFC2X3 style classes. Expose configureSourceMutationView from the SDK headless entry point for hosts that construct their own overlays.

- [#7760](https://github.com/LTplus-AG/ifc-lite/pull/7760) [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235) Thanks [@louistrue](https://github.com/louistrue)! - OBJ and USD exports of a model with nothing to draw now fail instead of writing an empty file. This is how GLB export already behaved.
  
  A model with no render geometry, or one whose filters hide every mesh, used to export as a header-only OBJ or a USD stage with no meshes. Both were reported as successful. `exportObj` and `exportUsd` now throw an `Error` whose message starts with `NO_RENDER_GEOMETRY`, the same error `exportGlb` throws, so `isNoRenderGeometryError` matches all three. The rest of the stack handles the error:
  
  - **CLI:** `ifc-lite export --format obj|usd` exits with "produced 0 vertices" or "produced 0 meshes" and writes no file.
  - **MCP:** the `export_obj` and `export_usd` tools return that message as a tool error.
  - **Viewer:** the USD dialog shows that message instead of the raw engine error.
  
  Data formats are unchanged. CSV, JSON, JSON-LD, IFCX, STEP, HBJSON and DFJSON still export a model without geometry, because an empty table or graph is still a valid document.
  
  `@ifc-lite/export` adds `countUsdMeshes`, the USD counterpart of `countObjVertices` and `countGlbMeshes`.
  
  In the Rust crate, `export_gltf_streaming`, `export_gltf_streaming_with_index`, `export_obj`, `export_obj_with_stats` and `export_usd` now return `Result<_, ExportError>`.

- [#8054](https://github.com/LTplus-AG/ifc-lite/pull/8054) [`a2fcfc4`](https://github.com/LTplus-AG/ifc-lite/commit/a2fcfc4af7ea8e8bc99959f55ae1c440d85993ea) Thanks [@louistrue](https://github.com/louistrue)! - Include type-owned property and quantity sets in CLI diff fingerprints so edits to geometry-less type definitions are reported.

- [#7646](https://github.com/LTplus-AG/ifc-lite/pull/7646) [`a3148f1`](https://github.com/LTplus-AG/ifc-lite/commit/a3148f11f644bf3d0237a34eadce0f665ff2d104) Thanks [@louistrue](https://github.com/louistrue)! - Compose the CLI from the shared SDK headless implementation, retaining its constructor, model-ID aliases, authoring adapters and error/scalar contracts. Pending attribute edits now appear consistently in CLI attributes, queries and exports. Raw host adapters can explicitly supply model aliases and query normalization policies.

- [#7632](https://github.com/LTplus-AG/ifc-lite/pull/7632) [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6) Thanks [@louistrue](https://github.com/louistrue)! - Add validated STEP/IFCZIP loading with structured record-scan completeness and diagnostic codes. Reuse parser input validation in the CLI and MCP while preserving tolerant low-level parsing, the existing MCP recovery loader, and diagnostic messages.

- [#7825](https://github.com/LTplus-AG/ifc-lite/pull/7825) [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241) Thanks [@louistrue](https://github.com/louistrue)! - One `PlacementRelTo` chain walker for TypeScript. `@ifc-lite/data` now exports `walkPlacementChain` (iterative, visited set, no depth cap), pinned to the Rust resolver by shared vectors in `rust/geometry/tests/fixtures/placement_chain_vectors.json`. The placement walkers in `create` (storey chain, storey frame, element transform frames, host geometry frame), `export` (anonymised-export root finder, LOD0 world matrices), `cli` (`--storey` selection) and the viewer (compare world placement, storey elevation) now use it, so a legal chain longer than the old 64/128/256/10 000-link caps resolves instead of being dropped, and a cycle is refused everywhere. `extractPlacementElevation` promotes a 2D `Location` to z = 0 like the Rust reader.

- [#7597](https://github.com/LTplus-AG/ifc-lite/pull/7597) [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63) Thanks [@louistrue](https://github.com/louistrue)! - Keep a PAGE directive's apostrophe operand (`'Para \S\' 5'`) inside its STEP string in the CLI's extract, subset, validate and mutate scanners, the cost-removal reference guard, group-graph reference reads and list parsing. They closed the string at the operand, which dropped real references, shifted argument slots and read `#N` text as a reference.
  
  The geometry content hash (Rust, shipped in `@ifc-lite/wasm`) also walks STEP strings by the shared rule, so a record holding a PAGE-operand literal hashes the same as its equivalent text.

- [#7888](https://github.com/LTplus-AG/ifc-lite/pull/7888) [`5fac092`](https://github.com/LTplus-AG/ifc-lite/commit/5fac092d7e3b7ddc05c074a54ba6ee3c78f198cc) Thanks [@louistrue](https://github.com/louistrue)! - Reading a STEP record's argument list for a by-index edit now follows the grammar the tokenizer reads, the same one the Rust exporter uses: STEP whitespace only (a no-break space is not padding), `.5`, `+1` and `1.E5` are numbers while `1..2` and a bare word are not, a binary literal is `[0-3]` plus hex digits in either case, an empty list element or a comment that never closes refuses the list, and nesting is bounded at 256. `serializeAttributeValue` recognises the same number spellings, so a slot already written as `.5` is no longer rewritten quoted.
- Updated dependencies [[`bdfbde5`](https://github.com/LTplus-AG/ifc-lite/commit/bdfbde52b870c6835ff2284da986e199cc51c608), [`d9cd4ce`](https://github.com/LTplus-AG/ifc-lite/commit/d9cd4ce76e4a571708f0c65fce8705c337309b12), [`932c7db`](https://github.com/LTplus-AG/ifc-lite/commit/932c7db80a485ee877ca7cbd4b3fee140825726a), [`2997d3d`](https://github.com/LTplus-AG/ifc-lite/commit/2997d3d328d15db123aaed25fab095bf6265f1dc), [`2650a83`](https://github.com/LTplus-AG/ifc-lite/commit/2650a834adcc7b3ab05eaeff02f3288073e2ac6c), [`9ecc3a5`](https://github.com/LTplus-AG/ifc-lite/commit/9ecc3a5f4d66bfb12023e17e10b10130bb332caf), [`27a3469`](https://github.com/LTplus-AG/ifc-lite/commit/27a3469735ffd6523fb911b3dda4781bdcb5f78f), [`83088e0`](https://github.com/LTplus-AG/ifc-lite/commit/83088e02606bc19ff8b3fe055087baaa049f3235), [`9c26c31`](https://github.com/LTplus-AG/ifc-lite/commit/9c26c3134175d61efd68fa536e89ecff0bd13ca6), [`d8c1101`](https://github.com/LTplus-AG/ifc-lite/commit/d8c110166a07e494be45e509e31db2c614b31217), [`2143db2`](https://github.com/LTplus-AG/ifc-lite/commit/2143db224f0ab1b79469af1515f7ec9d671c8429), [`b0b670f`](https://github.com/LTplus-AG/ifc-lite/commit/b0b670f0cfd704ceb7c78a622f5730d0cd9510de), [`25a5ca2`](https://github.com/LTplus-AG/ifc-lite/commit/25a5ca28cc5837489015ed82cd6591e126fa595a), [`df73d74`](https://github.com/LTplus-AG/ifc-lite/commit/df73d74cabd968c56251fb92936b7ed7aebc6990), [`38b4254`](https://github.com/LTplus-AG/ifc-lite/commit/38b4254c4643608d2a707a0f985c15494234d670), [`be5c740`](https://github.com/LTplus-AG/ifc-lite/commit/be5c740cb9f1c57e4d1531ed574e2708839996be), [`cf5bc29`](https://github.com/LTplus-AG/ifc-lite/commit/cf5bc292eac4c854e303703d70e6274e6d5e4516), [`377be5c`](https://github.com/LTplus-AG/ifc-lite/commit/377be5c5c31ef136eb963959a6385c435d59049c), [`61bfa85`](https://github.com/LTplus-AG/ifc-lite/commit/61bfa85b235abda0acc9746131b78434b198e059), [`c45ecba`](https://github.com/LTplus-AG/ifc-lite/commit/c45ecbac3fa3b38846bf3d68913a29385121a241), [`b59c05a`](https://github.com/LTplus-AG/ifc-lite/commit/b59c05a0adb0ef7bf0bd44cc7e66a2c59dd4454d), [`2fbeee8`](https://github.com/LTplus-AG/ifc-lite/commit/2fbeee85d6264e1bf68c5ccbedc26e72a7cbf6bd), [`ad3d150`](https://github.com/LTplus-AG/ifc-lite/commit/ad3d1503394047426b12adb5d3da076a552ac3e0), [`da8050f`](https://github.com/LTplus-AG/ifc-lite/commit/da8050f03cda78c1a40bd82f71bc30cf48151e0e), [`bbb5694`](https://github.com/LTplus-AG/ifc-lite/commit/bbb5694a7404dcfad2a385caf7c341f0e456b3ee), [`99418ec`](https://github.com/LTplus-AG/ifc-lite/commit/99418ec78ba357afa190b9f0e5bd67078cad1da1), [`a25c706`](https://github.com/LTplus-AG/ifc-lite/commit/a25c70603dc6596d1248ed86afadcfaeb0f6e954), [`ca6991f`](https://github.com/LTplus-AG/ifc-lite/commit/ca6991fdbe10633a0b879914daa8d8211091ba81), [`b2d6a29`](https://github.com/LTplus-AG/ifc-lite/commit/b2d6a29145d58f6fbc77dbdc2b0e1c2c5a3b6577), [`e143b95`](https://github.com/LTplus-AG/ifc-lite/commit/e143b95daac9a95198184f72f86582cde71e7d64), [`2cded81`](https://github.com/LTplus-AG/ifc-lite/commit/2cded81961ac7cf61402cee8253081a89b5e9b8c), [`ccf60b6`](https://github.com/LTplus-AG/ifc-lite/commit/ccf60b6bc018d3f9aefd901a5702ab5c0ecf0ee5), [`8f4b790`](https://github.com/LTplus-AG/ifc-lite/commit/8f4b79057704211d1c35d33619229630df3ba310), [`f1d7254`](https://github.com/LTplus-AG/ifc-lite/commit/f1d7254b73845867a1c3120abb561672da035092), [`dffec73`](https://github.com/LTplus-AG/ifc-lite/commit/dffec73200c9b074946565f54770a93f49a50365), [`890652f`](https://github.com/LTplus-AG/ifc-lite/commit/890652f68009c51865934ba701b1425c16431400), [`590c1bc`](https://github.com/LTplus-AG/ifc-lite/commit/590c1bc7c2d0ba45d8145929741f56dc63af4686), [`b174053`](https://github.com/LTplus-AG/ifc-lite/commit/b174053bb4ea1807143cfdd144dff86524068e92), [`73d4160`](https://github.com/LTplus-AG/ifc-lite/commit/73d41608d43994845427036240f097d9e3f70393), [`9870274`](https://github.com/LTplus-AG/ifc-lite/commit/9870274773aa6e8a565c9979abce910c0ea2742c), [`44814de`](https://github.com/LTplus-AG/ifc-lite/commit/44814de7b69ed19da383b522a2d5fbfad09d82a5), [`a3148f1`](https://github.com/LTplus-AG/ifc-lite/commit/a3148f11f644bf3d0237a34eadce0f665ff2d104), [`5b730c6`](https://github.com/LTplus-AG/ifc-lite/commit/5b730c6fdb9b8f12de89e772347ece03929ad28c), [`495634f`](https://github.com/LTplus-AG/ifc-lite/commit/495634fa4ca5f9e967beecdbfa552d9057d732fd), [`19b261d`](https://github.com/LTplus-AG/ifc-lite/commit/19b261d4b23899b7d5b6241eb8a5f79ebc9d3a91), [`cea811d`](https://github.com/LTplus-AG/ifc-lite/commit/cea811d047f3ababb34e4d3b07a34e9165efe0d6), [`941ff66`](https://github.com/LTplus-AG/ifc-lite/commit/941ff6675c56ae167582ddd96eb55f57ce3f5f89), [`a1b50b1`](https://github.com/LTplus-AG/ifc-lite/commit/a1b50b1d51a12084a17c175cc9759fdc6027f241), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`2344a55`](https://github.com/LTplus-AG/ifc-lite/commit/2344a5577e5efad5fd1be92f8049dbbda563e298), [`97f27d7`](https://github.com/LTplus-AG/ifc-lite/commit/97f27d70682b810806e932ac81e3a81a3fe10d63), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`eace5db`](https://github.com/LTplus-AG/ifc-lite/commit/eace5dbfc6bfcbae8f86655a7c821e374fc5b582), [`7d6dea0`](https://github.com/LTplus-AG/ifc-lite/commit/7d6dea0a6d0cde8d3ef7cd3859017574f0fa83af), [`76d38b1`](https://github.com/LTplus-AG/ifc-lite/commit/76d38b12439a6116e66a582a41c23c7d06d7af6d), [`f127294`](https://github.com/LTplus-AG/ifc-lite/commit/f12729447e1fb8727daabea8df6736e845b9f15d), [`3addab1`](https://github.com/LTplus-AG/ifc-lite/commit/3addab1d31256dc592845f028a11269a8cca39b4), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`ab3857f`](https://github.com/LTplus-AG/ifc-lite/commit/ab3857fc91b9aa7a2be2b566816f866e8d11a805), [`68619c1`](https://github.com/LTplus-AG/ifc-lite/commit/68619c1cd19e4b7428e07656febe48d520312646), [`b0266d9`](https://github.com/LTplus-AG/ifc-lite/commit/b0266d9317d3b839082d2f5440fd7dd83a3f9fe0), [`d1fdb6f`](https://github.com/LTplus-AG/ifc-lite/commit/d1fdb6fb9fcd4a8904be3a6e7c707ada896e47af), [`d283e9d`](https://github.com/LTplus-AG/ifc-lite/commit/d283e9d0bf72f6ee691220d84303d69f5d6d116e), [`30c2e62`](https://github.com/LTplus-AG/ifc-lite/commit/30c2e62df1b10b971b4bacb75e421b4ee25ed251), [`c0f5bde`](https://github.com/LTplus-AG/ifc-lite/commit/c0f5bde4ec6794900697fbfa29be9be5a439980f), [`2567025`](https://github.com/LTplus-AG/ifc-lite/commit/256702564c78b193bae2474de4adbe6e4db83775), [`4f31972`](https://github.com/LTplus-AG/ifc-lite/commit/4f3197201f5f89e332564a12b8d8fae02a671468), [`94c841d`](https://github.com/LTplus-AG/ifc-lite/commit/94c841d488eeda51a3e439d6e0fb63d05e89aa7d), [`bf1a4d2`](https://github.com/LTplus-AG/ifc-lite/commit/bf1a4d2a144e5d3af28b94b621f1c5340e14cb90), [`8bc1176`](https://github.com/LTplus-AG/ifc-lite/commit/8bc11763c0fe3e673a819b8345e207d7a5f8ba4f), [`c53cfaa`](https://github.com/LTplus-AG/ifc-lite/commit/c53cfaa3a2034638f4c4ab40f7674b29e0528fed), [`5fac092`](https://github.com/LTplus-AG/ifc-lite/commit/5fac092d7e3b7ddc05c074a54ba6ee3c78f198cc), [`c259c10`](https://github.com/LTplus-AG/ifc-lite/commit/c259c10a1f6818dea05a266c5dd228dd1aba8a66), [`61d2092`](https://github.com/LTplus-AG/ifc-lite/commit/61d209288c1b117d405628ead302d0ee700bd2a0), [`fa74216`](https://github.com/LTplus-AG/ifc-lite/commit/fa7421627fcc1bf05060b8cddff9d4fbdb5d6220), [`7a0ee87`](https://github.com/LTplus-AG/ifc-lite/commit/7a0ee878b68fb572d8b617cd8d07456a02acbea8), [`90df834`](https://github.com/LTplus-AG/ifc-lite/commit/90df834daa0de2d903890ae6a8b3c0037b43094c), [`dbf11ee`](https://github.com/LTplus-AG/ifc-lite/commit/dbf11ee5344ad40ebfd3f0e87d46f3e18b6b96ad), [`0c721c3`](https://github.com/LTplus-AG/ifc-lite/commit/0c721c3548e21488fca9b168db3d875ca8ba39d7), [`c6d6eee`](https://github.com/LTplus-AG/ifc-lite/commit/c6d6eeeba624694e435f93a86ca35ad882cf1419), [`65379de`](https://github.com/LTplus-AG/ifc-lite/commit/65379de4fb28d0896e144ff95b62f836627b3c6b), [`53f067f`](https://github.com/LTplus-AG/ifc-lite/commit/53f067f0ff5f8ee8e690f3debbc192f27316e3b9), [`406957e`](https://github.com/LTplus-AG/ifc-lite/commit/406957e683b7d27234565f4ec16194a7147fe3e2), [`2d5333f`](https://github.com/LTplus-AG/ifc-lite/commit/2d5333ff92026401fea57bc9ba47a60f734f6c97), [`711da91`](https://github.com/LTplus-AG/ifc-lite/commit/711da919ee815bfaaa71ec6173b572f6b1811c69), [`d4e162f`](https://github.com/LTplus-AG/ifc-lite/commit/d4e162f4b64a9755e16eca25265a4698fdca2432)]:
  - @ifc-lite/wasm@10.5.0
  - @ifc-lite/clash@2.4.5
  - @ifc-lite/parser@9.6.0
  - @ifc-lite/rules@0.7.8
  - @ifc-lite/sdk@9.6.0
  - @ifc-lite/mcp@0.27.1
  - @ifc-lite/data@6.3.0
  - @ifc-lite/geometry@7.9.0
  - @ifc-lite/export@4.12.0
  - @ifc-lite/ifcx@4.5.0
  - @ifc-lite/create@5.1.1
  - @ifc-lite/flow-nodes@0.11.0
  - @ifc-lite/ids@3.4.0
  - @ifc-lite/ids-authoring@0.3.0
  - @ifc-lite/bcf@5.1.0
  - @ifc-lite/encoding@2.4.0
  - @ifc-lite/flow@0.7.1

## 0.41.0

### Minor Changes

- [#7558](https://github.com/LTplus-AG/ifc-lite/pull/7558) [`d02a6be`](https://github.com/LTplus-AG/ifc-lite/commit/d02a6bec46e9791075431853cb1b131e409d382e) Thanks [@louistrue](https://github.com/louistrue)! - Read supplied SavedAnalysisRun and SavedValidationReport evidence as historical Review facts through Flow and MCP, with full source and columnar identity binding, read-only model leases, explicit unbound evidence and no native execution attestation. CLI and viewer Flow hosts support supplied historical inputs without allocating editors or rerunning validation.
  
  Reject unsupported native Review before graph effects through parameter-derived host prerequisites, retaining supplied historical and Player modes and validated resume receipts.

### Patch Changes

- Updated dependencies [[`4a5e545`](https://github.com/LTplus-AG/ifc-lite/commit/4a5e545761859432c7dcbfa31df7f499ed1673ec), [`d02a6be`](https://github.com/LTplus-AG/ifc-lite/commit/d02a6bec46e9791075431853cb1b131e409d382e), [`b430679`](https://github.com/LTplus-AG/ifc-lite/commit/b430679857a4550153b7c1ac229ce8d135a8de3d), [`d02a6be`](https://github.com/LTplus-AG/ifc-lite/commit/d02a6bec46e9791075431853cb1b131e409d382e)]:
  - @ifc-lite/ids@3.3.4
  - @ifc-lite/sdk@9.5.0
  - @ifc-lite/flow-nodes@0.10.0
  - @ifc-lite/mcp@0.27.0
  - @ifc-lite/ids-authoring@0.2.4
  - @ifc-lite/rules@0.7.5

## 0.40.2

### Patch Changes

- Updated dependencies [[`96fb15a`](https://github.com/LTplus-AG/ifc-lite/commit/96fb15a4354da15452cc3870bfb7a7938b021f33)]:
  - @ifc-lite/flow@0.7.0
  - @ifc-lite/flow-nodes@0.9.1
  - @ifc-lite/mcp@0.26.1

## 0.40.1

### Patch Changes

- Updated dependencies [[`607f2de`](https://github.com/LTplus-AG/ifc-lite/commit/607f2de78fa5703a605bd5cdffe59a66168d72dd)]:
  - @ifc-lite/mcp@0.26.0

## 0.40.0

### Minor Changes

- [#7461](https://github.com/LTplus-AG/ifc-lite/pull/7461) [`cf190f4`](https://github.com/LTplus-AG/ifc-lite/commit/cf190f42dfbd830fb1fd21046ff3ce5993acd9e2) Thanks [@louistrue](https://github.com/louistrue)! - Persist native Flow BCF intents before effects and refuse duplicate unresolved creates across CLI restarts; add explicit checked-GUID and confirmed-absence recovery.
  
  Require explicit full-collection visibility before native/CLI absence recovery; persist the operator proof marker and refuse release from older unmarked absence checks while retaining anonymous candidate checks.

### Patch Changes

- [#7490](https://github.com/LTplus-AG/ifc-lite/pull/7490) [`eb1a1ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb1a1ce20f80c0b5a71fc73f4e4d25043997db6d) Thanks [@madsik](https://github.com/madsik)! - One specification that throws no longer ends the whole `validateIDS` run ([#7482](https://github.com/LTplus-AG/ifc-lite/issues/7482)). Only a rejected `xs:pattern` (`UnsafeRegexPatternError`) used to be caught per specification; any other error rejected the run and discarded every other specification's verdict. Now an error from evaluating a specification fails that specification with `error: "Specification could not be evaluated: <reason>"`, as a rejected pattern always did (a thrown value that cannot be converted to text, such as `Object.create(null)`, is named by its kind, so formatting the reason can never end the run), and the other specifications are reported, as `runRuleSet` in `@ifc-lite/rules` already does. A host's cancellation (anything thrown with the name `AbortError`, including an object or function abort reason from `signal.throwIfAborted()`) and an exception thrown by the host's own `onProgress` callback end the run, so a host callback failure is never reported as a specification verdict. One callback case changes: on the previous release, an `UnsafeRegexPatternError` thrown by the host's own `onProgress` while a specification validated was caught as that specification's evaluation error (the catch tested only the class, not where the error came from), so each specification it reached was reported as failed with the host's message and the run went on; it now ends the run with the original exception, like any other callback exception. A genuinely rejected IDS pattern still fails only its own specification. The applicability property index that the specifications of a run share now marks an entity as indexed only once its property sets are folded in, so an entity whose sets could not be read is not silently left out of a later specification. A specification with `error` set is an evaluation error, not a `fail` verdict: the buildingSMART corpus, preview, writer round-trip and IfcTester parity tests, the conformance and AI-eval scorers, and `ifc-lite delivery` (whose IDS check now reports `error`, with `erroredSpecifications` and the reasons, as its rules check already does) all treat it so.
- Updated dependencies [[`cf190f4`](https://github.com/LTplus-AG/ifc-lite/commit/cf190f42dfbd830fb1fd21046ff3ce5993acd9e2), [`eb1a1ce`](https://github.com/LTplus-AG/ifc-lite/commit/eb1a1ce20f80c0b5a71fc73f4e4d25043997db6d), [`d3afa55`](https://github.com/LTplus-AG/ifc-lite/commit/d3afa5541ad6b97e8338a3a74927670b6faf9e26), [`b5e0626`](https://github.com/LTplus-AG/ifc-lite/commit/b5e0626725cb6233fef25c8ce69d354146dad310), [`deb7154`](https://github.com/LTplus-AG/ifc-lite/commit/deb7154ca3a3a4dfe16cd1a847f84db828485d61)]:
  - @ifc-lite/flow-nodes@0.9.0
  - @ifc-lite/ids@3.3.3
  - @ifc-lite/sdk@9.3.0
  - @ifc-lite/mcp@0.25.0
  - @ifc-lite/ids-authoring@0.2.3
  - @ifc-lite/rules@0.7.3

## 0.39.1

### Patch Changes

- Updated dependencies [[`9f03019`](https://github.com/LTplus-AG/ifc-lite/commit/9f03019ca64237a2a0805bf2b47031de317b706e), [`e8d3d6c`](https://github.com/LTplus-AG/ifc-lite/commit/e8d3d6cf23aee7ed529d884c7c4f4a21cf6b50d3), [`7cb1fa4`](https://github.com/LTplus-AG/ifc-lite/commit/7cb1fa4ed4140e383de4626306cd8932bcff1711), [`f221e64`](https://github.com/LTplus-AG/ifc-lite/commit/f221e64e0bc1829ccf5271b3fd1deb877d9cc2d3), [`d656e9a`](https://github.com/LTplus-AG/ifc-lite/commit/d656e9ab00d4d89e04846aa4b44ef9ccaea6a44b), [`0eeb6cb`](https://github.com/LTplus-AG/ifc-lite/commit/0eeb6cb8e6c752ba33e249820fc1f776493fc515), [`0eeb6cb`](https://github.com/LTplus-AG/ifc-lite/commit/0eeb6cb8e6c752ba33e249820fc1f776493fc515)]:
  - @ifc-lite/parser@9.5.0
  - @ifc-lite/geometry@7.8.1
  - @ifc-lite/bcf@5.0.1
  - @ifc-lite/ids@3.3.2
  - @ifc-lite/semantic@0.2.1
  - @ifc-lite/sdk@9.2.0
  - @ifc-lite/flow-nodes@0.8.0
  - @ifc-lite/sandbox@2.12.0
  - @ifc-lite/cache@3.7.2
  - @ifc-lite/ids-authoring@0.2.2
  - @ifc-lite/rules@0.7.2
  - @ifc-lite/mcp@0.24.1

## 0.39.0

### Minor Changes

- [#7039](https://github.com/LTplus-AG/ifc-lite/pull/7039) [`0e2f612`](https://github.com/LTplus-AG/ifc-lite/commit/0e2f612fe205f08ab10314abd95f0319dba2cba5) Thanks [@louistrue](https://github.com/louistrue)! - Flow AI nodes with native CLI reviewed pause/resume ([#6923](https://github.com/LTplus-AG/ifc-lite/issues/6923)). Viewer approval controls ship in the next layer; MCP reports AI nodes as unavailable.
  
  - `@ifc-lite/flow-nodes`: new `@ifc-lite/flow-nodes/ai` entry with `ai.classify`, `ai.summarize` and `ai.extract`, which call the host's `FlowHost.ai` service, spend the run's root budget, validate every key, label, citation and span the model returns, report coverage, and pause the run for review.
  - `@ifc-lite/extensions`: the capability catalogue lists `network.ai` (send graph data to the host's AI model provider, red).
  - `@ifc-lite/cli`: `flow run --checkpoint`, `flow review --approve <digest> | --reject` and `flow resume`, with an OpenAI-compatible AI service configured by `IFC_LITE_AI_MODEL` / `IFC_LITE_AI_API_KEY` / `IFC_LITE_AI_BASE_URL` and a per-run budget (`--ai-max-requests`, `--ai-max-output-tokens`). A paused run exits 3.
  - `@ifc-lite/mcp`: `describe_flow` / `run_flow` report AI nodes as unavailable on this host instead of as unknown types.

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite ids` gains three IDS authoring subcommands that need no model: `ids audit <rules.ids>` (IDS 1.0 conformance audit), `ids lint <rules.ids>` (the 43-rule IDSL catalogue, with `--rules`, `--severity CODE=level` and `--fail-on`) and `ids fmt <rules.ids>` (canonical formatting with `--check` and `--write`). All take `--json` where it applies and share one exit-code contract: 0 clean, 1 findings, 2 usage error, unreadable input, or a file the IDS writer refuses. `fmt` writes with the full `@ifc-lite/ids` writer, re-reads what it writes, and refuses instead of dropping content.
  
  `@ifc-lite/ids-authoring` adds the headless helpers behind them: `readStudioDocument` / `studioDocumentFromIds` (node ids derived from the content, so the same XML always gets the same ids), `parseStudioDocument` (validates a document that crossed a process boundary), `writeStudioDocument` / `writeIdsChecked` / `formatIds` (write through an injected `IdsWriter` and prove the XML reads back with every value) and `nodePath` (a node's XML path, e.g. `specifications[0].requirements[1].baseName`).

- [#7152](https://github.com/LTplus-AG/ifc-lite/pull/7152) [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite ids diff <before.ids> <after.ids> [--json|--md]` compares two IDS revisions semantically and exits 1 when they differ. Specifications and facets are paired by the re-identification cascade (identifier, then name and applicability, then similarity), so a rename or an edited requirement reads as one change. `ifc-lite ids explain <rules.ids> [--lang en|de|fr] [--md]` prints every specification in plain language.
  
  `@ifc-lite/ids-authoring` exports the diff behind it as `diffIds(before, after)`, returning `IdsDiffEntry[]` (added / removed / changed, with the XML path, before and after values and one plain-language line).

- [#6645](https://github.com/LTplus-AG/ifc-lite/pull/6645) [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f) Thanks [@louistrue](https://github.com/louistrue)! - Add semantic query, validation, artifact generation and authenticated fixed-provider relay commands using the shared semantic package.

- [#7135](https://github.com/LTplus-AG/ifc-lite/pull/7135) [`5a8dd4e`](https://github.com/LTplus-AG/ifc-lite/commit/5a8dd4e9cbe8ca1f3f7fc4c78a0badc84e8d75d3) Thanks [@louistrue](https://github.com/louistrue)! - Carry native Flow AI response schemas through shared requests and host transports, recording whether the request used JSON Schema or text. Preserve native evidence checks and review checkpoints; compatible headless providers can explicitly enable schema requests.
  
  Add the typed unsupported-schema refusal for known host limitations. The viewer checks Anthropic grammar limits before spending the request budget, and native Flow nodes report the limitation without inventing sent evidence.

- [#6786](https://github.com/LTplus-AG/ifc-lite/pull/6786) [`f04a972`](https://github.com/LTplus-AG/ifc-lite/commit/f04a97289d3130a1d7dc9df056c8b9c5b6d25791) Thanks [@louistrue](https://github.com/louistrue)! - Support explicit authorization for exact literal loopback HTTP origins in shared networking and semantic providers, CLI queries and fixed relay upstreams. Preserve HTTPS defaults, exact host grants, redirect denial and request limits. The viewer local grant is ephemeral and cancels pending retrievals when revoked; portable local endpoint settings never restore authority.

- [#7345](https://github.com/LTplus-AG/ifc-lite/pull/7345) [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2) Thanks [@louistrue](https://github.com/louistrue)! - Add source- and Root-pinned generic IfcGroup creation, complete membership
  replacement, and safe removal through one canonical native graph owner. SDK,
  CLI and sandbox hosts share the same lifecycle; the viewer records one Undo.

### Patch Changes

- [#7111](https://github.com/LTplus-AG/ifc-lite/pull/7111) [`9598390`](https://github.com/LTplus-AG/ifc-lite/commit/9598390e057b49a10370bc7b24112b3eb91ea83d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Numbers in MCP tool text and in the CLI's human-readable output (`ifc-lite info`, the geometry report) are now always grouped the en-US way (`2,500`). They used to follow the host's `LC_ALL` / `LANG`, so a Swedish or German machine printed `2 500` or `2.500`. Structured MCP results and `--json` output are unchanged: they already carried plain numbers.

- [#6666](https://github.com/LTplus-AG/ifc-lite/pull/6666) [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7) Thanks [@louistrue](https://github.com/louistrue)! - Share atomic loaded-model creation for the existing eight ordinary builders across viewer, SDK and the MCP headless backend. Public MCP flows can create the four kinds exposed by existing element-spec nodes: wall, column, beam and slab, with complete recorded undo. Late creation refusals retain all prior records and leave no helper entities. Preserve existing placement and owner-history defaults, and include the IFC2X3 slab PredefinedType attribute in saved records.

- [#7250](https://github.com/LTplus-AG/ifc-lite/pull/7250) [`e8dce32`](https://github.com/LTplus-AG/ifc-lite/commit/e8dce320229c9e70bd54d8d627982f864ff54431) Thanks [@louistrue](https://github.com/louistrue)! - Retain dispatched request grants, deadlines, safe finish reasons, producer-declared prompt versions and versioned logical-input/output-text SHA256 digests in canonical generation receipts. Flow hosts forward native producer versions without persisting raw prompts, responses, credentials or endpoints.
  
  Bind receipt model/route to the actual dispatched identities. Native JSON producers explicitly prepare one parsed snapshot for both dispatch and logical digest; generic opaque custom transports keep unknown input metadata without reflection or changed sent-input semantics.

- [#7083](https://github.com/LTplus-AG/ifc-lite/pull/7083) [`4b17e29`](https://github.com/LTplus-AG/ifc-lite/commit/4b17e29c730cb04a4012ed871139b70eb640f191) Thanks [@louistrue](https://github.com/louistrue)! - Enable explicitly configured AI Flow runs in MCP with durable pending artifacts and a separate digest-approved `resume_flow` call. Continuations recheck graph, native effective model state, current scope and the original root budget, then consume one disk CAS claim. Share the existing compatible provider transport and file checkpoint store with the CLI through separate package entries.
- Updated dependencies [[`667bd74`](https://github.com/LTplus-AG/ifc-lite/commit/667bd747e7aa50c3ca1cf688400517c33fd9b8f5), [`42f66fb`](https://github.com/LTplus-AG/ifc-lite/commit/42f66fb3a0b10786445ab1714c0b2a2d9ea3f20a), [`fc024e3`](https://github.com/LTplus-AG/ifc-lite/commit/fc024e387d27b7ab21e5e6397a97976fafd46726), [`036f227`](https://github.com/LTplus-AG/ifc-lite/commit/036f227605f10d686c8300b1fb5bd95db350df0a), [`9aa09ce`](https://github.com/LTplus-AG/ifc-lite/commit/9aa09cedcea3b146e7b91922bf07603d440e0f5c), [`982e622`](https://github.com/LTplus-AG/ifc-lite/commit/982e6223df02269a76582e6a4b81c665dad2532a), [`8f8fe3b`](https://github.com/LTplus-AG/ifc-lite/commit/8f8fe3b126f25201ebfd338f355eb3787e7ad908), [`6ea7f47`](https://github.com/LTplus-AG/ifc-lite/commit/6ea7f4708d18cd0e92a732860c98d4b68de63284), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`9598390`](https://github.com/LTplus-AG/ifc-lite/commit/9598390e057b49a10370bc7b24112b3eb91ea83d), [`3f681d9`](https://github.com/LTplus-AG/ifc-lite/commit/3f681d952dc2bae1dc715210354cf2705b1edac0), [`08b2a8e`](https://github.com/LTplus-AG/ifc-lite/commit/08b2a8e4874398884e6a1cf0cb2834c6b2cbc999), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`62634ad`](https://github.com/LTplus-AG/ifc-lite/commit/62634ada5a9738590f0546ae4157ec04f8ab9aa3), [`0974706`](https://github.com/LTplus-AG/ifc-lite/commit/097470699749b6ebe6494ec280a59eb5882874e2), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`b4899b0`](https://github.com/LTplus-AG/ifc-lite/commit/b4899b017f037ad629ee2b8a5fa34cdf56e8af72), [`91337ca`](https://github.com/LTplus-AG/ifc-lite/commit/91337cad6306d88b7ad1256b0f637039a19e9573), [`7c00fad`](https://github.com/LTplus-AG/ifc-lite/commit/7c00fadaf7bb702f8fe3d9a98541bd1d3db2d3b2), [`5d3e14f`](https://github.com/LTplus-AG/ifc-lite/commit/5d3e14febefe47f9967efdbb130a6a236c64110f), [`06c45b2`](https://github.com/LTplus-AG/ifc-lite/commit/06c45b21a478f62c5ea8c89a0a8dd0c09fc43e69), [`c61932d`](https://github.com/LTplus-AG/ifc-lite/commit/c61932d4a9d85efe1b0f817a5274a115f0571ee3), [`ee2b091`](https://github.com/LTplus-AG/ifc-lite/commit/ee2b0918c7b82be6c36f49f70dee346e0fe85aad), [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`7d33d8c`](https://github.com/LTplus-AG/ifc-lite/commit/7d33d8cd6917c6a0df5d1b3e6aca741e554c8ba7), [`0e2f612`](https://github.com/LTplus-AG/ifc-lite/commit/0e2f612fe205f08ab10314abd95f0319dba2cba5), [`351ea6d`](https://github.com/LTplus-AG/ifc-lite/commit/351ea6d2de55c1121dcced1e6c36b22888707f66), [`a11f9c6`](https://github.com/LTplus-AG/ifc-lite/commit/a11f9c6cbbff770b19edc013c67e1816517aebcb), [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9), [`e8dce32`](https://github.com/LTplus-AG/ifc-lite/commit/e8dce320229c9e70bd54d8d627982f864ff54431), [`155404e`](https://github.com/LTplus-AG/ifc-lite/commit/155404e8d9aff9be723f8e74612aded08018ab49), [`7dfc298`](https://github.com/LTplus-AG/ifc-lite/commit/7dfc29870b0aa6a593c163592fcb84a92e5dfa19), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`eec7de9`](https://github.com/LTplus-AG/ifc-lite/commit/eec7de970a21a12ef4d09eaed382f45f7210772a), [`90163b6`](https://github.com/LTplus-AG/ifc-lite/commit/90163b66a472635d8ee314db4cd430fde0eb324a), [`0256886`](https://github.com/LTplus-AG/ifc-lite/commit/0256886c10ec0a1dd81eded6f8e6f57914727d68), [`8b7e292`](https://github.com/LTplus-AG/ifc-lite/commit/8b7e29257c2ab04d7831751c2d998ad73f52b1a7), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`42f66fb`](https://github.com/LTplus-AG/ifc-lite/commit/42f66fb3a0b10786445ab1714c0b2a2d9ea3f20a), [`adce280`](https://github.com/LTplus-AG/ifc-lite/commit/adce2807df2123da9013546db40a73e11f52945d), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`6d2d083`](https://github.com/LTplus-AG/ifc-lite/commit/6d2d083b82317cafe12046d38684bc33a8d3b502), [`f969bba`](https://github.com/LTplus-AG/ifc-lite/commit/f969bbac58501b8a09ba3475151a6445146728fc), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`71621d1`](https://github.com/LTplus-AG/ifc-lite/commit/71621d110764c2a3bea2e75c485023c45e57316f), [`4f065c5`](https://github.com/LTplus-AG/ifc-lite/commit/4f065c5bc2893c711e2ac0018254d1cb15cf7fc7), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`f95a559`](https://github.com/LTplus-AG/ifc-lite/commit/f95a559719c9131cc6ae69ee880b46caf585538f), [`fd30c8f`](https://github.com/LTplus-AG/ifc-lite/commit/fd30c8fac106ad06bae5869169377165ebfc8216), [`885055e`](https://github.com/LTplus-AG/ifc-lite/commit/885055e09aebde8bf62a6c0cf98e9efb85b6980f), [`dce974c`](https://github.com/LTplus-AG/ifc-lite/commit/dce974c1a5e505ef89c91ac5cc3443e9c27d918a), [`59b0c5c`](https://github.com/LTplus-AG/ifc-lite/commit/59b0c5c82c66878caed7dde3330f2e274bbf1811), [`693f991`](https://github.com/LTplus-AG/ifc-lite/commit/693f99104df0e7237531f986e1a3c5b015fe49d9), [`62f3961`](https://github.com/LTplus-AG/ifc-lite/commit/62f3961f6680361bf948a00748ce21b2dbef9cb6), [`25a8f4c`](https://github.com/LTplus-AG/ifc-lite/commit/25a8f4c7f4dd7633cf5b082ab77525c054022dcd), [`83c9f35`](https://github.com/LTplus-AG/ifc-lite/commit/83c9f3516acfe895c98cffd13f0f4410bc44b30b), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`9d35d94`](https://github.com/LTplus-AG/ifc-lite/commit/9d35d948627580e8a3a5185ac1c3352494fddcc0), [`7870162`](https://github.com/LTplus-AG/ifc-lite/commit/78701623e2f44677a6cb9e3b40072f90a75c74ab), [`97cb49c`](https://github.com/LTplus-AG/ifc-lite/commit/97cb49c1408e8661db35e914d1a71c2909f1a1dc), [`1ea1c40`](https://github.com/LTplus-AG/ifc-lite/commit/1ea1c4084c53dc941906ac7ed2d2debfa819787a), [`29a1648`](https://github.com/LTplus-AG/ifc-lite/commit/29a1648b3ea56a346012b65ab3b7e41ecd598e8f), [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f), [`7f55425`](https://github.com/LTplus-AG/ifc-lite/commit/7f554255ca96f812c9d65cf2507d46980fe604c6), [`4dce848`](https://github.com/LTplus-AG/ifc-lite/commit/4dce848d025f78ae9394276a7124205aba879dde), [`272ebd8`](https://github.com/LTplus-AG/ifc-lite/commit/272ebd8615d038dc20dd8aec4e3bb88d1acf9fa7), [`a352a79`](https://github.com/LTplus-AG/ifc-lite/commit/a352a79ee372def56f79d0a331aaacfc896a95a9), [`8b81320`](https://github.com/LTplus-AG/ifc-lite/commit/8b813203997c0b3b21cc724c4f820ad83b9b4cf3), [`4b17e29`](https://github.com/LTplus-AG/ifc-lite/commit/4b17e29c730cb04a4012ed871139b70eb640f191), [`93b69a1`](https://github.com/LTplus-AG/ifc-lite/commit/93b69a18804887bd0f187847af1a39f612a96e4d), [`e01b0fe`](https://github.com/LTplus-AG/ifc-lite/commit/e01b0fe6660e8b5d273480662181b4a85763301d), [`29e1088`](https://github.com/LTplus-AG/ifc-lite/commit/29e1088dda6777f7086bd122208ce7bda8db1d89), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`07318f2`](https://github.com/LTplus-AG/ifc-lite/commit/07318f213ad9362528b694e60cf6c058d5adf722), [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`caf0c30`](https://github.com/LTplus-AG/ifc-lite/commit/caf0c3077bf3b132fc60a6805eb849580d6fd5db), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`6a6714b`](https://github.com/LTplus-AG/ifc-lite/commit/6a6714b4e95f25ef43013be354a2ff62674ff07a), [`3eb0418`](https://github.com/LTplus-AG/ifc-lite/commit/3eb041838ce4a55e74dc50db212124be6458e421), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`be7fb60`](https://github.com/LTplus-AG/ifc-lite/commit/be7fb6006ce8be46436a69d6fa611d11043f03ed), [`2a08aeb`](https://github.com/LTplus-AG/ifc-lite/commit/2a08aeb4a1d903e565835d45f7d0bd359823f0a4), [`fd1f8f5`](https://github.com/LTplus-AG/ifc-lite/commit/fd1f8f52fabbde0ecee4d6a5c15635293ff1a15e), [`f43d101`](https://github.com/LTplus-AG/ifc-lite/commit/f43d101f55d5312bc8ab3b0483899d18e19d3500), [`884eea2`](https://github.com/LTplus-AG/ifc-lite/commit/884eea296a54e3af744b9faa618b4fdb3e4da321), [`9d07c95`](https://github.com/LTplus-AG/ifc-lite/commit/9d07c9521aa28827087d73959ba5087d974a6d19), [`2499fdb`](https://github.com/LTplus-AG/ifc-lite/commit/2499fdb249eeffea22fa01c2f0fb12defe812e4a), [`8570465`](https://github.com/LTplus-AG/ifc-lite/commit/8570465acd2f68ef9b6f6e180d86af4636f52454), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`fcad301`](https://github.com/LTplus-AG/ifc-lite/commit/fcad3010976b42d5de194d8018486c4d178d0ddf), [`1dacd47`](https://github.com/LTplus-AG/ifc-lite/commit/1dacd47008744f1f9de48ab20aa4d871c4572ee7), [`5a40ad8`](https://github.com/LTplus-AG/ifc-lite/commit/5a40ad89723df2dca70248c5caaba6d402ffc762), [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb), [`85a7a14`](https://github.com/LTplus-AG/ifc-lite/commit/85a7a14f2d7dfba9373d57540bef570a3adac918), [`b3a9913`](https://github.com/LTplus-AG/ifc-lite/commit/b3a991363d5b5f79cec77901a1ff870635214a95), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`c1a4ede`](https://github.com/LTplus-AG/ifc-lite/commit/c1a4ede360aeab837709b9731940092e1c42d962), [`778bc74`](https://github.com/LTplus-AG/ifc-lite/commit/778bc74ce22572346ed54e3891bb2ad0689e7774), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`73070c2`](https://github.com/LTplus-AG/ifc-lite/commit/73070c2d67c2a0507e6bc5492c090f2df3736881), [`2e2f65a`](https://github.com/LTplus-AG/ifc-lite/commit/2e2f65a66e1375ef6cc52b8a310526de1a36e1a0), [`16514f2`](https://github.com/LTplus-AG/ifc-lite/commit/16514f2b3046f7b3a4900eea0db1ac47d82ff896), [`3ef81ad`](https://github.com/LTplus-AG/ifc-lite/commit/3ef81ad36db5a63f066ff1447bea8172c1c19f73), [`b13a060`](https://github.com/LTplus-AG/ifc-lite/commit/b13a0603dbdca1b660db0626b3ffaed6b57a1da5), [`6364658`](https://github.com/LTplus-AG/ifc-lite/commit/6364658991cbdce5070cdde97e4cdf42a074acf7), [`ae15f9d`](https://github.com/LTplus-AG/ifc-lite/commit/ae15f9dbd01459690e8551ec8ccc62cec94e4f59), [`2a3a7d6`](https://github.com/LTplus-AG/ifc-lite/commit/2a3a7d633a6c9b49c1fa1f58f398c78d90982657), [`f4d37ab`](https://github.com/LTplus-AG/ifc-lite/commit/f4d37abcd7c4fa6f41c82daf81f8f62eb8fd4ae0), [`17e3f19`](https://github.com/LTplus-AG/ifc-lite/commit/17e3f195f52586529539c3cb9bef844dcd82b5fa), [`3ae2e70`](https://github.com/LTplus-AG/ifc-lite/commit/3ae2e70f2fddd42aee87ac3402c740ccd2fa0ed9), [`09745f0`](https://github.com/LTplus-AG/ifc-lite/commit/09745f0f3bb99ac07802ae061f13df92e865683f), [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7), [`a18cb4d`](https://github.com/LTplus-AG/ifc-lite/commit/a18cb4d77b73478de0918a0466f6c93116a3f4c5), [`faf3084`](https://github.com/LTplus-AG/ifc-lite/commit/faf3084dbd0f40a0dafa49bb06c55f8c1be40a7f), [`5a8dd4e`](https://github.com/LTplus-AG/ifc-lite/commit/5a8dd4e9cbe8ca1f3f7fc4c78a0badc84e8d75d3), [`68a0c92`](https://github.com/LTplus-AG/ifc-lite/commit/68a0c92bb287d9627b15f13586a4e063a200d5af), [`f04a972`](https://github.com/LTplus-AG/ifc-lite/commit/f04a97289d3130a1d7dc9df056c8b9c5b6d25791), [`2ea1c5d`](https://github.com/LTplus-AG/ifc-lite/commit/2ea1c5d9c708b5fcbd065e938d72769df3e3483a), [`ffa9be8`](https://github.com/LTplus-AG/ifc-lite/commit/ffa9be8e4164ef0d2e54806ff2a923e0fe52cef9), [`3474bb6`](https://github.com/LTplus-AG/ifc-lite/commit/3474bb6e8be907d6bd1fa58652addf5728bfdee7), [`ed524ea`](https://github.com/LTplus-AG/ifc-lite/commit/ed524ea7e7efe8e22099b82677f580a3bcc1bb51), [`cba05ef`](https://github.com/LTplus-AG/ifc-lite/commit/cba05ef735316ee8415610d520a76ea4873f2b3d), [`04e8c67`](https://github.com/LTplus-AG/ifc-lite/commit/04e8c6752778a444628507478b381ad920979fa6), [`5047fcf`](https://github.com/LTplus-AG/ifc-lite/commit/5047fcfb5d5e18b062dbcd77f95523036bac55b9), [`fe3070c`](https://github.com/LTplus-AG/ifc-lite/commit/fe3070cfb18853dd857554615160806a607dbae2), [`1bb0fe3`](https://github.com/LTplus-AG/ifc-lite/commit/1bb0fe34c8fc46acef6e51f3792f274e1e5be1b9), [`b2a5fb2`](https://github.com/LTplus-AG/ifc-lite/commit/b2a5fb2b97290bb39d2d36be81dd416c15c6a849), [`c373aef`](https://github.com/LTplus-AG/ifc-lite/commit/c373aef5680a2fafc8b270c0040ed97aeeaa5838), [`99aabe5`](https://github.com/LTplus-AG/ifc-lite/commit/99aabe5204988f807b0447c7ffda05d1176b187a), [`295a243`](https://github.com/LTplus-AG/ifc-lite/commit/295a2439e533af87a838ee2f252d87da19755890), [`8a0a03a`](https://github.com/LTplus-AG/ifc-lite/commit/8a0a03a4f9e4ca9cfae457493f0eb50268052ecb), [`b92dd05`](https://github.com/LTplus-AG/ifc-lite/commit/b92dd05495094a47c4a68eb1137a3a1906fc65cc), [`f445a8e`](https://github.com/LTplus-AG/ifc-lite/commit/f445a8eb625428e0fb25dac938f7453b5f74e333), [`2278072`](https://github.com/LTplus-AG/ifc-lite/commit/2278072a762255f0fb2a2d5131167c2ead7af344), [`6b11848`](https://github.com/LTplus-AG/ifc-lite/commit/6b118483a8f3b7c32744071a620cb7055ec87f77), [`525cfba`](https://github.com/LTplus-AG/ifc-lite/commit/525cfba75d3e124d3dae51134cb43a87c258a8d9), [`3a6219b`](https://github.com/LTplus-AG/ifc-lite/commit/3a6219b5ce66df70f272e770b7cedf5041c91ad4)]:
  - @ifc-lite/ai@0.2.0
  - @ifc-lite/flow-nodes@0.7.0
  - @ifc-lite/create@5.0.0
  - @ifc-lite/mutations@3.2.0
  - @ifc-lite/cache@3.7.1
  - @ifc-lite/parser@9.3.0
  - @ifc-lite/mcp@0.24.0
  - @ifc-lite/sdk@9.1.0
  - @ifc-lite/geometry@7.8.0
  - @ifc-lite/ifcx@4.4.0
  - @ifc-lite/sandbox@2.11.0
  - @ifc-lite/extensions@0.11.0
  - @ifc-lite/flow@0.6.0
  - @ifc-lite/export@4.10.0
  - @ifc-lite/semantic@0.2.0
  - @ifc-lite/ids@3.3.0
  - @ifc-lite/ids-authoring@0.2.0
  - @ifc-lite/rules@0.7.0
  - @ifc-lite/wasm@10.4.0
  - @ifc-lite/data@6.2.0
  - @ifc-lite/viewer-core@0.2.26

## 0.38.2

### Patch Changes

- [#6618](https://github.com/LTplus-AG/ifc-lite/pull/6618) [`b13abd0`](https://github.com/LTplus-AG/ifc-lite/commit/b13abd0ef9f6419050f7a2496aa6874a02ef0276) Thanks [@louistrue](https://github.com/louistrue)! - Add portable Flow v2 local file slots and viewer-hosted session automation nodes for checks, retained report documents and PDF artifacts. Refuse missing automation services before headless execution.

- [#6463](https://github.com/LTplus-AG/ifc-lite/pull/6463) [`64c343b`](https://github.com/LTplus-AG/ifc-lite/commit/64c343bfea7de91b2a44a895f6302f3b1a7f70a7) Thanks [@louistrue](https://github.com/louistrue)! - Carry an information-validation rule's `severity` on its validation result ([#6372](https://github.com/LTplus-AG/ifc-lite/issues/6372)). `SpecificationSummary` gains an optional `severity: 'error' | 'warning'` (absent means `'error'`; IDS never sets it), and `runRuleSet` fills it from each rule, so a report consumer can tell warning failures from failures without the rule file. `ifc-lite check` now reads the severity off the report for its `--fail-on` exit code, with unchanged results.
- Updated dependencies [[`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f), [`1051a74`](https://github.com/LTplus-AG/ifc-lite/commit/1051a74edca83eb3e6104562a7a65e0e645ac45b), [`495591f`](https://github.com/LTplus-AG/ifc-lite/commit/495591f97d5c6328bf122b1ed0940149f91d25f8), [`9eeefec`](https://github.com/LTplus-AG/ifc-lite/commit/9eeefec2d62444f6fbb61c7f5ea1a42713e76fe3), [`ff2d452`](https://github.com/LTplus-AG/ifc-lite/commit/ff2d452d8a85a1306fc984dc7b8283c48dd706fc), [`b0617b5`](https://github.com/LTplus-AG/ifc-lite/commit/b0617b5306f4562b2a635ae2f6325297e51d55d3), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`89be760`](https://github.com/LTplus-AG/ifc-lite/commit/89be760d4eb8adba93e9f5660f6e4ceda0c507d5), [`b13abd0`](https://github.com/LTplus-AG/ifc-lite/commit/b13abd0ef9f6419050f7a2496aa6874a02ef0276), [`93098dc`](https://github.com/LTplus-AG/ifc-lite/commit/93098dcb7f4125326db5d602977c5b3f9e9083cb), [`c380322`](https://github.com/LTplus-AG/ifc-lite/commit/c3803226a6a6b11fd23e1472ae5f54d7c4ebc083), [`6dace7b`](https://github.com/LTplus-AG/ifc-lite/commit/6dace7b05927505e9a9529674c635a505ce0c887), [`7780cb0`](https://github.com/LTplus-AG/ifc-lite/commit/7780cb05878c574ebd2a9f631ca6757233e845d3), [`dd8e27c`](https://github.com/LTplus-AG/ifc-lite/commit/dd8e27cccbfd27cc6c16f09d66542c1c9bd17075), [`6acbc17`](https://github.com/LTplus-AG/ifc-lite/commit/6acbc17f88aa58baf5d8f258582b41fc4b6ca094), [`4a9e7ad`](https://github.com/LTplus-AG/ifc-lite/commit/4a9e7ad337bafc495aa02be9e46a6ef130b9a075), [`ba5b8c0`](https://github.com/LTplus-AG/ifc-lite/commit/ba5b8c0de4cf957001cae181b4e1201ce5c86136), [`20c9c90`](https://github.com/LTplus-AG/ifc-lite/commit/20c9c90a658d6d62a544c72ef39e28de2baeac34), [`455ddc3`](https://github.com/LTplus-AG/ifc-lite/commit/455ddc3899ea6a5debce36543de5b8f009bb711f), [`7dda95f`](https://github.com/LTplus-AG/ifc-lite/commit/7dda95f8b39222dc25479c0037b3b806fce24cbb), [`ea8af2c`](https://github.com/LTplus-AG/ifc-lite/commit/ea8af2cefcc4074b2ffd133eddb22f03e34a2a87), [`e01487f`](https://github.com/LTplus-AG/ifc-lite/commit/e01487ff2f40fa758b73b3ec9a6abba9f9ff646b), [`e8ced94`](https://github.com/LTplus-AG/ifc-lite/commit/e8ced940d5cd6c9789f1221c5aeb7cdae883da3b), [`d92c25d`](https://github.com/LTplus-AG/ifc-lite/commit/d92c25da46cc45ac65028ccb452dc3f1703f5615), [`9e2f15b`](https://github.com/LTplus-AG/ifc-lite/commit/9e2f15b9dd46403cc9b06bb882ee3f5c2b16f014), [`003f4ff`](https://github.com/LTplus-AG/ifc-lite/commit/003f4ff7fdc12ab92d601811792baa71b997a3ff), [`64c343b`](https://github.com/LTplus-AG/ifc-lite/commit/64c343bfea7de91b2a44a895f6302f3b1a7f70a7), [`526a91b`](https://github.com/LTplus-AG/ifc-lite/commit/526a91bdf33e2be2d6167df95a68db343b5337c0), [`4c0ebf2`](https://github.com/LTplus-AG/ifc-lite/commit/4c0ebf24c8c7b8470602300d56f0b1bd7c2a01e0), [`2c6be4a`](https://github.com/LTplus-AG/ifc-lite/commit/2c6be4a52f513f174d8eae9bea4e77c7f00edea4), [`1b1ea38`](https://github.com/LTplus-AG/ifc-lite/commit/1b1ea389250d7f0437ae522f0bad893b2c362eed), [`a02add5`](https://github.com/LTplus-AG/ifc-lite/commit/a02add592587ce018ecbfbdda3a08245f7664ff1), [`e3b5f98`](https://github.com/LTplus-AG/ifc-lite/commit/e3b5f98fd6dadb605fea49521eb290b9b5abc704), [`ec983d3`](https://github.com/LTplus-AG/ifc-lite/commit/ec983d378bfccc2b65fb636a76e321a2c9482aa4), [`9d09f9f`](https://github.com/LTplus-AG/ifc-lite/commit/9d09f9fafb8100f995574d2629c7d1f466125225)]:
  - @ifc-lite/create@4.0.0
  - @ifc-lite/geometry@7.7.0
  - @ifc-lite/mcp@0.23.0
  - @ifc-lite/sdk@9.0.0
  - @ifc-lite/wasm@10.3.0
  - @ifc-lite/flow@0.5.0
  - @ifc-lite/flow-nodes@0.6.0
  - @ifc-lite/mutations@3.1.0
  - @ifc-lite/sandbox@2.10.0
  - @ifc-lite/export@4.9.0
  - @ifc-lite/parser@9.2.0
  - @ifc-lite/ids@3.2.0
  - @ifc-lite/rules@0.6.0
  - @ifc-lite/clash@2.4.4
  - @ifc-lite/viewer-core@0.2.25

## 0.38.1

### Patch Changes

- [#6237](https://github.com/LTplus-AG/ifc-lite/pull/6237) [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653) Thanks [@louistrue](https://github.com/louistrue)! - Author openings and wall-hosted doors and windows into a loaded model. `@ifc-lite/create` adds `addOpeningToStore` (an `IfcOpeningElement` plus `IfcRelVoidsElement` cut into an existing `IfcWall` or `IfcSlab`, relative to the host's placement, with the cut depth taken from the host's Body thickness by default), `addHostedDoorToStore` and `addHostedWindowToStore` (the opening plus an `IfcDoor` or `IfcWindow` placed in it and linked by `IfcRelFillsElement`), and `resolveHostAnchor`, which reads the host's placement, storey and body bounds from the file and the mutation overlay. Scripts reach them as `bim.store.addOpening`, `bim.store.addHostedDoor` and `bim.store.addHostedWindow` in the SDK, the CLI, the viewer and the sandbox. MCP throws for these, as it does for the other builders. The exported file meshes with the void cut into the host wall.
- Updated dependencies [[`8901816`](https://github.com/LTplus-AG/ifc-lite/commit/8901816fa9171b1af0a9af5036105db0fa72cb24), [`7020f24`](https://github.com/LTplus-AG/ifc-lite/commit/7020f24b86d9d06ef59791214ee2658b2d1721d0), [`f8303f2`](https://github.com/LTplus-AG/ifc-lite/commit/f8303f2ef22706718b616a20b4c04d22c86d5e4d), [`48e64d4`](https://github.com/LTplus-AG/ifc-lite/commit/48e64d44d418c913860c21e457d9053690ebd66c), [`46efab7`](https://github.com/LTplus-AG/ifc-lite/commit/46efab72317a6f9603f236f6f4784e1c7bdb6be4), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`e89d58b`](https://github.com/LTplus-AG/ifc-lite/commit/e89d58b3ba5ae6f8a94fff72c488904d334782ae), [`28ae5b0`](https://github.com/LTplus-AG/ifc-lite/commit/28ae5b0bf1ce37fd592651113f3e765caa980291), [`bffa875`](https://github.com/LTplus-AG/ifc-lite/commit/bffa875a07ed2b4e3e61e12bc25966278f346d6a), [`7b2f0f9`](https://github.com/LTplus-AG/ifc-lite/commit/7b2f0f9d8bf403bb5e7728498282e7565127b249), [`cd11f20`](https://github.com/LTplus-AG/ifc-lite/commit/cd11f203e11701ce8a9d0364baa4255b71a2fd0e), [`888a9a7`](https://github.com/LTplus-AG/ifc-lite/commit/888a9a72e1b1f59a0692942b15612a62c87033cb), [`8ac81f7`](https://github.com/LTplus-AG/ifc-lite/commit/8ac81f7346ac346d2b8279b44df72a1679d105f3), [`84cd157`](https://github.com/LTplus-AG/ifc-lite/commit/84cd157d5afe30572481bd3c2b96a57c92dbbe19), [`438f9f8`](https://github.com/LTplus-AG/ifc-lite/commit/438f9f89c86ee8d36fc51aa6affa1c400d0657b4), [`64fc00a`](https://github.com/LTplus-AG/ifc-lite/commit/64fc00a700124a9a2ee73a778110704fe49ca36a), [`333e3fe`](https://github.com/LTplus-AG/ifc-lite/commit/333e3fe665ab284c7bcd8219916156f3d57d16c5), [`c1bff6c`](https://github.com/LTplus-AG/ifc-lite/commit/c1bff6c774cc6fbc51d0600d337ad516f3e60a21), [`443e013`](https://github.com/LTplus-AG/ifc-lite/commit/443e013ac6c1b5664a43c9b5df2e5600219c706b), [`d3d2d6f`](https://github.com/LTplus-AG/ifc-lite/commit/d3d2d6fd64ef66ffb6dc4f117c188661ecfa05a5), [`632d6f1`](https://github.com/LTplus-AG/ifc-lite/commit/632d6f1195453b76cc29c4ca3a0f1a7e743bd653), [`fe7f513`](https://github.com/LTplus-AG/ifc-lite/commit/fe7f5130cb1d1d84a694b98f11b734d9ed74e28e), [`96feb08`](https://github.com/LTplus-AG/ifc-lite/commit/96feb088320809beb4f4b8b572f67d9099050dd3), [`c2b72b7`](https://github.com/LTplus-AG/ifc-lite/commit/c2b72b78ac6da3830267eec5f32cc6baf22055d8), [`1edec99`](https://github.com/LTplus-AG/ifc-lite/commit/1edec99fb723acf61863cb6cf30d480dcb69786f), [`e45167d`](https://github.com/LTplus-AG/ifc-lite/commit/e45167dc7c70e1f24c5386da8e7d51834e352db3), [`509a65e`](https://github.com/LTplus-AG/ifc-lite/commit/509a65e267ea45a4f5e8285a1e34b9b54fa70dbb), [`9bd4d3c`](https://github.com/LTplus-AG/ifc-lite/commit/9bd4d3c88336de33eb20d3d405989c1f2d8297cf), [`d0d79ed`](https://github.com/LTplus-AG/ifc-lite/commit/d0d79ed15415c7391640ad0660ad17f8d5ebbb5b), [`c34a4b3`](https://github.com/LTplus-AG/ifc-lite/commit/c34a4b32795eaeaa76e35e5b26c6140b05c230c2), [`09c1970`](https://github.com/LTplus-AG/ifc-lite/commit/09c19701c4373bdda931b52d86fb4c910cfc6e2e), [`a52b5b6`](https://github.com/LTplus-AG/ifc-lite/commit/a52b5b6d7da9a4184e9d4a7d80cdebd16f457161), [`9d1ce44`](https://github.com/LTplus-AG/ifc-lite/commit/9d1ce44abc9e3fdf6a0998c4533e6ed3121a35c4), [`b2562e8`](https://github.com/LTplus-AG/ifc-lite/commit/b2562e85da9e0229fa0c2f24acf5f72c0e7adf41), [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb), [`71b74cf`](https://github.com/LTplus-AG/ifc-lite/commit/71b74cfdbe9f60a8df3ebb728b264dbac2416fd5), [`17bbdf2`](https://github.com/LTplus-AG/ifc-lite/commit/17bbdf29a624072119c22cc1a50538f9edef5ad5), [`88b454a`](https://github.com/LTplus-AG/ifc-lite/commit/88b454a10da0f27b90799cbc1469fccf9d70a2c7), [`05a2221`](https://github.com/LTplus-AG/ifc-lite/commit/05a222113355eea2e89d81acab74c62a5e77aa3f), [`72b6b77`](https://github.com/LTplus-AG/ifc-lite/commit/72b6b77e3ef810c5ea9d22b9e9df178e749094c3), [`3f38367`](https://github.com/LTplus-AG/ifc-lite/commit/3f383676a094ad28724b4fd789e240740a865d64), [`6ea079d`](https://github.com/LTplus-AG/ifc-lite/commit/6ea079d943f6bc95fb8316a100bef1f3eac7d472), [`1eb821b`](https://github.com/LTplus-AG/ifc-lite/commit/1eb821b9e6223fdf0243d3ad3dd7e0ca14e84e13), [`0476281`](https://github.com/LTplus-AG/ifc-lite/commit/0476281b0476ec65564e65b6fc7cfe729a3982bb), [`773a54f`](https://github.com/LTplus-AG/ifc-lite/commit/773a54ff450d872bc6cd49ec7e0a1108b965cf96), [`da22190`](https://github.com/LTplus-AG/ifc-lite/commit/da22190245789a7e3240b8dbb6de5717415ac448), [`b8b8c8f`](https://github.com/LTplus-AG/ifc-lite/commit/b8b8c8fd231df458c1a1af411c98c6d8ee316b77), [`0f52c72`](https://github.com/LTplus-AG/ifc-lite/commit/0f52c72f1ff739ba9f8dc061e45223e9a1307761), [`236b076`](https://github.com/LTplus-AG/ifc-lite/commit/236b076ca7ee967691380335b4637a5be3c61562), [`5eff834`](https://github.com/LTplus-AG/ifc-lite/commit/5eff8349cc35129549327273d938bc49e405bf53), [`eb09636`](https://github.com/LTplus-AG/ifc-lite/commit/eb096369e13edcbb933c989ab87372d5062e975b), [`36fcb46`](https://github.com/LTplus-AG/ifc-lite/commit/36fcb4614d66a4d2fc57ae0efdcb7c8edba4d3d1), [`59b0668`](https://github.com/LTplus-AG/ifc-lite/commit/59b06685f2a0604c0ff305b63d831a81ecaff199), [`10b3a44`](https://github.com/LTplus-AG/ifc-lite/commit/10b3a44ea325740562be7cafab14e28beebd3180), [`673cb3f`](https://github.com/LTplus-AG/ifc-lite/commit/673cb3f38c1eea117c2176565b6937538c3dfaa5), [`0ae5784`](https://github.com/LTplus-AG/ifc-lite/commit/0ae5784d8251134aab778e9c86e787f2f77286cd), [`efc652c`](https://github.com/LTplus-AG/ifc-lite/commit/efc652c475f71b0d884d5c746b3156516618d1e3), [`c94feac`](https://github.com/LTplus-AG/ifc-lite/commit/c94feacf6684a27b99876cc48f1e569bc98d09d2), [`0943da2`](https://github.com/LTplus-AG/ifc-lite/commit/0943da2a068efd24847cdb1282a4c55f766563e4)]:
  - @ifc-lite/data@6.1.0
  - @ifc-lite/create@3.2.0
  - @ifc-lite/export@4.8.0
  - @ifc-lite/parser@9.1.0
  - @ifc-lite/mutations@3.0.0
  - @ifc-lite/clash@2.4.3
  - @ifc-lite/wasm@10.2.0
  - @ifc-lite/rules@0.5.0
  - @ifc-lite/sdk@8.0.0
  - @ifc-lite/geometry@7.6.0
  - @ifc-lite/cache@3.7.0
  - @ifc-lite/ifcx@4.3.0
  - @ifc-lite/query@2.5.2
  - @ifc-lite/ids@3.1.0
  - @ifc-lite/sandbox@2.9.0
  - @ifc-lite/mcp@0.22.1
  - @ifc-lite/extensions@0.10.1
  - @ifc-lite/flow-nodes@0.5.1
  - @ifc-lite/viewer-core@0.2.24
  - @ifc-lite/flow@0.4.1

## 0.38.0

### Minor Changes

- [#5935](https://github.com/LTplus-AG/ifc-lite/pull/5935) [`dff671e`](https://github.com/LTplus-AG/ifc-lite/commit/dff671efe29d9bbc4a1f455fc6b0526d85fb461b) Thanks [@louistrue](https://github.com/louistrue)! - Add OpenCDE Documents API flow nodes and `model.openFromSource` ([#5634](https://github.com/LTplus-AG/ifc-lite/issues/5634), [#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phase 3.4).
  
  `@ifc-lite/flow-nodes` gains `documents.queryVersions` (polls `POST /document-versions` with the previous ETag; outputs a versions table, the new ETag and `changed`, which is `false` on a 304), `documents.download` (downloads a version's file as base64 with its name, size and content type) and `model.openFromSource` (opens downloaded bytes as a model through the new optional `FlowHost.openModel`, gated by the `openModel` backend feature). Every Documents API request goes through `coreNetworkRequest` with the graph's `network.fetch:<host>` grants; the bearer token param takes `{{secret:NAME}}`. `model.select` and `model.byType` gain an optional `modelId` input, so a read can be wired to run after, and on, an opened model.
  
  `@ifc-lite/sandbox`: `coreNetworkRequest` accepts `responseType: 'bytes'` and then returns the capped body as `NetworkResponse.bytes`, unmangled by a text decode. A new `allowNotModified: true` option returns a 304 Not Modified as a response; without it a 304 is still refused like every other 3xx, so existing `http.request` and `bim.network.fetch` behaviour is unchanged.
  
  `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`) implement `openModel` with their own loaders: the opened model becomes the one the rest of the run (and the CLI's `--out`) works on, and MCP registers it for later tool calls. The viewer loads it through `addModel`, the same path as a dropped file.

### Patch Changes

- Updated dependencies [[`a51dd3d`](https://github.com/LTplus-AG/ifc-lite/commit/a51dd3de40b0921f552d0c4a8ba8b9195511d114), [`f64353f`](https://github.com/LTplus-AG/ifc-lite/commit/f64353f10fb643a664a9f3f485ef009b1d2622f8), [`66f3d7e`](https://github.com/LTplus-AG/ifc-lite/commit/66f3d7eb085e77a27e4a0bae096daa70b43620c9), [`dff671e`](https://github.com/LTplus-AG/ifc-lite/commit/dff671efe29d9bbc4a1f455fc6b0526d85fb461b), [`f34299c`](https://github.com/LTplus-AG/ifc-lite/commit/f34299ca63a368dbaa68ad911f628eabb49dbcde), [`96b0404`](https://github.com/LTplus-AG/ifc-lite/commit/96b04045f0f3708a453ed18f23c54a1a0745ed42), [`43f40a1`](https://github.com/LTplus-AG/ifc-lite/commit/43f40a12c9bad0cc3515819b204a9b41339367dc), [`f30de14`](https://github.com/LTplus-AG/ifc-lite/commit/f30de14f957df133a3b6be8aa61fea934d76956a), [`d85e898`](https://github.com/LTplus-AG/ifc-lite/commit/d85e8980fcebe59a2b6886b117056790023cb81b), [`3396e12`](https://github.com/LTplus-AG/ifc-lite/commit/3396e1241d8111c530b546659d006a35b6a5aed6)]:
  - @ifc-lite/flow-nodes@0.5.0
  - @ifc-lite/bcf@5.0.0
  - @ifc-lite/mutations@2.8.0
  - @ifc-lite/sandbox@2.8.0
  - @ifc-lite/mcp@0.22.0
  - @ifc-lite/create@3.1.0
  - @ifc-lite/export@4.7.4
  - @ifc-lite/wasm@10.1.2
  - @ifc-lite/clash@2.4.2
  - @ifc-lite/sdk@7.1.3
  - @ifc-lite/rules@0.4.1

## 0.37.0

### Minor Changes

- [#5446](https://github.com/LTplus-AG/ifc-lite/pull/5446) [`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef) Thanks [@louistrue](https://github.com/louistrue)! - Add outbound network requests and environment secrets to flow graphs ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phases 3.3/3.5), deny-by-default throughout.
  
  `@ifc-lite/extensions` gains a `secret` capability scope: `secret.read:<NAME>` grants a graph read access to one named env var, with a strict exact-match target (`[A-Z][A-Z0-9_]*`, no glob, no universal wildcard) — the one capability target grammar stricter than the general pattern grammar.
  
  `@ifc-lite/sandbox` gains `bim.network.fetch`, gated by a new `network` permission (off by default) plus an exact-host allow-list re-checked on every call against the running graph's actual `network.fetch:<host>` grants. Requests are restricted to `https:`, matched against `new URL(url).hostname` (never the raw URL string, so userinfo/suffix spoofing is rejected by construction), refuse every redirect, cap the response body mid-stream, enforce a combined timeout/abort signal, and strip `Host`/`Cookie`/hop-by-hop headers. The core request logic (`network-request.ts`) is the single implementation shared by the sandbox bridge and the new `HttpRequest` flow node.
  
  `@ifc-lite/flow-nodes` gains the `http.request` node and a `secrets.ts` module: a node param may reference `{{secret:NAME}}`, validated against the graph's declared `secret.read:<NAME>` capabilities and the real environment BEFORE a run starts (an undeclared or unset reference is a validation error, never a silently empty string), then substituted into a throwaway copy of the document. Every resolved secret at least 6 characters long is redacted (`<secret:NAME>`) from run logs, node outputs, and errors — applied at the outer boundary, so a secret that comes back inside a fetched response body is still caught.
  
  Secrets resolve from `process.env` ONLY in `ifc-lite flow run` (`@ifc-lite/cli`) and MCP's `run_flow` (`@ifc-lite/mcp`), which now also redact their `--json`/tool-result output. The viewer's `HostFeatures.secrets` stays always-empty (the browser has no `process.env`), so a graph referencing a secret is reported `unavailable` before it runs, not mid-run; `HostFeatures.network` is `true` there too, so `http.request` runs subject to the browser's own CORS enforcement, surfacing a blocked cross-origin request as an explicit CORS-likely error rather than a silent empty result.
  
  `@ifc-lite/flow` now owns the `{{secret:NAME}}` grammar (`referencedSecrets`, `replaceSecretRefs`), and `checkAvailability` reports a node whose params reference a secret the host lacks as `unavailable`, so `flow validate` no longer calls such a graph runnable.

### Patch Changes

- [#5945](https://github.com/LTplus-AG/ifc-lite/pull/5945) [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5) Thanks [@louistrue](https://github.com/louistrue)! - `@ifc-lite/data` builds for the browser again. 5.3.0 exported `readPackageVersion` and `UNKNOWN_VERSION` from the package root with a static `node:fs` import, so every Vite app that bundles `@ifc-lite/data` failed its production build on `"readFileSync" is not exported by "__vite-browser-external"` ([#5767](https://github.com/LTplus-AG/ifc-lite/issues/5767)). Both now live on a Node-only subpath, `@ifc-lite/data/node`, and are no longer exported from the root (breaking: import them from `@ifc-lite/data/node`). `@ifc-lite/cli` and `@ifc-lite/mcp` import from there. A test bundles the package root for the browser and fails on any Node builtin reaching it.
- Updated dependencies [[`ca5ff8d`](https://github.com/LTplus-AG/ifc-lite/commit/ca5ff8d98979cbcadd1644e32ddad4990d178eb4), [`7fae2b8`](https://github.com/LTplus-AG/ifc-lite/commit/7fae2b8b2d6264a90af3235d95e0a4f6c257b9d7), [`bf32c6a`](https://github.com/LTplus-AG/ifc-lite/commit/bf32c6a128d9ce1c8d9d2a0efcfe7f8754c3d01c), [`d376d2c`](https://github.com/LTplus-AG/ifc-lite/commit/d376d2c02ff35ea25efca5983626fa0b8073bc90), [`f947f8e`](https://github.com/LTplus-AG/ifc-lite/commit/f947f8e92e23535fe4e6ba21c2ebd2a854540ce5), [`975c430`](https://github.com/LTplus-AG/ifc-lite/commit/975c43086065cc7eaaf841d18f6f5ecbe626f0bd), [`b218ab4`](https://github.com/LTplus-AG/ifc-lite/commit/b218ab440fc09011c6bb1d39524525120e119cb1), [`e095908`](https://github.com/LTplus-AG/ifc-lite/commit/e0959083fa58854ce536c0a68d7b0c52f824f5ef), [`d83d9fe`](https://github.com/LTplus-AG/ifc-lite/commit/d83d9fe4138e0d6ae64a3ed439c8a5c9a280878a), [`91b1340`](https://github.com/LTplus-AG/ifc-lite/commit/91b1340bbba42abc42d9842169e422b540aa96eb), [`dcdc8df`](https://github.com/LTplus-AG/ifc-lite/commit/dcdc8dff3ea9e0588ffcce802b0f3ec781082f2e), [`ccc491e`](https://github.com/LTplus-AG/ifc-lite/commit/ccc491efac18ce496af47c91b1ef4fc04ebecca5), [`7215c2a`](https://github.com/LTplus-AG/ifc-lite/commit/7215c2a9344ede37c90680e1eb2a6c2b70c0ee3d), [`e6ebbef`](https://github.com/LTplus-AG/ifc-lite/commit/e6ebbefde52670adbdb0c35bc19baed0453ca42f), [`e40213f`](https://github.com/LTplus-AG/ifc-lite/commit/e40213f0806bf40fcbd1a93bce68fb7ad791bcef), [`a2e5d2d`](https://github.com/LTplus-AG/ifc-lite/commit/a2e5d2d9aa578efeb6d3becdc94335650b89f67d), [`5c02af8`](https://github.com/LTplus-AG/ifc-lite/commit/5c02af8b7fda4d2fe53f79d3f00b9d192fc664d9), [`356e151`](https://github.com/LTplus-AG/ifc-lite/commit/356e151813f37be4ceaf8699251be09c1149ffca), [`42b3f21`](https://github.com/LTplus-AG/ifc-lite/commit/42b3f214290d6c7d5fb27f697ec8451b323aabd4), [`a0e1bfe`](https://github.com/LTplus-AG/ifc-lite/commit/a0e1bfe567e3a892287faa8ee3e1b3610b59511d), [`11478f7`](https://github.com/LTplus-AG/ifc-lite/commit/11478f7b7e3b530a6111874bb233fada1a36d785), [`ddebcd9`](https://github.com/LTplus-AG/ifc-lite/commit/ddebcd91b999d6304e19358f90d142cd439a420a), [`cddb321`](https://github.com/LTplus-AG/ifc-lite/commit/cddb32122c9d628b635910158a06fa5a94c0071a), [`6bf4181`](https://github.com/LTplus-AG/ifc-lite/commit/6bf418103e872f13666037ae4868e03468e3840c), [`d2cfb9e`](https://github.com/LTplus-AG/ifc-lite/commit/d2cfb9e66affc2674d6de5da44ecdc5d8a76b59e), [`4c7bd47`](https://github.com/LTplus-AG/ifc-lite/commit/4c7bd47e5e8c9bf62d88af6260cc6384a77e0cdf), [`a3dfacb`](https://github.com/LTplus-AG/ifc-lite/commit/a3dfacb2862d1db09267ebe52707193630c35ff7), [`477c1d5`](https://github.com/LTplus-AG/ifc-lite/commit/477c1d5ef5bb5057ff12f9d074270ec2359b39e1), [`db7f991`](https://github.com/LTplus-AG/ifc-lite/commit/db7f991eb63998c65389a28e7331ac984a5448ad)]:
  - @ifc-lite/flow-nodes@0.4.0
  - @ifc-lite/bcf@4.2.1
  - @ifc-lite/clash@2.4.1
  - @ifc-lite/wasm@10.1.1
  - @ifc-lite/create@3.0.0
  - @ifc-lite/data@6.0.0
  - @ifc-lite/mcp@0.21.0
  - @ifc-lite/parser@9.0.0
  - @ifc-lite/rules@0.4.0
  - @ifc-lite/export@4.7.3
  - @ifc-lite/extensions@0.10.0
  - @ifc-lite/sandbox@2.7.0
  - @ifc-lite/flow@0.4.0
  - @ifc-lite/ids@3.0.3
  - @ifc-lite/mutations@2.7.1
  - @ifc-lite/sdk@7.1.2
  - @ifc-lite/viewer-core@0.2.23
  - @ifc-lite/cache@3.6.1
  - @ifc-lite/geometry@7.5.2
  - @ifc-lite/ifcx@4.2.1
  - @ifc-lite/query@2.5.1

## 0.36.1

### Patch Changes

- [#5686](https://github.com/LTplus-AG/ifc-lite/pull/5686) [`90221d2`](https://github.com/LTplus-AG/ifc-lite/commit/90221d2f2928e8580050ddf9c26b5165f26af183) Thanks [@louistrue](https://github.com/louistrue)! - User-facing output uses the canonical IFC EXPRESS class name everywhere, as AGENTS.md requires. STEP stores class names UPPERCASE and `entityIndex.byType` is keyed by that raw spelling, so three surfaces printed `IFCWALLSTANDARDCASE` where `IfcWallStandardCase` belongs:
  
  - `ifc-lite info` mapped `typeCounts` through `IFC_ENTITY_NAMES` but not the drop census, so one report showed the same class both ways — `IfcIndexedPolygonalFace` under "Other types" and `IFCINDEXEDPOLYGONALFACE` under "Skipped classes".
  - `ifc-lite gym`'s observation was raw throughout. That is the machine-readable contract an agent consumes, and it disagreed with `info --json` on the same model.
  - The export's withheld-entity warning (reached via `ifc-lite anonymize`) named the raw class. The uppercase form is still used for the `IFCREL*` and style-rescue matching it is load-bearing for; only the message changes.

- [#5569](https://github.com/LTplus-AG/ifc-lite/pull/5569) [`019630b`](https://github.com/LTplus-AG/ifc-lite/commit/019630b1d222d60a981d226d9355efe72d58383a) Thanks [@louistrue](https://github.com/louistrue)! - `simplify --json`, `lod --json`, `extract-entities --json` and the `gym` NDJSON protocol now put only their payload on stdout. All four drove the geometry pipeline without first calling `routeConsoleDiagnosticsToStderr()`, so roughly 25 lines of `[IFC-LITE] Opening classifier: …` arrived ahead of the document and `JSON.parse` failed on character 1 — while the exit code stayed 0. `gym`'s consumer got non-JSON on the very first line it read, before it could send a message.

- [#5579](https://github.com/LTplus-AG/ifc-lite/pull/5579) [`e48f59b`](https://github.com/LTplus-AG/ifc-lite/commit/e48f59b0cadf092335a84ce85b4d970e653b7d2c) Thanks [@louistrue](https://github.com/louistrue)! - In-store authoring walks, review follow-up ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)): storeys are enumerated from the edited model (`listStoreys` takes an optional overlay; a deleted storey is no longer listed), a created wall retyped out of the divider set no longer bounds rooms, queued positional edits to containment/aggregation relationships are honoured, and the overlay is snapshotted once per walk. The headless `bim.spaces` backend passes the session's mutation view.

- [#5648](https://github.com/LTplus-AG/ifc-lite/pull/5648) [`e7fc638`](https://github.com/LTplus-AG/ifc-lite/commit/e7fc638d9dc428a46a6581dc1d76de7a03b1dd59) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite create storey` works instead of rejecting itself. `storey` was listed in `ELEMENT_TYPES` — so it passed the usage check and appeared in `--help` — but `addElement`'s switch had no case for it, so it fell through to `default` and fataled with `Unknown element type: storey`, printing the very list that had just offered it. `createCommand` already builds the project's storey before dispatching, so the type now returns that storey: a bare project/site/building/storey skeleton, with `--storey` and `--elevation` honoured and `--pset`/`--qset`/`--material` still attaching to something real.
  
  The advertised count was wrong in four places at once (28 real, 29 in the error list, "30+" in the CLI help and package README, "29 element types" in the guide). It is 29 everywhere now, and a test drives every entry in `ELEMENT_TYPES` through `addElement` so a listed-but-unbuildable type cannot come back.

- [#5652](https://github.com/LTplus-AG/ifc-lite/pull/5652) [`55922f8`](https://github.com/LTplus-AG/ifc-lite/commit/55922f8da5c781d2c6650b0e4e5f2d867f25bf31) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite extract-entities --type IfcWall` selects `IfcWallStandardCase` too, as `query`, `export`, `anonymize` and `mutate` all already do on the same input. It compared `inst.type === t.toUpperCase()` exactly, so the verbatim example in `docs/guide/cli.md` — `--type IfcWall` on a model whose 13 walls are all `IfcWallStandardCase` — selected nothing and exited 1. Because this command runs its own lightweight STEP parse and has no resolved schema version, it uses `expandTypes`' documented no-version union across the bundled schemas rather than picking one table on the caller's behalf.
  
  An empty selection also names the selector that came back empty (`nothing in this file matches --type IfcTank`) instead of advising you to use the flag you just used.

- [#5688](https://github.com/LTplus-AG/ifc-lite/pull/5688) [`849b138`](https://github.com/LTplus-AG/ifc-lite/commit/849b1383f6f5e8706ae223df688b7bd6d2edab3d) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite mutate --json` no longer reports a mutation that did not happen. `applyAttributeMutations` skips an attribute the entity has no slot for and warns on stderr, but it returned only the rewritten text, so the command could not see the skip: it counted one mutation per target unconditionally and published `mutated: 1, warnings: []` for a record it had left byte-identical. It now returns `{ content, applied, skipped }`, the count excludes entities whose every requested attribute was refused, and the JSON carries a `skipped` array with the express id, the attribute, a machine-readable `reason` and the same sentence that goes to stderr.

- [#5699](https://github.com/LTplus-AG/ifc-lite/pull/5699) [`44d4b2c`](https://github.com/LTplus-AG/ifc-lite/commit/44d4b2c03bb21752bb0bb30d387f6c0ddb1865cf) Thanks [@louistrue](https://github.com/louistrue)! - `--out` is documented where it works, and refused where it does not. It was listed under the global `Options:` block as "Write output to file instead of stdout", but 21 of the 37 commands parse no such flag — so `ifc-lite info model.ifc --json --out info.json` wrote to stdout, created no file, and exited 0. The same was true of `query`, `stats`, `validate`, `props`, `schema`, `diff`, `ask`, `schedule`, `clash` and `ids`. It is now removed from the global list (the 16 commands that do take it already show `--out F` on their own line), and passing it to a command that cannot use it fails with a message naming the redirect to use instead and which commands do accept it.

- [#5714](https://github.com/LTplus-AG/ifc-lite/pull/5714) [`6bd9859`](https://github.com/LTplus-AG/ifc-lite/commit/6bd98593582d0f0f411740b24bbc6181c3f305d8) Thanks [@louistrue](https://github.com/louistrue)! - The CLI refuses a truncated or entity-less IFC file instead of summarising it. A truncated file does not fail to parse — it parses to a prefix — and the loader's only check was `ISO-10303-21` somewhere in the first 256 bytes, so `ifc-lite info` reported "Entities: 59" and exited 0 for the first 4 KB of a real model, and "Schema: IFC4" for a 22-byte `ISO-10303-21;\nHEADER;\n` stub that declares no schema at all. Both now fail with a message saying which is wrong: a missing `END-ISO-10303-21;` terminator means the bytes are truncated, and a file with no `DATA;` section carries no entities. Both scans are bounded (256-byte tail, 64 KB head) so a hundreds-of-megabyte model costs nothing extra.

- [#5586](https://github.com/LTplus-AG/ifc-lite/pull/5586) [`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398) Thanks [@louistrue](https://github.com/louistrue)! - The MCP server reports the version you can actually install. `VERSION` was the literal `'0.1.0'`, so `--version`, `--help` and the `serverInfo` block of every MCP `initialize` handshake announced 0.1.0 while the package was at 0.19.0 — in the one field a client UI puts in front of an operator.
  
  The CLI had already paid for this exact mistake (a hard-coded `'0.4.0'` that `--version` still reported at 0.22.0) and fixed it with a `readCliVersion` helper. Rather than copy that helper into a second package, it moves to `@ifc-lite/data` as `readPackageVersion`, which both already depend on, so the two shipped servers cannot drift apart on how they answer `--version`. Its behaviour is unchanged: a broken install reports `0.0.0-unknown` on stderr rather than inventing a plausible number.

- [#5692](https://github.com/LTplus-AG/ifc-lite/pull/5692) [`617cf4c`](https://github.com/LTplus-AG/ifc-lite/commit/617cf4c8a3889c2b7f040b9b489e07ba3a6b55d4) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite <command> --help` describes that command instead of printing the global help. `main()` answered `--help` before dispatch with the command still in `args`, so all 37 subcommands returned the same page — and the CLI's own docs tell LLM users to "discover all capabilities by running `ifc-lite --help`", with no second level to discover. It also made the real per-command help already written in `layer`, `ref` and `ext` unreachable: those handlers test for `--help` and were never reached. Those three now answer for themselves; every other command gets its entry from the `Commands:` block, continuation lines included, plus a link to the full reference. An unrecognised name still falls back to the global page.
- Updated dependencies [[`90221d2`](https://github.com/LTplus-AG/ifc-lite/commit/90221d2f2928e8580050ddf9c26b5165f26af183), [`e682e6d`](https://github.com/LTplus-AG/ifc-lite/commit/e682e6da5f939aeca5940a65dd1cd338955e9c0f), [`5cfc6ff`](https://github.com/LTplus-AG/ifc-lite/commit/5cfc6ffd905db7fb512bddf1ddfa392c2156bd09), [`e48f59b`](https://github.com/LTplus-AG/ifc-lite/commit/e48f59b0cadf092335a84ce85b4d970e653b7d2c), [`1909a6a`](https://github.com/LTplus-AG/ifc-lite/commit/1909a6ac6b9934c8793b6e6be8f80dfece3fd44e), [`0d25941`](https://github.com/LTplus-AG/ifc-lite/commit/0d25941ceadd2d5842bcd8a3d15fc21793ecfc63), [`00d6837`](https://github.com/LTplus-AG/ifc-lite/commit/00d68371ac6ab87fafa4bc5f0add2468a7e8a398)]:
  - @ifc-lite/export@4.7.2
  - @ifc-lite/clash@2.4.0
  - @ifc-lite/wasm@10.1.0
  - @ifc-lite/create@2.9.2
  - @ifc-lite/extensions@0.9.0
  - @ifc-lite/sdk@7.1.1
  - @ifc-lite/mcp@0.20.2
  - @ifc-lite/data@5.3.0
  - @ifc-lite/flow-nodes@0.3.1
  - @ifc-lite/ids@3.0.2
  - @ifc-lite/rules@0.3.2

## 0.36.0

### Minor Changes

- [#5377](https://github.com/LTplus-AG/ifc-lite/pull/5377) [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df) Thanks [@louistrue](https://github.com/louistrue)! - `HeadlessBackend` gains a `tableAccess()` method (entity table + mutation view + string lookup for its one model) and `createHeadlessContext()` now also returns the `backend` it built. Both are additive, wiring `ifc-lite flow run` up to `@ifc-lite/flow-nodes`' `table.joinByKey` `tag`/`property` match strategies (issue [#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167) phase 3.2).

- [#5238](https://github.com/LTplus-AG/ifc-lite/pull/5238) [`73cef7f`](https://github.com/LTplus-AG/ifc-lite/commit/73cef7f6a818b314193d36c7107a3dac1ceb9250) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ext test` now exits non-zero for a bundle that declares no tests, instead of vacuously passing on `summary.failed === 0` with nothing to fail; `--json` output now carries an `ok` field so a script does not have to infer this from `passed`/`failed` both being `0`. `ids --locale <value> <file.ifc> <rules.ids>` and `rekey --lineage <file> <table>` (with any value-taking flag before the positional path) now resolve the real file paths instead of consuming the flag's value as a positional argument. A CI pipeline relying on the previous `ext test` exit-0-on-empty behaviour will now see a failure on that path — a deliberate, minor behaviour change.

### Patch Changes

- [#5255](https://github.com/LTplus-AG/ifc-lite/pull/5255) [`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88) Thanks [@louistrue](https://github.com/louistrue)! - Enumerate live IFC entities through one mutation-aware boundary in headless queries.

- [#5316](https://github.com/LTplus-AG/ifc-lite/pull/5316) [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9) Thanks [@louistrue](https://github.com/louistrue)! - Allow `resolveSpatialAnchor` to read the effective entity set through an optional mutation view. In-store authoring can now target a created storey or placement and will not reuse deleted or retyped-away owner history, contexts, storeys or placements ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). CLI and viewer authoring pass their live views.
  
  `StoreEditor.getMutationView()` gives in-store helpers the same effective read context; generated spaces now resolve their anchor through it.

- [#5274](https://github.com/LTplus-AG/ifc-lite/pull/5274) [`c39ee93`](https://github.com/LTplus-AG/ifc-lite/commit/c39ee93eda45cade5b985972c4e090817e650377) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite ids` now exits non-zero and reports "declares zero specifications" (as a machine-readable `error` field in `--json` output, and in the human-readable result line) when the given IDS file declares zero specifications. Previously both output paths derived the exit code only from `failedSpecifications`, so an empty ruleset reported `Result: PASS` and exited `0` even though nothing was evaluated. Specifications that exist but legitimately match no entities are unaffected and continue to pass.
  
  `ifc-lite layer publish --check <spec.ids>=<report.json>` also refuses a report that declares zero specifications. It used to record such a report as a passing check, which could satisfy a `requiredChecks` ref policy even though nothing had been evaluated.

- [#5462](https://github.com/LTplus-AG/ifc-lite/pull/5462) [`337aab4`](https://github.com/LTplus-AG/ifc-lite/commit/337aab4f4f7dbb37834502414eac69561ccae932) Thanks [@louistrue](https://github.com/louistrue)! - Honor history-free relationship endpoint edits in CLI and MCP reads.

- [#5303](https://github.com/LTplus-AG/ifc-lite/pull/5303) [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1) Thanks [@louistrue](https://github.com/louistrue)! - Fix `StoreEditor.removeEntity()` returning `false` and deleting nothing for a property or quantity atom the parser deferred out of `entityIndex.byId` (`deferPropertyAtomIndex: true`, the canonical example in the parsing guide), even though `StoreEditor.hasEntity()` reported that entity present. Callers that ignore the returned boolean silently kept the entity. The source-index membership test is now one shared predicate, `storeHasSourceEntity(store, expressId)` (new export), used by `StoreEditor`'s `addEntity`, `removeEntity` and `hasEntity` and by the CLI and MCP headless backends, so these checks can no longer disagree about whether an entity exists.

- [#5237](https://github.com/LTplus-AG/ifc-lite/pull/5237) [`1c95bbb`](https://github.com/LTplus-AG/ifc-lite/commit/1c95bbb28cd16de9a66a6adf34b07564d821864d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ext init`'s scaffolded starter extension: `hello.js` used `export default function hello(ctx)` and called `ctx.log`/`ctx.notify`, neither of which the extension host or the test runner support (entry scripts are non-module and always invoke a top-level function named `run`; `ctx` is `{ bim }`). The scaffolded manifest also declared zero tests. A freshly scaffolded bundle's own starter command and test now run under `ifc-lite ext test` out of the box.

- [#5301](https://github.com/LTplus-AG/ifc-lite/pull/5301) [`316c0bf`](https://github.com/LTplus-AG/ifc-lite/commit/316c0bf248ca2573cc63acf421e4ccba4c7638c7) Thanks [@louistrue](https://github.com/louistrue)! - Resolve cost authoring's `IfcOwnerHistory` from the effective entity set, including overlay creations and type changes in the viewer and CLI hosts ([#5249](https://github.com/LTplus-AG/ifc-lite/issues/5249)). SDK callers may pass the mutation view as a third argument; the two-argument source-only call remains available.
- Updated dependencies [[`2523acc`](https://github.com/LTplus-AG/ifc-lite/commit/2523acc5881252316439de2f69f7fab4266d559f), [`5909977`](https://github.com/LTplus-AG/ifc-lite/commit/5909977e0631cc242c421b5ded6c887acadd92ba), [`77f5e16`](https://github.com/LTplus-AG/ifc-lite/commit/77f5e16e939aac5d28301c56a29c04472aa90792), [`610c3a1`](https://github.com/LTplus-AG/ifc-lite/commit/610c3a1d60c76850c2d2cc839e176f97ec0e2ca6), [`35b8b23`](https://github.com/LTplus-AG/ifc-lite/commit/35b8b238821138d6c5bc94d3ad51abf832677a88), [`8d45322`](https://github.com/LTplus-AG/ifc-lite/commit/8d45322f544ba1c3a6352303dfb048cc5d3836a6), [`83284a9`](https://github.com/LTplus-AG/ifc-lite/commit/83284a947d9adb9e1ece28f9d5ee7166722be1e5), [`992f553`](https://github.com/LTplus-AG/ifc-lite/commit/992f55304ca0ec8ed5be3b4eabab429c68808a7e), [`bc22259`](https://github.com/LTplus-AG/ifc-lite/commit/bc222597e04bfa46d8fc331913615ec72d25bc64), [`32ac1f9`](https://github.com/LTplus-AG/ifc-lite/commit/32ac1f9846a5703c63ea859e5aeaf224f164db0c), [`0ddc31a`](https://github.com/LTplus-AG/ifc-lite/commit/0ddc31a0d4f321e4f4f43dd3e95572972c7937bb), [`c8fcbfb`](https://github.com/LTplus-AG/ifc-lite/commit/c8fcbfbfcc8e45526ef93c84ee8a254df586c10b), [`45ddd91`](https://github.com/LTplus-AG/ifc-lite/commit/45ddd91d1cee1c261ca5f1b1d0087fb2e070690f), [`7bab13a`](https://github.com/LTplus-AG/ifc-lite/commit/7bab13af06b8d8778f6cdb513ad299e760e55074), [`809e2ba`](https://github.com/LTplus-AG/ifc-lite/commit/809e2baa4b796a91ea2a2dbd52ae29e7dd4ef5ff), [`d8f7c64`](https://github.com/LTplus-AG/ifc-lite/commit/d8f7c643703012c55a41a1e8224db6e21a0c66b3), [`e66c849`](https://github.com/LTplus-AG/ifc-lite/commit/e66c849b6a79de9691a1e70ee3b2b593c5327fa1), [`51cb84d`](https://github.com/LTplus-AG/ifc-lite/commit/51cb84d29c5d6add21d94ffd9947f7c6884f5b39), [`eb8c3d6`](https://github.com/LTplus-AG/ifc-lite/commit/eb8c3d66a8a9091aecb947ceeb2b2dcae189d533), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`a250a92`](https://github.com/LTplus-AG/ifc-lite/commit/a250a928b1c8c64ac6153136772fe6c71398eee9), [`b8a9cde`](https://github.com/LTplus-AG/ifc-lite/commit/b8a9cde0a7dfe40137632bf083875961efb57c1a), [`617da29`](https://github.com/LTplus-AG/ifc-lite/commit/617da29bc17326105dd1143385c967210e529a43), [`73c0c5d`](https://github.com/LTplus-AG/ifc-lite/commit/73c0c5de3981987d6672de19cef2c64d61259277), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`dabc489`](https://github.com/LTplus-AG/ifc-lite/commit/dabc48987aca1392685218dd31641f8dbadf9590), [`60f70f9`](https://github.com/LTplus-AG/ifc-lite/commit/60f70f93c9cdf9948f1a7325efb1e157a09d3a60), [`bd15b3f`](https://github.com/LTplus-AG/ifc-lite/commit/bd15b3f607f43ab47c8f4d530ed95231f802e15c), [`eebb00e`](https://github.com/LTplus-AG/ifc-lite/commit/eebb00e52719e0254d1626f791740ce7fe7489a9), [`94324e2`](https://github.com/LTplus-AG/ifc-lite/commit/94324e2a69a6cf41cf23488ccdc56b2b7d2c069f), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`46f79e3`](https://github.com/LTplus-AG/ifc-lite/commit/46f79e38649c6d78753587aeaefbf3d5bbef0d95), [`7ac41e9`](https://github.com/LTplus-AG/ifc-lite/commit/7ac41e9c1899763be20d4f7fa501f8b9f955ec96), [`29688df`](https://github.com/LTplus-AG/ifc-lite/commit/29688df238998baea77b3fe55afe113b40c13eae), [`d6f65a0`](https://github.com/LTplus-AG/ifc-lite/commit/d6f65a009b72bef2f11c65e2b577b4d621abd0eb), [`4041f2f`](https://github.com/LTplus-AG/ifc-lite/commit/4041f2f75ae136a400e11de5c546bb136e97e8ef), [`a341dc9`](https://github.com/LTplus-AG/ifc-lite/commit/a341dc9512531a353c12d264b806a527d8de63f6), [`b9206c9`](https://github.com/LTplus-AG/ifc-lite/commit/b9206c94dceef0041dcf37e4cfe44cf09f4b4d7b), [`70ad6a7`](https://github.com/LTplus-AG/ifc-lite/commit/70ad6a7c77b73d6a04a7d842a64ce4a014451e68), [`52d30de`](https://github.com/LTplus-AG/ifc-lite/commit/52d30de0ae3fc8ef6322191bd1831483b93d485f), [`3166183`](https://github.com/LTplus-AG/ifc-lite/commit/31661831c8137f31aa6c3b0da286832ed6e16a7b), [`1c12066`](https://github.com/LTplus-AG/ifc-lite/commit/1c12066f096f52389277b5fce738fc7e03a5334d), [`f942fb6`](https://github.com/LTplus-AG/ifc-lite/commit/f942fb6c48ac9be1464e49fd963340835a72945d), [`79716f9`](https://github.com/LTplus-AG/ifc-lite/commit/79716f9828e4f57bedeaef66292233806b15edf7), [`d05f542`](https://github.com/LTplus-AG/ifc-lite/commit/d05f5423a7caf761f0a2e12d064d85e84355d031), [`87d62bc`](https://github.com/LTplus-AG/ifc-lite/commit/87d62bca61704029b92882f2dd280dd497a77bd7), [`9132f7a`](https://github.com/LTplus-AG/ifc-lite/commit/9132f7ab81939eb145e8fe1b26eb1e9048321638), [`be636b4`](https://github.com/LTplus-AG/ifc-lite/commit/be636b414c11e7c5b77c2b98d0e916822ac39d09), [`58691b3`](https://github.com/LTplus-AG/ifc-lite/commit/58691b362d67ab87f666d76d6ee27e39d1ec45f9), [`610d7f2`](https://github.com/LTplus-AG/ifc-lite/commit/610d7f29708bb4febf7dd9a8d716a8e5e0b4dba4), [`5665917`](https://github.com/LTplus-AG/ifc-lite/commit/566591746eead289fcc5aa60258ef96b30366456), [`9f7dddb`](https://github.com/LTplus-AG/ifc-lite/commit/9f7dddb8ac649de09b271856ec3ba826fa034f56), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`253cc3e`](https://github.com/LTplus-AG/ifc-lite/commit/253cc3e96ff001b3514f182a61b1be70f6a89fa5), [`82fffa3`](https://github.com/LTplus-AG/ifc-lite/commit/82fffa36637e14c9457b631e3e9aa9599c410c5b), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`94bd946`](https://github.com/LTplus-AG/ifc-lite/commit/94bd946d7a4e9ab98c5e9a950fa6e8a8e39b5316), [`2dd677d`](https://github.com/LTplus-AG/ifc-lite/commit/2dd677d7307d87f3b433256bd00647a2a3ee06df), [`becc9dc`](https://github.com/LTplus-AG/ifc-lite/commit/becc9dc4bd33267dbe8522f788fb8936dd349b70), [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`337aab4`](https://github.com/LTplus-AG/ifc-lite/commit/337aab4f4f7dbb37834502414eac69561ccae932), [`71ace41`](https://github.com/LTplus-AG/ifc-lite/commit/71ace41b0ccfde286fe7fc1074011a91c9c8d5b1), [`7e8d225`](https://github.com/LTplus-AG/ifc-lite/commit/7e8d225273d3f20d727dac879e31ac4e6ce165bb), [`fc6f49c`](https://github.com/LTplus-AG/ifc-lite/commit/fc6f49c79485640073b924df86a0973c691b7a5f), [`6314cbe`](https://github.com/LTplus-AG/ifc-lite/commit/6314cbed245efb39552487307be55b6884fd0b97), [`fbda35b`](https://github.com/LTplus-AG/ifc-lite/commit/fbda35b5bbf5475fe99d85301aff728624058f8d), [`e6f46cb`](https://github.com/LTplus-AG/ifc-lite/commit/e6f46cbaf7d2ea515296f40497556b2b31bc5bd2), [`f66adb5`](https://github.com/LTplus-AG/ifc-lite/commit/f66adb5fa9a35bf4ae4a9a9e9f36e477f815ad35), [`76d1119`](https://github.com/LTplus-AG/ifc-lite/commit/76d1119fb1573ef81f50d03c04026be3c83674ce), [`decff6b`](https://github.com/LTplus-AG/ifc-lite/commit/decff6bc31589df65bdd8dd20e72a0b840a4be7a), [`affda87`](https://github.com/LTplus-AG/ifc-lite/commit/affda87e1b892b608d5790387a3ab3315d47ae8c), [`316c0bf`](https://github.com/LTplus-AG/ifc-lite/commit/316c0bf248ca2573cc63acf421e4ccba4c7638c7), [`24b7921`](https://github.com/LTplus-AG/ifc-lite/commit/24b79210c442f44614d5786ff2986ee3a2b9c0d7), [`07ed0dd`](https://github.com/LTplus-AG/ifc-lite/commit/07ed0ddaf4e527f1fff3704cc0d36e700fcde1a7), [`b0f3b80`](https://github.com/LTplus-AG/ifc-lite/commit/b0f3b803d70442307b6741b78b85adef976e6f63), [`a1a7f32`](https://github.com/LTplus-AG/ifc-lite/commit/a1a7f32bc5ecb9a9aed9432c575afa5191791737), [`1d71f36`](https://github.com/LTplus-AG/ifc-lite/commit/1d71f366e11043a80fa81055323b5118d84d213e), [`0d9cbc0`](https://github.com/LTplus-AG/ifc-lite/commit/0d9cbc0072baa634923623c6772500d57a63f412), [`9f48e65`](https://github.com/LTplus-AG/ifc-lite/commit/9f48e653f8264d303f70f47370be727ebca6049a), [`897eb6c`](https://github.com/LTplus-AG/ifc-lite/commit/897eb6c15342ad20a032b40fcb803559bf1a10f7), [`2e13572`](https://github.com/LTplus-AG/ifc-lite/commit/2e135720996f3a3d48ec830f6895ac304f69e5dd), [`621de01`](https://github.com/LTplus-AG/ifc-lite/commit/621de015a52e65493fcda331ccaf9ffcfb626a47), [`80c6a38`](https://github.com/LTplus-AG/ifc-lite/commit/80c6a38a3efc8783965e94d309bcc2f984cef71d), [`18b082f`](https://github.com/LTplus-AG/ifc-lite/commit/18b082ff95eedf847d29108726d4fee63c93057e), [`177f6d1`](https://github.com/LTplus-AG/ifc-lite/commit/177f6d18decd296ab6c25e7ec1d8200e461ceda0), [`4175a1e`](https://github.com/LTplus-AG/ifc-lite/commit/4175a1e0e8b055de2a5c58288a87b84c3c85c610), [`18650b0`](https://github.com/LTplus-AG/ifc-lite/commit/18650b0c67973833f675c6b8128ab55250a47efd)]:
  - @ifc-lite/wasm@10.0.0
  - @ifc-lite/bcf@4.2.0
  - @ifc-lite/mutations@2.7.0
  - @ifc-lite/geometry@7.5.1
  - @ifc-lite/data@5.1.0
  - @ifc-lite/clash@2.3.2
  - @ifc-lite/parser@8.1.0
  - @ifc-lite/ids@3.0.0
  - @ifc-lite/export@4.7.0
  - @ifc-lite/create@2.9.0
  - @ifc-lite/flow-nodes@0.3.0
  - @ifc-lite/mcp@0.20.0
  - @ifc-lite/ifcx@4.2.0
  - @ifc-lite/flow@0.3.0
  - @ifc-lite/rules@0.3.0
  - @ifc-lite/sdk@7.1.0
  - @ifc-lite/diff@0.10.0
  - @ifc-lite/viewer-core@0.2.22
  - @ifc-lite/merge@0.4.7

## 0.35.0

### Minor Changes

- [#5168](https://github.com/LTplus-AG/ifc-lite/pull/5168) [`0ee73f7`](https://github.com/LTplus-AG/ifc-lite/commit/0ee73f70b0aa08c811e37fe3b2c20fe176d3d8f1) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite flow <run|describe|validate>`: evaluate a `*.flow.json` node graph headlessly with the standard `@ifc-lite/flow-nodes` library — Player-style `--input` overrides, `--out` to write the model with the run's mutations, a describe schema for callers, a per-node availability report, and a `<graph>.tracking.json` sidecar so re-runs of tracked creation graphs update elements instead of duplicating them.

- [#5171](https://github.com/LTplus-AG/ifc-lite/pull/5171) [`9739441`](https://github.com/LTplus-AG/ifc-lite/commit/9739441c1d0bd36c92bd492013c141b8a8f4a990) Thanks [@louistrue](https://github.com/louistrue)! - CLI/MCP parity for `.rules.json` information-validation rule sets ([#5138](https://github.com/LTplus-AG/ifc-lite/issues/5138) PR 7b), running the same `@ifc-lite/rules` engine (`runRuleSet`) the viewer's Data Validation panel runs — no second evaluator, no parity fixture. New `ifc-lite check <model.ifc>... --rules <file.rules.json> [--format json|table] [--fail-on error|warning]`, exit `0` all pass / `1` any fail / `2` any rule error or unreadable input. `ifc-lite delivery` recipes gain an additive `rules: string[]` field (tri-state `pass`/`fail`/`error`, mirroring `ids`). New MCP tool `check_rules` wraps the same engine against every model in scope.
  
  `@ifc-lite/cache` gains `computeSourceFingerprint`/`computeSourceFingerprintFromBlob` plus `sourceModelIdentity(name, bytes)` — the single definition of the `${name}:${hex}` string a rule set's targets are matched against, shared by the CLI and the MCP tool so they cannot drift (moved from the viewer's `hooks/sourceFingerprint.ts`, review finding on [#5171](https://github.com/LTplus-AG/ifc-lite/issues/5171)): a rule set's `targets.modelFingerprints` is saved from the viewer's `FederatedModel.sourceFingerprint`, so a headless caller (the CLI, the MCP server) needs the SAME spread-sampled xxhash64 to resolve it — a SHA-256 of the full bytes, what `ifc-lite check`/`delivery` used before this fix, can never match it. `@ifc-lite/viewer` is a private, unpublished app and gets no changeset entry of its own — its import of this code moved from a local hook to `@ifc-lite/cache`, an internal refactor with no published-API surface of its own.

- [#5090](https://github.com/LTplus-AG/ifc-lite/pull/5090) [`3a2b62f`](https://github.com/LTplus-AG/ifc-lite/commit/3a2b62f2d36bfb740c3551e86e8641d7e8f596b5) Thanks [@louistrue](https://github.com/louistrue)! - Fix silent structural-analysis data loss on IFC4 → IFC2X3 conversion: `IfcStructuralLoadCase`, `IfcStructuralCurveAction` and `IfcStructuralSurfaceAction` now map to their real IFC2X3 targets (`IfcStructuralLoadGroup`, `IfcStructuralLinearAction`, `IfcStructuralPlanarAction`) instead of becoming generic `IFCPROXY` placeholders. Add `analyzeConversionLoss`/`classifyEntityTypeConversion` (`@ifc-lite/export`), a per-type schema-conversion loss report computed without attempting the export, so a type with no representation at all in the target schema is named — with its express ids and the attributes it cannot carry — instead of surfacing as an uncaught exception from the middle of a full export. `ifc-lite convert` now prints this report and refuses cleanly, before writing any file, when the source contains a type the target schema cannot represent at all. Add the missing `structural_data` MCP tool so an MCP client can read the structural analysis model, matching the CLI/SDK/viewer coverage `bim.structural` already had.

- [#5231](https://github.com/LTplus-AG/ifc-lite/pull/5231) [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6) Thanks [@louistrue](https://github.com/louistrue)! - Structural analysis authoring ([#5167](https://github.com/LTplus-AG/ifc-lite/issues/5167)).
  
  `@ifc-lite/create` gains in-store builders for `IfcStructuralAnalysisModel`, `IfcStructuralCurveMember`, `IfcStructuralPointConnection`, `IfcStructuralLoadGroup`/`IfcStructuralLoadCase`, `IfcStructuralPointAction` and `IfcStructuralLinearAction`, plus `IfcRelConnectsStructuralMember`, `IfcRelConnectsStructuralActivity` and `IfcRelAssignsToGroup`. Each entity owns its representation outright — nothing is shared between entities — and every build result exposes the express ids it owns.
  
  **Breaking for SDK backend implementers:** `StoreBackendMethods` now extends `StructuralStoreBackendMethods`, adding nine required members. Any external implementation of that interface stops compiling until it supplies them (the in-repo CLI, viewer and MCP backends are updated here). Nothing else in the SDK surface changed shape.
  
  `bim.store.addStructural*` reaches them through a shared `createStructuralStoreBackend` factory, wired into the CLI backend and the viewer store adapter from the same per-call resolution the cost surface uses, so an entity authored through either is visible to the next call on the other. MCP v0.1 authors through `entity_create` and refuses these explicitly.

### Patch Changes

- Updated dependencies [[`a11c090`](https://github.com/LTplus-AG/ifc-lite/commit/a11c090d0c86a9241bb67ce42822be5b6a631196), [`51c36ec`](https://github.com/LTplus-AG/ifc-lite/commit/51c36ecd9051769be7762d711bff705ef76866aa), [`3b0c496`](https://github.com/LTplus-AG/ifc-lite/commit/3b0c496bc2789c56812bfce40021e2beb2eb830e), [`9739441`](https://github.com/LTplus-AG/ifc-lite/commit/9739441c1d0bd36c92bd492013c141b8a8f4a990), [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8), [`f87bed2`](https://github.com/LTplus-AG/ifc-lite/commit/f87bed29a52610b66b3d0ee510406ce087a66621), [`04b5467`](https://github.com/LTplus-AG/ifc-lite/commit/04b54673aa1a888ebf8f5d2f48b27558d3e6c4f0), [`0ee73f7`](https://github.com/LTplus-AG/ifc-lite/commit/0ee73f70b0aa08c811e37fe3b2c20fe176d3d8f1), [`0ee73f7`](https://github.com/LTplus-AG/ifc-lite/commit/0ee73f70b0aa08c811e37fe3b2c20fe176d3d8f1), [`bef4149`](https://github.com/LTplus-AG/ifc-lite/commit/bef41495ccdcf1dbc8e5024f633c74b44ccef137), [`04ef10f`](https://github.com/LTplus-AG/ifc-lite/commit/04ef10fef50f8e53e96430741afc27a69ebff906), [`3eaf48c`](https://github.com/LTplus-AG/ifc-lite/commit/3eaf48cd8cf10ee117be4086f78224a21e4960c8), [`9b910f4`](https://github.com/LTplus-AG/ifc-lite/commit/9b910f4ad0a187addead0f578b81e332287f0ea3), [`30984b4`](https://github.com/LTplus-AG/ifc-lite/commit/30984b4abecb838c132e5823ad51455a6ee0c15a), [`bde27c5`](https://github.com/LTplus-AG/ifc-lite/commit/bde27c581e242f8479147e865b17a5ff6a0dc436), [`b6ac473`](https://github.com/LTplus-AG/ifc-lite/commit/b6ac4730babff9ba78fa06bae8f98c14958c0cea), [`b9d0ff6`](https://github.com/LTplus-AG/ifc-lite/commit/b9d0ff6eab8dca015497c6e8e0598b81ee81a43d), [`86ffd75`](https://github.com/LTplus-AG/ifc-lite/commit/86ffd751cc783dfc4ee7a9b55508d5c75b844178), [`829b566`](https://github.com/LTplus-AG/ifc-lite/commit/829b566988aabe0ed3676b7df6082d3169df8830), [`18833c8`](https://github.com/LTplus-AG/ifc-lite/commit/18833c86af7d8ff9699970c4440d90b2235ef2f7), [`8356b8e`](https://github.com/LTplus-AG/ifc-lite/commit/8356b8ea43968a291cb8117736bf8cb4e9c4cdfa), [`35e54fc`](https://github.com/LTplus-AG/ifc-lite/commit/35e54fc20bc8a7632b9caec26cdb820e1ee0c0b7), [`06a336d`](https://github.com/LTplus-AG/ifc-lite/commit/06a336d512fc4470cb7372b33a5f8eea2aa1c070), [`816114a`](https://github.com/LTplus-AG/ifc-lite/commit/816114ad21120e3bd84394e080c44e6679ae959d), [`0eafae1`](https://github.com/LTplus-AG/ifc-lite/commit/0eafae1cb19e70828815c658a6ee3c14f9c4c8a8), [`3a2b62f`](https://github.com/LTplus-AG/ifc-lite/commit/3a2b62f2d36bfb740c3551e86e8641d7e8f596b5), [`3be90af`](https://github.com/LTplus-AG/ifc-lite/commit/3be90af6fa5b0446f6077ddff92873f68b58a7c0), [`b0d489e`](https://github.com/LTplus-AG/ifc-lite/commit/b0d489ea7270b84c1d373b5e340fc09ba0c798e6)]:
  - @ifc-lite/wasm@9.3.0
  - @ifc-lite/mcp@0.19.0
  - @ifc-lite/cache@3.6.0
  - @ifc-lite/create@2.8.0
  - @ifc-lite/sdk@7.0.0
  - @ifc-lite/mutations@2.6.0
  - @ifc-lite/flow@0.2.0
  - @ifc-lite/flow-nodes@0.2.0
  - @ifc-lite/ids@2.0.0
  - @ifc-lite/export@4.6.0
  - @ifc-lite/geometry@7.5.0
  - @ifc-lite/rules@0.2.0
  - @ifc-lite/sandbox@2.6.1
  - @ifc-lite/viewer-core@0.2.21
  - @ifc-lite/ifcx@4.1.3

## 0.34.0

### Minor Changes

- [#4977](https://github.com/LTplus-AG/ifc-lite/pull/4977) [`7556ce5`](https://github.com/LTplus-AG/ifc-lite/commit/7556ce5bb330ae37d089226f28e5c3049346c0a7) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite diff --by-content --geometry` runs the wasm mesh pass in Node (`setComputeGeometryHashes`, `geometryHashValues` / `geometryAabbValues` / `geometryVolumeValues`) and attaches world geometry hashes, bounding boxes and volumes to both files' fingerprints, promoting the comparison from `scope: 'data'` to `scope: 'both'` — so re-GUIDed elements are told apart by world geometry when their data alone is ambiguous, and moved/reshaped pairs are reported as such instead of a bare `renamed`. Skips gracefully with a stderr warning (pointing at `pnpm build:wasm:fetch`) when the wasm runtime is not built on the host, rather than failing the diff. New `--split-merge` / `--successors` flags opt into the two geometry-only detection stages, effective together with `--geometry`.
  
  `model_diff`'s `by_content` mode gains matching `split_merge` / `successors` boolean params; this server has no geometry pipeline yet, so both currently produce no claims (the engine's abstention, not an error) — the plumbing is in place for when one lands ([#4956](https://github.com/LTplus-AG/ifc-lite/issues/4956)).

- [#5017](https://github.com/LTplus-AG/ifc-lite/pull/5017) [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f) Thanks [@louistrue](https://github.com/louistrue)! - Expose loaded-model cost authoring through `bim.store`, wire it into the CLI headless backend, and make headless cost reads observe the active mutation overlay.

- [#4967](https://github.com/LTplus-AG/ifc-lite/pull/4967) [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca) Thanks [@louistrue](https://github.com/louistrue)! - Adapters for the successor-matching work (issue [#4955](https://github.com/LTplus-AG/ifc-lite/issues/4955)). **parser**: `spatialContainerPath` (an element's nearest spatial container as a name path, never GlobalIds) and `authoredKeyValue` / `parseAuthoredKeySpec` (an authored identifier: `Tag`, or `Pset.Prop`), shared by every diff adapter so three copies cannot drift. **cli**: `diff --key-from Tag|Pset.Prop` keys the comparison on an authored identifier (`prop:<value>` where present and unique, GlobalId elsewhere, shared values refused with a warning); `--lineage-out` / `--lineage-in` write and replay the 1:k lineage; `--accept <map.json>` folds a reviewed identity map into it as `replaced`; `--lineage-out` refuses to overwrite an input model like `--identity-out` does; and a new `ifc-lite rekey <table.csv|json> --lineage F --out F [--key-column] [--policy] [--orphans]` carries an external table across a revision. Every fingerprint now carries `container`. **mcp**: `model_diff` gains `key_from` and echoes `keyProperty` / `duplicateAuthoredKeys`. **viewer**: the compare adapter accepts `keyProperty` and fills `container`; a report row compared on an authored key exports it in a `Key` column (present only when one was used, so existing CSVs are byte-identical) and never in the GlobalId column; BCF text prints `Key:` for it.

- [#4991](https://github.com/LTplus-AG/ifc-lite/pull/4991) [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c) Thanks [@louistrue](https://github.com/louistrue)! - Add distinct relationship graph edge types for IFC structural activity, member, eccentricity, and IFC2X3 structural-element connections.

### Patch Changes

- [#5022](https://github.com/LTplus-AG/ifc-lite/pull/5022) [`3c1cf51`](https://github.com/LTplus-AG/ifc-lite/commit/3c1cf51d6f4ed6da95ea6301d6ec56bba3001361) Thanks [@louistrue](https://github.com/louistrue)! - README: list every registered command (`anonymize`, `delivery`, `layer`, `ref`, `rekey`, `schedule`, `simplify`) and all twelve `export` formats.

- [#4957](https://github.com/LTplus-AG/ifc-lite/pull/4957) [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77) Thanks [@louistrue](https://github.com/louistrue)! - `EntityTable.getTypeName()` returns the literal string `'Unknown'`, not `null`/`undefined`, for rows it can't resolve, so `getTypeName(id) || fallback` silently kept `'Unknown'` instead of falling back — breaking element duplication on imported models ([#4933](https://github.com/LTplus-AG/ifc-lite/issues/4933)) among other call sites. Added `resolvedTypeName()` to `@ifc-lite/data` (returns `undefined` for the sentinel) and switched every affected lookup in `create`/`parser`/`cli`/`mcp` to use it.

- [#5005](https://github.com/LTplus-AG/ifc-lite/pull/5005) [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe) Thanks [@louistrue](https://github.com/louistrue)! - `lineageOfDiff` now classifies an identity-map alias whose reason carries the `successor:` prefix as `replaced`, instead of always `identity`, while `--lineage-in` preserves the incoming artifact's explicit relation even when its free-form reason suggests otherwise (issue [#4989](https://github.com/LTplus-AG/ifc-lite/issues/4989)). This fixes replay without rewriting valid version-1 lineage semantics. Keyed lineage sidecars now use version 2, matching keyed identity maps, so old readers refuse authored keys instead of mistaking them for GlobalIds. The CLI also persists case-insensitive `--key-from tag` as canonical `Tag`, keeping its sidecars compatible with the viewer. CLI and MCP comparisons now fall back on both revisions when an authored key collides on either side, and shared `Pset.Property` identity lookup searches every same-named property set.

- [#4963](https://github.com/LTplus-AG/ifc-lite/pull/4963) [`62a57f7`](https://github.com/LTplus-AG/ifc-lite/commit/62a57f7e991202500b2e9c3d553376f9c45fd2c5) Thanks [@louistrue](https://github.com/louistrue)! - **diff**: content matching gains a geometry-only step (issue [#4955](https://github.com/LTplus-AG/ifc-lite/issues/4955)) that pairs an element deleted and redrawn in the same place with the same shape whose data changed — the wall an authoring tool auto-renamed on redraw. Tier 1 only fires inside a (`ifcType`, `dataHash`) bucket, so a renamed redraw landed in a different bucket from its previous revision and read as an add plus a delete. The new step re-buckets the residue by (`ifcType`, world geometry hash) between tier 1 and tiers 2–3 and retires a 1:1 bucket whose bounding boxes agree as a new retiring kind, `respecified`, tier `geometry-only`, with `ContentMatch.changedComponents` naming the data slices that moved and `ContentMatch.geometryHash` carrying the shared hash. An N:N geometry bucket is reported as `ambiguous` and retires nothing. Ordering is load-bearing: run after the positional tier, a slightly moved same-data neighbour would be paired to the stranded element on weaker evidence. `identityMapFromContentMatches` mints `content-match:respecified`. Existing callers get byte-identical results wherever no such pair exists. The viewer Compare panel, the MCP `model_diff` listing order and the CLI `--by-content` hint know the new kind.
- Updated dependencies [[`faadbb4`](https://github.com/LTplus-AG/ifc-lite/commit/faadbb409bc67bb5ace32757db050dd0ed83814f), [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`7556ce5`](https://github.com/LTplus-AG/ifc-lite/commit/7556ce5bb330ae37d089226f28e5c3049346c0a7), [`531246a`](https://github.com/LTplus-AG/ifc-lite/commit/531246a1a9f53ea6b66f7f1d140c7df268adc242), [`d38af5a`](https://github.com/LTplus-AG/ifc-lite/commit/d38af5afd36f12329fe6f33bf905d28fca65ba43), [`b399a49`](https://github.com/LTplus-AG/ifc-lite/commit/b399a49cbccc0456eae50cc50521674336632d1a), [`0100a54`](https://github.com/LTplus-AG/ifc-lite/commit/0100a544d0446d2f19b5f76f37d6dc45d31da837), [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f), [`dce19f5`](https://github.com/LTplus-AG/ifc-lite/commit/dce19f57399b9e75901fa5c4283adf781681301e), [`0e8a421`](https://github.com/LTplus-AG/ifc-lite/commit/0e8a4217514dcfacc7c488a230de244288428e1b), [`86dafce`](https://github.com/LTplus-AG/ifc-lite/commit/86dafced6e166889514a8514a23419659d0e7ce6), [`55d4354`](https://github.com/LTplus-AG/ifc-lite/commit/55d43541c7dfce6006d391a5034169ea54014d5f), [`e2ca87d`](https://github.com/LTplus-AG/ifc-lite/commit/e2ca87d9b8f25be2ffeabd5843cbadc4154471c0), [`e1ace4f`](https://github.com/LTplus-AG/ifc-lite/commit/e1ace4f05a45a252d502bf72a506336185d2b157), [`9c41278`](https://github.com/LTplus-AG/ifc-lite/commit/9c412786c4fa21f4ace497e7408bad7d742bdf24), [`ab8380e`](https://github.com/LTplus-AG/ifc-lite/commit/ab8380e6b9edf1ca1f05abf343ae6040ac8aee77), [`bab4e30`](https://github.com/LTplus-AG/ifc-lite/commit/bab4e30f438ac0bb585ea00a62a1a98a8221bede), [`794986e`](https://github.com/LTplus-AG/ifc-lite/commit/794986e8fa5acec057429b49302274ac8046eefe), [`6a5f3f2`](https://github.com/LTplus-AG/ifc-lite/commit/6a5f3f2ae703ce170b890f85535af846251d3ab7), [`24b2416`](https://github.com/LTplus-AG/ifc-lite/commit/24b24167e7213ed8f8c8d92211ec38c7221b9a11), [`65ea107`](https://github.com/LTplus-AG/ifc-lite/commit/65ea107b83e3d543b410721c74195562ca50bcca), [`0a62c19`](https://github.com/LTplus-AG/ifc-lite/commit/0a62c196a05fb47fc2bf6c0c083ea32ed20dd1d8), [`873a648`](https://github.com/LTplus-AG/ifc-lite/commit/873a6481af34f1a494e9667ab1f77c3328125077), [`ec114fe`](https://github.com/LTplus-AG/ifc-lite/commit/ec114fefabfd1b3a23d6a25545610652db6c5342), [`62a57f7`](https://github.com/LTplus-AG/ifc-lite/commit/62a57f7e991202500b2e9c3d553376f9c45fd2c5), [`19af4c9`](https://github.com/LTplus-AG/ifc-lite/commit/19af4c9b5529a9052daf8a023ebe4e5144b9db2f), [`6e283f0`](https://github.com/LTplus-AG/ifc-lite/commit/6e283f0fb187195aae76097dd4ee1660a20ae325), [`e30b86c`](https://github.com/LTplus-AG/ifc-lite/commit/e30b86cacf142c64a3bdbf310861ac7bf12a3f1b), [`3a47a0c`](https://github.com/LTplus-AG/ifc-lite/commit/3a47a0c2bb70966741882f8a0bae996823b9881f), [`e211790`](https://github.com/LTplus-AG/ifc-lite/commit/e211790ff4d7070d908fb519652158089652dd9c), [`50c23d4`](https://github.com/LTplus-AG/ifc-lite/commit/50c23d4321252a2fafff41e085e64e351c2cdb31), [`fc72af0`](https://github.com/LTplus-AG/ifc-lite/commit/fc72af07fab21f0359002346ae5be60e085b8a41)]:
  - @ifc-lite/wasm@9.2.0
  - @ifc-lite/query@2.5.0
  - @ifc-lite/mcp@0.18.0
  - @ifc-lite/data@5.0.0
  - @ifc-lite/parser@8.0.0
  - @ifc-lite/sdk@6.4.0
  - @ifc-lite/extensions@0.8.0
  - @ifc-lite/export@4.5.0
  - @ifc-lite/create@2.7.0
  - @ifc-lite/mutations@2.5.0
  - @ifc-lite/sandbox@2.6.0
  - @ifc-lite/geometry@7.4.0
  - @ifc-lite/diff@0.9.0
  - @ifc-lite/ids@1.17.4
  - @ifc-lite/ifcx@4.1.2
  - @ifc-lite/clash@2.3.1
  - @ifc-lite/merge@0.4.6

## 0.33.1

### Patch Changes

- [#4909](https://github.com/LTplus-AG/ifc-lite/pull/4909) [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - An explicit empty `Category` (`''`) on an `IfcCostValue` with no `AppliedValue` and no `Components` is no longer evaluated as a category total; it reports `MISSING_VALUE` as before. `ifc-lite eval --type` labels an entity whose `Name` is empty by its `GlobalId` ([#4881](https://github.com/LTplus-AG/ifc-lite/issues/4881)).
- Updated dependencies [[`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`9f34896`](https://github.com/LTplus-AG/ifc-lite/commit/9f34896cc7c8e19ce9a75367aa8b4cfa23877944), [`bbd3a67`](https://github.com/LTplus-AG/ifc-lite/commit/bbd3a675dbccb75e0f7c9df80c2a65a831478adf), [`ef42c0e`](https://github.com/LTplus-AG/ifc-lite/commit/ef42c0edeb4081e0ad9318c3a0f32301a30e6936), [`8ccfa05`](https://github.com/LTplus-AG/ifc-lite/commit/8ccfa0573331dc2ecc602b74945f8cc54229829b), [`603d987`](https://github.com/LTplus-AG/ifc-lite/commit/603d9872bef5d340cccfc76fe0708f2feaafad49), [`39153d1`](https://github.com/LTplus-AG/ifc-lite/commit/39153d155e8c0a5620cdc1802837d6e0f9e7619b), [`6a9fc13`](https://github.com/LTplus-AG/ifc-lite/commit/6a9fc132731132bbbec2d9241242ae99e063a27e), [`37a5949`](https://github.com/LTplus-AG/ifc-lite/commit/37a5949b1ed3786b52602b62d04bf1ac451844b3), [`84941dd`](https://github.com/LTplus-AG/ifc-lite/commit/84941dd8413a153040714968dcd684a610334c9a), [`f24aff9`](https://github.com/LTplus-AG/ifc-lite/commit/f24aff9a7f7685af2cdf0230fe4c712d7dc37940)]:
  - @ifc-lite/parser@7.1.0
  - @ifc-lite/sdk@6.3.0
  - @ifc-lite/export@4.4.0
  - @ifc-lite/geometry@7.3.0
  - @ifc-lite/data@4.5.0
  - @ifc-lite/mutations@2.4.0
  - @ifc-lite/query@2.4.2
  - @ifc-lite/ids@1.17.3

## 0.33.0

### Minor Changes

- [#4867](https://github.com/LTplus-AG/ifc-lite/pull/4867) [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053) Thanks [@louistrue](https://github.com/louistrue)! - Expose the canonical IFC 5D cost read model and decimal evaluation through
  `bim.cost`, CLI/headless and MCP backends, MCP tools, viewer-local SDK calls,
  remote capability reporting, and the sandbox bridge.
  
  Bound public cost-evaluation precision to 1 through 10,000 significant digits
  so caller-controlled division cannot request impractical decimal output.

### Patch Changes

- [#4880](https://github.com/LTplus-AG/ifc-lite/pull/4880) [`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744) Thanks [@louistrue](https://github.com/louistrue)! - BCF viewpoints are written in IFC world coordinates outside the viewer too ([#4879](https://github.com/LTplus-AG/ifc-lite/issues/4879)). `ifc-lite clash --bcf`, the MCP playground's `clash_bcf_export` and `bim.bcf.createViewpoint({ camera: bim.viewer.getCamera() })` wrote render-frame (origin-shifted, RTC-local) cameras, so other BCF tools put the camera hundreds of kilometres from a georeferenced building. A new `@ifc-lite/geometry/world-frame` entry point holds the one render frame <-> world conversion (`renderFrameWorldOffset`, `totalYupOffset`, `ifcToViewerAxes`, `viewerToIfcAxes`, `federationFrameInfo`), which the viewer, CLI, playground and SDK all use. `@ifc-lite/bcf` adds `viewpointFromWorld`, the inverse of `translateViewpoint` that keeps viewpoints written by ifc-lite before [#4806](https://github.com/LTplus-AG/ifc-lite/issues/4806) in place. In the SDK, `ViewerBackendMethods` gains an optional `getRenderFrameOffset()`; when a backend provides it (the viewer does), `bim.bcf.createViewpoint()` adds it and `bim.bcf.extractViewpointState()` subtracts it, so viewpoints are world coordinates and extracted cameras are ready for `bim.viewer.setCamera()`. Backends without it, and `new BCFNamespace()` with no backend, behave as before.
- Updated dependencies [[`1cc533f`](https://github.com/LTplus-AG/ifc-lite/commit/1cc533f5ca326a8d574ca5e870dfdafec7df32d0), [`35c0517`](https://github.com/LTplus-AG/ifc-lite/commit/35c0517d9779297704979131f451a4ae704bf744), [`e43c455`](https://github.com/LTplus-AG/ifc-lite/commit/e43c455711d4070b530436413db948fedcc34053), [`8733dc9`](https://github.com/LTplus-AG/ifc-lite/commit/8733dc9cb391344606b9bc59beb00a6f9d1de135), [`20bff7c`](https://github.com/LTplus-AG/ifc-lite/commit/20bff7c4069d267aa2662266b6213c3b2b406753)]:
  - @ifc-lite/bcf@4.1.0
  - @ifc-lite/clash@2.3.0
  - @ifc-lite/geometry@7.2.0
  - @ifc-lite/sdk@6.2.0
  - @ifc-lite/mcp@0.17.0
  - @ifc-lite/sandbox@2.5.0
  - @ifc-lite/parser@7.0.0
  - @ifc-lite/create@2.6.0
  - @ifc-lite/export@4.3.5
  - @ifc-lite/ids@1.17.2
  - @ifc-lite/query@2.4.1

## 0.32.0

### Minor Changes

- [#4774](https://github.com/LTplus-AG/ifc-lite/pull/4774) [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ifc-lite query --select "<selector text>"`: filter entities with an IfcOpenShell-style selector, e.g. `--select "IfcWall, Pset_WallCommon.FireRating=2HR"`. Selector classes union with `--type`; selector property comparisons and `--where` narrow the result together. Reuses the SDK's `QueryBuilder.select()` (`@ifc-lite/query`'s shared translator), so it cannot read selector text differently than the MCP `query_entities` tool's `selector` param. A selector construct outside the supported lossless subset (see the SDK/query changeset) exits 1 naming it, rather than running an empty or partial query.
  
  Also fixes a pre-existing gap in `bim.query().where(...)`/`descriptor.filters` matching: a `Qto_` filter (e.g. `Qto_WallBaseQuantities.NetVolume>1`) previously matched zero entities even when the quantity was present, because the query backend only checked property sets, never quantity sets. It now falls back to quantity sets when no property set matches, mirroring `--where`'s own existing fallback.

### Patch Changes

- [#4776](https://github.com/LTplus-AG/ifc-lite/pull/4776) [`b1f9519`](https://github.com/LTplus-AG/ifc-lite/commit/b1f95194150893d56b6955273cd540fccf2b16be) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Deduplicate `matchesPropertyFilter`: the CLI and MCP query backends each carried their own copy of this `entities()`/`query_entities` filter predicate (`packages/cli/src/property-filter-match.ts`, `packages/mcp/src/property-filter-match.ts`) — functional twins differing only in comments, with nothing enforcing they stayed identical. One of the comments claimed a "can't drift" guarantee the code never actually enforced. Both packages already depend on `@ifc-lite/query` for the helpers this function is built from, so there is now exactly one implementation, exported from `@ifc-lite/query`, that both `HeadlessBackend` (CLI) and the MCP backend import. No behavior change.

- [#4748](https://github.com/LTplus-AG/ifc-lite/pull/4748) [`36fa88e`](https://github.com/LTplus-AG/ifc-lite/commit/36fa88e8862416ac6a9f493135c6fdfca793d0eb) Thanks [@louistrue](https://github.com/louistrue)! - `bim.export.ifc()` no longer exports the whole model when an isolation filter matched nothing. The ref list carried two meanings on one argument: a non-empty array isolated to those entities, and an empty array meant "no filter, export everything". A caller whose filter matched zero entities passed the empty array and got every entity back, reported as success. That is the same null-vs-empty collapse [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364)/[#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) removed from the GLB and OBJ bindings and [#4659](https://github.com/LTplus-AG/ifc-lite/issues/4659) from the JSON-LD and STEP ones, and it is why every in-repo caller had to carry its own zero-match guard to stay safe. The viewer's MCP playground `export_ifc` had none, so `global_ids` that matched nothing staged the entire model as a download and described it as the requested subset.
  
  `refs` is now optional: omit it (or pass `undefined`/`null`) for "no isolation filter", and pass an array for an active one. An active filter that matched nothing is refused with an error instead of widened back to a whole-model export. The check lives in `ExportNamespace.ifc`, the one point every surface (CLI, MCP, playground, sandboxed scripts, viewer) reaches a STEP export through, and the absence travels down with the call: a backend now receives `undefined` for "no filter" and never an empty array. The viewer's export adapter, which needs a model id and so refuses an empty ref list, uses that to export the active model whole; the sandbox bridge keeps an omitted `entities` argument omitted rather than turning it into `[]` (`bim.export.csv()` still answers an empty list, unchanged).
  
  **Migration:** replace `bim.export.ifc([], options)` with `bim.export.ifc(undefined, options)` (or `bim.export.ifc()`), which is the same whole-model export. A call site that builds `refs` from a query keeps passing the array and now gets an error rather than the whole model when the query matched nothing. A custom `BimBackend` sees `undefined` where it used to see `[]` for an unfiltered export.
- Updated dependencies [[`0635737`](https://github.com/LTplus-AG/ifc-lite/commit/06357376a7badddf9359e0663999964948504e6e), [`e8e319f`](https://github.com/LTplus-AG/ifc-lite/commit/e8e319ff76e4dac5e0d0de3cc0a00b4d9f3c8e76), [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544), [`6fa3d14`](https://github.com/LTplus-AG/ifc-lite/commit/6fa3d1425a822c5dcc3f0e811b809791eea163da), [`b1f9519`](https://github.com/LTplus-AG/ifc-lite/commit/b1f95194150893d56b6955273cd540fccf2b16be), [`be17583`](https://github.com/LTplus-AG/ifc-lite/commit/be175830fb938af4dde6c1f6990b1faa194c8771), [`f55d749`](https://github.com/LTplus-AG/ifc-lite/commit/f55d7492893406a59d86a6cba4b41a80aa2589d9), [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544), [`d342909`](https://github.com/LTplus-AG/ifc-lite/commit/d3429093f06cb8f5405ac9792ec2aadbcf69f140), [`7b34e97`](https://github.com/LTplus-AG/ifc-lite/commit/7b34e97f2abdc49be3eef78031d52d1107622544), [`36fa88e`](https://github.com/LTplus-AG/ifc-lite/commit/36fa88e8862416ac6a9f493135c6fdfca793d0eb)]:
  - @ifc-lite/wasm@9.0.1
  - @ifc-lite/export@4.3.3
  - @ifc-lite/mcp@0.16.0
  - @ifc-lite/query@2.4.0
  - @ifc-lite/geometry@7.0.1
  - @ifc-lite/sdk@6.0.0
  - @ifc-lite/ids@1.17.0
  - @ifc-lite/sandbox@2.3.1
  - @ifc-lite/viewer-core@0.2.19

## 0.31.0

### Minor Changes

- [#4677](https://github.com/LTplus-AG/ifc-lite/pull/4677) [`4db9471`](https://github.com/LTplus-AG/ifc-lite/commit/4db9471098a42ed948c4920cce1cb71a99d60d6a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Added `bim.structural` — a read-only query surface over the structural analysis data `extractStructuralOnDemand` already parses (analysis models, members, connections, actions/reactions, load groups, result groups). `bim.structural.data()` returns the full extraction plus `loadsTruncated`; `analysisModels()`, `members()`, `connections()`, `activities()`, `loadGroups()` and `resultGroups()` are convenience accessors over the same collections. Every consumer of `data()` — the SDK namespace, the sandbox script bridge, and both headless backends (CLI, MCP) plus the viewer's local backend — forwards `loadsTruncated` unchanged rather than defaulting it away, so a caller reading an applied load's configuration can tell a genuinely small load tree from one a reader bound (nesting depth, node budget, or a cycle guard) cut short.
  
  This is layer 3 of [#4206](https://github.com/LTplus-AG/ifc-lite/issues/4206)'s six-layer structural analysis stack (semantic extraction, the read model, this query surface). A properties-card / panel UI, geometry, and a write/round-trip serializer remain out of scope for this change.

### Patch Changes

- [#4664](https://github.com/LTplus-AG/ifc-lite/pull/4664) [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix JSON-LD and STEP export silently exporting the whole model when an active isolation filter matches zero entities — the last two formats still carrying the null-vs-empty collapse that [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) removed for GLB and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) for OBJ.
  
  Measured on `hello-wall.ifc` before the fix: a zero-match `jsonld` export was byte-identical to a whole-model one (1491 bytes, 9 `@graph` nodes both ways), as was `step` (79580 bytes, 1045 entities both ways), while a real `IfcWall` filter narrowed correctly to 1 node / 46 entities. The two calls were in fact indistinguishable, because the signature could not express the difference.
  
  The `exportJsonld` / `exportStep` wasm bindings took a bare slice and mapped an empty one back to "no filter." Both bindings now use `Option<Vec<u32>>` (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), exposed as `Uint32Array | undefined` in `GeometryProcessor` and `IfcLiteBridge`. JSON-LD's stable Rust `JsonLdOptions::included: Vec<u32>` field keeps its existing shape and behavior for downstream callers; the additive `export_jsonld_with_filter` entry point carries the explicit optional filter used by wasm. An active-but-empty filter now yields an empty `@graph` and a header-only STEP file instead of the whole model. `ifc_lite_export::export_step_json` already took an `Option` and needed no change; only the binding above it did.
  
  Mirroring the same-PR follow-up [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) and [#4386](https://github.com/LTplus-AG/ifc-lite/issues/4386) each needed: `ifc-lite export --format jsonld|step` (`packages/cli/src/commands/export-rust-formats.ts`) used to pass an explicit empty `Uint32Array` whenever no `--type`/`--storey`/`--where`/`--limit` filter was requested, which under the new convention would read as "isolation active, matches nothing" and fail-close every unfiltered export. Both branches now pass `undefined` when their filter is inactive. There is no MCP or viewer caller to update: the MCP server exposes no JSON-LD or STEP export tool, and the viewer's STEP path is the TypeScript `StepExporter`, not this binding.
  
  Also closes the guard asymmetry these two formats had with their siblings. `obj` and `gltf`/`glb` each carry a second, independent check on the produced artifact, so neutering the CLI's shared zero-match guard still leaves them failing closed; `jsonld` and `step` had that guard and nothing else. `@ifc-lite/export` gains `countJsonldNodes` and `countStepEntities` (`packages/export/src/zero-content.ts`) — both writers emit a valid, non-zero-byte document even when every entity is filtered out (JSON-LD keeps its `@context`, the STEP writer regenerates its ISO-10303-21 header), so a byte-length check cannot see an empty export and node/entity count is the content signal. The CLI's `jsonld` and `step` branches now `fatal()` when either comes back 0.
  
  That second check is reachable on its own, not only behind the zero-match guard: `ifc-lite export --format jsonld --type IfcProject` matches an entity but produces no `@graph` node, and used to write that empty document as a reported success.
- Updated dependencies [[`d03e3ce`](https://github.com/LTplus-AG/ifc-lite/commit/d03e3ce4a01dffb60d8951a3ac13f17db37c3415), [`b1a22d7`](https://github.com/LTplus-AG/ifc-lite/commit/b1a22d721e4873883badbdb637630ea0ff88ea82), [`aef7203`](https://github.com/LTplus-AG/ifc-lite/commit/aef7203665f5374f2e867aa4bd43f26ef517c578), [`2343871`](https://github.com/LTplus-AG/ifc-lite/commit/2343871ceed4f42503e770c0a4e593e8827e9f91), [`5f3a915`](https://github.com/LTplus-AG/ifc-lite/commit/5f3a915bc061d4155fb80a6f195b845f4a147a6b), [`8d6df23`](https://github.com/LTplus-AG/ifc-lite/commit/8d6df23e670fbdd771643631d8960db6af99c6da), [`d731f16`](https://github.com/LTplus-AG/ifc-lite/commit/d731f16988996bcba5f5ef01283cdf1c8ab041ba), [`b5920f3`](https://github.com/LTplus-AG/ifc-lite/commit/b5920f316c6dd27030f8b2390deb803a0b9deef8), [`74ba2f2`](https://github.com/LTplus-AG/ifc-lite/commit/74ba2f24e664b37b96e871620fbfdbab653042f3), [`bb42608`](https://github.com/LTplus-AG/ifc-lite/commit/bb426086f8a3e07d1035f2baa3be973c41cba3e0), [`c53b946`](https://github.com/LTplus-AG/ifc-lite/commit/c53b946b5411d613fb5316f48fd03949cf656f75), [`a1b2b77`](https://github.com/LTplus-AG/ifc-lite/commit/a1b2b77d7d3de6878d14e73d888e04b50295a5e2), [`b4bc7df`](https://github.com/LTplus-AG/ifc-lite/commit/b4bc7df25e9cdcd6c46f4affd289c0b3da7829fa), [`9f32c63`](https://github.com/LTplus-AG/ifc-lite/commit/9f32c63083c9341871adac1d645c533c7afcac87), [`a2bc270`](https://github.com/LTplus-AG/ifc-lite/commit/a2bc270fb652466f4bd30511aa560997637ee83b), [`eb1b2b1`](https://github.com/LTplus-AG/ifc-lite/commit/eb1b2b1704d0ad5c8a0ee546871e8a266eb53955), [`4091265`](https://github.com/LTplus-AG/ifc-lite/commit/4091265e59279c87444d13f1d25537c00a430797), [`ec446fd`](https://github.com/LTplus-AG/ifc-lite/commit/ec446fd10b5e09724d88be75400119c1456afe6a), [`5ae670d`](https://github.com/LTplus-AG/ifc-lite/commit/5ae670d9701623b98414aafbedc3e8606db9bfa3), [`bbedaf6`](https://github.com/LTplus-AG/ifc-lite/commit/bbedaf629c635e102a3f65e2f7ba3feb77300d98), [`5a82260`](https://github.com/LTplus-AG/ifc-lite/commit/5a82260e3e0bf686851e724b24dbfa05d11d9c7c), [`6d8ebeb`](https://github.com/LTplus-AG/ifc-lite/commit/6d8ebebb7cd8722534ff1ad7817cf7a7d0191aaf), [`9b9f2df`](https://github.com/LTplus-AG/ifc-lite/commit/9b9f2df47e0b1192fe033ca36021499af532220b), [`a4e04e7`](https://github.com/LTplus-AG/ifc-lite/commit/a4e04e7868d6950e0139145319265788699d0afd), [`1f0f2ad`](https://github.com/LTplus-AG/ifc-lite/commit/1f0f2ad8fd3476cb705b0d32e00d07f874705088), [`c3492d1`](https://github.com/LTplus-AG/ifc-lite/commit/c3492d188d9353778dcb62e491cc8b1987d93767), [`7f31b01`](https://github.com/LTplus-AG/ifc-lite/commit/7f31b014f917ac038a316867673528810d9ba46a), [`9df0f93`](https://github.com/LTplus-AG/ifc-lite/commit/9df0f936e291c509c5914a8418535b1dae505517), [`2ecf0f0`](https://github.com/LTplus-AG/ifc-lite/commit/2ecf0f096d0f2d6079963040d3293e5964785486), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7), [`56cc096`](https://github.com/LTplus-AG/ifc-lite/commit/56cc09672219d33e094b81d419d360ca3ec6e26e), [`4db9471`](https://github.com/LTplus-AG/ifc-lite/commit/4db9471098a42ed948c4920cce1cb71a99d60d6a), [`478b5fb`](https://github.com/LTplus-AG/ifc-lite/commit/478b5fba37108dd0cf19cd2f71d71158e204f42f), [`6f5e74b`](https://github.com/LTplus-AG/ifc-lite/commit/6f5e74b028d4e8a2b94b05ead18163dd0c46ce9a), [`4986957`](https://github.com/LTplus-AG/ifc-lite/commit/4986957c383b88616f3807ee5fe27d41fb0380f4), [`be2fed0`](https://github.com/LTplus-AG/ifc-lite/commit/be2fed0945e7dff83e3fb5d9ba810f0b5a6339a7)]:
  - @ifc-lite/wasm@9.0.0
  - @ifc-lite/parser@6.4.0
  - @ifc-lite/export@4.3.2
  - @ifc-lite/geometry@7.0.0
  - @ifc-lite/data@4.4.0
  - @ifc-lite/query@2.3.4
  - @ifc-lite/sdk@5.1.0
  - @ifc-lite/sandbox@2.3.0
  - @ifc-lite/mcp@0.15.0
  - @ifc-lite/clash@2.2.1
  - @ifc-lite/viewer-core@0.2.18
  - @ifc-lite/ids@1.16.6

## 0.30.0

### Minor Changes

- [#4565](https://github.com/LTplus-AG/ifc-lite/pull/4565) [`ec0fcfe`](https://github.com/LTplus-AG/ifc-lite/commit/ec0fcfe5cccec94b28fa1887822f0046b7522812) Thanks [@louistrue](https://github.com/louistrue)! - Export a clash run as a flat CSV table ([#3944](https://github.com/LTplus-AG/ifc-lite/issues/3944)). `@ifc-lite/clash` gains `clashTableRows` / `CLASH_TABLE_COLUMNS` / `bareIfcGuid`: one row per clash carrying both elements' bare IfcGUIDs (plus the adapter's durable keys), IFC types, names, models, storeys, the contact point, the signed distance and the coordinator's review status, so the table joins back to the model in Excel or Power BI. `@ifc-lite/export` gains `tableToCsv`, the one RFC 4180 writer for row-object tables (every cell through the shared formula-injection escaper; the zone-quantity CSV now uses it). The viewer's clash panel gets a **CSV** button next to the BCF export, and `ifc-lite clash` gets `--csv <out.csv>` (uncapped, unlike the `--json` display limit).

### Patch Changes

- [#4584](https://github.com/LTplus-AG/ifc-lite/pull/4584) [`315b5cc`](https://github.com/LTplus-AG/ifc-lite/commit/315b5cc5f2dc9b4add51c60bb891bfcf52f654da) Thanks [@louistrue](https://github.com/louistrue)! - Refuse malformed STEP slot lists consistently before positional CLI mutations, export decisions, or schema conversion can rewrite the wrong attribute. Binary literals are now handled by the CLI validator, export record consumers share one validated slot reader, and Rust schema conversion preserves UTF-8 while leaving refused records transactionally unchanged.
- Updated dependencies [[`0bd9521`](https://github.com/LTplus-AG/ifc-lite/commit/0bd9521554b616c101ab61425d6dc46beb3e904d), [`7562e5b`](https://github.com/LTplus-AG/ifc-lite/commit/7562e5b3f62ec57ca49cd412e35489bbf9e2ee6e), [`9a7710c`](https://github.com/LTplus-AG/ifc-lite/commit/9a7710c9c66e2285aeb215aec5600dfbce1b070e), [`ec0fcfe`](https://github.com/LTplus-AG/ifc-lite/commit/ec0fcfe5cccec94b28fa1887822f0046b7522812), [`624bfa3`](https://github.com/LTplus-AG/ifc-lite/commit/624bfa3b7d1d636a6142af984613eb5bd79c09b4), [`8d49593`](https://github.com/LTplus-AG/ifc-lite/commit/8d49593994df9a11b9d658397b70e9211496ce28), [`535055e`](https://github.com/LTplus-AG/ifc-lite/commit/535055ed47af49a22bc04788a1ff7e5755a54933), [`74aa364`](https://github.com/LTplus-AG/ifc-lite/commit/74aa364a14360f2af67a1902d7760b623d95c029), [`4eef3be`](https://github.com/LTplus-AG/ifc-lite/commit/4eef3be61bcc6fea16fb1a4376a7d7340ab5dc69), [`94074df`](https://github.com/LTplus-AG/ifc-lite/commit/94074df5c7e53557e45dd838ce22990c19544df8), [`ad4672f`](https://github.com/LTplus-AG/ifc-lite/commit/ad4672fc9007f8ac86076f123a1e6020b04af7b6), [`6295f8b`](https://github.com/LTplus-AG/ifc-lite/commit/6295f8b58ee5f85be27470463e4f333f5aa11b35), [`53003de`](https://github.com/LTplus-AG/ifc-lite/commit/53003de1e36a956b7f51e9dffc035218477d5d3c), [`315b5cc`](https://github.com/LTplus-AG/ifc-lite/commit/315b5cc5f2dc9b4add51c60bb891bfcf52f654da), [`5583362`](https://github.com/LTplus-AG/ifc-lite/commit/5583362ea8d7c988c84d44bf3b27c6c72fb6b798), [`0d8c5da`](https://github.com/LTplus-AG/ifc-lite/commit/0d8c5dac6175255d12ce758fe69c177af849dd03), [`6cc1b43`](https://github.com/LTplus-AG/ifc-lite/commit/6cc1b4362ed7ab2e909b81995bd7d4d99bc268d0), [`f7ea57f`](https://github.com/LTplus-AG/ifc-lite/commit/f7ea57f0555ca77695e28e41cfcfb0e9e7e3a2bb), [`a3aaaf0`](https://github.com/LTplus-AG/ifc-lite/commit/a3aaaf0832b0924237841075f37e76391ef200a2)]:
  - @ifc-lite/wasm@8.0.0
  - @ifc-lite/clash@2.2.0
  - @ifc-lite/export@4.3.0
  - @ifc-lite/parser@6.2.0
  - @ifc-lite/mutations@2.3.0
  - @ifc-lite/geometry@6.0.0
  - @ifc-lite/viewer-core@0.2.17
  - @ifc-lite/mcp@0.14.2
  - @ifc-lite/ifcx@4.1.1
  - @ifc-lite/ids@1.16.3
  - @ifc-lite/query@2.3.2

## 0.29.1

### Patch Changes

- [#4509](https://github.com/LTplus-AG/ifc-lite/pull/4509) [`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite analyze --isolate` silently leaving the viewer's previous view on screen when a rule matched zero entities, instead of showing the empty result. The `isolateEntities` viewer command is now sent whenever `--isolate` was requested, even with an empty match set — the viewer's `isolateEntities` handler already fades every entity when given an empty id list, which is exactly "isolate to nothing".

- [#4282](https://github.com/LTplus-AG/ifc-lite/pull/4282) [`0e60e69`](https://github.com/LTplus-AG/ifc-lite/commit/0e60e6956b82bb1764c51a73507a10fb372f5729) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `query --group-by --sum/--avg/--min/--max --json` reporting a fabricated `0` for a group that has no data for the aggregated quantity, indistinguishable from a group whose real aggregate genuinely computes to `0`. Each group entry now carries `matchedEntities`, the count of entities in that group that actually had the quantity — `matchedEntities: 0` means the numeric field is fabricated, not measured. The existing numeric field's type is unchanged (still always a number) so this is additive, not breaking.
  
  The non-JSON (table) rendering now annotates a no-data group's line with `(no data)`, and the trailing warning now fires only when no group in the result matched any data, instead of when the grand total across all groups happened to be `0` (which previously both missed a no-data group mixed in with real-data groups, and falsely warned when a real aggregate legitimately cancels to `0`, e.g. summing `-5` and `5`).
  
  `schedule --subtotals` already propagated a genuine `null` for a no-data subtotal end-to-end (CSV and JSON), so it needed no change.

- [#4291](https://github.com/LTplus-AG/ifc-lite/pull/4291) [`39d5158`](https://github.com/LTplus-AG/ifc-lite/commit/39d5158fd5192a14fc2552d73a531b1334831e5a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop `splitTopLevelArgs` from misreading a comma inside a STEP comment as a top-level argument boundary ([#4227](https://github.com/LTplus-AG/ifc-lite/issues/4227)).
  
  `step-argument-parser.ts` has two top-level argument splitters. `splitTopLevelStepArguments` skips a `/* ... */` comment atomically so its content can't be read as structure. Its sibling, `splitTopLevelArgs` — the primitive `reference-collector.ts`, `subset-entity-reader.ts`, `merged-empty-containers.ts`, `step-overlay-attribute-overrides.ts`, `schema-converter-attr-remap.ts`, and `anonymize-placement.ts` all use on the write path — had no comment handling at all. A comma inside a comment sitting inside an argument list split a slot in two, and on `filterHiddenRefsFromRelationshipLine` that phantom split let a reference to a deliberately hidden/deleted entity survive the exclusion check and ship into the written IFC file: `[#10](https://github.com/LTplus-AG/ifc-lite/issues/10)=IFCRELVOIDSELEMENT('guid',$,$,$,[#1](https://github.com/LTplus-AG/ifc-lite/issues/1),/* void, comment */[#5](https://github.com/LTplus-AG/ifc-lite/issues/5));` came back unchanged instead of withheld, even though the same call with no comment (`...,[#1](https://github.com/LTplus-AG/ifc-lite/issues/1),[#5](https://github.com/LTplus-AG/ifc-lite/issues/5));`) correctly returned `null`.
  
  Both splitters now share one `skipStepComment` helper (`step-comment-skip.ts`) for the atomic skip, so the rule can't drift between them again. Fixing the split alone wasn't enough to close the reported reproduction: `filterHiddenRefsFromRelationshipLine` and `refGroupFromArg` decide "is this slot a bare reference" with a regex that also didn't tolerate a comment glued to the `#N` it now correctly keeps as one slot, so `BARE_REF_RE` gained the same STEP-trivia tolerance `RECORD_PREFIX_RE` already gives the type-name/`(` boundary. `BARE_REF_RE` is now exported from `reference-collector.ts`, and its two other callers of the same shape have been switched over rather than left on their own narrow copy:
  
  - `anonymize-placement.ts`'s `parseRef` fed `zeroRootPlacements` — a product whose `ObjectPlacement` slot was comment-wrapped failed the old narrow match, so the product was silently skipped and its real-world coordinates were never zeroed in an "anonymized" export.
  - `merged-empty-containers.ts`'s `singleRef` fed the containment-edge bookkeeping that decides which empty spatial containers `dropEmptyContainers` can safely elide — a comment-wrapped `RelatingObject` or list member was misclassified, which could keep an otherwise-empty container in the merged output.
  
  Every existing behaviour survives: a comma inside a quoted string, doubled-quote escapes, `\X2\...\X0\` opaque sequences, nested lists, and multi-line records all still split the same way as before.
  
  A third, independently-drifted copy of the same splitter carried the same gap: `packages/cli/src/commands/subset-relations.ts`'s own `splitTopLevelArgs` (a documented near-twin, copied rather than imported because `@ifc-lite/export`'s `exports` map exposes only `.`). Reachable from `extract-entities` — a live CLI command that writes an extracted IFC subset a user keeps — a comment containing a comma in an `IfcRelContainedInSpatialStructure`/`IfcRelAggregates`/`IfcRelReferencedInSpatialStructure` record shifted the six-attribute split, causing the module's own keep-whole-or-drop-whole fallback to DROP a relation that should have survived with its hidden member stripped: the orphaned-storey symptom ([#4126](https://github.com/LTplus-AG/ifc-lite/issues/4126)) this module exists to prevent, reproduced by a different route. Fixed the same way, with a local (not imported, same export-barrier reason) copy of `skipStepComment`.

- [#4364](https://github.com/LTplus-AG/ifc-lite/pull/4364) [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix GLB export silently exporting the whole model when an active isolation filter matches zero elements (reachable through "Export Visible Only" after filtering the hierarchy panel's Class tab to a type present only in a federated model's other member — the [#4328](https://github.com/LTplus-AG/ifc-lite/issues/4328) scenario, for the GLB exporter specifically).
  
  `GltfOptions::isolated` (Rust) and `GeometryProcessor.exportGlb`'s `isolated` parameter (TS, across the wasm boundary) collapsed "no isolation filter" and "isolation active, zero matches" into the same empty value, so both read as "export everything". They now distinguish the two the way `packages/export/src/reference-collector.ts` and `packages/renderer/src/entity-visibility.ts` already do: `isolated: Option<Vec<u32>>` on the Rust side (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), `Uint32Array | undefined` on the TS side (`undefined` = no filter, an empty array = active but matching nothing). `GLBExportDialog.tsx`'s two assemblers (from-meshes and the from-bytes/wasm fast path) both preserve this distinction end to end instead of collapsing it back to a boolean.
  
  Same-PR follow-up: `ifc-lite export --format glb`/`gltf` (`packages/cli/src/commands/export-rust-formats.ts`) and the MCP `export_glb` tool (`packages/mcp/src/tools/export.ts`) both pass an explicit empty `Uint32Array` to `exportGlb` whenever no `--type`/`type` filter is requested — under the new convention that reads as "isolation active, matches nothing" and made every unfiltered GLB export fail closed with a misleading "0 meshes" error. Both now pass `undefined` when their filter is inactive.

- [#4364](https://github.com/LTplus-AG/ifc-lite/pull/4364) [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix OBJ export silently exporting the whole model when an active isolation filter matches zero elements — the OBJ twin of the GLB fix in [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) (itself the [#4328](https://github.com/LTplus-AG/ifc-lite/issues/4328) scenario: filtering the hierarchy panel's Class tab to a type present only in a federated model's other member, then exporting "Visible Only").
  
  `ObjOptions::isolated` (Rust, `rust/export/src/obj.rs`) and the wasm `exportObj` binding (`rust/wasm-bindings/src/api/export_obj.rs`) collapsed "no isolation filter" and "isolation active, zero matches" into the same empty value via `Vec::is_empty()`, so both read as "export everything". They now distinguish the two the same way `GltfOptions::isolated` does after [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364): `isolated: Option<Vec<u32>>` on the Rust side (`None` = no filter, `Some(ids)` = an active allowlist, empty or not), `Uint32Array | undefined` on the TS side (`undefined` = no filter, an empty array = active but matching nothing) — `GeometryProcessor.exportObj` / `IfcLiteBridge.exportObj` in `packages/geometry/src`.
  
  Same-PR follow-up, mirroring the one [#4364](https://github.com/LTplus-AG/ifc-lite/issues/4364) needed for GLB: `ifc-lite export --format obj` (`packages/cli/src/commands/export-rust-formats.ts`) and the MCP `export_obj` tool (`packages/mcp/src/tools/export.ts`) both used to pass an explicit empty `Uint32Array` to `exportObj` whenever no `--type`/`type` filter was requested — under the new convention that reads as "isolation active, matches nothing" and would have made every unfiltered OBJ export fail closed with a misleading "0 meshes" error. Both now pass `undefined` when their filter is inactive.
  
  Also adds a zero-output guard to the CLI's OBJ export path, closing the asymmetry with GLB's `countGlbMeshes` defense-in-depth check: unlike `exportGlb`, the Rust OBJ exporter has no "no render geometry" error signal — it always returns a string, even a header-only one with zero vertices. `@ifc-lite/export` gains `countObjVertices` (`packages/export/src/obj.ts`), and `export-rust-formats.ts`'s OBJ branch now `fatal()`s when it comes back 0 rather than writing that small-but-non-zero-byte file as a reported success.
  
  `packages/geometry/src/index.ts`'s two isolation-semantics doc comments (added for `exportObj`, already present for `exportGlb`-adjacent code) are folded into the existing exporter docblock rather than left as a second block, to stay under `check-module-size.mjs`'s ratchet once `main`'s current budget for this file applies — no information lost, just consolidated.
- Updated dependencies [[`9a271dc`](https://github.com/LTplus-AG/ifc-lite/commit/9a271dcb19dff2f9bca72fc3505ce5a71b3e800b), [`6fe4fc8`](https://github.com/LTplus-AG/ifc-lite/commit/6fe4fc8ddac8cbc18f3556fa7bfa778bf6115928), [`3fdbc2b`](https://github.com/LTplus-AG/ifc-lite/commit/3fdbc2b599fad2b1c43ffe014d2bab5f8b8c576c), [`39d5158`](https://github.com/LTplus-AG/ifc-lite/commit/39d5158fd5192a14fc2552d73a531b1334831e5a), [`3a1a322`](https://github.com/LTplus-AG/ifc-lite/commit/3a1a3229412b7822438fa5dba653f6c4e1bd239f), [`7f80d53`](https://github.com/LTplus-AG/ifc-lite/commit/7f80d53d2a2c158a322ec541ce064365f3f3ca8a), [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628), [`4c9a88d`](https://github.com/LTplus-AG/ifc-lite/commit/4c9a88d80b9ba9631be97050d896b5f5834d3628), [`dee75d8`](https://github.com/LTplus-AG/ifc-lite/commit/dee75d86d404e5a5ae15e71910704d970d2426a2), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`5e94b1a`](https://github.com/LTplus-AG/ifc-lite/commit/5e94b1a646d7e02c909b8835f3adf8e0bf4feb5f), [`1878436`](https://github.com/LTplus-AG/ifc-lite/commit/1878436f58d4b11b8cd69ea4d544373ca375b9eb), [`abda2d8`](https://github.com/LTplus-AG/ifc-lite/commit/abda2d8114ad17b0366f448100953d6e1972164c), [`c952d49`](https://github.com/LTplus-AG/ifc-lite/commit/c952d497c424ec15b972d87b878b41bf0573460b), [`511e488`](https://github.com/LTplus-AG/ifc-lite/commit/511e488a8de2b90f7d5f7663911873a92b3427c7), [`53c65fe`](https://github.com/LTplus-AG/ifc-lite/commit/53c65fecdac95b4c19a661be923c225d104a7be8), [`a53bd7f`](https://github.com/LTplus-AG/ifc-lite/commit/a53bd7fd4510b8d5c992eab26234084c5bb2387e)]:
  - @ifc-lite/bcf@4.0.0
  - @ifc-lite/sdk@5.0.0
  - @ifc-lite/wasm@7.0.0
  - @ifc-lite/parser@6.1.0
  - @ifc-lite/export@4.2.0
  - @ifc-lite/clash@2.1.2
  - @ifc-lite/geometry@5.0.0
  - @ifc-lite/mcp@0.14.1
  - @ifc-lite/create@2.4.0
  - @ifc-lite/extensions@0.7.0
  - @ifc-lite/data@4.2.0
  - @ifc-lite/query@2.3.1
  - @ifc-lite/sandbox@2.2.4
  - @ifc-lite/viewer-core@0.2.16
  - @ifc-lite/ids@1.16.2

## 0.29.0

### Minor Changes

- [#4216](https://github.com/LTplus-AG/ifc-lite/pull/4216) [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add a semantic drop census to the TypeScript parser ([#4208](https://github.com/LTplus-AG/ifc-lite/issues/4208)): every load now counts how many STEP records were scanned per class, how many entered the entity table, which classes the categoriser fell to `CAT_SKIP` for, which classes are unrecognised by the schema registry, and which `IFCREL*` classes were seen but never indexed as relationship-graph edges. The census is a pure, unit-testable computation (`buildDropCensus` in `@ifc-lite/parser`) built from counts collected during the existing single-pass categorisation, so it adds no extra scan of the file. It is always present on `store.dropCensus` after a parse — its absence, not a zero count, is what means the census did not run — and is now surfaced through `ifc-lite info` (table and `--json` output) and the MCP `model_audit` tool.
  
  Skipped classes are split into `expectedSkippedClasses` and `unexpectedSkippedClasses`, keyed on whether the class's EXPRESS inheritance chain includes `IfcRoot` (i.e. whether it carries a `GlobalId`). Geometry, placement, and style resource records (`IfcCartesianPoint`, `IfcAxis2Placement3D`, `IfcIndexedPolygonalFace`, …) have no `GlobalId`, are never `IfcRoot` descendants, and fall to `CAT_SKIP` on essentially every real IFC file — tessellated geometry alone can be the majority of a file's records. Reporting that at `model_audit`'s `warning` severity unconditionally, as the first cut of this census did, fires on every file and trains people to ignore the warning; `ifc-lite info`'s "In schema: yes" column gave no cue either, since these are all schema-known classes. `unexpectedSkippedClasses` (an `IfcRoot` descendant — something with its own identity — that still fell to `CAT_SKIP`) stays a `warning`; `expectedSkippedClasses` is now `info`. The split is derived from the schema's own inheritance chain, not a hand-maintained allowlist of class names, so it cannot drift as the schema grows and cannot silently reclassify a class that should have stayed loud.
  
  That inheritance-chain split had its own blind spot: `columnar-entity-preparation.ts`'s `RELEVANT_NON_PRODUCT_HELPERS` (`IFCMATERIAL`, `IFCSIUNIT`, `IFCCLASSIFICATION`, `IFCUNITASSIGNMENT`, and 19 other unit/material/classification/document helper classes) are retained by explicit set membership, not by `IfcRoot` descendancy — none of them reach `IfcRoot` in the schema's inheritance chain. If one were ever accidentally dropped from that set, `isRootDescendant` alone would file it under `expectedSkippedClasses` at `info` severity, worded "as expected" — indistinguishable from routine geometry noise, for the entire helper family. `buildDropCensus` now also takes `alwaysRelevantTypes` (the categoriser's own `RELEVANT_NON_PRODUCT_HELPERS` set, passed through rather than duplicated as a second hand-maintained list): a skipped class in that set now lands in `unexpectedSkippedClasses` regardless of `isRootDescendant`.
  
  `ifc-lite info`'s table output rendered `unexpectedSkippedClasses`, `expectedSkippedClasses`, and `unindexedRelClasses` but never `unknownClasses` (classes the bundled schema registry does not recognise at all — vendor extensions or a registry gap), even though the field was already in the `--json` payload. It is now rendered in the table output too; the JSON payload is unchanged.
  
  This instrument does not fix any of the drops it reveals; those are tracked as separate follow-up issues per [#4208](https://github.com/LTplus-AG/ifc-lite/issues/4208)'s scope.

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

- [#4166](https://github.com/LTplus-AG/ifc-lite/pull/4166) [`1340059`](https://github.com/LTplus-AG/ifc-lite/commit/134005968c13700c0ff2cb0a427f534f1724a33f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extract-entities` reading an `#`-prefixed number out of a product's or storey's free-text Name/Description as if it were an object reference, when it happens to match a real expressId in the file. This produced two failure modes: `forwardClosure` over-extracted (e.g. `'Chair pairs with [#71](https://github.com/LTplus-AG/ifc-lite/issues/71)'` pulled entity 71 and its closure into a selection that never named it); and, for `--storey`, `resolveStoreyPlacement` and `productsUnderPlacement` could pick a silently WRONG subset — a storey Description naming another storey's real placement (`'duplicate of [#99](https://github.com/LTplus-AG/ifc-lite/issues/99)'`) made the extraction resolve to that placement instead of the storey's own, and a product Name naming a placement id could seed it into the wrong storey's extraction. All three sites now walk each record with the same string-aware `refsOutsideStrings` `subset-relations.ts` already uses for relation members, so an id mentioned only inside free text is no longer treated as a reference. The voids/fills fixpoint loop's own `REF_RE` scan was reviewed and left as is — it reads only the last N reference slots of a known relation shape, positionally unaffected by an earlier free-text `#id`.

- [#4188](https://github.com/LTplus-AG/ifc-lite/pull/4188) [`aa21885`](https://github.com/LTplus-AG/ifc-lite/commit/aa21885d803e128c5c7ac5ca9f9202b9f9421bf6) Thanks [@louistrue](https://github.com/louistrue)! - extract-entities: only force-keep a dropped spatial relation's blockers when every one of them is a defined `IfcOwnerHistory` ([#4150](https://github.com/LTplus-AG/ifc-lite/issues/4150)).
  
  `planSpatialRelations` reported the unkept non-SET references of a relation it dropped for that reason alone, and `buildSubset` closed over all of them. On schema-invalid input that over-extracted in two ways: a relation blocked on both a real private `IfcOwnerHistory` and a phantom id still dropped in the replan, but the owner subtree was kept and emitted as records nothing references; and a bare product reference in a `Name` or `Description` slot pulled that product's whole closure in, which could resurrect an unrelated containment whose member intersection had been empty. Blockers are now grouped per relation, and a group is closed over only when it resolves entirely, so the relation it belongs to actually survives the replan. Valid input is unaffected, and the private-`IfcOwnerHistory` rescue from [#4126](https://github.com/LTplus-AG/ifc-lite/issues/4126) still works, including alongside a relation whose blockers do not resolve.

- [#4168](https://github.com/LTplus-AG/ifc-lite/pull/4168) [`6502aaa`](https://github.com/LTplus-AG/ifc-lite/commit/6502aaad8de6cb8c8dec2937f046b0e0282b0c03) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `mutate --set`'s attribute rewrite located a target entity's STEP record with a regex anchored to one line, plus `indexOf('(')` / `lastIndexOf(')')`. A record an exporter wrapped across several lines, or one whose class keyword was followed by a comment before its `(`, did not match the regex at all: the line was skipped in silence, and the run still reported the mutation as done. Record location now uses the parser's own balanced-parenthesis, string- and comment-aware entity scan to get each target record's exact byte span, and the argument list inside it is split with the same validating splitter `mutate --set` already refuses a mis-scanned record with, so a record this rewrite cannot read safely is still refused rather than guessed at. A record whose located span turns out not to be followed by the STEP record terminator `;` — the sign that a stray, unmatched `)` inside a malformed record fooled the byte scan into stopping early — is refused for the same reason, instead of being partially rewritten with corrupted bytes left trailing it.

- [#4181](https://github.com/LTplus-AG/ifc-lite/pull/4181) [`fcd25f8`](https://github.com/LTplus-AG/ifc-lite/commit/fcd25f8e975fa0ff5cdd78b246f7dabb457a4460) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `extract-entities` losing spatial containment for products under an `IfcSpace`, `IfcSpatialZone`, or an IFC4X3 facility class, and force-keeping every unrelated `IfcBuildingStorey` as a context root. Context roots are now the backward closure of the selection's actual spatial ancestors instead of a hardcoded `IfcProject`/`IfcSite`/`IfcBuilding`/`IfcBuildingStorey` type list.
- Updated dependencies [[`ced8bb4`](https://github.com/LTplus-AG/ifc-lite/commit/ced8bb46c368648bd54a1bab716d049143faa036), [`069020f`](https://github.com/LTplus-AG/ifc-lite/commit/069020f0ef51e8908c6fe86e6c3da011418d42d8), [`c5e583e`](https://github.com/LTplus-AG/ifc-lite/commit/c5e583e3c25349753dc415184359eba08db9c8ae), [`8ccd02d`](https://github.com/LTplus-AG/ifc-lite/commit/8ccd02dfa431b9194d7936b8966b5aabf4c34694), [`e776543`](https://github.com/LTplus-AG/ifc-lite/commit/e77654353eba7281429a2dbe7c7d973b3bbf0d9f), [`934d4e8`](https://github.com/LTplus-AG/ifc-lite/commit/934d4e819a0399b8f0b7d99b9c056e595e55cca5), [`b5cb19a`](https://github.com/LTplus-AG/ifc-lite/commit/b5cb19ae80610107f7b3b3914efa7234dfbe4999), [`098e241`](https://github.com/LTplus-AG/ifc-lite/commit/098e2419cac5bd72f5524c7cddfa1b4da7971696), [`f794750`](https://github.com/LTplus-AG/ifc-lite/commit/f79475055e9cfe0c7ee19a7732ded546c5a7796a), [`4c58993`](https://github.com/LTplus-AG/ifc-lite/commit/4c5899307dc1e9da62f7a827298d2eb8bb8ada47), [`32429a1`](https://github.com/LTplus-AG/ifc-lite/commit/32429a1e460fc4efee4c334037ac49a8738a5e0f), [`e844910`](https://github.com/LTplus-AG/ifc-lite/commit/e844910ce1b09db412687aa1a864649b8d77e4f6), [`cd0e214`](https://github.com/LTplus-AG/ifc-lite/commit/cd0e214cccbf81787a0b9c07735982cb101bad62), [`d4648ad`](https://github.com/LTplus-AG/ifc-lite/commit/d4648adb76466633733236087e527ff3e3780d81), [`e119819`](https://github.com/LTplus-AG/ifc-lite/commit/e1198197556375019c5a7820cc7c99da55e5c639), [`b0700f2`](https://github.com/LTplus-AG/ifc-lite/commit/b0700f25434d1cf1ec5f7438a8e27c09188208ec), [`35fa016`](https://github.com/LTplus-AG/ifc-lite/commit/35fa016128b1c660ff822e6638d3274da68ebe09), [`12e69fe`](https://github.com/LTplus-AG/ifc-lite/commit/12e69feb363ea31fb2c3513436366b01c54251e9), [`83fb539`](https://github.com/LTplus-AG/ifc-lite/commit/83fb539395e3638eb4c72a5c0fb2c508a8746adb), [`f33ac74`](https://github.com/LTplus-AG/ifc-lite/commit/f33ac74dd0578792327f684ba5ca59f050458c65), [`92e5903`](https://github.com/LTplus-AG/ifc-lite/commit/92e59033708882e9d40eaad0cddc7aab1468d2b4), [`0581b28`](https://github.com/LTplus-AG/ifc-lite/commit/0581b28ff4cebf20de2d973b7a9b2f81dcf47275), [`85e0351`](https://github.com/LTplus-AG/ifc-lite/commit/85e0351c6bcbc350c404176e484320baa08a1366), [`6f0078b`](https://github.com/LTplus-AG/ifc-lite/commit/6f0078bc8ae697c9e6f91ae5b36546476b0fee5b), [`04d7b3b`](https://github.com/LTplus-AG/ifc-lite/commit/04d7b3ba0ab64ae9e97420aa8d5c56a536272724), [`637048a`](https://github.com/LTplus-AG/ifc-lite/commit/637048ad9a36c634670210bdf222c1764a2a2386), [`997ba26`](https://github.com/LTplus-AG/ifc-lite/commit/997ba26adcbc170666fc086289fd21edb78813b1), [`be64c7c`](https://github.com/LTplus-AG/ifc-lite/commit/be64c7c3e0a8895869c459a798c2d1163f23c1b9), [`37f44ac`](https://github.com/LTplus-AG/ifc-lite/commit/37f44ac632f54322b89c7813723cad7e8e2b1ba5), [`c80a6cc`](https://github.com/LTplus-AG/ifc-lite/commit/c80a6cc2450252293761bf00174703e2bfd2483f), [`fc4b6ab`](https://github.com/LTplus-AG/ifc-lite/commit/fc4b6ab4a80a3bcd1a30027b45f30e25ebf2434f), [`8fbd804`](https://github.com/LTplus-AG/ifc-lite/commit/8fbd8045272e5cfdfa86518d8eeb92e8be1b1220), [`ed2a067`](https://github.com/LTplus-AG/ifc-lite/commit/ed2a067ca713b14cf0d9b658789d22f4c78c7731), [`aa73bb7`](https://github.com/LTplus-AG/ifc-lite/commit/aa73bb777ada7cec655621496401e4f8cf693a2f), [`8620be3`](https://github.com/LTplus-AG/ifc-lite/commit/8620be38be0162b7cbdbe23ae7bc924763b83612), [`1e09d1c`](https://github.com/LTplus-AG/ifc-lite/commit/1e09d1cec57a5c26e82b721a6451185c83c34eb2), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`f3efce7`](https://github.com/LTplus-AG/ifc-lite/commit/f3efce7382d9018a70740909a18ee87b043e5901), [`cabfd37`](https://github.com/LTplus-AG/ifc-lite/commit/cabfd3752d8dc221042990187669a5670be88df8), [`5a01e5a`](https://github.com/LTplus-AG/ifc-lite/commit/5a01e5abe220f21ae5233045c6e9cfc5aa37a4e3), [`49763b4`](https://github.com/LTplus-AG/ifc-lite/commit/49763b48cbc9a18d7bc8f090a3dcc1ca0dc718a2), [`994cf95`](https://github.com/LTplus-AG/ifc-lite/commit/994cf950ab7a09613460f68f9ad16196b0bb64e1), [`a1d41d8`](https://github.com/LTplus-AG/ifc-lite/commit/a1d41d8187e564606d556e46c9a96a8022797234), [`5268ba3`](https://github.com/LTplus-AG/ifc-lite/commit/5268ba33f60577d0707ac5dcfdf3ab45a16e9bd0), [`68a6af8`](https://github.com/LTplus-AG/ifc-lite/commit/68a6af8c58f27895327ca0cf2b218ea15bd14050), [`f55a14e`](https://github.com/LTplus-AG/ifc-lite/commit/f55a14ec02d5a08e22bbd06dd960edc057aa9877), [`7427343`](https://github.com/LTplus-AG/ifc-lite/commit/742734300487f78df8192dc6fd4126615b63b966), [`2ab5f15`](https://github.com/LTplus-AG/ifc-lite/commit/2ab5f15a60f22cb1ed8f066ff2f41b37e4f76698), [`6ff9efa`](https://github.com/LTplus-AG/ifc-lite/commit/6ff9efaf184d466639516c2728024aa23a2f6b33), [`d39d9a4`](https://github.com/LTplus-AG/ifc-lite/commit/d39d9a499a3fbc81650bfab7562b6d89df4a53f8), [`6110c0d`](https://github.com/LTplus-AG/ifc-lite/commit/6110c0d6bb0c1a96c4da4c056389ebc4dfe26631), [`52532e0`](https://github.com/LTplus-AG/ifc-lite/commit/52532e01ed9513cd49144f935fd282c19158339d), [`8f8b017`](https://github.com/LTplus-AG/ifc-lite/commit/8f8b0179be76fea8cb7f21b34bb6408084e410af), [`a88027b`](https://github.com/LTplus-AG/ifc-lite/commit/a88027b9ae642da850a3515d8eef83d750b655b3), [`8198c44`](https://github.com/LTplus-AG/ifc-lite/commit/8198c44e0297657f7775a3ee6bd10855bd23c132), [`7934571`](https://github.com/LTplus-AG/ifc-lite/commit/7934571755febaae5287cc4a876bcf2c8b8b2463), [`d4e7b99`](https://github.com/LTplus-AG/ifc-lite/commit/d4e7b99baa4349f1ae096fc2f194e46a8049ccb9), [`be4fdb9`](https://github.com/LTplus-AG/ifc-lite/commit/be4fdb9ffe6995c74d3629887021c98b843beadb), [`b9c3aa1`](https://github.com/LTplus-AG/ifc-lite/commit/b9c3aa1b7da9b0c26742bacb6eb3c7c4b44ca80b), [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02), [`6af5d45`](https://github.com/LTplus-AG/ifc-lite/commit/6af5d455fec7cc5467fa565babd82be611242e02), [`227a93c`](https://github.com/LTplus-AG/ifc-lite/commit/227a93cd166376b76c9feaa74e7f7fad27f5c941), [`379852a`](https://github.com/LTplus-AG/ifc-lite/commit/379852a658bae039f312dcb8547629703891d2f9), [`ae85338`](https://github.com/LTplus-AG/ifc-lite/commit/ae8533851faa4fe9508d36cfb1a2ca99c240ec7b), [`a6976b9`](https://github.com/LTplus-AG/ifc-lite/commit/a6976b9da44d13157533372a8def23995fcfb93f), [`591c593`](https://github.com/LTplus-AG/ifc-lite/commit/591c5938bdc4e8210c3b3158f22ecd78552bcdc2), [`6138db1`](https://github.com/LTplus-AG/ifc-lite/commit/6138db1220bd148f8226c922255441a2047d2c6b)]:
  - @ifc-lite/data@4.1.0
  - @ifc-lite/parser@6.0.0
  - @ifc-lite/query@2.3.0
  - @ifc-lite/wasm@6.5.0
  - @ifc-lite/export@4.1.0
  - @ifc-lite/ids@1.16.1
  - @ifc-lite/create@2.3.0
  - @ifc-lite/mutations@2.2.0
  - @ifc-lite/ifcx@4.1.0
  - @ifc-lite/geometry@4.4.0
  - @ifc-lite/mcp@0.14.0
  - @ifc-lite/sdk@4.1.0
  - @ifc-lite/clash@2.1.1
  - @ifc-lite/extensions@0.6.1

## 0.28.1

### Patch Changes

- [#4097](https://github.com/LTplus-AG/ifc-lite/pull/4097) [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Finish renaming the BCF "issues" language to "topics" across the app, docs, and package-facing text. Per the BCF-XML specification, `Topic` is the container element and `Issue` is only one `TopicType` value among several (Request, Comment, Error, Warning, Info); the previous patch fixed the BCF panel's own title, heading, empty-state copy, and topic-title placeholder, and left the rest of the product inconsistent.
  
  Remaining app-visible surfaces now fixed: the Analyze ribbon's "BCF issues" toggle button (a fourth site, alongside the command palette, main toolbar, and workspace-panel controls fixed previously), the compare panel's "Create BCF issue" affordance and "Issue for" header, the auto-created BCF project's default name (`<model>_Issues` → `<model>_Topics`, matching the BCF panel's own default), the landing-page hero animation's "Issue" step label, the MCP playground's BCF category blurb and example export path, and BCF-related copy across three in-app tours (`bcf`, `compare`, `clash`) — tour titles/descriptions plus five step titles/bodies.
  
  Docs updated to match: `docs/index.md`, `README.md`, `docs/guide/quickstart.md`, `docs/guide/bcf.md`, `docs/api/typescript.md`, and the CLI guide/reference's `bcf` examples (`--out topic.bcf`, `bcf list topics.bcf`), which also renamed the example filenames for consistency — they are illustrative only; the CLI has no default BCF filename.
  
  Also reworded now-inconsistent internal comments and JSDoc in the touched files, `@ifc-lite/bcf`'s package README and `createTopic` doc comment, `@ifc-lite/bcf-api`'s README, `@ifc-lite/sdk`'s `bim.bcf` namespace docs, `@ifc-lite/mcp`'s `bcf` tool docblock and fire-rating prompt template, and `@ifc-lite/sandbox`'s clash-to-BCF tool description — all comment/doc-only, no behavior change beyond the CLI's `bcf create` usage-message example (`--title "Issue"` → `--title "Missing door"`, matching the `--help` listing).
  
  Left deliberately unchanged: `bcfHelpers.tsx`'s `TOPIC_TYPES` list and every other real `TopicType` spec value (including the MCP `bcf` tool's `type` default and the sandbox playground's `topicType` default, both `'Issue'`), `ClashPanel`'s unrelated clash-detection "issues", GitHub issue-number references, and `registry.ts`'s `id: 'bcf'` panel key.

- [#4047](https://github.com/LTplus-AG/ifc-lite/pull/4047) [`df33d57`](https://github.com/LTplus-AG/ifc-lite/commit/df33d57d2e3b446c6a8a021f6a42f4248c692f93) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite export <model> --format ifc` silently narrowing to fewer entities than the model contains when no `--type`/`--storey`/`--where`/`--limit` filter was given. The export command always passed a populated entity-ref array to the backend's IFC exporter, which treats any non-empty array as an isolation request; an unfiltered export's ref array (every queryable entity) is non-empty, so it took the isolation path instead of a full-model pass-through, dropping entities the query layer doesn't surface directly. An unfiltered export now passes the backend's existing "whole model" signal (an empty ref array, already used elsewhere in this codebase) so it matches calling the writer directly.
  
  A genuinely filtered `--format ifc` export now also reports the entity count it wrote versus the model's total on stderr, and fails loudly instead of silently exporting the whole model when a filter matches zero entities (mirroring the existing behavior of the Rust-backed export formats).
  
  Also split `export.ts`'s Rust-backed exporters (`obj`/`gltf`/`glb`/`jsonld`/`ifcx`/`usd`/`step`, and the shared wasm `GeometryProcessor` bootstrap they use) into `export-rust-formats.ts`, to bring the file back under the repo's module-size budget after this fix's own growth pushed it over. Pure internal refactor: no behaviour change, and `@ifc-lite/cli`'s public API is unchanged.
  
  The zero-match `fatal()` guard above (and the equivalent, pre-existing guard in the Rust-backed formats) is now covered by tests: `packages/cli/src/commands/export.zero-match.test.ts` exercises `--format ifc|obj|gltf|glb|jsonld|step` with a `--type` that matches nothing (fails loudly, nothing written) and with one that matches something (still succeeds and narrows). The "still narrows" control for each format now also compares the filtered output's byte size against an unfiltered export of the same model and asserts it is smaller, closing a coverage gap where the control only checked for a non-empty file: mutating `export-rust-formats.ts` to pass an empty isolation set to the Rust exporters while still failing loudly on a genuine zero-match (i.e. silently exporting the whole model whenever a filter matched) previously left every test green.

- [#4120](https://github.com/LTplus-AG/ifc-lite/pull/4120) [`0546d79`](https://github.com/LTplus-AG/ifc-lite/commit/0546d797a8b680572f5bc1d7019ac7e07da6ca2a) Thanks [@louistrue](https://github.com/louistrue)! - `extract-entities`: keep spatial containment when extracting a strict subset.
  
  A real exporter writes ONE `IfcRelContainedInSpatialStructure` per storey listing
  every product in it, so the previous keep-the-relation-only-when-every-member-is-kept
  rule dropped containment on every `--product` / `--type` extraction from a real
  model: the extracted products landed outside the spatial tree and a viewer showed
  the storey with nothing under it. The relation's `RelatedElements` set is now
  rewritten down to the kept members instead, and `IfcRelReferencedInSpatialStructure`
  joins `IfcRelAggregates` and `IfcRelContainedInSpatialStructure` in the same
  handling. Relations still emit no dangling reference: the relating spatial parent
  and every non-set reference must be kept, and an empty intersection drops the
  relation. A relation that loses no member emits byte-identical to its source line.

- [#4174](https://github.com/LTplus-AG/ifc-lite/pull/4174) [`70413fa`](https://github.com/LTplus-AG/ifc-lite/commit/70413fa7b2538423adab75bb0a7dac7f42bb7abc) Thanks [@louistrue](https://github.com/louistrue)! - `mutate` now refuses to rewrite a STEP record whose argument list it cannot read, instead of writing the attribute into whatever a mis-scan accumulated and reporting success ([#4125](https://github.com/LTplus-AG/ifc-lite/issues/4125)).
  
  Attribute writes are by index, so a record split into the wrong parts puts the value on the wrong attribute and drops the ones the mis-scan swallowed. Measured on an IFC4 wall carrying two undoubled apostrophes, `--set Name=NewName` took a 9-attribute record down to 4 and exited 0; a record wrapped across two lines was skipped in silence while the run still reported the mutation. Both now fail with an error naming the record, and no output file is written. One legal shape is refused as a side effect: a record whose trailing comment contains a `)` (as in `[#1](https://github.com/LTplus-AG/ifc-lite/issues/1)=IFCWALL(...); /* note (x) */`) is now rejected rather than rewritten, because the argument list is located with `lastIndexOf(')')`. That is tracked as [#4163](https://github.com/LTplus-AG/ifc-lite/issues/4163).
  
  The argument list is validated at every nesting depth, so the same corruption inside typed values or adjacent lists of strings is caught as well: `IFCLABEL('a's'),$,IFCLABEL('b's'),$` keeps the parens balanced and still reads four attributes as two, and `IfcPerson`'s MiddleNames and PrefixTitles have that shape.
  
  A STEP block comment in the argument list is refused too, whatever it contains. A comment carrying no whitespace read as a whole extra argument, so `--set Description=NEWDESC` on `[#2](https://github.com/LTplus-AG/ifc-lite/issues/2)=IFCWALL('1BBB...',/*edited*/,$,'MyName','MyDescription',...)` overwrote Name and exited 0. The scan now breaks a bare token run on `/`, so the comment can never be mistaken for one; a `/` inside a quoted string is untouched, and storey and family names carrying one still rewrite.

- [#4155](https://github.com/LTplus-AG/ifc-lite/pull/4155) [`4f99998`](https://github.com/LTplus-AG/ifc-lite/commit/4f999988c9d6131e8b9f20fa10ebd5744b86f276) Thanks [@louistrue](https://github.com/louistrue)! - `extract-entities` no longer loses spatial containment when a relation owns a
  private `IfcOwnerHistory`, and no longer emits a reference to an id the source
  file never defines.
  
  The relation planner now reports the unkept references that block a relation
  which would otherwise survive, and `buildSubset` keeps them and replans, so an
  exporter that writes one `IfcOwnerHistory` per relationship keeps its storey
  contents instead of extracting an orphaned storey ([#4126](https://github.com/LTplus-AG/ifc-lite/issues/4126)). The forward closure
  no longer adds an id that is referenced but never defined, which is what stops a
  phantom id, such as `[#999](https://github.com/LTplus-AG/ifc-lite/issues/999)` read out of a `'C1 see [#999](https://github.com/LTplus-AG/ifc-lite/issues/999)'` Name, from surviving
  into a rewritten `RelatedElements` set ([#4128](https://github.com/LTplus-AG/ifc-lite/issues/4128)).
- Updated dependencies [[`8eb1c25`](https://github.com/LTplus-AG/ifc-lite/commit/8eb1c258fafc73bd9c83c7af95ba2feebf00fb34), [`49edb1e`](https://github.com/LTplus-AG/ifc-lite/commit/49edb1e62451fe48f799652b2ef95d0c980298d1), [`ad193bd`](https://github.com/LTplus-AG/ifc-lite/commit/ad193bd23fc97b2e7167d740c447ca87680c7c07), [`f48b803`](https://github.com/LTplus-AG/ifc-lite/commit/f48b803ee82824710b315cb768f8b02b658fa101), [`c6e4713`](https://github.com/LTplus-AG/ifc-lite/commit/c6e471329c1685e52277a8927da06c452756a4fd), [`a24b8cf`](https://github.com/LTplus-AG/ifc-lite/commit/a24b8cff9598e48c75c5f9fbebd036e72c09063e), [`58504e7`](https://github.com/LTplus-AG/ifc-lite/commit/58504e7ad1cb5377e2ab48fe212a5d14998fccf9), [`9dd8ba1`](https://github.com/LTplus-AG/ifc-lite/commit/9dd8ba133f4d261b3ebc9d37fbf8962a63890b8c), [`2ac2d03`](https://github.com/LTplus-AG/ifc-lite/commit/2ac2d03b874bd9f58637c8c8d194b8f8a9e563af), [`90f4859`](https://github.com/LTplus-AG/ifc-lite/commit/90f4859b73f694114baec821721be498757b9c48), [`62e41d5`](https://github.com/LTplus-AG/ifc-lite/commit/62e41d57ec5a41769b91d01e35d10113de91900b), [`85089b1`](https://github.com/LTplus-AG/ifc-lite/commit/85089b1ccbf43d7d9982cd8a2f7c31de8e2207df), [`c7f59ce`](https://github.com/LTplus-AG/ifc-lite/commit/c7f59ce33c94d71a40db223d834cf236256a94f5), [`68c322f`](https://github.com/LTplus-AG/ifc-lite/commit/68c322f91195adcf5b206d020025e11824b80d08), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`165ee1f`](https://github.com/LTplus-AG/ifc-lite/commit/165ee1fa486f799f59531fe332cad6bf67bd3f10), [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b), [`86c8c47`](https://github.com/LTplus-AG/ifc-lite/commit/86c8c477d96845b6564562b4209bc96b1dac878b), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`2f2fb88`](https://github.com/LTplus-AG/ifc-lite/commit/2f2fb88cb59ef0f7ef938b3bea1afde35ceb7914), [`faf2946`](https://github.com/LTplus-AG/ifc-lite/commit/faf294674d88050501c3f0737cae555555b9ea5b), [`202e291`](https://github.com/LTplus-AG/ifc-lite/commit/202e291a030f1b40b120a69cb221afd8eab90e0f), [`e409924`](https://github.com/LTplus-AG/ifc-lite/commit/e40992485dd2a0c845225be237c65fd12603d689), [`96ea5f0`](https://github.com/LTplus-AG/ifc-lite/commit/96ea5f08e4872cb50fe9eac7a9878ff607eb3f4a), [`5cbe8aa`](https://github.com/LTplus-AG/ifc-lite/commit/5cbe8aac32ee1b8871357c7dcd9c1154161322d5)]:
  - @ifc-lite/bcf@3.0.1
  - @ifc-lite/sdk@4.0.2
  - @ifc-lite/mcp@0.13.1
  - @ifc-lite/sandbox@2.2.3
  - @ifc-lite/parser@5.2.0
  - @ifc-lite/wasm@6.4.0
  - @ifc-lite/geometry@4.3.0
  - @ifc-lite/export@4.0.1
  - @ifc-lite/ids@1.16.0
  - @ifc-lite/mutations@2.1.0
  - @ifc-lite/query@2.2.0

## 0.28.0

### Minor Changes

- [#3934](https://github.com/LTplus-AG/ifc-lite/pull/3934) [`071fb0d`](https://github.com/LTplus-AG/ifc-lite/commit/071fb0d488c7e7537b56da17dad3bef63cc1d9c7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `ifc-lite delivery <recipe.json> [--json] [--out F] [--html F]`: a repeatable, reviewable model-delivery check that runs structural validation (the same rules `ifc-lite validate` runs) and/or IDS validation (the same validator `ifc-lite ids` runs) against one or more models from a saved, versioned recipe file.
  
  A recipe declares `models`, an optional `structural: true`, and an optional `ids` list of rule files, with every path resolved relative to the recipe file's own directory; a recipe that declares zero applicable checks is a fatal error. Every check reports `pass`, `fail`, or `error` (an unreadable model, an unreadable/unparsable IDS file, an IDS document with zero specifications, or an IDS document whose specifications all matched zero entities without a violation) — never folded into `pass`, so a rule that evaluated nothing can never read as a passing delivery. The overall verdict is `pass` only when every declared check on every declared model passed, so an unreadable model or an empty ruleset can never read as a successful delivery. The consolidated report records each model's SHA-256 fingerprint (or load error), the tool version, and every check's underlying `validate`/`ids` evidence — including per-specification pass/fail/not-applicable counts and per-entity pass/fail counts for IDS checks — as a flat array (never keyed by model/type/source), so two checks can never collide and overwrite one another in the output; running the same recipe twice against unchanged files produces byte-identical JSON and HTML. `--html <file>` additionally renders a standalone HTML report alongside the JSON.

### Patch Changes

- Updated dependencies [[`5d4140b`](https://github.com/LTplus-AG/ifc-lite/commit/5d4140b305aa3ef2c1d82e1def85095c8832bbed), [`af067e5`](https://github.com/LTplus-AG/ifc-lite/commit/af067e598e64cbc8265fdcd462ac9cb9727711a2), [`e1d807c`](https://github.com/LTplus-AG/ifc-lite/commit/e1d807cf4bf4f3bf25122fed4d7e3fde8296bf6d), [`09f9419`](https://github.com/LTplus-AG/ifc-lite/commit/09f941947666f567cd1fd6fd362041e048868434), [`6094e2f`](https://github.com/LTplus-AG/ifc-lite/commit/6094e2f16f27c80bc227f73bbdf634a770f17abc), [`af067e5`](https://github.com/LTplus-AG/ifc-lite/commit/af067e598e64cbc8265fdcd462ac9cb9727711a2)]:
  - @ifc-lite/clash@2.1.0
  - @ifc-lite/parser@5.1.0
  - @ifc-lite/ids@1.15.54
  - @ifc-lite/wasm@6.3.0
  - @ifc-lite/sdk@4.0.1

## 0.27.0

### Minor Changes

- [#3495](https://github.com/LTplus-AG/ifc-lite/pull/3495) [`9cf16fc`](https://github.com/LTplus-AG/ifc-lite/commit/9cf16fc385321dd440e6a08ee1bd6b08a5762795) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite bsdd`'s `--json` flag doing nothing: every subcommand (`class`, `search`, `psets`, `qsets`) called `printJson(...)` unconditionally, so the parsed `--json` value was never read and output was identical with or without the flag. `bsdd` now prints a human-readable summary by default (matching every other CLI command's `--json` convention, e.g. `ext capabilities`) and the raw structured payload only under `--json`.
  
  Anyone piping `bsdd` output into `jq`/another JSON consumer without passing `--json` (relying on the previous always-JSON behaviour) now needs to add `--json` to keep getting structured output.

- [#3678](https://github.com/LTplus-AG/ifc-lite/pull/3678) [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `bim.export.hbjson()` (and the `ifc-lite export hbjson` command) now warns on stderr when the export drops `IfcSpace` volumes as degenerate (malformed footprint, holes, non-extrusion), e.g. `HBJSON export: 6 of 40 IfcSpace skipped as degenerate (malformed footprint / holes / non-extrusion); 34 rooms written.` Previously a model with degenerate spaces produced a truncated-but-"successful" HBJSON file with no signal that anything was dropped. The returned string contract is unchanged; a clean export (nothing skipped) emits no extra output.

- [#3632](https://github.com/LTplus-AG/ifc-lite/pull/3632) [`660a453`](https://github.com/LTplus-AG/ifc-lite/commit/660a4539d6ff51afb1501a7b3b72fdb6462baa08) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Add `ifc-lite schedule <file.ifc> --type <IfcClass> --columns "<Header>=<path>[, ...]" [--where <expr>] [--format csv|json|md|html]`: a tabular schedule of one IFC class, one row per entity.
  
  Each column is a `Header=path` pair (a bare `path` is its own header); `path` is a plain attribute name (`Name`, `Tag`, `GlobalId`, …), a `PsetName.PropName`, or a `QtoName.QtyName`. Property/quantity paths resolve through the same shared resolver `export` uses (so schedule columns inherit its type-inheritance / same-named-pset / complex-property behaviour), plain attribute names read from the canonical entity-attribute list, and `--where` reuses the exact filter `query` applies. CSV output routes every cell through the shared RFC-4180 escaper (formula-injection guard included); a missing value is an empty CSV cell / JSON `null`.
  
  Grouping, sorting and subtotals: `--sort "<Header>[:asc|desc][, ...]"` stably sorts rows by column HEADER (numeric when every non-blank cell in the column parses as a number, else string, decided once per column rather than per compared pair; missing values sort last, original entity order the tiebreaker); `--group-by "<Header>[, ...]"` orders rows so each group is contiguous (group key order ascending, or the `--sort` direction when the group header is also a sort key); `--subtotals "<agg>[, ...]"` with `agg` ∈ `count | sum:<Header> | avg:<Header> | min:<Header> | max:<Header>` emits a subtotal row after each group and a grand-total row (without `--group-by`, just the grand total). The numeric reduction reuses the same `Number.isFinite`-guarded aggregator behind `query --group-by`'s `--sum/--avg/--min/--max` aggregation, so an `Infinity`/`NaN` value cannot poison a subtotal, and the two commands' grouped aggregation cannot drift from each other. In CSV a subtotal row leaves non-aggregated columns blank and labels a column none of the row's own aggregations target (e.g. `Subtotal (Fire=REI60)`, suffixed `: <n>` when `count` is requested); in JSON it is an object carrying a `__row: "subtotal" | "total"` marker plus the group and aggregated fields. A `--sort`/`--group-by`/`--subtotals` header that is not among `--columns` is a fatal error listing the valid headers.
  
  Presets: `--preset door | window | space | wall | material-takeoff` supplies a default `--type` and `--columns` (and, for `space` a default `NetFloorArea:desc` sort, for `material-takeoff` a default `--group-by Material --subtotals "count, sum:NetVolume"`) so a common schedule runs with no other flags, e.g. `ifc-lite schedule model.ifc --preset door`. An explicit `--type`/`--columns`/`--group-by`/`--sort`/`--subtotals` overrides the preset's corresponding default (explicit flag wins); `--where`/`--format` apply as normal, and an unknown preset name is a fatal error listing the valid presets. The `Material` pseudo-column (used by `material-takeoff` and available in any `--columns`) resolves the element's associated material name through the same layers/profiles/constituents fallback chain `packages/mcp/src/material-naming.ts`'s `materialFallbackName` applies — not just a plain `Material`/`IfcMaterialList` name — and a blank result renders `(no material)`, the same placeholder `query --group-by material` uses.
  
  `--format md` renders a GFM Markdown table; `--format html` renders a standalone HTML document — both lay out `--group-by`/`--subtotals` rows identically to CSV/JSON (a subtotal row per group plus a grand total, same label/column placement) instead of dropping them. Model text reaching either output is escaped for its format: Markdown escapes a literal `\` then `|` (so a value containing `|` cannot fracture a table row) and turns an embedded newline into `<br>`; HTML escapes `&`, `<`, `>`, `"` and `'` on every cell, headers included, since a property/attribute/quantity value is untrusted text that can otherwise inject markup into the generated document.
  
  `--spec <file.json>` loads a reusable schedule definition — the same flag strings (`type`/`columns`/`where`/`sort`/`groupBy`/`subtotals`/`format`), plus an optional `preset` to start from — at a higher priority than a `--preset` default (a spec's own `type`/`columns`/etc. beat the preset it names, whether that preset comes from `--preset` or the spec's own `preset` field), though an explicit flag still beats both; `--save <file.json>` writes the definition this invocation actually resolved to (after any `--preset`/`--spec` defaults are folded in), so the file is self-contained and reloadable with `--spec` alone, and only after the run it captures has actually succeeded. A spec that isn't valid JSON, isn't a JSON object, has a non-string field, declares an unrecognised field, declares neither `type` nor `preset`, names an unresolvable `preset`, or has an invalid `where` expression is a fatal error with a specific reason — never a silently empty schedule.

- [#3707](https://github.com/LTplus-AG/ifc-lite/pull/3707) [`eb3000a`](https://github.com/LTplus-AG/ifc-lite/commit/eb3000aa21f13528bb75861f0f810bfc93c91fcc) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Merged export can now drop spatial containers the merge leaves holding nothing — the step of IfcOpenShell/BlenderBIM's "Merge Projects" recipe that container *matching* (`mergeSites` / `mergeBuildings` / `mergeStoreys`) does not cover. `MergedExporter` takes `dropEmptyContainers` (off by default, so existing output is byte-identical) and reports `stats.droppedContainerCount`; the CLI exposes it as `ifc-lite merge … --drop-empty-containers`, and the native merge as `MergedOptions::drop_empty_containers` / `MergedStats::dropped_container_count`.
  
  An `IfcSite` / `IfcBuilding` / `IfcBuildingStorey` / `IfcSpace` counts as empty when it contains no surviving element, directly aggregates no surviving non-spatial object, and transitively aggregates no non-empty spatial child; `IfcProject` is never a candidate. Emptiness is judged on the **merged** model — after visibility filtering and after spatial unification — so a container that only a later model fills is kept. Because the drop happens inside the merge plan rather than as a pass over the assembled bytes, nothing is ever written referencing a dropped container (a relationship that named one is narrowed; one left with no subject goes with it), so no dangling-reference clean-up pass has to follow and a native consumer never has to materialise the merged file to do it.

- [#3512](https://github.com/LTplus-AG/ifc-lite/pull/3512) [`3bf7278`](https://github.com/LTplus-AG/ifc-lite/commit/3bf72787d38ff95d0c5637f9e5e401208e604932) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite query --group-by <key> --offset <n>` on the plain path (no `--where`, no `--storey`) silently skipping rows out of the underlying filtered set before grouping, instead of grouping the full filtered set the way the `--where` and `--storey` paths already do.
  
  `queryCommand` builds one shared `QueryBuilder` and applied `.limit(rowLimit)`/`.offset(offset)` to it before branching on `--group-by`. The `.limit()` call was guarded with `!groupBy` so it never truncated a group-by query, but `.offset()` had no such guard, so `--group-by type --offset 2` reached the grouping step with 2 rows already removed from the front of the set — changing which entities landed in which group — while the same combination on `--where`/`--storey` groups the full filtered set and ignores `--offset`. `.offset()` now carries the same `!groupBy` guard as `.limit()`, so all three paths agree: under `--group-by`, `--offset` no longer reaches the entity set at all. `--limit` is not ignored under `--group-by` — it is repurposed there as a cap on the number of groups printed, which this change leaves alone. A script combining `--group-by` with `--offset` on the plain path will now get a different (and correct) answer.

- [#3493](https://github.com/LTplus-AG/ifc-lite/pull/3493) [`7ad314d`](https://github.com/LTplus-AG/ifc-lite/commit/7ad314d5dbc7b29941ea3d31bf8c5de87cfb8992) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Behavior fix: `ifc-lite query --storey <name>` now honours `--limit` and `--offset`.
  
  The `--storey` filter takes its own branch, post-filtering the entity list by hand,
  and handed that unsliced array straight to the printer. Both flags were parsed on
  this path and then had no effect at all, so `--storey X --limit 2` printed every
  entity in the storey. The plain and `--where` paths already applied the slice; the
  storey branch now applies the same one, including when `--storey` is combined with
  `--where`. Scripts that passed `--limit`/`--offset` alongside `--storey` and
  silently received the full listing will now receive the requested window.
  
  `--offset` is also validated now, the way `--limit` already was. It never had been,
  and applying it on two more paths would have spread three different wrong answers
  instead of one: `slice(NaN)` is inert, `slice(-2)` returns the LAST two entries
  rather than skipping two, and the plain path let `NaN` reach the backend's own
  guard as an uncaught `TypeError` instead of a clean error. `ifc-lite query --offset
  -2` and `--offset abc` now exit with `Invalid --offset` on every path, where
  `--offset -2` previously returned the tail of the list and reported success.

- [#3510](https://github.com/LTplus-AG/ifc-lite/pull/3510) [`b70656a`](https://github.com/LTplus-AG/ifc-lite/commit/b70656a82c79df7be8a495009f5318642b0012cf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite query --sum`/`--avg`/`--min`/`--max` silently aggregating only the first `--limit` matched entities instead of the full filtered set, when used without `--where` or `--storey`.
  
  The plain (no `--where`, no `--storey`) query path built one `QueryBuilder` and applied `q.limit(rowLimit)` (skipped only under `--group-by`) and `q.offset(offset)` (skipped under nothing) to it, then reused that same sliced builder for the aggregation branches. `--type IfcBeam --sum NetVolume --limit 2` returned the sum of only the first 2 matching beams and reported `matchedEntities: 2`, with no indication the total was partial — silently wrong rather than an error. The `--where` path already had an explicit rule against this ("aggregations operate on the full filtered set, no offset/limit"); the plain path now follows the same rule. `--group-by` combined with an aggregation also stops applying `--offset` before grouping, so group totals now cover the full filtered set the way the `--where` and `--storey` paths already do.

### Patch Changes

- [#3787](https://github.com/LTplus-AG/ifc-lite/pull/3787) [`371f9a0`](https://github.com/LTplus-AG/ifc-lite/commit/371f9a0856e3c0eccccdf88679f30ed1c2aa8138) Thanks [@louistrue](https://github.com/louistrue)! - `ask`'s "total volume", "largest X" and "smallest X" recipes summed GrossVolume/NetVolume over `bim.query()`'s unfiltered entity list, so an `IfcSpace` or `IfcAnnotation` carrying a volume quantity inflated the answer. `ask` now scopes these to building elements the same way `stats` does, via the shared `filterBuildingElements` helper.

- [#3854](https://github.com/LTplus-AG/ifc-lite/pull/3854) [`f283c62`](https://github.com/LTplus-AG/ifc-lite/commit/f283c62da53d672d590322edd3351e7b71724757) Thanks [@louistrue](https://github.com/louistrue)! - Boolean-operand drops now reach `GeometryDiagnostics` instead of vanishing ([#3821](https://github.com/LTplus-AG/ifc-lite/issues/3821)).
  
  `BooleanClippingProcessor::take_failures` had no caller outside tests, so everything the boolean processor recorded — an unsupported operand, an `EmptyOperand` cutter, an unknown `IfcBooleanResult` operator — accumulated in a buffer nothing read, and a load whose booleans had all degraded reported zero failures. The unsupported-first-operand case recorded nothing at all: `process_operand_with_depth` returned an empty mesh for an operand type it has no branch for, and the element's item silently disappeared from the 3D view. The router now drains its processors' logs through `take_csg_failures`, so the wasm batch path, the native pipeline and `ifc-lite diagnose-geometry` all surface these, and the unsupported operand is recorded under the new `UnsupportedOperand` reason label naming the operand's IFC type. Mesh output is unchanged — this is observability, not a geometry change.
  
  `ifc-lite diagnose-geometry` and `export --diagnostics` render `failuresByReason` verbatim, so their "Failures by reason" section gains an `UnsupportedOperand` row on affected models. `productsWithFailures` also stops counting the synthetic unattributed bucket as a product: records swept from a boolean processor's own log have no owning element, and reporting them as one product made a model with no attributed failure read as "1 product failed". Their failures still count in the totals and the reason breakdown.

- [#3728](https://github.com/LTplus-AG/ifc-lite/pull/3728) [`3be3cee`](https://github.com/LTplus-AG/ifc-lite/commit/3be3cee85fa90ef0668932ddb492ecc64ac579ac) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `query --group-by storey|material`, `query --unique storey|material`, `ask` (building name, largest storey, largest/smallest element), and `stats` (building name, storey list, material summary) chained their name candidates with `??`/`.filter(Boolean)`/`!name`, which only falls through on null/undefined (or, for `!name`/`Boolean`, only catches a plain empty string). A storey or material whose `Name` is present but blank (`IFCBUILDINGSTOREY('...','',...)`, `IFCMATERIAL('',$,$)`) or whitespace-only short-circuited the chain and was emitted verbatim — an empty-string JSON key from `--group-by`/`--unique` instead of `"(no storey)"`/`"(no material)"`, a blank bullet in `ask`'s `answer:` string, a whitespace-string row in `stats`' material summary. Every site now falls through blank/whitespace candidates to the next one, same shape as `firstNonBlank`/`isBlank` in `packages/mcp/src/material-naming.ts`; a genuine name is still returned unchanged.

- [#3644](https://github.com/LTplus-AG/ifc-lite/pull/3644) [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite diff --by-content` reporting a re-exported model as `modified · data` on every measure-propertied element when only the project's declared length/area/volume unit changed. `Pset_*` `IfcPropertySingleValue`s typed `IfcLengthMeasure`/`IfcAreaMeasure`/`IfcPositiveLengthMeasure`/… now scale to base SI (via `@ifc-lite/parser`'s `scaleMeasureValue`) before hashing, the same way an `IfcElementQuantity` (`Qto_*`) quantity already did.

- [#3498](https://github.com/LTplus-AG/ifc-lite/pull/3498) [`c5b8b1d`](https://github.com/LTplus-AG/ifc-lite/commit/c5b8b1d622d39044b6d529684f5fccbf59ec9d04) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `HeadlessBackend.query`/`bim.query()` answering about the parsed file instead of the session: `bim.store.addEntity(...)` followed by a query in the same session did not return the new entity, and `bim.store.removeEntity(ref)` followed by a query still returned the entity it had just deleted.
  
  `StoreEditor.addEntity`/`removeEntity` deliberately never touch `store.entityIndex` (the parsed file's immutable index) — writes live only in the `MutablePropertyView` overlay, and the CLI's query adapter read `store.entityIndex` alone. `@ifc-lite/mcp`'s parallel `HeadlessLikeBackend` already folds its overlay into every read for the same reason ([#2004](https://github.com/LTplus-AG/ifc-lite/issues/2004), [#2014](https://github.com/LTplus-AG/ifc-lite/issues/2014)); this ports the entity add/remove visibility half of that fix to the CLI, so a script using `@ifc-lite/cli` programmatically now sees the same read-your-own-write behaviour MCP already gives it. Property/quantity overlay folding is unaffected — this is scoped to entity visibility.

- [#3542](https://github.com/LTplus-AG/ifc-lite/pull/3542) [`dc5fdef`](https://github.com/LTplus-AG/ifc-lite/commit/dc5fdef2ae4829a0dd80eac4fa4019ca76732185) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `HeadlessBackend.query.related()` no longer resolves a malformed `IfcRel…` reference to a real entity id ([#3502](https://github.com/LTplus-AG/ifc-lite/issues/3502)). The overlay's `'[#42](https://github.com/LTplus-AG/ifc-lite/issues/42)'` reference parser used `Number.parseInt`, which stops at the first non-digit character, so a relating/related end authored as `#42junk` or `[#42](https://github.com/LTplus-AG/ifc-lite/issues/42).5` on a queued relationship resolved to express id `42` instead of being rejected. It now requires a full `/^#(\d+)$/` match and a `Number.isSafeInteger` id, so a malformed or out-of-range reference (past `Number.MAX_SAFE_INTEGER`) resolves to nothing.

- [#3611](https://github.com/LTplus-AG/ifc-lite/pull/3611) [`86cbff2`](https://github.com/LTplus-AG/ifc-lite/commit/86cbff204fa2c813907b8a569a82bf516b029b8f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Stop a single non-finite quantity value (Infinity/-Infinity, reachable from a STEP REAL literal with an extreme exponent such as `1.0E400`, which parses without erroring at the decode boundary) from poisoning `ifc-lite query`'s `--sum`, `--avg`, `--min`, and `--max` aggregates for every other matched entity. The value is now treated the same as the existing present-but-unparseable case: substituted with 0 instead of propagating.

- [#3500](https://github.com/LTplus-AG/ifc-lite/pull/3500) [`c8258f5`](https://github.com/LTplus-AG/ifc-lite/commit/c8258f5ad5aebc6293b4920d64bb464da4fd5da8) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `HeadlessBackend.query.related()`/`bim.related()` (and everything built on it — `bim.storey`, `bim.path`, `bim.contains`, `bim.decomposes`) answering about the parsed file instead of the session: `bim.store.addEntity('default', { type: 'IfcRelContainedInSpatialStructure', ... })` (or `IfcRelAggregates`, `IfcRelDefinesByType`, `IfcRelVoidsElement`, `IfcRelFillsElement`) followed by a `related()` query in the same session did not see the queued relationship, from either end.
  
  `StoreEditor.addEntity` deliberately never touches `store.relationships` (the parsed file's immutable graph) — a queued `IfcRel…` record lives only in the `MutablePropertyView` overlay. `@ifc-lite/mcp`'s parallel `HeadlessLikeBackend` already folds queued relationships into `related()` for the same reason ([#2014](https://github.com/LTplus-AG/ifc-lite/issues/2014)); this ports that half of the fix to the CLI, so a script using `@ifc-lite/cli` programmatically now sees the same read-your-own-write behaviour MCP already gives it for relationships. Property/quantity/attribute overlay folding, and `related()` visibility for newly-*created* entities (a gap in `entityData()`, tracked separately), remain out of scope here.

- [#3632](https://github.com/LTplus-AG/ifc-lite/pull/3632) [`660a453`](https://github.com/LTplus-AG/ifc-lite/commit/660a4539d6ff51afb1501a7b3b72fdb6462baa08) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix two `ifc-lite schedule` cases where two specs mapping to the same output slot silently dropped one of them.
  
  `--columns` now rejects a duplicate header (e.g. `Area=Qto_WallBaseQuantities.NetArea, Area=Qto_WallBaseQuantities.GrossArea`) with a fatal error naming both colliding `Header=path` specs, consistent with every other malformed `schedule` input. Previously the JSON renderer keyed row objects by header, so the later column silently overwrote the earlier one's value.
  
  `--subtotals` with two aggregations on the same `--columns` header (e.g. `sum:Area,avg:Area`) now renders both values in CSV/Markdown/HTML instead of the second one overwriting the first in that column's cell. The tabular renderers share one `subtotalCells` helper, so when more than one aggregation targets a column its cell becomes `"sum: 30, avg: 15"` (each aggregation's function name and value) rather than picking one; a single aggregation on a column still renders as its plain value, unchanged. JSON already kept both (it keys by the aggregation's full spec) and is unaffected.

- [#3784](https://github.com/LTplus-AG/ifc-lite/pull/3784) [`e89a649`](https://github.com/LTplus-AG/ifc-lite/commit/e89a649b08baf51abc85972d1c02e43114ccc879) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite schema` now describes the `bim` object that `ifc-lite run` and `ifc-lite eval` actually hand to scripts ([#3763](https://github.com/LTplus-AG/ifc-lite/issues/3763)). It printed `@ifc-lite/sandbox`'s `NAMESPACE_SCHEMAS` verbatim, which describes the browser sandbox bridge: there `bim.query.properties(ref)`, `bim.query.entity(...)` and ~19 siblings really are methods. The CLI's `bim` is a raw `BimContext`, where `query()` starts a builder chain and those methods sit at the top level, so every `bim.query.X(...)` call copied out of the dump — the command's whole purpose is API discovery for LLM tools — threw `TypeError: bim.query.X is not a function` on first use.
  
  The dump now carries a `bim` namespace holding the top-level `BimContext` methods (`bim.properties(ref)`, `bim.quantities(ref)`, `bim.storeys()`, …) and a `query` namespace holding the builder chain reached via `bim.query()` (`byType`, `where`, `limit`, `toArray`, `count`, …). Both method lists are reflected off `BimContext.prototype` and `QueryBuilder.prototype` rather than transcribed, on the reduced-fallback path too, so they cannot drift from the runtime; a new test walks the emitted dump and resolves every documented path on a live context.

- [#3704](https://github.com/LTplus-AG/ifc-lite/pull/3704) [`b0a6265`](https://github.com/LTplus-AG/ifc-lite/commit/b0a6265a804099b9cea7e55f26fc50825c1df07a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - A model comparison did not carry an entity's classification (`IfcRelAssociatesClassification` -> `IfcClassificationReference`) in any channel at all: re-coding an element from one Uniclass group to another, with geometry and every property untouched, read as `unchanged` on `ifc-lite diff --by-content`, the MCP `model_diff` tool, and the viewer's compare panel alike — the same silent-drop shape [#1198](https://github.com/LTplus-AG/ifc-lite/issues/1198) fixed for quantity sets. `@ifc-lite/diff`'s `DataFingerprintInput` gains an optional `classifications` field (resolved reference labels, never entity references — an id is reassigned on every save), hashed the same way as the existing `materials` field: present only when the entity carries one, so an unclassified entity's fingerprint is unaffected, and exposed as its own `classification` component key for the content-matching collision guard. All three adapters now populate it.

- [#3549](https://github.com/LTplus-AG/ifc-lite/pull/3549) [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite diff` reporting a `Qto_` `IfcElementQuantity` (Length/Area/Volume) as `modified` when a model is re-authored in a different project length unit but no physical quantity actually changed.
  
  `buildFileFingerprints`' data input built each quantity's `dataHash` contribution from the raw parser value — the project's own author-unit number, exactly like an untyped `IfcPropertySingleValue`. A wall re-exported from a metre-authored file (`IfcQuantityLength` `2`) into a millimetre-authored one (`2000`), with no edit to the design, therefore hashed to two different values and the entity classified as `modified · data`. Quantities are now scaled to base SI with `quantitySiScale` (`@ifc-lite/parser`) before rounding and hashing, mirroring the base-SI conversion `[#3458](https://github.com/LTplus-AG/ifc-lite/issues/3458)` already applied on the IDS comparison path.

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

- [#3577](https://github.com/LTplus-AG/ifc-lite/pull/3577) [`2c84b15`](https://github.com/LTplus-AG/ifc-lite/commit/2c84b15526456ad57ba93a77f669208174efbed3) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `HeadlessBackend.query.properties()`/`quantities()` read `EntityNode` directly off the parsed store and never consulted the `MutablePropertyView` overlay this same backend already creates for `bim.mutate.*` / `bim.export.ifc()`. So `bim.mutate.setProperty(...)` followed by `bim.properties(ref)` — or `bim.mutate.deleteProperty(...)` followed by the same read — silently returned the pre-edit value in the same session, even though `bim.export.ifc()` on that session already reflected the edit. Everything built on `bim.properties()`/`bim.quantities()` inherited the staleness: `export --format csv|json`, the `props` command, `query --where`. [#3498](https://github.com/LTplus-AG/ifc-lite/issues/3498) folded the overlay into entity add/remove visibility and explicitly left this half out of scope; now fixed via `MutablePropertyView.getForEntity()`/`getQuantitiesForEntity()`, the same merge `StepExporter` already reads.

- [#3783](https://github.com/LTplus-AG/ifc-lite/pull/3783) [`c1390f3`](https://github.com/LTplus-AG/ifc-lite/commit/c1390f38e32f7a345a4f2651b8a3b6d849e56af6) Thanks [@louistrue](https://github.com/louistrue)! - Fix `bim.mutate.setProperty`/`setAttribute`/`deleteProperty` silently accepting a write to an entity that is not in the model.
  
  In the headless backends (`ifc-lite run`/`eval` and the MCP session), the write methods took the express id on faith. `MutablePropertyView` created the overlay entry for it, `bim.properties()`/`bim.property()` read that overlay back and reported the edit as made, and the STEP exporter — which only ever visits entities the effective model holds — dropped it with no diagnostic. A script with a stale or mistyped express id had no point in the round trip where the mistake showed up: the obvious defensive check, reading the property back, returned a confident "it worked".
  
  `createHeadlessMutateAdapter` now takes an `EntityRefCheck` and every write method throws when the reference does not name an entity. The check runs against the **effective** model (the source store plus this session's overlay), so an id handed back by `bim.store.addEntity` is accepted and a removed one is refused, and against the **model id** as well, because the write methods forward only the express id to the backend's single overlay and a foreign model id would otherwise land as an edit to the active model. The two are reported as different failures: a missing entity names the express id and the model, an unknown model id says so and lists the ids the backend does answer for, because in that case the entity usually exists and calling it missing sends the caller after the wrong problem.
  
  The MCP mutation tools (`entity_set_property`, `entity_delete_property`, `entity_set_attribute`, and `mutation_batch` through them) do not go through `bim.mutate.*` (they write into the backend's mutation view directly), so they took `express_id` on faith and answered "Queued" for an id the export then dropped. `entity_delete` had the same hole from the other end: deleting an id nothing holds answered success with `deleted: false`, which `mutation_batch` counted as a succeeded step. All four now run the same check first and return an `ENTITY_NOT_FOUND` result naming the express id and the model. `entity_create` is the one write tool not routed through it, since it has no id to check yet.
  
  `bim.store.addEntity` and the `bim.store.add*` element helpers now refuse an unknown model id too, instead of echoing it back on the ref they mint. A ref accepted by the creator and refused by the very next write is worse than either rule alone, since the entity is already created by the time the caller finds out.
  
  **Breaking (`@ifc-lite/sdk`):** `createHeadlessMutateAdapter` takes a second, required argument, `checkRef: EntityRefCheck` (a function returning `null` for a writable reference, or the reason it is not). The parameter is required rather than optional on purpose: a backend that forgot to pass it would otherwise go back to accepting phantom writes with nothing to say it had. A new export, `createEffectiveEntityCheck({ acceptedModelIds, hasSourceEntity, overlay })`, builds the check both headless backends use, so a host adapter does not have to rediscover that the base entity index is the wrong thing to ask.

- [#3617](https://github.com/LTplus-AG/ifc-lite/pull/3617) [`b0d4ac6`](https://github.com/LTplus-AG/ifc-lite/commit/b0d4ac6e25f5126fdefb8e3b91a4f69a3d359b77) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix: `ifc-lite query --storey <name>` no longer drops elements from a second storey that shares the same `Name`.
  
  `IfcBuildingStorey.Name` is not unique — two storeys legally share a `Name` as
  siblings under different buildings, and a malformed or federated file can
  duplicate a level name outright. `--storey` resolved its argument to a single
  storey via `Array.find`, so when two storeys shared a `Name` only the first one
  (by internal array order) was used; every entity in the second, same-named
  storey was silently excluded from the result with no error and no warning.
  
  `--storey` now resolves an unambiguous `expressId` to exactly one storey, but
  resolves an exact `Name` to every storey with that name and unions their
  contained elements. A substring match unions its storeys only when they all
  share one `Name`; a substring spanning differently named storeys (`"Level"`
  against `Level 1` and `Level 2`) exits 1 and lists the candidate names instead
  of silently merging or arbitrarily picking one. A single unique storey name
  behaves exactly as before.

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

- [#3650](https://github.com/LTplus-AG/ifc-lite/pull/3650) [`4a0f17a`](https://github.com/LTplus-AG/ifc-lite/commit/4a0f17a40fd883e0cd2894dab9046a3d3d082b96) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ifc-lite stats` no longer inflates the material summary and the `unnamedElements`/`duplicateGlobalIds` validation counts with non-physical entities. `bim.query()` with no type filter answers with every `IfcObjectDefinition` occurrence the SDK tracks, including spatial-structure containers (`IfcProject`/`IfcSite`/`IfcBuilding`/`IfcBuildingStorey`/`IfcSpace`, `IfcExternalSpatialElement`, and the IFC4X3 facility-part leaves), groupings (every `IfcGroup` subtype: `IfcZone`/`IfcSystem`/`IfcDistributionSystem`/`IfcBuiltSystem`/...), and 2D/3D drafting annotations (`IfcAnnotation`) — none of which are physical building elements. On the `AC20-FZK-Haus` fixture this reported `unnamedElements: 19` (14 of them unnamed `IfcAnnotation` dimension lines, which never carry a `Name`) when only 5 physical elements actually lacked one.
  
  `filterBuildingElements` (`packages/cli/src/commands/stats-aggregation.ts`) now scopes both stats to the same physical-element population `elementCounts` already reports on, by matching the entity's inheritance chain against `IfcSpatialElement`/`IfcSpatialStructureElement`/`IfcGroup`/`IfcContext`/`IfcAnnotation` rather than a hand-written list of type names. Entities that are neither elements nor any of those (`IfcGrid`, `IfcPort`, the structural-analysis items) are counted exactly as before.

- [#3650](https://github.com/LTplus-AG/ifc-lite/pull/3650) [`4a0f17a`](https://github.com/LTplus-AG/ifc-lite/commit/4a0f17a40fd883e0cd2894dab9046a3d3d082b96) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ifc-lite stats`'s per-material volume no longer doubles when an element carries more than one `IfcElementQuantity` set reporting `GrossVolume`/`NetVolume` (e.g. a vendor-specific quantity set alongside the standard `Qto_` one) — `computeMaterialSummary` broke only out of the per-qset loop, so a second matching quantity set kept adding to the same element's volume instead of restating it. It now takes the first Gross/NetVolume found across every quantity set on the element, the same single-slot rule `aggregateWalls` already used for wall volume.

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

- [#3691](https://github.com/LTplus-AG/ifc-lite/pull/3691) [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Surface representation items dropped from the mesh output (unsupported IFC type, or the registered processor errored) via new `GeometryDiagnostics.totalUnsupportedItems` / `unsupportedItemsByType` fields. Previously two of these drop sites logged only behind a debug/observability build flag and the other three logged nothing at all, so no build had a signal an element's geometry was missing or incomplete. The viewer now warns in the console when a load drops items; `ifc-lite diagnose-geometry` and `export --diagnostics` print a "Dropped representation items" section.
  
  Only items under a Body representation count. A 2D 'FootPrint' or 'Annotation' representation map, which Revit and ArchiCAD routinely attach to a type, carries `IfcAnnotationFillArea` / `IfcGeometricCurveSet` items that have no processor and are correctly absent from a 3D view; counting those would make a clean model report hundreds of dropped items. A clean model produces no warning.
  
  The count is a lower bound on affected types, not a count of sources or elements: a representation map's dropped item is counted once per walking router, and the native pass builds one router per element while the browser builds one per batch.

- [#3541](https://github.com/LTplus-AG/ifc-lite/pull/3541) [`cfee9b2`](https://github.com/LTplus-AG/ifc-lite/commit/cfee9b28f5e6bec2040a29cbf7917be4696f407e) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `query --where` (and `query_entities`'s `property` filter over MCP) tested only the first same-named property or quantity set, so an entity was wrongly excluded when the value it should have matched lived on a later same-named set ([#3490](https://github.com/LTplus-AG/ifc-lite/issues/3490)) — two `IfcPropertySet`/`IfcElementQuantity` entities sharing one name is legitimate (e.g. one from the type definition, one from the occurrence).
  
  A filter is a predicate over the entity, so it now passes when ANY same-named set satisfies the operator, not just the first one found — uniformly across every operator, `!=` included. `@ifc-lite/query` adds `findAllPropertiesInSets`/`findAllQuantitiesInSets` (alongside the existing first-match `findPropertyInSets`/`findQuantityInSets`, which stay correct for value extraction — export, aggregation, display); `@ifc-lite/cli`'s `query --where` and the shared `HeadlessBackend.query.entities()` filter, and `@ifc-lite/mcp`'s `query_entities` filter, all switch to the any-match lookup. The viewer SDK's `entities()` filter now matches a property/quantity in ANY same-named set, not only the first.
- Updated dependencies [[`1f657d5`](https://github.com/LTplus-AG/ifc-lite/commit/1f657d5e7f82de890b27b10bc1b7c40d8d31203e), [`44a3c95`](https://github.com/LTplus-AG/ifc-lite/commit/44a3c95ac99c46d5eb800c3ff067477329d7bca9), [`8bdb7fe`](https://github.com/LTplus-AG/ifc-lite/commit/8bdb7fef31b8fafd9341bdc59725cacb8983195e), [`b02da88`](https://github.com/LTplus-AG/ifc-lite/commit/b02da889d60f720f1b4a868b48be12a95027f6e6), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`142b84c`](https://github.com/LTplus-AG/ifc-lite/commit/142b84c41036b749e7b64418a882424b9c386edb), [`3284390`](https://github.com/LTplus-AG/ifc-lite/commit/328439014322dafaecb1bc930cd66ce5192c3c74), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`bbcb476`](https://github.com/LTplus-AG/ifc-lite/commit/bbcb476209a96b3c8a97f11751f4540cdaf41919), [`1d51937`](https://github.com/LTplus-AG/ifc-lite/commit/1d519376392e405645166761cc537bfbed9083cf), [`18e4de8`](https://github.com/LTplus-AG/ifc-lite/commit/18e4de865884d3126f478a9081cf56178fefcd00), [`80398a9`](https://github.com/LTplus-AG/ifc-lite/commit/80398a944093e3607944c70803b82d64fc372cba), [`9e45546`](https://github.com/LTplus-AG/ifc-lite/commit/9e455460f81f4bd463ef65116cbd89000e5539f7), [`06f81fe`](https://github.com/LTplus-AG/ifc-lite/commit/06f81fe10ba35a5b8edc7848017017f1f4d045ea), [`3e117c2`](https://github.com/LTplus-AG/ifc-lite/commit/3e117c249e792362ee5ec7eb722cf400ee18940a), [`f283c62`](https://github.com/LTplus-AG/ifc-lite/commit/f283c62da53d672d590322edd3351e7b71724757), [`c4fb369`](https://github.com/LTplus-AG/ifc-lite/commit/c4fb36908b350829e73217851c07d9a2e6de74fb), [`f98e601`](https://github.com/LTplus-AG/ifc-lite/commit/f98e601e5efc749088949665e41efd44f1b889c4), [`56a0e01`](https://github.com/LTplus-AG/ifc-lite/commit/56a0e0112a22f58ac779534427781500c2256826), [`c5da727`](https://github.com/LTplus-AG/ifc-lite/commit/c5da72799a1832d7040942fa621c50973896b7fd), [`8904273`](https://github.com/LTplus-AG/ifc-lite/commit/890427360361fba5232bef614371fe69d9528e47), [`bcbe7b9`](https://github.com/LTplus-AG/ifc-lite/commit/bcbe7b9afa38e8dafb5900e73575c71a8fd96012), [`7b79a93`](https://github.com/LTplus-AG/ifc-lite/commit/7b79a93f80afe104ebe3e20ae742af26b48b21a2), [`55b69fb`](https://github.com/LTplus-AG/ifc-lite/commit/55b69fbac09155f4cc9c8b2eecba17fd84067c32), [`36719c2`](https://github.com/LTplus-AG/ifc-lite/commit/36719c22f2cbd6027d8afc73c660cda5c994fdf4), [`b9c8fdf`](https://github.com/LTplus-AG/ifc-lite/commit/b9c8fdfbc5e224003fa2094f7b9703aa71600dbf), [`59fae4c`](https://github.com/LTplus-AG/ifc-lite/commit/59fae4cb4c4841b27cbe26a618648407d74d2326), [`9f945d1`](https://github.com/LTplus-AG/ifc-lite/commit/9f945d1e2193cb27e5471f5272496b2791975ede), [`793fce2`](https://github.com/LTplus-AG/ifc-lite/commit/793fce217039f11d6b74f898daed03f48c33809d), [`b0a6265`](https://github.com/LTplus-AG/ifc-lite/commit/b0a6265a804099b9cea7e55f26fc50825c1df07a), [`eb142e0`](https://github.com/LTplus-AG/ifc-lite/commit/eb142e00bc8ad1d6c699ea42fdbc35a9281d8133), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`586fa29`](https://github.com/LTplus-AG/ifc-lite/commit/586fa292b69cdb3ba6e45764b4ff742b2fa7b9a9), [`10b45b5`](https://github.com/LTplus-AG/ifc-lite/commit/10b45b571e2c2832bd938bb2a89e6d85d80aed5d), [`3efe762`](https://github.com/LTplus-AG/ifc-lite/commit/3efe762a993897fc3ddc029a8de1e5914e27df3f), [`e8682d5`](https://github.com/LTplus-AG/ifc-lite/commit/e8682d5add8bf0fb08c6cafcfbdf3b6784e3b47e), [`d08e420`](https://github.com/LTplus-AG/ifc-lite/commit/d08e420c9f39e9c0427aba47966cc6acf12642cc), [`b264887`](https://github.com/LTplus-AG/ifc-lite/commit/b26488758f481c489e7f596568adfe237dd444da), [`3d11231`](https://github.com/LTplus-AG/ifc-lite/commit/3d11231806fec3047c9ed32b9d095be3abe60c2f), [`62399a4`](https://github.com/LTplus-AG/ifc-lite/commit/62399a456661d3db7dd3f86f01a26f4fe8ca594c), [`140a6d8`](https://github.com/LTplus-AG/ifc-lite/commit/140a6d8541224341835c98028dc75e6a5ccd605d), [`7160b73`](https://github.com/LTplus-AG/ifc-lite/commit/7160b73d573e276e390f62c065b66eb80862c1c5), [`5f44fec`](https://github.com/LTplus-AG/ifc-lite/commit/5f44fec2630bff04fde00dac0eeeb520854dcde1), [`49581d6`](https://github.com/LTplus-AG/ifc-lite/commit/49581d6f3a622d34f677661651c778a36a01e88b), [`e09b5c3`](https://github.com/LTplus-AG/ifc-lite/commit/e09b5c364138d56816e45452622078e951e051ee), [`5297514`](https://github.com/LTplus-AG/ifc-lite/commit/52975142846390bb1eb12b723d53c0e275289a90), [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df), [`6aa2b76`](https://github.com/LTplus-AG/ifc-lite/commit/6aa2b76d4a988e7ee1fd6bcad7c46a41650704b3), [`df878b3`](https://github.com/LTplus-AG/ifc-lite/commit/df878b36fa8cf62878f25d177a15163fec354139), [`9ffdb35`](https://github.com/LTplus-AG/ifc-lite/commit/9ffdb35a9282adf3334a8df26f4a3c80f7f41582), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`1000dce`](https://github.com/LTplus-AG/ifc-lite/commit/1000dce72e9ec75c59848efefc1f709d01172e72), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef), [`c1390f3`](https://github.com/LTplus-AG/ifc-lite/commit/c1390f38e32f7a345a4f2651b8a3b6d849e56af6), [`5dbc51d`](https://github.com/LTplus-AG/ifc-lite/commit/5dbc51d053b3a5d7ffa833374215c336c60548cc), [`abae27b`](https://github.com/LTplus-AG/ifc-lite/commit/abae27b5a08c3c5c8a706d144f3f5a08de096d93), [`2329b20`](https://github.com/LTplus-AG/ifc-lite/commit/2329b20506160171da97af7d4dd0cd76ab85f13f), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e), [`32104cb`](https://github.com/LTplus-AG/ifc-lite/commit/32104cbb5c59ea7af0b7b69d27fce15d17627723), [`f7a17ca`](https://github.com/LTplus-AG/ifc-lite/commit/f7a17ca6bedff238ac22315278657801ac41ede0), [`233da61`](https://github.com/LTplus-AG/ifc-lite/commit/233da6172abd3f79cbcde6e827e503fe8eb3ac3e), [`15d6d96`](https://github.com/LTplus-AG/ifc-lite/commit/15d6d96adbc4b36a3f787c2d111aaa199403193e), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`d46732e`](https://github.com/LTplus-AG/ifc-lite/commit/d46732ec22638a5391aa2c04f473795a12c4ab55), [`7f670f9`](https://github.com/LTplus-AG/ifc-lite/commit/7f670f934d52f789ef7800badb3bb74bad56681c), [`cebcb21`](https://github.com/LTplus-AG/ifc-lite/commit/cebcb2133ef672e9199ee2f158578499d449d9e0), [`e986c81`](https://github.com/LTplus-AG/ifc-lite/commit/e986c81bf6d28fec57f1953fa53bf315dbd80a3a), [`8c181c9`](https://github.com/LTplus-AG/ifc-lite/commit/8c181c99f91964402ad352aead36d9619af5b427), [`6e48c4c`](https://github.com/LTplus-AG/ifc-lite/commit/6e48c4c5f441e8a42e4cc55440cf747ad8679f0a), [`8f08715`](https://github.com/LTplus-AG/ifc-lite/commit/8f087158a662a02c01a21dd2546fb863bb24e665), [`9b709c5`](https://github.com/LTplus-AG/ifc-lite/commit/9b709c51480fbabb68167aa4892f7e4c87b0e4e6), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`32b31bc`](https://github.com/LTplus-AG/ifc-lite/commit/32b31bc8501f04e110733289bde0389b9899bc76), [`843aefb`](https://github.com/LTplus-AG/ifc-lite/commit/843aefb9333ae1ad2af24a26fdec889b83de48ed), [`b777dbb`](https://github.com/LTplus-AG/ifc-lite/commit/b777dbb085d70f7f56c15c50b48e3c8e57c889a7), [`62bb58f`](https://github.com/LTplus-AG/ifc-lite/commit/62bb58fc8364c27bcf8452ab8edbde26727f527c), [`ea81645`](https://github.com/LTplus-AG/ifc-lite/commit/ea81645f7cd47d9e62718a6687f9e780794c2aa2), [`74d76bb`](https://github.com/LTplus-AG/ifc-lite/commit/74d76bb52d03397734022855c9cbcd6bdef38632), [`96d8f41`](https://github.com/LTplus-AG/ifc-lite/commit/96d8f4126073250e079d7cdc8f77b409e70400e7), [`c6ffda4`](https://github.com/LTplus-AG/ifc-lite/commit/c6ffda4789099a45fafdb5fe237c33c6edd9884c), [`3b266b9`](https://github.com/LTplus-AG/ifc-lite/commit/3b266b99dac5e384c48a410df7074803b01ef20f), [`cbbb409`](https://github.com/LTplus-AG/ifc-lite/commit/cbbb4090e357abffd57a80f874721d916188ce08), [`d2fb0e4`](https://github.com/LTplus-AG/ifc-lite/commit/d2fb0e4121ccd19f326837ea574b189ee2a5f6c8), [`0a372b7`](https://github.com/LTplus-AG/ifc-lite/commit/0a372b7f3d6cce197ef3e4772267236b570a4447), [`32c5172`](https://github.com/LTplus-AG/ifc-lite/commit/32c51722003e58947c922507bfa7457050025114), [`b964918`](https://github.com/LTplus-AG/ifc-lite/commit/b964918c53992b18ea3fc29be540e1ab28470371), [`a4a498b`](https://github.com/LTplus-AG/ifc-lite/commit/a4a498bcb84c927862ea5ffcd865465e4c3a1a5f), [`2b594d2`](https://github.com/LTplus-AG/ifc-lite/commit/2b594d20616f957f7ef949aa8563274e5373a95b), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`f326aa0`](https://github.com/LTplus-AG/ifc-lite/commit/f326aa03fd263b15b8188767520085fe635bf430), [`cbbb409`](https://github.com/LTplus-AG/ifc-lite/commit/cbbb4090e357abffd57a80f874721d916188ce08), [`89c4cf2`](https://github.com/LTplus-AG/ifc-lite/commit/89c4cf22e83d76115035f7dcbf6e34f9c06dd091), [`f41116a`](https://github.com/LTplus-AG/ifc-lite/commit/f41116af2bc41b349053c0eeeff7a276e0915879), [`fc40d01`](https://github.com/LTplus-AG/ifc-lite/commit/fc40d013a739c8921aa9cd8d7d56644a6c18af6c), [`4246aaa`](https://github.com/LTplus-AG/ifc-lite/commit/4246aaa2035124dbe827827155dbbac2851fda4e), [`eb3000a`](https://github.com/LTplus-AG/ifc-lite/commit/eb3000aa21f13528bb75861f0f810bfc93c91fcc), [`b45180b`](https://github.com/LTplus-AG/ifc-lite/commit/b45180b7821014c1be6835201fa7a45b528c6377), [`a3d5a3a`](https://github.com/LTplus-AG/ifc-lite/commit/a3d5a3a23b6638a4cc68d9bb0da55035d4176bd0), [`858b75a`](https://github.com/LTplus-AG/ifc-lite/commit/858b75a0ef5636098452a2297277767efdc956a2), [`19f1312`](https://github.com/LTplus-AG/ifc-lite/commit/19f13120a05cd3a3b729eeaf5550cff71b7506d9), [`82c77c1`](https://github.com/LTplus-AG/ifc-lite/commit/82c77c118d5a4be8e5ee5b7f7e0648514e9fb74e), [`456d189`](https://github.com/LTplus-AG/ifc-lite/commit/456d1898cdfdc1e31b145777b0f33bad203cc62a), [`b7efeac`](https://github.com/LTplus-AG/ifc-lite/commit/b7efeac2195908729d1bf571839e2607f43c8ff7), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`182215a`](https://github.com/LTplus-AG/ifc-lite/commit/182215a835c4beac6a776bcb4eb1d019cab9063e), [`f1a006a`](https://github.com/LTplus-AG/ifc-lite/commit/f1a006af952dd670c6486cdb4ef0e8e1e0e280d7), [`4c00738`](https://github.com/LTplus-AG/ifc-lite/commit/4c007381bf14b3a4885adfea9b921beb105a8cc3), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`afa717b`](https://github.com/LTplus-AG/ifc-lite/commit/afa717bcf6041ad34085626fcfac321207ce4b81), [`6bd2550`](https://github.com/LTplus-AG/ifc-lite/commit/6bd25508dadd14fee97ee1f7393212cdcc086fdc), [`cb56282`](https://github.com/LTplus-AG/ifc-lite/commit/cb56282133a3349299665859b5507b739808d32e), [`d733175`](https://github.com/LTplus-AG/ifc-lite/commit/d733175d4ac2e8a2e94fc0bf9804d7bc03627cc1), [`fdac473`](https://github.com/LTplus-AG/ifc-lite/commit/fdac4734ce04758d2cd12b365f8b6de624713de6), [`902768e`](https://github.com/LTplus-AG/ifc-lite/commit/902768e138b595b26a47389bcea536f3f9e25b6d), [`adc5fab`](https://github.com/LTplus-AG/ifc-lite/commit/adc5fab7fe9208019dccf890589fb5fa5637ea63), [`ce8ca9f`](https://github.com/LTplus-AG/ifc-lite/commit/ce8ca9f3b8fd51ed89a9c21a275f00d63c240875), [`a1aebc8`](https://github.com/LTplus-AG/ifc-lite/commit/a1aebc822b819221258f4759edf4c82ff0d140f7), [`a21f271`](https://github.com/LTplus-AG/ifc-lite/commit/a21f2718e93cd6bb432591ab006a9ecbb0cb648d), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`9368b2d`](https://github.com/LTplus-AG/ifc-lite/commit/9368b2dcdc8df61afe790e671de95317e0418c21), [`2c84b15`](https://github.com/LTplus-AG/ifc-lite/commit/2c84b15526456ad57ba93a77f669208174efbed3), [`4b043d4`](https://github.com/LTplus-AG/ifc-lite/commit/4b043d4e77345e77532c328ddd62d58c39b6bbe8), [`3cd1647`](https://github.com/LTplus-AG/ifc-lite/commit/3cd1647a2918ac27b903cb82bc797c2d2b288ac3), [`a1069f8`](https://github.com/LTplus-AG/ifc-lite/commit/a1069f8f096fcfc5771200a2748466096c3463d5), [`afb9725`](https://github.com/LTplus-AG/ifc-lite/commit/afb972525bb99e3056ccaa84ee7a78e0c7de81ef), [`dc8198c`](https://github.com/LTplus-AG/ifc-lite/commit/dc8198ce3f9b9be4b2420dce90343822e0079465), [`8b975fe`](https://github.com/LTplus-AG/ifc-lite/commit/8b975fec2769ba8f1787075ecb7785bb3bc06ac0), [`b331b49`](https://github.com/LTplus-AG/ifc-lite/commit/b331b4921ff0927ee18bb78f00d2bb6e496219d8), [`de3c82d`](https://github.com/LTplus-AG/ifc-lite/commit/de3c82d03047737fc4b870477b2cc0b61ffc56dc), [`cb9dad2`](https://github.com/LTplus-AG/ifc-lite/commit/cb9dad2df38f1796ab8cb6eefe881ad795876cc9), [`0b13e2d`](https://github.com/LTplus-AG/ifc-lite/commit/0b13e2d89b51608c2be3425ba2e5c95bfb8c0e5e), [`c4dafbf`](https://github.com/LTplus-AG/ifc-lite/commit/c4dafbf418810c519d49d5739bfedb2da41651b0), [`c65ec91`](https://github.com/LTplus-AG/ifc-lite/commit/c65ec91b411754b73c6317455873f771a15ba9f7), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`c3bdc8f`](https://github.com/LTplus-AG/ifc-lite/commit/c3bdc8fe55536a9b27adaa7ed92fb214c975fe2e), [`1060a30`](https://github.com/LTplus-AG/ifc-lite/commit/1060a30187c8f6bb327f9e356056f2364568e8ff), [`3460785`](https://github.com/LTplus-AG/ifc-lite/commit/3460785652f251f3161aa8dd6f1d247750df2715), [`a2488e8`](https://github.com/LTplus-AG/ifc-lite/commit/a2488e858bc7792cdcc818f7759c0a6e46e7d892), [`b135862`](https://github.com/LTplus-AG/ifc-lite/commit/b1358623210867daba42ff56e97ff05733bff646), [`0add82c`](https://github.com/LTplus-AG/ifc-lite/commit/0add82cb1692f98528f6d9d5f6be5e99a46bfed1), [`3ef0460`](https://github.com/LTplus-AG/ifc-lite/commit/3ef0460d3bea57ea7e3257289c87dc1d0311e502), [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b), [`d401b85`](https://github.com/LTplus-AG/ifc-lite/commit/d401b85a59b30a4223e291f6388800499a47954b), [`8368339`](https://github.com/LTplus-AG/ifc-lite/commit/83683393654d8c1b903f03b5c6e9e5ff111fdaf0), [`2edd144`](https://github.com/LTplus-AG/ifc-lite/commit/2edd14432999ceeed4c0bb0baf6b2000c1c5b041), [`cd6f54f`](https://github.com/LTplus-AG/ifc-lite/commit/cd6f54f48e0c3d9013d13f1b9a95d495287b3b45), [`2a2c73f`](https://github.com/LTplus-AG/ifc-lite/commit/2a2c73fc95044c5e6823f0dbc55f5e2c7a87a948), [`f8e03d4`](https://github.com/LTplus-AG/ifc-lite/commit/f8e03d4d5bb620fc9e807d5233091d145a201165), [`f76b3a1`](https://github.com/LTplus-AG/ifc-lite/commit/f76b3a1fe729acbf8fea40766ba8d068721f09df), [`3ccb417`](https://github.com/LTplus-AG/ifc-lite/commit/3ccb4176f3a61a227bcfc302c3e0b1fb43a6f0ec), [`7eaed2a`](https://github.com/LTplus-AG/ifc-lite/commit/7eaed2a98a8cd60bd402c0a9d79940739eabb331), [`2213431`](https://github.com/LTplus-AG/ifc-lite/commit/22134312e50d7f2dbe5d45928740eef5f6ffa241), [`499ccf2`](https://github.com/LTplus-AG/ifc-lite/commit/499ccf2f97fe1e24728eb4eb99f895044c36f7b2), [`4475e58`](https://github.com/LTplus-AG/ifc-lite/commit/4475e583ea35def444fb6d7ba92410629bd89096), [`80a0cd9`](https://github.com/LTplus-AG/ifc-lite/commit/80a0cd9b946a5ff1aa6ca214ddb427a5d1f5303c), [`a99ecd9`](https://github.com/LTplus-AG/ifc-lite/commit/a99ecd9998dada941dc66e8bcc85ce3864b44065), [`cfee9b2`](https://github.com/LTplus-AG/ifc-lite/commit/cfee9b28f5e6bec2040a29cbf7917be4696f407e), [`ff292b6`](https://github.com/LTplus-AG/ifc-lite/commit/ff292b685a7c663ef3e79928a754667bb919066a), [`2b87396`](https://github.com/LTplus-AG/ifc-lite/commit/2b87396553df0f3c11a930e3dae8b8600d70a23f)]:
  - @ifc-lite/export@4.0.0
  - @ifc-lite/parser@5.0.0
  - @ifc-lite/bcf@3.0.0
  - @ifc-lite/clash@2.0.0
  - @ifc-lite/wasm@6.2.0
  - @ifc-lite/sandbox@2.2.2
  - @ifc-lite/sdk@4.0.0
  - @ifc-lite/data@4.0.0
  - @ifc-lite/create@2.2.1
  - @ifc-lite/mutations@2.0.0
  - @ifc-lite/diff@0.8.0
  - @ifc-lite/mcp@0.13.0
  - @ifc-lite/query@2.1.0
  - @ifc-lite/geometry@4.2.0
  - @ifc-lite/ids@1.15.53
  - @ifc-lite/ifcx@4.0.0
  - @ifc-lite/extensions@0.6.0
  - @ifc-lite/merge@0.4.5
  - @ifc-lite/viewer-core@0.2.15

## 0.26.0

### Minor Changes

- [#3309](https://github.com/LTplus-AG/ifc-lite/pull/3309) [`21003c6`](https://github.com/LTplus-AG/ifc-lite/commit/21003c6d5c730ef5c4d57ee2c44c95d9c7a1c723) Thanks [@Sonderwoods](https://github.com/Sonderwoods)! - Add an anonymized isolated export: pick a seed selection, expand it by relationship context, and export exactly that subset as a STEP file with every project-identifying signal removed.
  
  `@ifc-lite/export` gains `collectRelatedEntities(store, seeds, options?)`, which walks host/opening/filler, aggregate parent/child, type, material, spatial-containment and (bounded) connected-element relationships outward from a seed selection, and `exportAnonymizedSubset(store, includedIds, options?)`, which exports that subset with root placements zeroed (rotations kept), georeferencing/addresses removed, names pseudonymized (`IfcRoot` text fields via `pseudonymizeNames`; `ObjectType`, `Phase` and non-`IfcRoot` names such as surface styles, materials, layers and profiles via `pseudonymizeAllNames`), `GlobalId`s regenerated, property sets dropped, owner history scrubbed (persons, organizations, dates, the authoring tool's version string and the header's `originating_system`), and `IfcMonetaryUnit.Currency` neutralized to USD — every toggle defaulting to the maximally-scrubbed direction. Only the spatial containers the selection actually sits in are exported; sibling storeys are not pulled in through the building. See the new `RelatedEntityOptions`/`RelatedEntities`/`AnonymizeOptions`/`AnonymizeResult` types and the "Anonymized isolated export" section of the exporting guide.
  
  `@ifc-lite/cli` gains `ifc-lite anonymize <file.ifc> --out F`, selecting objects by `--id`/`--guid`/`--type`/`--storey`, with flags to tune the relationship expansion (`--no-rel-voids-element`, `--no-rel-fills-element`, `--no-rel-defines-by-type`, `--no-rel-associates-material`, `--no-rel-aggregates`, `--no-rel-nests`, `--connect-depth`), `--keep-psets` / `--keep-names` / `--keep-other-names` / `--keep-currency`, and a `--guid-map` sidecar file for the old→new `GlobalId` mapping.
  
  The viewer's Export menu gains a matching "Anonymized" dialog laid out beside the live 3D view (the objects about to be exported are isolated and highlighted), with a category overview to block whole IFC classes, uniform Anonymize/Keep switches for every scrub (all on by default), and a prompted download name that is never derived from the model's name.

### Patch Changes

- Updated dependencies [[`21003c6`](https://github.com/LTplus-AG/ifc-lite/commit/21003c6d5c730ef5c4d57ee2c44c95d9c7a1c723), [`e8c0d71`](https://github.com/LTplus-AG/ifc-lite/commit/e8c0d715de5152c885ddd3b121237d1f17a7fd1d), [`4a606d6`](https://github.com/LTplus-AG/ifc-lite/commit/4a606d6a81906c5a5b05594bb121b0cf1c7a0e7b), [`111b733`](https://github.com/LTplus-AG/ifc-lite/commit/111b733b21915522cf9678fb05d4595ac4a8906e), [`758ed93`](https://github.com/LTplus-AG/ifc-lite/commit/758ed93f24d48dd0067568a1e4b62f9380e9d131), [`b3921ac`](https://github.com/LTplus-AG/ifc-lite/commit/b3921ac56bb3b8d4522f980009fecb0994ae8acf)]:
  - @ifc-lite/export@3.1.0
  - @ifc-lite/bcf@2.0.1
  - @ifc-lite/wasm@6.1.1
  - @ifc-lite/data@3.5.1
  - @ifc-lite/ids@1.15.52

## 0.25.2

### Patch Changes

- [#3233](https://github.com/LTplus-AG/ifc-lite/pull/3233) [`2d5aea0`](https://github.com/LTplus-AG/ifc-lite/commit/2d5aea091ad243c39f040db66deb79aa9dd36d7a) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `validate` walked past every `*StandardCase` and `*ElementedCase` element in two of its rules.
  
  `store.entityIndex.byType` is keyed by the raw STEP type name, so an `IfcWallStandardCase` sits in its own bucket, not under `IFCWALL`. Both element-scanning rules read that index from a hand-written list of type names, and both lists were short.
  
  `named-elements` listed thirteen base types and not one subtype, so **all ten** of `IfcWallStandardCase`, `IfcWallElementedCase`, `IfcSlabStandardCase`, `IfcSlabElementedCase`, `IfcColumnStandardCase`, `IfcBeamStandardCase`, `IfcDoorStandardCase`, `IfcWindowStandardCase`, `IfcMemberStandardCase` and `IfcPlateStandardCase` were invisible to it. An IFC4 file whose walls are all `IfcWallStandardCase` — which is what several exporters write — reported zero unnamed elements no matter how many had no Name.
  
  `quantity-completeness` did spell six subtypes out by hand, and had drifted four short: `IfcWallElementedCase`, `IfcSlabElementedCase`, `IfcMemberStandardCase` and `IfcPlateStandardCase` were left out of both the numerator and the denominator, so the reported "N/M building elements have no quantity sets" percentage was computed over the wrong population.
  
  Both lists are now `expandTypes(...)` of a base list — the same expansion `byType()` uses on all three backends — so these rules and a `byType('IfcWall')` query cannot disagree about what counts as a wall, and the tables cannot fall behind the schema again. Which *base* types each rule scans is unchanged: that is a policy choice, and the existing asymmetry (`IfcRailing` is checked for a Name but not for quantities) is preserved.
  
  Same shape as [#3229](https://github.com/LTplus-AG/ifc-lite/issues/3229), where `IFC_SUBTYPES` itself had drifted; found by the same mechanical diff against the generated schema registry.
- Updated dependencies [[`dcf3838`](https://github.com/LTplus-AG/ifc-lite/commit/dcf383831c7f3ec671360a39f6357b51821f2648), [`b456e27`](https://github.com/LTplus-AG/ifc-lite/commit/b456e279831dbde5b2889b788aada9bd06ff32b8), [`537a0a2`](https://github.com/LTplus-AG/ifc-lite/commit/537a0a2070b17973b15fac709725a0f5ab6ef44b), [`8092522`](https://github.com/LTplus-AG/ifc-lite/commit/80925228ec72aca31d7e9fa3ab4466895c4b1f66), [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea), [`98828c4`](https://github.com/LTplus-AG/ifc-lite/commit/98828c4b004506b6d31546ce93b533fa26e808ea), [`36350e8`](https://github.com/LTplus-AG/ifc-lite/commit/36350e8439af3c52d62d8bb3f6e2daa7bb8d4fa2), [`b342063`](https://github.com/LTplus-AG/ifc-lite/commit/b34206376700e5544a908a94d18cf89af9501772), [`78354d9`](https://github.com/LTplus-AG/ifc-lite/commit/78354d9607cee098d34df037299c344b0d1e6103), [`846a2ba`](https://github.com/LTplus-AG/ifc-lite/commit/846a2baf2c0df700ab14480509b2ef2446d6d3cd), [`329008d`](https://github.com/LTplus-AG/ifc-lite/commit/329008d2324204ff39d2ac4a0423add6a60e8907), [`c658213`](https://github.com/LTplus-AG/ifc-lite/commit/c658213bfa5c17a767c8534e68f2416bac780979), [`da266c1`](https://github.com/LTplus-AG/ifc-lite/commit/da266c1138767208f193083eb8b39d48e34b9a5d), [`c1490aa`](https://github.com/LTplus-AG/ifc-lite/commit/c1490aa48037c396d014f1dcb9647934fc16e43d), [`38460bd`](https://github.com/LTplus-AG/ifc-lite/commit/38460bd543d6c869db15f867b129db6f965695da), [`365e209`](https://github.com/LTplus-AG/ifc-lite/commit/365e209f559122113dc641899c94c0f777c26c27), [`e2c67f0`](https://github.com/LTplus-AG/ifc-lite/commit/e2c67f084bfca20ff82460ae54aa80a383fcb39a), [`ff5c233`](https://github.com/LTplus-AG/ifc-lite/commit/ff5c233d49d8e1d85400ae23b004c803b6d890ba), [`302121a`](https://github.com/LTplus-AG/ifc-lite/commit/302121ac7bc9312b1073738b3bbe0956ce452cf4), [`08cbf72`](https://github.com/LTplus-AG/ifc-lite/commit/08cbf72dbb3e375d20f703c8c813d4cd873657c1), [`5e236e2`](https://github.com/LTplus-AG/ifc-lite/commit/5e236e26a33bfc5e41d82ccd742351e743131293), [`8dd8a9d`](https://github.com/LTplus-AG/ifc-lite/commit/8dd8a9db10a2b2388a4e92f92f0835468ee58a69), [`2ddb206`](https://github.com/LTplus-AG/ifc-lite/commit/2ddb206860f3afa3ca157abbaeb49136a3eb67c2), [`c8049a0`](https://github.com/LTplus-AG/ifc-lite/commit/c8049a0bf464cd1fec7a4cd2aad2f08326e04737), [`50895fb`](https://github.com/LTplus-AG/ifc-lite/commit/50895fb5b3d57c95e00daccc1e560f5b619c535d), [`24c7abc`](https://github.com/LTplus-AG/ifc-lite/commit/24c7abc6510f2e469992c0e76554471bf1cfe296), [`d470d76`](https://github.com/LTplus-AG/ifc-lite/commit/d470d768cea3eb18dbb9c1138e128bc23ebfca68), [`c2885ef`](https://github.com/LTplus-AG/ifc-lite/commit/c2885ef575fe57d9bc8e1960bb0ea31cb02f0665), [`ffe80a7`](https://github.com/LTplus-AG/ifc-lite/commit/ffe80a76ab269b6ce8abe52a9ebc7bd16c184db5), [`bb3fc2c`](https://github.com/LTplus-AG/ifc-lite/commit/bb3fc2c5af754a120b98b545e186303de0fb4951), [`3ea5e7d`](https://github.com/LTplus-AG/ifc-lite/commit/3ea5e7d4d790cec7eeea37321e1969da07505632)]:
  - @ifc-lite/clash@1.9.2
  - @ifc-lite/parser@4.3.2
  - @ifc-lite/export@3.0.1
  - @ifc-lite/data@3.5.0
  - @ifc-lite/ids@1.15.51
  - @ifc-lite/ifcx@3.0.1
  - @ifc-lite/wasm@6.1.0
  - @ifc-lite/geometry@4.1.0

## 0.25.1

### Patch Changes

- [#3143](https://github.com/LTplus-AG/ifc-lite/pull/3143) [`22f4a1a`](https://github.com/LTplus-AG/ifc-lite/commit/22f4a1a5f40701ad5ef21f99bf1acf3aa19d742d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix the CLI `stats` command's window-area total to sum every matching quantity, not silently drop to the first.
  
  `sumQuantity` in `stats-aggregation.ts` (introduced when `stats.ts` was refactored to share aggregation logic across window area, floor area and material volumes) has no `break` after adding a match — it sums every `Area`/`GrossArea`/`NetArea` etc. quantity across every quantity set on a ref. The original window-area loop it replaced had a `break` after the first `Area` match inside each quantity set, so the two disagreed whenever a quantity set held more than one same-named quantity.
  
  Kept sum-all rather than adding a first-match flag: a quantity set with two same-named quantities is not valid IFC — `IfcElementQuantity` carries the `UniqueQuantityNames` WHERE rule — so the divergence is only reachable on schema-non-compliant files, and four of the five call sites that fed the old loop already summed every match rather than taking the first.
- Updated dependencies [[`66923ee`](https://github.com/LTplus-AG/ifc-lite/commit/66923eefb514e66bff637f43b44d2151723ffb4b), [`224386a`](https://github.com/LTplus-AG/ifc-lite/commit/224386ac9cb1c2d94eca50808cdfdb7e8a3121e5), [`cf84055`](https://github.com/LTplus-AG/ifc-lite/commit/cf840556aa529ba220ee1121a4c943ce05c3713b), [`cf0ad86`](https://github.com/LTplus-AG/ifc-lite/commit/cf0ad86deae6e7411dde42806be424c218d2e76c), [`5b89621`](https://github.com/LTplus-AG/ifc-lite/commit/5b89621c048e1a6bd1e121038ea2f14e82938372)]:
  - @ifc-lite/geometry@4.0.1
  - @ifc-lite/parser@4.3.1
  - @ifc-lite/wasm@6.0.1
  - @ifc-lite/ids@1.15.50

## 0.25.0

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

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Stop dropping entities from an unfiltered query, and stop reporting their class as `Unknown`, when the curated `IfcTypeEnum` does not carry it.
  
  **`isProductType` now keys on the inheritance chain.** It gated on `IfcTypeEnumFromString(type) !== Unknown`, and `TYPE_STRING_TO_ENUM` is a curated 138-entry subset — the same table PR [#3009](https://github.com/LTplus-AG/ifc-lite/issues/3009) found rejecting standard buildingSMART classes. An unfiltered `bim.query()` walks `store.entityIndex.byType` and keeps only entries this predicate accepts, so every class outside those 138 was absent from the result with nothing to say so. On a 176k-entity MEP model that was every `IfcAirTerminal` (139), every `IfcDuctFitting` (383) and every `IfcDistributionPort` (2,053): 2,575 real elements, reported as not present rather than as unclassified.
  
  The gate is now `isQueryableObjectType` in `@ifc-lite/parser`: `getInheritanceChain(type).includes('IfcObjectDefinition')`, minus `IfcTypeObject` descendants. It lives in the parser rather than in each backend because `isProductType` was a verbatim copy in `packages/cli` and `packages/mcp` and only the CLI copy had tests — a predicate that had just diverged once should not be left in two places to diverge again. Both backends now alias the single implementation and keep publishing it under the old name. That is the exact line the four prefix tests were approximating: `IfcObjectDefinition` covers products, type objects, groups, systems and `IfcContext`, and excludes the other two `IfcRoot` branches, `IfcPropertyDefinition` and `IfcRelationship`. The chain resolves across the bundled schema union, so it answers for classes the pin omits. `IFC_ENTITY_NAMES` alone would not work here: it carries all ~880 classes, so keying on "is a known IFC name" floods the same query with that model's 42,024 `IfcCartesianPoint`.
  
  The MCP `dataQuality` audit counts the same set, so its score moves for an unchanged file: ports, groups, systems and annotations now enter the naming denominator that the 138-entry table kept out, and most of them are unnamed.
  
  **Behaviour change worth planning for:** on that model an unfiltered `bim.query()` returns 3,090 entities where it returned 515. The growth is real elements that were missing, and it is dominated by ports on MEP models. Callers that want the narrower set should filter with `byType`.
  
  **`EntityNode.type` no longer answers `Unknown` for an entity the product table does not index.** `store.entities` indexes products, so `getTypeName` has no row for `IfcPropertySet`, `IfcElementQuantity`, `IfcRelDefinesByProperties` or `IfcRelAssociatesMaterial` and answered `'Unknown'` for all four, while `entityIndex.byId` carried the class the whole time as the raw uppercase STEP token. `type` is what callers key passes on, so iterating a model's classes by it skipped 8,928 entities on that same model. It now falls back to the index and canonicalises through `normalizeIfcTypeName`, which resolves against the bundled schema union. `IFC_ENTITY_NAMES` would have been the same curated-subset trap one file over: it is ~880 hand-maintained entries whose generator script no longer exists, so an `IfcMove` on an IFC2X3 model came back as the raw `IFCMOVE` token — a second wrong answer.
  
  `QueryResultEntity.type`, which is what `EntityQuery.execute()` returns, carried the identical getter and is fixed with it. Both now call one `resolveEntityTypeName`; fixing only `EntityNode` would have left the two disagreeing on the same entity.
  
  Verified against the real columnar parser, not only against the query package's mock store. With both changes reverted, 3 of the 5 new CLI tests fail and 1 of the 4 new query tests fails; the two CLI tests that still pass are the ones asserting what stays excluded.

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

- [#3005](https://github.com/LTplus-AG/ifc-lite/pull/3005) [`cf466a6`](https://github.com/LTplus-AG/ifc-lite/commit/cf466a670128ceda0d865bb2d914ba9d8e193d32) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite ask <file> "<question>" --json` always exiting 0, even when the matched recipe throws.
  
  The recipe-execution catch branched on `--json`: the non-JSON path called `fatal()`, which hard-exits 1, but the JSON path only printed `{ error }` and fell through without setting `process.exitCode` — a caller reading just the exit code (a build pipeline, a script) saw success on a question that could not be answered. The `--json` path now sets `process.exitCode = 1` in that catch, matching the non-JSON verdict.

- [#3163](https://github.com/LTplus-AG/ifc-lite/pull/3163) [`c8e0dfe`](https://github.com/LTplus-AG/ifc-lite/commit/c8e0dfeee7ff26e1fb6ed37858463dbdcb459d6f) Thanks [@BIMvoice](https://github.com/BIMvoice)! - `ifc-lite mutate --set ObjectType=...` refused 189 of the 218 IFC4 entity types that actually have an ObjectType attribute.
  
  The command guarded the write with a hand-written list of 29 type names. Every name in it was correct, but the list had never kept up with the schema, so setting ObjectType on an `IfcFurniture`, `IfcStairFlight`, `IfcPipeSegment`, `IfcSanitaryTerminal` — or any of 185 others — printed `Warning: attribute "ObjectType" not applicable to IFCFURNITURE [#7](https://github.com/LTplus-AG/ifc-lite/issues/7), skipping` and silently wrote nothing. The warning was simply wrong: those entities do define ObjectType.
  
  The set is now read from the bundled buildingSMART schema for the file's own schema version, so it cannot fall behind again, and it distinguishes IFC2X3 from IFC4 rather than being schema-blind as the old list was. A version with no bundled attribute table (`IFC5`, which the exporter accepts) falls back to IFC4 instead of throwing.
  
  The guard still does real work — this is not "write it anywhere". `IfcRelAggregates`, `IfcWallType` and `IfcPropertySet` have no ObjectType slot, so attribute index 4 on those lines is a different attribute entirely and writing to it would corrupt the file; those are still refused, and a test now pins both directions.
  
  Also covered for the first time: that `Name`, `Description` and `ObjectType` land in STEP attribute slots 2, 3 and 4 respectively. This writer edits STEP text by position, so an off-by-one there rewrites a neighbouring attribute rather than failing, and nothing asserted it before.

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

- [#3034](https://github.com/LTplus-AG/ifc-lite/pull/3034) [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b) Thanks [@louistrue](https://github.com/louistrue)! - Make `bim.mutate.*` persist in the headless CLI and MCP backends instead of silently discarding every edit.
  
  `HeadlessBackend.createMutateAdapter` answered `setProperty`, `setAttribute` and `deleteProperty` with no-ops in both `packages/cli` and `packages/mcp`. Nothing threw and nothing returned a failure, so an `ifc-lite run` script could call `bim.mutate.setProperty` six thousand times, report six thousand edits, and get an export back byte-for-byte identical to its input. The write path that does persist was already present — `MutablePropertyView`, which `StepExporter` reads when `applyMutations` is on, and which `bim.store.*` and `bim.spaces.*` already routed into — nothing connected `bim.mutate` to it.
  
  Both backends now share `createHeadlessMutateAdapter` from `@ifc-lite/sdk`, which owns `MutateBackendMethods` and already depends on `@ifc-lite/mutations`. The adapter takes a thunk rather than a view so the overlay is still built on first write and a read-only session pays nothing.
  
  Values are classified before they are stored. `MutablePropertyView.setProperty` defaults to `PropertyValueType.String`, so forwarding a raw JavaScript value wrote `IFCLABEL('true')` where the caller passed `true`; `propertyValueTypeOf` maps boolean to `IFCBOOLEAN`, whole numbers to `IFCINTEGER` and the rest to `IFCREAL`.
  
  `undo` and `redo` still answer `false` and `batchBegin`/`batchEnd` are still accepted and ignored: the mutation history they would walk belongs to the viewer's store, and a headless session has none. That is now documented at the adapter rather than implied by a bare stub.
  
  The browser viewer's adapter had the same defect from the other direction: it forwarded the raw value to `mutationSlice.setProperty`, whose `valueType` also defaults to `String`, so `bim.mutate.setProperty(ref, pset, prop, true)` wrote `IFCLABEL('true')` there too. It now passes `propertyValueTypeOf`, which is also why that helper is exported. The two other character-identical copies of the classifier — `detectValueType` in the MCP mutation tool and `inferValueType` in the CLI gym ops — now alias it, so the paths cannot diverge on a future correction.
  
  Verified on the export, not on the overlay — reading the view back passes against the broken adapter too. With the original no-ops restored, 5 of the 6 new CLI tests fail; the sixth is the control that asserts an unmutated re-export still contains the original name.

- [#2989](https://github.com/LTplus-AG/ifc-lite/pull/2989) [`0e923d6`](https://github.com/LTplus-AG/ifc-lite/commit/0e923d61b47045a1d99469dae127519542bfbf53) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite ids --json` always exiting 0, even when the IDS report contains a failed specification.
  
  The human-readable path has always set `process.exitCode` from `summary.failedSpecifications`, so a CI step piping `ifc-lite ids` output failed the build on a genuine validation failure. The `--json` path returned right after printing the report without ever touching `process.exitCode` — a script driving this command with `--json` (the shape any script would actually parse) saw a clean exit 0 even when every specification failed. Proven by direct invocation: the same fixture exited 1 without `--json` and 0 with it. The `--json` path now sets the same exit code from the same summary.

- [#2982](https://github.com/LTplus-AG/ifc-lite/pull/2982) [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `bim.ids.summarize()` counting a `not_applicable` specification as passed. A specification whose applicability matches zero entities and whose cardinality does not require a match (no `minOccurs`) is neither a pass nor a fail — `@ifc-lite/ids`'s own `validateIDS` report already treats it that way — but `summarize()` had no `not_applicable` bucket, so its unconditional `else` folded every such specification into `passedSpecifications`. That inflated the spec-level pass rate returned by the CLI's `ids --json` output relative to the CLI's own text-mode output (both should read from the same validation, but text mode reads `report.summary` directly while `--json` goes through `summarize()`).
  
  `IDSValidationSummary` gains a `notApplicableSpecifications` field so `passedSpecifications + failedSpecifications + notApplicableSpecifications === totalSpecifications` always holds, matching the validator's own accounting.
- Updated dependencies [[`93b450c`](https://github.com/LTplus-AG/ifc-lite/commit/93b450c1cc0c3cee811625989edb82cf522c70c4), [`ddf9f1d`](https://github.com/LTplus-AG/ifc-lite/commit/ddf9f1da830cef5f941ea09e8aee19624e9def3a), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`e19aa0e`](https://github.com/LTplus-AG/ifc-lite/commit/e19aa0ef271eccc7f2f6862b8580e9f98dbd1a66), [`447f02e`](https://github.com/LTplus-AG/ifc-lite/commit/447f02eefc2933c63c03aea6c7793343df20fcd7), [`0ea7167`](https://github.com/LTplus-AG/ifc-lite/commit/0ea7167a6bd96d5b5e12e7e5a8c5615ab0b7c3b2), [`e6caf11`](https://github.com/LTplus-AG/ifc-lite/commit/e6caf11a8f8d9d8634a6811b6705ab3367cd02e0), [`b25b2e7`](https://github.com/LTplus-AG/ifc-lite/commit/b25b2e7387bd365fda02d48095266f16b4f05cd7), [`7ff31ba`](https://github.com/LTplus-AG/ifc-lite/commit/7ff31ba854671a9ca3ebbf30b15e928e1b52a8b9), [`8ba612f`](https://github.com/LTplus-AG/ifc-lite/commit/8ba612f90d3bb0ad41f756d6fdef6b3250e8d330), [`9359bc4`](https://github.com/LTplus-AG/ifc-lite/commit/9359bc488173585b2b90e124cc66dcf8292c4be9), [`8571d70`](https://github.com/LTplus-AG/ifc-lite/commit/8571d70270d072170fc4e204e8b0d11a424d2330), [`f6febcc`](https://github.com/LTplus-AG/ifc-lite/commit/f6febcc2d4986e79b3c44d63853bb72a16475c65), [`5781e5c`](https://github.com/LTplus-AG/ifc-lite/commit/5781e5c2998111926683419d27f8efa3519de7c6), [`bc2e5e5`](https://github.com/LTplus-AG/ifc-lite/commit/bc2e5e56d7324f605b15b6e6f939849859a5d0ad), [`1118399`](https://github.com/LTplus-AG/ifc-lite/commit/11183991d9fb042221d20f1ca432dc0b2293c928), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`063a140`](https://github.com/LTplus-AG/ifc-lite/commit/063a1408e4c54ebc874618f8d68fe298ed3f3a6f), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`f76c805`](https://github.com/LTplus-AG/ifc-lite/commit/f76c80511dce5ffc1756365b786042c4bc64808d), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7), [`f135c02`](https://github.com/LTplus-AG/ifc-lite/commit/f135c02624b8a7aa1915068405545d108f55fce4), [`ffcc9e6`](https://github.com/LTplus-AG/ifc-lite/commit/ffcc9e6f048cd263a5b70946417c9b6aceec1bec), [`4a8fe77`](https://github.com/LTplus-AG/ifc-lite/commit/4a8fe77707127d251702610490f53430610e4ef7), [`f7e26e4`](https://github.com/LTplus-AG/ifc-lite/commit/f7e26e4200e1475728d4976142b49cb408400a8e), [`0146f0a`](https://github.com/LTplus-AG/ifc-lite/commit/0146f0a3b2ed36313f7f91236bcc95587cdcc8d3), [`f449776`](https://github.com/LTplus-AG/ifc-lite/commit/f4497765cb4e17828ff6ca6b52fb8a96caa2f81f), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`dec0708`](https://github.com/LTplus-AG/ifc-lite/commit/dec0708ef841c88abea6ec91404419fd7a3d93c6), [`5ea5f99`](https://github.com/LTplus-AG/ifc-lite/commit/5ea5f9969f3a4a3f8b21eb2a90a1df2be48eb7b0), [`412f78c`](https://github.com/LTplus-AG/ifc-lite/commit/412f78c1bf4907f8c230fc149bbb00e0711b6689), [`487866d`](https://github.com/LTplus-AG/ifc-lite/commit/487866dac131bf50a0b3008ddce5db933768dca2), [`932f043`](https://github.com/LTplus-AG/ifc-lite/commit/932f0439fc1625419aae3cf2d9f81a614fb2273c), [`f1ee3e8`](https://github.com/LTplus-AG/ifc-lite/commit/f1ee3e88889281af34f0e382cef7ea57ee9d47c1), [`24c0d75`](https://github.com/LTplus-AG/ifc-lite/commit/24c0d75c5e5f1f162737e82e1ff24f7958b9f9b6), [`754837b`](https://github.com/LTplus-AG/ifc-lite/commit/754837b066172dad8afcdf1a0104f1a021b5f6e5), [`2273a73`](https://github.com/LTplus-AG/ifc-lite/commit/2273a73127d03ec36d667544da6237479737881a), [`131e3dc`](https://github.com/LTplus-AG/ifc-lite/commit/131e3dc84244d9dd24859a5923ef0aef4d6119c4), [`a8587cc`](https://github.com/LTplus-AG/ifc-lite/commit/a8587cc21c309ebd6c87119cb0d1cd6d1005c281), [`945c4d7`](https://github.com/LTplus-AG/ifc-lite/commit/945c4d7a773614dd664feb9490e13372782a543b), [`fdd6121`](https://github.com/LTplus-AG/ifc-lite/commit/fdd61211e41d3e563a7604ac5e0630a9daae2de1), [`409520e`](https://github.com/LTplus-AG/ifc-lite/commit/409520ee2e940866b126c3433cc10d0fe110d645), [`b59c520`](https://github.com/LTplus-AG/ifc-lite/commit/b59c5206a154728139d1307bf823e5c5d7c4786a), [`870ec9e`](https://github.com/LTplus-AG/ifc-lite/commit/870ec9ee9a35f798196c59ce82e65e210eddd429), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`116a3e9`](https://github.com/LTplus-AG/ifc-lite/commit/116a3e94de753b95fa94b2d6c41a0171cd254729), [`75867a7`](https://github.com/LTplus-AG/ifc-lite/commit/75867a7e6ebf51b2da47cab14242bcd71787ba3b), [`78d85dc`](https://github.com/LTplus-AG/ifc-lite/commit/78d85dcd4c59ee5b3b3b7857a454113c4911bc36), [`147693a`](https://github.com/LTplus-AG/ifc-lite/commit/147693a7a8fd0778ddb71839199b75bf1d622327), [`bea50bd`](https://github.com/LTplus-AG/ifc-lite/commit/bea50bd7bca7fdf69f01076ebb96a31b8e797a46), [`af48854`](https://github.com/LTplus-AG/ifc-lite/commit/af488542a19a8559065cfd450d0eaad5ba2f7489), [`3969c52`](https://github.com/LTplus-AG/ifc-lite/commit/3969c523063d02e501f421e6b42d1a9a516dc2e4), [`bb734da`](https://github.com/LTplus-AG/ifc-lite/commit/bb734da27afbea4b6e595714950cdb195cddeb1f), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`74a55a9`](https://github.com/LTplus-AG/ifc-lite/commit/74a55a999117b4e21aa58d0435473073f35c1e81), [`00f6e79`](https://github.com/LTplus-AG/ifc-lite/commit/00f6e79c22641ff59bfb3327d910b04f9a164d8b), [`e43582b`](https://github.com/LTplus-AG/ifc-lite/commit/e43582b069007c6c2c932f6981743a80630fe217), [`043e06a`](https://github.com/LTplus-AG/ifc-lite/commit/043e06a05c6625fef91bb17d84e3a3447f1379e3)]:
  - @ifc-lite/bcf@2.0.0
  - @ifc-lite/parser@4.3.0
  - @ifc-lite/mcp@0.12.0
  - @ifc-lite/extensions@0.5.0
  - @ifc-lite/wasm@6.0.0
  - @ifc-lite/ifcx@3.0.0
  - @ifc-lite/merge@0.4.4
  - @ifc-lite/export@3.0.0
  - @ifc-lite/sdk@3.0.0
  - @ifc-lite/data@3.4.1
  - @ifc-lite/geometry@4.0.0
  - @ifc-lite/query@2.0.0
  - @ifc-lite/ids@1.15.49
  - @ifc-lite/clash@1.9.1
  - @ifc-lite/mutations@1.27.0
  - @ifc-lite/viewer-core@0.2.14
  - @ifc-lite/sandbox@2.2.1
  - @ifc-lite/create@2.2.0

## 0.24.4

### Patch Changes

- [#2842](https://github.com/LTplus-AG/ifc-lite/pull/2842) [`5442e33`](https://github.com/LTplus-AG/ifc-lite/commit/5442e33883ed96073dfc47eed1b6daad62f8fb3c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite analyze --out` being a silent no-op.
  
  `analyzeCommand` excluded `--out <file>`'s value from its positional-argument
  scan (so the path wasn't mistaken for the input IFC file) but never actually
  wrote to it: results only ever went to stdout when `--json` was passed, or to
  a stderr summary otherwise. A user running
  `ifc-lite analyze model.ifc --viewer 3456 --type IfcWall --out results.json`
  got no error and no file — the flag looked accepted but did nothing.
  
  `--out` now writes the match results as JSON to the given file, matching the
  convention every other file-producing command in the CLI already follows
  (`writeOutput`). Documented in `docs/guide/cli.md`'s `analyze` flag table.

- [#2738](https://github.com/LTplus-AG/ifc-lite/pull/2738) [`09b43db`](https://github.com/LTplus-AG/ifc-lite/commit/09b43db6bcbb2db3c23789db686bf03c90c7343c) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix `ifc-lite mcp --allow` not being enforced under `--transport http`.
  
  `--allow <dir>` is documented as restricting file-system access for both
  transports, and it worked correctly under the default stdio transport: the
  session config built there carried `allowedPaths`, which `resolveSafePath`
  (`packages/mcp/src/safe-path.ts`) uses to bound every LLM-supplied path,
  including the `load_model` tool's own file read.
  
  Under `--transport http`, the per-session config built by `SessionFactory.build`
  in `packages/cli/src/commands/mcp.ts` omitted `allowedPaths` entirely, even
  when `--allow` was passed. With `allowedPaths` unset, `buildAllowedRoots`
  falls back to its "sensible workspace" default: the directories of any
  currently-loaded models, `process.cwd()`, and `os.tmpdir()` — not the whole
  filesystem, but broader than what `--allow` was supposed to restrict access
  to, and silently so. A user who verified `--allow` under stdio and then
  switched to `--transport http` for the same restriction got no error and no
  narrowing.
  
  The http session config now includes `allowedPaths`, so `--allow` means the
  same thing under both transports.
- Updated dependencies [[`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8), [`8f89331`](https://github.com/LTplus-AG/ifc-lite/commit/8f893311b170a983e160737bd9479c3caf961911), [`bc179f6`](https://github.com/LTplus-AG/ifc-lite/commit/bc179f6a1091c8c307a07b31d8c30fbba140e4a9), [`b9faf82`](https://github.com/LTplus-AG/ifc-lite/commit/b9faf8296f86943914c30550af8131fee250d4c8), [`48b204b`](https://github.com/LTplus-AG/ifc-lite/commit/48b204b868016aad29b694b53ac8ace5e76a0542), [`05592f8`](https://github.com/LTplus-AG/ifc-lite/commit/05592f8c1ef5b34a00c2ea077542dc68107a7ae5), [`432fdb8`](https://github.com/LTplus-AG/ifc-lite/commit/432fdb8dd12dd90af17d1ca3ce24a2fd5b7168b0), [`6a43522`](https://github.com/LTplus-AG/ifc-lite/commit/6a43522cdf3b0a9b0f7ce303b59f479dca2a2aca), [`b699875`](https://github.com/LTplus-AG/ifc-lite/commit/b6998754039676def950735335147556afcb2977), [`b3a4d30`](https://github.com/LTplus-AG/ifc-lite/commit/b3a4d307c50c9b0a8b8bb0e29952c4a98e417c16), [`0a10389`](https://github.com/LTplus-AG/ifc-lite/commit/0a1038972a72b27bda99c8793055efe39d623f10), [`5334bd1`](https://github.com/LTplus-AG/ifc-lite/commit/5334bd1589acb1c4b81a1f255d1a9171530b1467), [`b1ac6be`](https://github.com/LTplus-AG/ifc-lite/commit/b1ac6be425cd89ff90eaab02636211f0d928b3e6), [`c688a12`](https://github.com/LTplus-AG/ifc-lite/commit/c688a1272ec72d575e8ecf78072e0a0084b517ca), [`79322b6`](https://github.com/LTplus-AG/ifc-lite/commit/79322b6e76049be0df3b07149c711414bd80863e), [`2156528`](https://github.com/LTplus-AG/ifc-lite/commit/2156528c926114233c79ba74925c0c8656f1ea65), [`7869a90`](https://github.com/LTplus-AG/ifc-lite/commit/7869a90f35384ceba40b7ce4f3e9fadbe6990fa8), [`be6b43c`](https://github.com/LTplus-AG/ifc-lite/commit/be6b43c2b334811422c1cbfbea5d6e6d1b9a401d), [`989ee2c`](https://github.com/LTplus-AG/ifc-lite/commit/989ee2c4e396575529488c17b73e1a884e4e8b9d), [`1cda2d0`](https://github.com/LTplus-AG/ifc-lite/commit/1cda2d04dc66542892dd0181768c027b3d1b4e6f), [`0ed2582`](https://github.com/LTplus-AG/ifc-lite/commit/0ed2582b71973fa6d16307999ed2ea59f7a2db3f), [`b4740a1`](https://github.com/LTplus-AG/ifc-lite/commit/b4740a1fb18050c065e8fbd58714626bdf852f00), [`5a9ecfb`](https://github.com/LTplus-AG/ifc-lite/commit/5a9ecfb6bcd3190eae4463bd8926cf38a2143496), [`9fb50eb`](https://github.com/LTplus-AG/ifc-lite/commit/9fb50ebcfaaf2926b2badd4d4d8dfc6ca55b762f), [`969cff9`](https://github.com/LTplus-AG/ifc-lite/commit/969cff95a77ce4c17a949a93632c8a0378fd3ede), [`a29b040`](https://github.com/LTplus-AG/ifc-lite/commit/a29b04069fec3c6b726f49fc58054e535c255034), [`cc19a8d`](https://github.com/LTplus-AG/ifc-lite/commit/cc19a8d4a79a5e8563a90ab663b28e1b93ef9c18), [`36e4eca`](https://github.com/LTplus-AG/ifc-lite/commit/36e4eca3b19a2fe02f1679acc9a2a43cd90aa163), [`a7b8a20`](https://github.com/LTplus-AG/ifc-lite/commit/a7b8a201eaecd411a4246421893e887bf55aafd3), [`ad50aa9`](https://github.com/LTplus-AG/ifc-lite/commit/ad50aa9751c31f6895944e26ce19fe8cbbf3018e), [`ccc38b0`](https://github.com/LTplus-AG/ifc-lite/commit/ccc38b0de9925a3de1106893a5785117e0e7551d), [`105eb31`](https://github.com/LTplus-AG/ifc-lite/commit/105eb31e7ccdd697f74db3bc9fac41396cdc6faa), [`679c7cb`](https://github.com/LTplus-AG/ifc-lite/commit/679c7cb680ab0d8f17e8f5c267fdb424049ec0d0), [`ae14cd3`](https://github.com/LTplus-AG/ifc-lite/commit/ae14cd3036f11c039d9b7cd786acf51a68b884dc), [`8226c0a`](https://github.com/LTplus-AG/ifc-lite/commit/8226c0aae9c4ca641b970873c0a0adf648429205), [`2edf1c6`](https://github.com/LTplus-AG/ifc-lite/commit/2edf1c60023832a7a9a3629e9d5aaa40e4be1e35), [`f31822b`](https://github.com/LTplus-AG/ifc-lite/commit/f31822b0833e1bcd76c43736daf1d76cb3e59914), [`4d1c611`](https://github.com/LTplus-AG/ifc-lite/commit/4d1c611b822e80a6123b040887a31cdb43c460da), [`5660d53`](https://github.com/LTplus-AG/ifc-lite/commit/5660d53f5326188c474bb0c31d3e1ff6b104426c), [`5254699`](https://github.com/LTplus-AG/ifc-lite/commit/52546994268440a468de81ce6ac0b385e6ef73d7), [`c233d48`](https://github.com/LTplus-AG/ifc-lite/commit/c233d48a935a70851271b61a305f43dd9261dcca), [`b28a629`](https://github.com/LTplus-AG/ifc-lite/commit/b28a629d49f279ce01537cb06ae4c28f32beb2bb), [`1900a1a`](https://github.com/LTplus-AG/ifc-lite/commit/1900a1a9f8174ef874dddbd1541ccadd9a89415e), [`6ce17fa`](https://github.com/LTplus-AG/ifc-lite/commit/6ce17fa903d38ab8ee3e6ebaf6da8453726d3ce2), [`b7d2a11`](https://github.com/LTplus-AG/ifc-lite/commit/b7d2a11345add8acdf0926ade5d4c1ca19ccecf7), [`c849b13`](https://github.com/LTplus-AG/ifc-lite/commit/c849b1395511e48ed6c8b6bd01bc0b1a66d60bfa), [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451), [`2affb53`](https://github.com/LTplus-AG/ifc-lite/commit/2affb534e8ed7b339dc52984789638d4ea4774bc), [`adc37ca`](https://github.com/LTplus-AG/ifc-lite/commit/adc37cac288e53be88796fddf06b0a7ae179f451), [`f19206b`](https://github.com/LTplus-AG/ifc-lite/commit/f19206b8912ba418627373e147c1699019450ebf), [`c49c7f6`](https://github.com/LTplus-AG/ifc-lite/commit/c49c7f644cd7930bd3937ed850f3864aa516934b)]:
  - @ifc-lite/bcf@1.18.2
  - @ifc-lite/mutations@1.26.1
  - @ifc-lite/clash@1.9.0
  - @ifc-lite/geometry@3.8.4
  - @ifc-lite/parser@4.2.0
  - @ifc-lite/query@1.14.17
  - @ifc-lite/data@3.4.0
  - @ifc-lite/wasm@5.0.0
  - @ifc-lite/ids@1.15.48
  - @ifc-lite/create@2.1.2
  - @ifc-lite/ifcx@2.3.7
  - @ifc-lite/sdk@2.1.3
  - @ifc-lite/export@2.9.4
  - @ifc-lite/mcp@0.11.3
  - @ifc-lite/merge@0.4.3
  - @ifc-lite/viewer-core@0.2.13

## 0.24.3

### Patch Changes

- [#2536](https://github.com/LTplus-AG/ifc-lite/pull/2536) [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39) Thanks [@BIMvoice](https://github.com/BIMvoice)! - **Corrected in this same release — see `clash-depth-box-exact-metric.md`.** The `'mesh'` label this changeset introduced was, for most hard clashes, applied to `TriMesh.maxPenetrationInto`'s output — a nearest-crossing-vertex sampling artifact, not a real measurement (see the superseding changeset for the analytic-oracle evidence). The `distanceKind` field and its meaning (`'mesh'` = certified measured, `'estimate'` = read off the AABBs) are unchanged; what changed is which pairs are ALLOWED to claim `'mesh'` — now only pairs where both elements are confirmed rectangular boxes, where the depth is provably exact. The description below is kept for history.

  Say which clashes report a measured penetration depth and which report an AABB estimate.

  `Clash.distance` carries two different quantities under one name. For a hard clash it is either a depth measured on the triangle meshes — the distance from the deepest crossing-triangle vertex inside the other solid to that solid's surface — or, when the narrow phase had no such vertex to measure from, the smallest overlapping bounding-box dimension of the two elements. Nothing in the output distinguished them, so a reader had no way to tell a real measurement from a number that is a property of the boxes and can equal an element's own thickness.

  The estimate is not a rare corner. It is what gets reported whenever the two surfaces merely coincide (stacked layers sharing a footprint), when one solid is modelled wholly inside another, and when a member pierces clean through so every crossing vertex sticks out the far side. On a layered infrastructure model, roughly a third of hard clashes land there, and their depths come out as the round layer thicknesses.

  `Clash` now carries `distanceKind: 'mesh' | 'estimate'` recording which one it is. `clearance` and `touch` distances are exact triangle-to-triangle measurements and are labelled `'mesh'`. The field is optional on the type only so a clash rehydrated from a run recorded before it existed stays assignable — absent means "unknown", never "measured".

  The CLI's human-readable clash list prints an estimated penetration as `penetration ~0.250m (AABB estimate)` instead of a bare `penetration 0.250m`.

  **This change adds only the label, no arithmetic.** It does not itself alter any `distance` value — it binds an existing internal boolean (whether the narrow phase found a mesh depth or fell back to the AABB reading) to the new field. Separately, `clash-mesh-penetration-depth.md` in this same release generalises which pairs take the mesh-depth path (previously only AABB-contained pairs; now every intersecting pair), which does change reported depths for some clashes — see that changeset. The estimates this label identifies are still bounding-box readings, not penetration depths; measuring a true depth for the coincident-surface case needs a translational penetration depth (Minkowski) over non-convex solids, which is a separate piece of work.

  The Rust/WASM kernel records and reports the same label over the same code paths, and the differential suite now asserts the two kernels agree on it exactly.

- Updated dependencies [[`90d5b35`](https://github.com/LTplus-AG/ifc-lite/commit/90d5b3563c7732c674dfd4890ab94d201b83db3d), [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39), [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39), [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39), [`33eb685`](https://github.com/LTplus-AG/ifc-lite/commit/33eb685de6c1578727587d87af5c3cd4a30a4122), [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39), [`33eb685`](https://github.com/LTplus-AG/ifc-lite/commit/33eb685de6c1578727587d87af5c3cd4a30a4122), [`e5acbb2`](https://github.com/LTplus-AG/ifc-lite/commit/e5acbb2589628d7e9f8a9d640c4b82d11f510929), [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39), [`2421442`](https://github.com/LTplus-AG/ifc-lite/commit/2421442363c5adf39d9405bf7a0e16b72adc73d1), [`3dd3dd4`](https://github.com/LTplus-AG/ifc-lite/commit/3dd3dd41c50f027b705b3a3b04c72f3aea66c0df), [`f5c96c5`](https://github.com/LTplus-AG/ifc-lite/commit/f5c96c581eebfcc627be96de0670c9540b61623f), [`cc8cfcf`](https://github.com/LTplus-AG/ifc-lite/commit/cc8cfcf426b02bd999aa37e0fa12ca2ff3ee18de), [`79503d3`](https://github.com/LTplus-AG/ifc-lite/commit/79503d3346c6c383c831b08ecaab94c6da13192d), [`20d27aa`](https://github.com/LTplus-AG/ifc-lite/commit/20d27aaae4ce1d00bccd8a5a8a4c8410cbe1ba39)]:
  - @ifc-lite/clash@1.8.0
  - @ifc-lite/wasm@4.7.0
  - @ifc-lite/create@2.1.1
  - @ifc-lite/export@2.9.3

## 0.24.2

### Patch Changes

- [#2599](https://github.com/LTplus-AG/ifc-lite/pull/2599) [`8324512`](https://github.com/LTplus-AG/ifc-lite/commit/8324512daee39a018056aa88a148f72791db89c4) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Distinguish "the clash matrix found nothing" from "the clash matrix had nothing to check".

  The built-in discipline matrix (`--matrix`) is shaped for MEP/HVAC/electrical/fire coordination: every preset's `selectorA` is one of those disciplines. Run it on a model with none of those element types — an infrastructure model, for instance — and every rule matches zero elements on the A side, so the matrix silently reports "0 clashes". That reads as "this model is clean" when it actually means no rule ever ran a real comparison.

  `ClashResult` now carries a `ruleCoverage` field (per-rule counts of matched elements on each side), and `@ifc-lite/clash` exports `classifyRuleCoverage`/`ruleHadNoMatch` to turn that into one of `clean` / `partial` / `no-match` / `unknown`. The CLI's `--matrix` (and any other rule set) prints a loud `WARNING` when no rule matched anything, and a shorter note when some rules did not, in both the human summary and the `--json` output (`ruleCoverageOutcome` + `ruleCoverage`); the viewer's clash panel shows the same warning in place of the "No clashes found 🎉" empty state. Zero clashes is never treated as an error — the CLI still exits 0 — this only makes the _kind_ of zero visible.

  The `no-match` warning's wording now depends on whether a real discipline matrix ran. `--matrix` runs many rules, so its "the matrix did NOT run" phrasing is accurate there. The default path (`ifc-lite clash <file> --a <selector> --b <selector>`, no `--matrix`) builds exactly one ad-hoc rule; when only one side's selector matches nothing (e.g. `--a IfcWall --b IfcRoof` on a model with no roofs), the _other_ side did match and no matrix was ever involved — the CLI now names the empty selector ("selector B (\"IfcRoof\") matched 0 elements") instead of claiming a matrix that never ran. The viewer's clash panel makes the same distinction for its own single-rule runs (`runAll`'s "Detect all clashes" and a one-off `runPreset`) versus a real multi-rule `runMatrix`.

  Out of scope: adding infrastructure-discipline presets to the built-in matrix. That's a product decision about what an infra clash matrix should contain, not something to bundle into a diagnostic fix.

- Updated dependencies [[`7f2d9cf`](https://github.com/LTplus-AG/ifc-lite/commit/7f2d9cf1fdcf8facd9bf3f1445ddf3c665206b76), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`85ae89d`](https://github.com/LTplus-AG/ifc-lite/commit/85ae89d915937be21dde174db6a123e883189be6), [`8324512`](https://github.com/LTplus-AG/ifc-lite/commit/8324512daee39a018056aa88a148f72791db89c4), [`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f), [`5cf117d`](https://github.com/LTplus-AG/ifc-lite/commit/5cf117d1eb16dba7f3e7be67114e26ce3ec44a8f), [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599), [`307693c`](https://github.com/LTplus-AG/ifc-lite/commit/307693c678d525ab007773f74e13a308bfe63b34), [`649aa0c`](https://github.com/LTplus-AG/ifc-lite/commit/649aa0ccbc4e67c233b9175a6a2f9c8e1ff310ec), [`2d87b39`](https://github.com/LTplus-AG/ifc-lite/commit/2d87b3919c0ca5afff03e205c5f598142bbc980d), [`5086c57`](https://github.com/LTplus-AG/ifc-lite/commit/5086c5729b6ae8ad967aafa91d96dfdb37327599), [`7cd8193`](https://github.com/LTplus-AG/ifc-lite/commit/7cd81939ed4acf9e93686d1d96dddcf7606fb59a)]:
  - @ifc-lite/clash@1.7.0
  - @ifc-lite/parser@4.1.0
  - @ifc-lite/wasm@4.6.0
  - @ifc-lite/geometry@3.8.3
  - @ifc-lite/diff@0.7.0
  - @ifc-lite/export@2.9.2
  - @ifc-lite/ids@1.15.47
  - @ifc-lite/sdk@2.1.2
  - @ifc-lite/ifcx@2.3.6
  - @ifc-lite/mcp@0.11.2
  - @ifc-lite/merge@0.4.2

## 0.24.1

### Patch Changes

- [#2571](https://github.com/LTplus-AG/ifc-lite/pull/2571) [`495cc38`](https://github.com/LTplus-AG/ifc-lite/commit/495cc388ea95f6e55aee76ea37bcf6d11c99558b) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Report it when `groupClashes({ by: 'cluster' })` consolidates nothing, instead of silently returning one group per clash.

  Measured on a real MEP model (self-clash among drainage `IfcFlowSegment`s, distribution-run contact points scattered several metres apart): cluster grouping at the default 1.5 m epsilon produced 15 groups from 18 clashes — barely different from no grouping at all. The default epsilon was investigated separately and deliberately kept: across 12 public models there is no defensible constant (raising it to 2.0 m collapses an unrelated structural model's 10 real clashes into one group), so this is not a tuning fix.

  Adds `isClusterGroupingIneffective(clashes, groups)` to `@ifc-lite/clash`: a narrow, exact check — true only when every clash landed in its own singleton group (`groups.length === clashes.length`, with more than one clash) — deliberately not a fuzzy "mostly ineffective" threshold, which would repeat the epsilon problem with a different undefensible constant.

  `ifc-lite clash --bcf ... --group cluster` now prints a stderr note when this fires, naming the other grouping modes (`rule`, `typePair`, `element`) rather than picking one — none of them is a reliable universal answer either: on the measured model, `--group element` produced _more_ groups than clashes (33 from 18), since it files each clash under both participating elements rather than merging along the run.

- Updated dependencies [[`495cc38`](https://github.com/LTplus-AG/ifc-lite/commit/495cc388ea95f6e55aee76ea37bcf6d11c99558b), [`081ed7e`](https://github.com/LTplus-AG/ifc-lite/commit/081ed7e7e38072ecb307c01c0512cd911be886a6)]:
  - @ifc-lite/clash@1.6.6

## 0.24.0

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

- [#2496](https://github.com/LTplus-AG/ifc-lite/pull/2496) [`97ed6ef`](https://github.com/LTplus-AG/ifc-lite/commit/97ed6ef3addb81de2bba175882be35760eb25bc9) Thanks [@louistrue](https://github.com/louistrue)! - Two ways a re-export wrote wrong data into the file a user keeps: a regenerated property set re-declared its neighbours' types ([#2482](https://github.com/LTplus-AG/ifc-lite/issues/2482)), and a source `IfcElementQuantity` was deleted with nothing written in its place ([#2487](https://github.com/LTplus-AG/ifc-lite/issues/2487)).

  **A regenerated property keeps the type its source line declared.** Editing one property regenerates the whole property set, so every other property in it is re-serialized too — and they were written from `PropertyValueType` alone, which is a shape and not a type. The extractor collapses `IFCLABEL` / `IFCTEXT` / `IFCIDENTIFIER` to `String` and every `…MEASURE` / `…RATIO` to `Real`, keeping the source token only in `Property.dataType`, which the generator never read. So one edit rewrote its untouched neighbours: `IFCTEXT('…')` and `IFCIDENTIFIER('A-01')` came back as `IFCLABEL`, and `IFCLENGTHMEASURE(2500.)` and `IFCAREAMEASURE(12.5)` came back as `IFCREAL` — on the numeric side the measure token IS the unit semantics, so the number stopped saying what it measures. A re-export that touches a property set now writes each property's own declared type back, under four gates: the token must name a member of the `IfcValue` SELECT (resolved from the schema registry, so all 106 IFC4 leaves qualify and a vendor token like `IFCACMEWIDGETCODE` does not — it falls back to `IFCLABEL`, lossy but valid, rather than putting a non-member in the slot); its EXPRESS base must agree with the effective value type (so a session that retyped the property with `setProperty(…, valueType)` wins, and a property nobody edited always agrees, since the extractor derived both from the same token); the value must be representable in that base (so an `IfcPropertyBoundedValue`'s measure `dataType` is not wrapped around the display string it is extracted as, and no `IFCLENGTHMEASURE(NaN)` is written where the old path wrote `$`); and the value must satisfy the declared type's own EXPRESS domain, since six `IfcValue` members are constrained defined types and `setProperty` performs no schema validation. Editing an `IFCPOSITIVELENGTHMEASURE(5.)` to `-1`, or an `IFCNORMALISEDRATIOMEASURE(0.5)` to `2`, therefore no longer re-declares the constrained type over a value that violates it; the property relaxes to the nearest unconstrained ancestor of the same measure family (`IFCLENGTHMEASURE(-1.)`, `IFCRATIOMEASURE(2.)`), which is schema-valid and still says what the number measures. Properties AUTHORED in the session are unaffected — they carry no `dataType` and are written from the type they were created with, exactly as before. `null` values are untouched too: a null is the extractor's reading of `IFCLOGICAL(.U.)` as much as of an absent value, and which it is belongs to the mapping table ([#2472](https://github.com/LTplus-AG/ifc-lite/issues/2472)), not here.

  **A quantity edit no longer deletes the source quantity set.** A full export withheld a source `IfcElementQuantity` — the container, its quantity atoms and the `IfcRelDefinesByProperties` attaching it — whenever the session's mutation history merely NAMED that set, and then regenerated it from `getQuantitiesForEntity`. Those two disagree whenever the overlay has no base under it, and it has none by default: properties fall back to the view's `baseTable` or its on-demand extractor, but base quantities have only `setQuantityExtractor`, which is opt-in with no diagnostic when it is missing. Two reachable shapes followed. Editing one quantity of a source set regenerated that set holding ONLY the edited quantity, and the siblings the file came with were withheld and never rewritten. Undoing a quantity creation (`setQuantity` then `removeQuantityMutation`, which is what Ctrl+Z runs) left the append-only `CREATE_QUANTITY` record still naming the set while the overlay had dropped it, so the source lines were withheld and nothing at all replaced them: the export of a file WITH the quantity set was byte-identical to an export of the file WITHOUT it, under `modifiedEntityCount: 1` and no warning. Fixed in two independent places. The exporter now supplies the missing base itself — it is handed the very store the view is an overlay on, so it installs a store-backed quantity extractor when, and only when, the view has none, which covers every caller including external embedders of the published API rather than the in-tree callers we happened to find. And the skip loop now withholds a source quantity set only when the generator actually wrote a replacement for that name, rather than on the strength of a name in the history; there is no quantity-set REMOVAL this could suppress, because `deletedQsets` has no public populator, so withholding without a replacement was always the bug. A view that resolves its own quantities (the viewer, MCP, the CLI headless backend) is untouched — its extractor is never overwritten, whether it was installed before the first export or after one, and both view methods are feature-probed so a partial or older view falls back instead of throwing mid-export.

  What a re-export now produces, precisely. A property set the session edited: every property that came from the file keeps its source `NominalValue` token instead of the shape-derived one, so the same file re-exported through an edited pset differs from before on those lines and only on those lines (a property with a vendor or unrecognized token, a bounded/enumerated/list/table property, and every authored property are byte-identical to before). A quantity set the session edited: the emitted `IfcElementQuantity` now carries the source set's other quantities alongside the edited one, where it used to carry the edited one alone; an edit that was undone leaves the quantity set in the file, either as the untouched source lines or as a regenerated set with the same values and fresh express ids and GlobalId, where the whole set used to disappear. Counts are unchanged in shape: an edit that regenerates a set still counts as one modification of its host.

  `MutablePropertyView` gains `hasQuantityBase()` (minor), which is how a consumer holding the base data tells "this entity has no quantities" apart from "this view cannot see them". `packages/cli`'s `mutate`, `gym` and `generate-spaces` now wire `setQuantityExtractor` alongside the property extractor they already wired, so their views report quantity sets whole and not only at export time.

- Updated dependencies [[`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd), [`d38e71f`](https://github.com/LTplus-AG/ifc-lite/commit/d38e71feb2778cc2e9a5ee333b4f01339600dc9e), [`7f7255a`](https://github.com/LTplus-AG/ifc-lite/commit/7f7255acb6ab5a6d34b2e0782215ab0dbb9462a9), [`63496ec`](https://github.com/LTplus-AG/ifc-lite/commit/63496ec0ae63c54c3bcbc5ecaec537877dc48831), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171), [`97ed6ef`](https://github.com/LTplus-AG/ifc-lite/commit/97ed6ef3addb81de2bba175882be35760eb25bc9), [`9311e3f`](https://github.com/LTplus-AG/ifc-lite/commit/9311e3f045754931035cbc8cdba50a1412163006), [`a8da187`](https://github.com/LTplus-AG/ifc-lite/commit/a8da187054ffb2992974e8592bbdd13a559ff8cd), [`8bddeca`](https://github.com/LTplus-AG/ifc-lite/commit/8bddeca78313c6a2575e46975471055982389f12), [`aae389a`](https://github.com/LTplus-AG/ifc-lite/commit/aae389a7a73441acdb30a277568e21e6490d1763), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`086e5dd`](https://github.com/LTplus-AG/ifc-lite/commit/086e5ddab3e72428fd262f0033598df5b714e328), [`1e3595e`](https://github.com/LTplus-AG/ifc-lite/commit/1e3595ec0b5599d892407065357b9f6284d62b17), [`7c686f9`](https://github.com/LTplus-AG/ifc-lite/commit/7c686f9ac39f78a707dc083c798b6ef3d255e171)]:
  - @ifc-lite/geometry@3.8.0
  - @ifc-lite/bcf@1.18.0
  - @ifc-lite/export@2.8.4
  - @ifc-lite/wasm@4.4.0
  - @ifc-lite/sdk@2.1.0
  - @ifc-lite/mutations@1.25.0
  - @ifc-lite/sandbox@2.2.0
  - @ifc-lite/data@3.2.3
  - @ifc-lite/parser@4.0.1
  - @ifc-lite/ids@1.15.43

## 0.23.1

### Patch Changes

- [#2298](https://github.com/LTplus-AG/ifc-lite/pull/2298) [`d46c9fb`](https://github.com/LTplus-AG/ifc-lite/commit/d46c9fb430a429ba632f18eecd5cc86d99a54d08) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Reject a non-numeric, negative, fractional, or whitespace-only `--limit` on `ifc-lite export`, `query` (with and without `--where`, and every `--group-by` combination) and `eval` instead of silently returning the wrong result.

  `--limit` was parsed ad hoc at each call site. Some (the `export` and `query --where` slicing paths) did `parseInt(limit, 10)` straight into `Array.prototype.slice(0, n)` — a garbage value parses to `NaN`, and `slice(0, NaN)` silently returns an empty array, so the command "succeeded" (exit 0) with a header-only payload or zero rows even though matching entities existed. Others (`query`'s plain and `--group-by` paths) did `limit ? parseInt(limit, 10) : undefined`, which is truthy for any non-empty garbage string; the resulting `NaN` reached the SDK's `QueryBuilder.limit()`, whose descriptor was only honoured under a bare `descriptor.limit > 0` check in the headless backend — so there a garbage `--limit` was silently _ignored_ instead, returning every match. Both shapes are now closed: every `--limit`-consuming branch in `query`/`eval`/`export` shares one `validateLimit()` check (in `output.ts`, now also rejecting a blank/whitespace-only value that `Number('   ')` would otherwise coerce to a silently-accepted `0`), and the headless backend's `descriptor.limit`/`descriptor.offset` guard now rejects non-finite or negative values instead of quietly dropping them — closing the same gap for any other caller (e.g. `@ifc-lite/mcp`) that builds a query descriptor directly. `--limit 0` remains a deliberate, valid empty result throughout.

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

- Updated dependencies [[`1843d9f`](https://github.com/LTplus-AG/ifc-lite/commit/1843d9f13a7a10183f780ae0a1df9dd225938e73), [`8b09cfd`](https://github.com/LTplus-AG/ifc-lite/commit/8b09cfdadafaea9806e79b73deb9119ea66b5aa4), [`160bf1f`](https://github.com/LTplus-AG/ifc-lite/commit/160bf1fda7ad5f2c7921b833982a53acd1ee79ad), [`5dd1d18`](https://github.com/LTplus-AG/ifc-lite/commit/5dd1d181437bf0d1d357f3c5505049f802beb2cf), [`6635ddf`](https://github.com/LTplus-AG/ifc-lite/commit/6635ddfa91911b0fbc489452c02cf19e232201c3), [`6f5566f`](https://github.com/LTplus-AG/ifc-lite/commit/6f5566fa761f25a02818a750351b0b0db785ef9b), [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d), [`d260a35`](https://github.com/LTplus-AG/ifc-lite/commit/d260a35669e379e5f465861294391c95ee48cb3d), [`d75786f`](https://github.com/LTplus-AG/ifc-lite/commit/d75786f631047d234f204289426f708f0be8674b), [`51cd3ab`](https://github.com/LTplus-AG/ifc-lite/commit/51cd3ab46c7f9d40588e319e7b2c24ce66e99c29), [`e20c520`](https://github.com/LTplus-AG/ifc-lite/commit/e20c520b0c898ecd3c418e338e3684d6f9f39fed), [`79781f5`](https://github.com/LTplus-AG/ifc-lite/commit/79781f57c50bbc9641516a42d0de53e5b9d89932), [`403f448`](https://github.com/LTplus-AG/ifc-lite/commit/403f4485c21b9928f16566fa482c170f230852b0), [`58fbc63`](https://github.com/LTplus-AG/ifc-lite/commit/58fbc634994742c79375830c1983508752fd78e9), [`a220406`](https://github.com/LTplus-AG/ifc-lite/commit/a2204062ba1fc555e4529896cbc82efccc7a5146), [`c866bee`](https://github.com/LTplus-AG/ifc-lite/commit/c866bee62a7d6e40b15a7de63948354cbbe049a7), [`262b9df`](https://github.com/LTplus-AG/ifc-lite/commit/262b9df485e4bfd3760f73c30d93bb518e599b72), [`d27d043`](https://github.com/LTplus-AG/ifc-lite/commit/d27d043c62a0243ac95c4b25d7262e96622f3e3e), [`4565cf3`](https://github.com/LTplus-AG/ifc-lite/commit/4565cf3bf8e04a289cf066a8858ded7c972c1c21), [`15f3c23`](https://github.com/LTplus-AG/ifc-lite/commit/15f3c23a417d3af29a0a8302ce68173b016c6369), [`2e16736`](https://github.com/LTplus-AG/ifc-lite/commit/2e167367037fa3b5d1d2d5d26dd4fb7ac169e2f5), [`710fd83`](https://github.com/LTplus-AG/ifc-lite/commit/710fd83638b51b2e4744a1ac364827a27dc0fc73), [`d9490e6`](https://github.com/LTplus-AG/ifc-lite/commit/d9490e6e2ecacb65aea42fcaef73fd292a4c3095), [`55f7591`](https://github.com/LTplus-AG/ifc-lite/commit/55f759154421bd002d0bdc171e82aa93b574470d), [`d89960a`](https://github.com/LTplus-AG/ifc-lite/commit/d89960aaab08387fbd2307c0f238bd112c684933), [`f67c622`](https://github.com/LTplus-AG/ifc-lite/commit/f67c622147ea51f2b04b93a7b7a9b485160b3e9c), [`33f11a8`](https://github.com/LTplus-AG/ifc-lite/commit/33f11a82d34b622c9d6d2c417e9fb38a7ace816e), [`8751ba4`](https://github.com/LTplus-AG/ifc-lite/commit/8751ba41dc4d1893530b0f1db6ad0f8fa0d5d3fd), [`deb54d3`](https://github.com/LTplus-AG/ifc-lite/commit/deb54d3ff75f35c3c9206c8ea9a1e875426352c6), [`51ec81b`](https://github.com/LTplus-AG/ifc-lite/commit/51ec81b125532cd0efe4f004c7ab01f4efe55cb8), [`35e37ac`](https://github.com/LTplus-AG/ifc-lite/commit/35e37ac99ab444773bfec669cfc5cf3937443942), [`dae94e2`](https://github.com/LTplus-AG/ifc-lite/commit/dae94e23f7514945ca60f7074f50f196a90dfc5d), [`b57f04c`](https://github.com/LTplus-AG/ifc-lite/commit/b57f04c45082bad7269e7f103f361b0947435cc4), [`c777cad`](https://github.com/LTplus-AG/ifc-lite/commit/c777cadde939b4bc84b08bc0366d54d34601d66c), [`8d1972d`](https://github.com/LTplus-AG/ifc-lite/commit/8d1972d059fe5e8725fffbf661cc56bb6a23767b), [`6d52ca3`](https://github.com/LTplus-AG/ifc-lite/commit/6d52ca369fa7cece428a15bedd69ae1d933b888f), [`07d5309`](https://github.com/LTplus-AG/ifc-lite/commit/07d53098b7e9099152300e705d8a41430831f81c), [`958aef1`](https://github.com/LTplus-AG/ifc-lite/commit/958aef125743682da75c3da7b41991abd9d36d32), [`de7bd04`](https://github.com/LTplus-AG/ifc-lite/commit/de7bd04619a43a32900b188e0507b95e7542d8c8), [`09d67c7`](https://github.com/LTplus-AG/ifc-lite/commit/09d67c780bf68f58dec3f77920927857c752f8da), [`72bf949`](https://github.com/LTplus-AG/ifc-lite/commit/72bf949bd3a58dfb460c2c445e546d930a248e02), [`5d763d6`](https://github.com/LTplus-AG/ifc-lite/commit/5d763d6bde10c0232cbf28e7d8e4e956ebaf4ff1), [`0671811`](https://github.com/LTplus-AG/ifc-lite/commit/0671811856888b8b930d3068166cff286a21a8c2), [`a803c35`](https://github.com/LTplus-AG/ifc-lite/commit/a803c3599d777669341b69309e7dab20cdf16db0)]:
  - @ifc-lite/bcf@1.17.0
  - @ifc-lite/viewer-core@0.2.12
  - @ifc-lite/create@2.0.2
  - @ifc-lite/merge@0.4.1
  - @ifc-lite/export@2.8.3
  - @ifc-lite/query@1.14.16
  - @ifc-lite/data@3.2.2
  - @ifc-lite/mcp@0.11.1
  - @ifc-lite/ids@1.15.42
  - @ifc-lite/ifcx@2.3.4
  - @ifc-lite/parser@4.0.0
  - @ifc-lite/mutations@1.24.2
  - @ifc-lite/geometry@3.7.1
  - @ifc-lite/sandbox@2.1.0
  - @ifc-lite/clash@1.6.5
  - @ifc-lite/sdk@2.0.3

## 0.23.0

### Minor Changes

- [#2052](https://github.com/LTplus-AG/ifc-lite/pull/2052) [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9) Thanks [@louistrue](https://github.com/louistrue)! - Add OpenUSD ASCII (`.usda`) export — a real Z-up USD stage, distinct from the existing IFCX (USD-flavored JSON) export.

  The stage mirrors the IFC spatial hierarchy as `Xform` prims with `UsdGeomMesh` geometry, `UsdPreviewSurface` materials, and IFC metadata (`ifc:class`, `ifc:GlobalId`, property/quantity sets) as custom attributes; it opens in usdview / Blender / Omniverse. Geometry outside the spatial tree (opening elements, type-product meshes) is placed under a synthetic `Unassigned` prim rather than dropped, and each mesh carries its placement as a `double3 xformOp:translate` so georeferenced models keep full precision.

  - `@ifc-lite/geometry`: `GeometryProcessor.exportUsd(bytes)` (and `IfcLiteBridge.exportUsd`) returning the `.usda` bytes.
  - `@ifc-lite/cli`: `ifc-lite export --format usd` (whole-model; entity filters do not apply).
  - `@ifc-lite/mcp`: the `export_usd` tool.

### Patch Changes

- [#2128](https://github.com/LTplus-AG/ifc-lite/pull/2128) [`87f7dd5`](https://github.com/LTplus-AG/ifc-lite/commit/87f7dd5dd50d882be12793eb6c4f4a89bd20215d) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Free the WASM geometry handle `ifc-lite clash` allocates for meshing ([#1959](https://github.com/LTplus-AG/ifc-lite/issues/1959)).

  `clash.ts` lazily creates a module-scoped `sharedProcessor` (`getProcessor()`) the first time a run needs to mesh a model, and reuses it for every subsequent mesh within the same process. It was never disposed on any exit path — success, a thrown clash/BCF error, or an early return — leaking the handle for the life of the process. Low real-world impact (the CLI is a one-shot process, so the OS reclaims the WASM memory on exit either way), but it violates the deterministic-disposal rule the audit in [#1959](https://github.com/LTplus-AG/ifc-lite/issues/1959) is checking, so it is fixed to the same shape as the rest of that sweep: the whole run now sits inside `try { … } finally { sharedProcessor?.dispose(); sharedProcessor = undefined; }`, so a subsequent `clashCommand` call in the same process (e.g. a long-lived host embedding the CLI's command functions) starts from a fresh handle instead of accumulating one per call.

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

- Updated dependencies [[`2c47277`](https://github.com/LTplus-AG/ifc-lite/commit/2c47277ee6dfbd9779eb4948d1f2e7b0ea61d00e), [`5371d7d`](https://github.com/LTplus-AG/ifc-lite/commit/5371d7def2671f6568c838879b8be058bb6247c9), [`bdeb80d`](https://github.com/LTplus-AG/ifc-lite/commit/bdeb80d79443d89027a4d96879116e99dcc989a4), [`b3742d9`](https://github.com/LTplus-AG/ifc-lite/commit/b3742d9d29c3adfcbf67f573c62194547d7d172d), [`803005f`](https://github.com/LTplus-AG/ifc-lite/commit/803005f1c8d976350111c2f52a6b41b584393ca6), [`07c0b4c`](https://github.com/LTplus-AG/ifc-lite/commit/07c0b4cc5a0b5617ed6ad300639e5c52ce225d44), [`4c739be`](https://github.com/LTplus-AG/ifc-lite/commit/4c739be2aba74ad6868b6dca51dad441c6fa9903), [`d85ef9b`](https://github.com/LTplus-AG/ifc-lite/commit/d85ef9bb725843f682463496e7a8f2d2ab9b83f1), [`f493930`](https://github.com/LTplus-AG/ifc-lite/commit/f4939309aed136979bd5cc1f95a25c2a0ebe779f), [`befc108`](https://github.com/LTplus-AG/ifc-lite/commit/befc1083e377315231006352cb3fe95949e92b47), [`6722e08`](https://github.com/LTplus-AG/ifc-lite/commit/6722e08b76c4cd89d8e7e1bbd06c768a36ae93ac), [`6cbf69a`](https://github.com/LTplus-AG/ifc-lite/commit/6cbf69acb2163ab671c41df36878f4d4e490e244), [`0ceb99a`](https://github.com/LTplus-AG/ifc-lite/commit/0ceb99a36125a2dfc8775e762d9f4f9ddb69d733), [`996f50f`](https://github.com/LTplus-AG/ifc-lite/commit/996f50f6749182f3eb3465bd390ce75fe68e549c), [`5befec5`](https://github.com/LTplus-AG/ifc-lite/commit/5befec5b6b73d2293f058b3c010c8553429f6178), [`1dade49`](https://github.com/LTplus-AG/ifc-lite/commit/1dade49f39833b1d95eb8c5b78297f77bbddca15), [`9b53852`](https://github.com/LTplus-AG/ifc-lite/commit/9b53852464b1329733cd954754923b16abf9060d), [`b47928f`](https://github.com/LTplus-AG/ifc-lite/commit/b47928f9c684413a8762330320c6ebaf02ffbbeb), [`d1d82aa`](https://github.com/LTplus-AG/ifc-lite/commit/d1d82aae99386505917a68551f033299ed8b4924), [`1303515`](https://github.com/LTplus-AG/ifc-lite/commit/1303515b8aa87cd6e8215ecf88fdf5a406b545d8), [`e03d879`](https://github.com/LTplus-AG/ifc-lite/commit/e03d879a96ba9a5818a7264d713237833e201ba3), [`a2787fa`](https://github.com/LTplus-AG/ifc-lite/commit/a2787fab292e50d60ed0081fd3d458e7555c5cb2), [`3c2ffa6`](https://github.com/LTplus-AG/ifc-lite/commit/3c2ffa6a1bd0a04d3d73e2ea7c0fb1a2233599a9), [`d44b6c1`](https://github.com/LTplus-AG/ifc-lite/commit/d44b6c1710ee86596e96e0204785d2bf7c0940a9)]:
  - @ifc-lite/geometry@3.7.0
  - @ifc-lite/export@2.8.2
  - @ifc-lite/mcp@0.11.0
  - @ifc-lite/mutations@1.24.1
  - @ifc-lite/wasm@4.3.1
  - @ifc-lite/data@3.2.1
  - @ifc-lite/create@2.0.1
  - @ifc-lite/extensions@0.4.1
  - @ifc-lite/sdk@2.0.2
  - @ifc-lite/sandbox@2.0.1
  - @ifc-lite/parser@3.15.1
  - @ifc-lite/ifcx@2.3.3
  - @ifc-lite/ids@1.15.41

## 0.22.0

### Minor Changes

- [#2001](https://github.com/LTplus-AG/ifc-lite/pull/2001) [`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158) Thanks [@louistrue](https://github.com/louistrue)! - **diff**: `ifc-lite diff --by-entity` now compares the same entities as `--by-content` — every `IfcObjectDefinition`, decided from the schema inheritance chain — instead of asking every row of the entity index for a GlobalId (issue [#1891](https://github.com/LTplus-AG/ifc-lite/issues/1891)).

  **The reported numbers change, on every model.** `Common`, `Added` and `Removed` are now counts of objects, so they get much smaller: on the bundled sample models the key set goes 132 → 40 (`building-architecture.ifc`), 133 → 40 (`-rev-b`), 232 → 96 (`infra-bridge.ifc`) and 39 → 12 (`hello-wall.ifc`); on a 209k-entity model it goes 41,100 → 3,780. What left the count is entities whose identity was never their own:

  - **Relationships and property sets.** An `IfcRelDefinesByProperties` is identified by its endpoints, and a property set's contents already travel with the element that owns it, so counting them reported every edited property twice and turned a re-GUIDed relationship into churn. They are the large majority of the old key set — 14,701 `IfcRelDefinesByProperties` and 14,432 `IfcPropertySet` on the 209k model alone — and the churn is not hypothetical: on a real re-export pair the flag reported 183 added and 179 removed entities where **every single one** was a property set or a relationship the exporter had re-GUIDed. It now reports 118 common, 0 added, 0 removed, which is what happened.
  - **Entities keyed by their Name.** The columnar parser fills its GlobalId column positionally, and slot 0 of an `IfcMaterial`, `IfcSurfaceStyle`, `IfcClassification` or `IfcProjectedCRS` is a _Name_. Those entities were compared under that name — and two of them sharing a name collided into one key, so they were compared as a single entity. Every sample model had collisions: 8 (`building-architecture.ifc`), 9 (`-rev-b`), 7 (`infra-bridge.ifc`), 4 (`hello-wall.ifc`), and 12 on the 209k model.

  The chain is read across every bundled schema (IFC2X3 + IFC4 + IFC4X3), not from the parser's IFC4 codegen pin, which matters most on IFC2X3. IFC4 dropped 23 `IfcObjectDefinition` classes that IFC2X3 files still carry — `IfcMove`, `IfcOrderAction`, `IfcScheduleTimeControl`, `IfcSpaceProgram`, `IfcServiceLife`, `IfcTimeSeriesSchedule`, … — and the pin alone has nothing to say about any of them: the ones the parser's entity table does not hold would have gone uncompared even though their STEP records carry a GlobalId, and the IFC2X3-only _resource_ classes it does hold (an `IfcSymbolStyle`, taken in because the name ends in `STYLE`) would still have been keyed on the Name in slot 0. The bundled sample models are unaffected — 132 → 40, 133 → 40, 232 → 96 and 39 → 12 as above, and 118 common / 0 added / 0 removed on the re-export pair.

  Two smaller consequences. A vendor-specific `IfcRoot` subtype that no IFC schema declares is no longer compared unless its class name ends in `Type`: with no inheritance chain there is nothing to prove it is an object rather than a resource, and guessing would mean reading a STEP record for every row of every unrecognised type in the file. And the flag is much cheaper — the old walk re-read 205,435 STEP records on that 209k-entity model to ask each one for a GlobalId; classifying once per type dismisses the geometry buckets without touching a row.

  If you were reading the added/removed counts as a proxy for "a property set appeared", that signal moved rather than vanished: the same command's type-difference table still reports `IfcPropertySet` and `IfcRel…` count deltas, and `--by-content` reports an edited property as a change to the element that owns it.

  `--by-content`, the type-count output, and the JSON shape are unchanged.

- [#1992](https://github.com/LTplus-AG/ifc-lite/pull/1992) [`dc000cf`](https://github.com/LTplus-AG/ifc-lite/commit/dc000cff25a647d2a224f34a063f84b3d2d84ca8) Thanks [@louistrue](https://github.com/louistrue)! - **diff**: content matching can now produce and consume an **identity map**, so an accepted match from one comparison feeds the next and re-GUIDed elements stop reappearing as churn on every run (issue [#1891](https://github.com/LTplus-AG/ifc-lite/issues/1891)).

  - `identityMapFromContentMatches(diff.contentMatches)` derives `{ base, here, reason }` claims — the same vocabulary a published layer carries in its provenance manifest `identity_map`. Claims are minted only from matches the engine committed to (a 1:1 `renamed`, `moved`, or `reshaped`). `ambiguous`, `duplicated`, and `deduplicated` groups mint nothing, and neither does an N:N `renamed` group: every bijection there is observationally identical, so picking one would write a coin flip down as fact. `reason` records the evidence (`content-match:renamed`) rather than a bare `"derived"`.
  - `DiffOptions.keyAliases` (head key → base key) replays accepted claims as key normalization _before_ the key-based pass indexes anything, so an aliased pair is classified by key and never reaches the content pass. `DiffEntry.key` becomes the base key while the head entity keeps its own key on `entry.head.key` — nothing in either file is rewritten. A stale alias, an alias onto a key another live head entity holds, or two aliases claiming one base key are all dropped, degrading to the un-aliased result rather than throwing or fabricating an entry; `ModelDiff.appliedKeyAliases` echoes back what took effect.
  - A JSON sidecar (`createIdentityMapSidecar`, `serializeIdentityMapSidecar`, `parseIdentityMapSidecar`, `validateIdentityMapSidecar`, `identityMapSidecarMismatches`, `keyAliasesFromSidecar`) carries claims for plain-file workflows, pinning the content digest of **both** revisions they were verified against. A floating rename list says nothing about which two files a human reviewed; the pin is how a consumer refuses one replayed against the wrong pair. A document that claims two different `base` identities for one `here` key is refused outright, alongside an unknown version and a malformed entry: it is self-contradictory against _every_ pair of files, so applying either claim would be picking an arbitrary winner and writing it back out as if it had been reviewed.

  Purely additive: omitting `keyAliases` leaves existing callers byte-identical.

  **cli**: `ifc-lite diff` gains `--by-content`, `--identity-out <file>`, and `--identity-in <file>`. `--by-content` routes the two files through the real `@ifc-lite/diff` engine with content-keyed matching, so a from-scratch re-export stops reading as "everything was deleted and re-added"; the identity flags write and replay the sidecar. `--identity-out` is reproducible: identical inputs write byte-identical output, so a checked-in sidecar produces an empty git diff when nothing changed. The path compares **data only** — the Node CLI has no geometry pipeline, so it passes `scope: 'data'` rather than pretending to see shape changes. The default behaviour of `ifc-lite diff` (type counts, `--by-entity`) is unchanged.

  `--identity-out` refuses to run when it names either input model, comparing the resolved paths and — when the target already exists — the actual file behind them, so a symlink, a hard link or a case-insensitive filesystem cannot let a JSON sidecar land on top of an IFC file. An unreadable input model is reported with its path and the underlying error instead of raising a bare `ENOENT`, and the command now requires exactly two positional paths rather than quietly diffing the first two of three.

  `--by-content` compares every `IfcObjectDefinition`, decided from the schema registry's inheritance chain rather than from whether the columnar parser kept the entity in its `EntityTable`. Two consequences: non-product `IfcObject`s — `IfcTask`, `IfcActor`, `IfcWorkPlan`, construction resources — are compared for the first time (the table does not hold them, so they reported an empty GlobalId and dropped out silently), and resource entities that are not `IfcRoot` at all stop being compared under a false key. The parser fills the table's GlobalId column positionally, so an `IfcMaterial`, `IfcSurfaceStyle`, `IfcClassification` or `IfcProjectedCRS` was entering the comparison keyed on its _Name_ — which on the bundled sample models meant 7–9 colliding keys per file, a material and a surface style of the same name landing on one entry. `IfcRelationship` and `IfcPropertyDefinition` stay out, now by rule rather than by accident.

- [#2033](https://github.com/LTplus-AG/ifc-lite/pull/2033) [`2716893`](https://github.com/LTplus-AG/ifc-lite/commit/2716893ac9d825fc529f3fd8164d9a6f766e87f8) Thanks [@louistrue](https://github.com/louistrue)! - **diff**: `buildDataFingerprint` and `buildComponentFingerprints` now hash a new optional `DataFingerprintInput.tag`, and it belongs to **type objects only**. A type object carries no geometry hash, so its data fingerprint is the whole of the evidence a content match has about it — and same-named types are ordinary: the Duplex sample has eight `IfcFurnitureType` entities all named `800 mm`, identical in every other hashed attribute and separable only by `Tag`. They shared one content bucket and `matchUnpairedByContent` correctly abstained on all eight. Measured on the content-matching fixture (`scripts/xmatch`), recall on geometry-less objects went from 0.468 to 1 on Duplex, 0.680 to 0.880 on AC20-FZK-Haus and 0.718 to 0.768 on a Revit export, with precision staying at 1.000 and zero false pairs throughout.

  Supply `tag` for an `IfcTypeObject` subtype and **not** for an occurrence — that is what the CLI, MCP and viewer adapters do, deciding it from the cross-schema inheritance chain. `IfcElement.Tag` is the authoring tool's own element id (Revit writes its `ElementId`), so two tools exporting one design disagree on it for every element; since `dataHash` is the content bucket key, hashing it on occurrences would break exactly the re-export matching this pass exists for. Re-tagging a type does not move the fingerprint of any element assigned to it: type assignments still project the assigned type's name and IFC class only.

  **Every cached fingerprint is invalidated.** `buildDataFingerprint` and `buildComponentFingerprints` (its `attr:core` sub-hash) return different strings for the same input than they did before, whether or not you supply a `tag` — the projection now always carries a `Tag` field. Nothing in this repo persists these values, and base and head are always fingerprinted by the same build, so a normal diff, merge or compare is unaffected. Any caller that has stored fingerprints across sessions must recompute them; comparing a pre-upgrade hash with a post-upgrade one reports everything as changed. Stored identity-map sidecars are not affected: they carry GlobalId aliases and model digests, no fingerprint values.

  **cli**: `ifc-lite diff --by-content` now tells two same-named type objects apart when they differ only in `Tag`, so a re-export whose furniture, door and window _types_ share a name no longer reports them as an unresolved ambiguous group. On the Duplex sample the command abstained on 25 of 47 geometry-less objects and now pairs all 47. Two consequences to expect: pairs you previously had to resolve by hand are now reported as `renamed`, and a type object whose `Tag` genuinely changed between the two files now reports as added and deleted rather than matched, because its content really did change. An ordinary element's `Tag` is still not compared, so nothing about occurrence matching moves. Fingerprints from this version do not compare against fingerprints from an older one; replaying an existing identity-map sidecar is unaffected, since a sidecar stores GlobalIds rather than hashes.

  The lookup also spans every bundled schema, so `Tag` is now found on IFC4X3-only type objects (`IfcRailType`, `IfcTrackElementType`, `IfcSignalType`, …). Routed through the IFC4 codegen pin it silently found nothing on those classes, which meant infrastructure models got none of the benefit above while IFC2X3 and IFC4 models got all of it.

  **mcp**: the same change to `model_diff` with `by_content: true`, from the same adapter — same-named type objects are separated by `Tag`, so an agent gets `renamed` pairs where it used to get an ambiguous group it could not act on, including on IFC4X3 infrastructure classes. `entity_set_attribute` on `Tag` now moves the fingerprint of a queued-edit **type object** (and only a type object), so `model_diff` reflects that edit instead of ignoring it. Hash values differ from previous versions, so anything an agent stored and compares across an upgrade must be recomputed.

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

- [#2014](https://github.com/LTplus-AG/ifc-lite/pull/2014) [`678e90d`](https://github.com/LTplus-AG/ifc-lite/commit/678e90d93e97d2b9ec3c8de9f2713e83361cab18) Thanks [@louistrue](https://github.com/louistrue)! - **validate**: the GlobalId-uniqueness rule now covers every `IfcRoot` subtype in the file, not only the ones the IFC4 codegen pin carries (issue [#2003](https://github.com/LTplus-AG/ifc-lite/issues/2003)).

  The rule skips any type whose inheritance chain does not reach `IfcRoot`, and it read that chain from `getInheritanceChainForEntity`, which is generated from IFC4_ADD2_TC1 and answers an **empty** chain for any class that pin does not carry. Empty means no `IfcRoot`, so those types were skipped — 39 IFC2X3 classes (`IfcScheduleTimeControl`, `IfcSpaceProgram`, `IfcServiceLife`, `IfcMove`, `IfcOrderAction`, `IfcTimeSeriesSchedule`, `IfcConditionCriterion`, …), 80 IFC4X3 ones (`IfcCourse`, `IfcBorehole`, `IfcEarthworksCut`, …) and 4 post-ADD2 IFC4 ones (`IfcAlignment`, `IfcReferent`, `IfcPositioningElement`, `IfcLinearPositioningElement`).

  Nothing in the output said so. A file whose only duplicate GlobalId sat on one of those classes was reported as having none, which is worse than an error: the user got a pass the file did not earn. The chain now comes from `getInheritanceChainAcrossSchemas`, the same union walk (IFC2X3 + IFC4 + IFC4X3) the columnar parser has always used, so `validate` can report duplicates on those files that it previously missed — and the reported count on an affected file goes up.

  Over all 776 classes the pin does carry, the two lookups agree on every `IfcRoot` / `IfcObjectDefinition` verdict and on the leaf's own name, so **no IFC4 file changes behaviour**. Entities that are not `IfcRoot` subtypes stay excluded, which is what stops two same-named `IfcMaterial`s from being reported as a duplicate: the columnar parser fills its GlobalId column positionally and slot 0 of a resource record is a Name.

### Patch Changes

- [#2014](https://github.com/LTplus-AG/ifc-lite/pull/2014) [`678e90d`](https://github.com/LTplus-AG/ifc-lite/commit/678e90d93e97d2b9ec3c8de9f2713e83361cab18) Thanks [@louistrue](https://github.com/louistrue)! - **headless backend**: give the SDK backend's `MutablePropertyView` the parser's on-demand property and quantity extractors as its base (issue [#2004](https://github.com/LTplus-AG/ifc-lite/issues/2004)).

  The view was built on `store.properties`, which the columnar parser leaves empty because it serves properties on demand. Without the extractors the overlay's only source is the overlay itself, so `getForEntity(id)` answers with the one edited property set and nothing else — and `StepExporter` re-emits exactly that for every entity with a property mutation while skipping the original records. Editing one property would drop every sibling property in that set on save.

  No path through this backend reaches that today: its `bim.mutate` adapter is a no-op, `bim.store` exposes no property mutation, and `bim.spaces.generate` only writes property and quantity sets onto entities it creates in the same pass, which have no base to lose. This is the same wiring the MCP backend ([#2000](https://github.com/LTplus-AG/ifc-lite/issues/2000)) and the viewer's `configureMutationView` already have, closing the gap before something reaches it.

- [#2024](https://github.com/LTplus-AG/ifc-lite/pull/2024) [`63905dc`](https://github.com/LTplus-AG/ifc-lite/commit/63905dc3993ad227500a0f68c406276c909eb6f5) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fixed the remaining `GeometryProcessor` WASM handle leaks tracked in issue [#1959](https://github.com/LTplus-AG/ifc-lite/issues/1959), beyond the viewer P0 sites fixed separately. Each site now frees its handle in a `try/finally` covering every early-return and throw path, not just the happy path:

  - `@ifc-lite/mcp`: `clash_check` / `clash_matrix`'s model meshing (long-lived MCP server process, one handle per never-before-clashed model).
  - `@ifc-lite/export`: `generateLod1`'s primary and fallback processors, including the forced-meshing-failure fallback path.
  - `@ifc-lite/cli`: `diagnose-geometry`, `extract-entities --detect`, and `gym`'s lazily-created clash-channel processor — all reachable more than once per process from a long-lived host (a test harness, a REPL session) even though each is a one-shot CLI command in normal use.
  - `create-ifc-lite`: the generated React + WebGPU template's mount effect now disposes its `GeometryProcessor` on both the mid-init cancellation path and on unmount, so scaffolded projects don't inherit the leak.

  `apps/viewer/src/hooks/useIfcLoader.ts` is intentionally untouched: its processor's WASM handle is shared with `IfcParser.parseColumnar` via `getApi()`, and disposal there needs a design decision (owned-and-reused vs. freed-per-call) that has not been made yet.

- Updated dependencies [[`59792cc`](https://github.com/LTplus-AG/ifc-lite/commit/59792cc7d15bba68708a88475861f499f7b15647), [`40e9c59`](https://github.com/LTplus-AG/ifc-lite/commit/40e9c5931fab27b0de05655e08804562dd794389), [`af869bd`](https://github.com/LTplus-AG/ifc-lite/commit/af869bd6c8133d8d13c9d62edecf04c37baa0245), [`d42fbf1`](https://github.com/LTplus-AG/ifc-lite/commit/d42fbf1c7a4abed637b7e80e28cbed69088bc943), [`e651699`](https://github.com/LTplus-AG/ifc-lite/commit/e651699180b791b95cbd721ad66d5f38e03eca2b), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`63905dc`](https://github.com/LTplus-AG/ifc-lite/commit/63905dc3993ad227500a0f68c406276c909eb6f5), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`0adb741`](https://github.com/LTplus-AG/ifc-lite/commit/0adb7413b869c9d50bdcdae5c00a730d17c2823f), [`263c3ef`](https://github.com/LTplus-AG/ifc-lite/commit/263c3efba5baf503f192700ba7f70ce08a1dafc8), [`e4782e8`](https://github.com/LTplus-AG/ifc-lite/commit/e4782e8362c0899d0df1070d5eafb70ef18481b6), [`a2ca053`](https://github.com/LTplus-AG/ifc-lite/commit/a2ca0535c14cd1bf9d55713584766dff55430158), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`c868444`](https://github.com/LTplus-AG/ifc-lite/commit/c868444e94348a34cbea2b130968a6c7affc474e), [`084c32c`](https://github.com/LTplus-AG/ifc-lite/commit/084c32c26c82dedb32ef62d38fc60c4965c741e1), [`678e90d`](https://github.com/LTplus-AG/ifc-lite/commit/678e90d93e97d2b9ec3c8de9f2713e83361cab18), [`678e90d`](https://github.com/LTplus-AG/ifc-lite/commit/678e90d93e97d2b9ec3c8de9f2713e83361cab18), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841), [`a8e58a2`](https://github.com/LTplus-AG/ifc-lite/commit/a8e58a2b5e75db8388835c77b2688240667f68ab), [`a5cc568`](https://github.com/LTplus-AG/ifc-lite/commit/a5cc568a642d7dd8d17f1ed7858844f9289bc841), [`dc000cf`](https://github.com/LTplus-AG/ifc-lite/commit/dc000cff25a647d2a224f34a063f84b3d2d84ca8), [`e4d2db5`](https://github.com/LTplus-AG/ifc-lite/commit/e4d2db5f11798e3ec78f45249139d69aa1e65275), [`2716893`](https://github.com/LTplus-AG/ifc-lite/commit/2716893ac9d825fc529f3fd8164d9a6f766e87f8), [`620f4d2`](https://github.com/LTplus-AG/ifc-lite/commit/620f4d2100b397d33d2e61440950b7a31660dbb8), [`7261f1a`](https://github.com/LTplus-AG/ifc-lite/commit/7261f1a6a8595350d3ec400212e293a8924d57bf), [`8967a03`](https://github.com/LTplus-AG/ifc-lite/commit/8967a033704a7edbb03140291df7a8536d3dd892), [`8f139a8`](https://github.com/LTplus-AG/ifc-lite/commit/8f139a8ef44235b68c2f97c032419fa586111b62), [`ed63063`](https://github.com/LTplus-AG/ifc-lite/commit/ed63063c952bd1804ce83922da80635f03c77193)]:
  - @ifc-lite/wasm@4.3.0
  - @ifc-lite/diff@0.6.0
  - @ifc-lite/export@2.8.0
  - @ifc-lite/mcp@0.10.0
  - @ifc-lite/geometry@3.6.0
  - @ifc-lite/parser@3.13.0
  - @ifc-lite/data@3.2.0
  - @ifc-lite/mutations@1.23.0
  - @ifc-lite/sdk@2.0.0
  - @ifc-lite/create@2.0.0
  - @ifc-lite/sandbox@2.0.0
  - @ifc-lite/merge@0.4.0
  - @ifc-lite/ids@1.15.38
  - @ifc-lite/viewer-core@0.2.11

## 0.21.1

### Patch Changes

- [#1956](https://github.com/LTplus-AG/ifc-lite/pull/1956) [`56d6aa9`](https://github.com/LTplus-AG/ifc-lite/commit/56d6aa957dd766462f1b79517320daa0e57d8ccf) Thanks [@BIMvoice](https://github.com/BIMvoice)! - Fix HBJSON export ignoring in-store edits. `export.hbjson` read the model's original bytes rather than the mutation view, so spaces authored in the editor were invisible to the exporter by construction and the file came back with no rooms. It now regenerates through `StepExporter` when the overlay carries pending changes, matching what STEP export already did, and falls back to the original bytes otherwise.

  The gate is `hasPendingChanges()`, not `hasChanges()`: the latter reads the append-only mutation history, which `restoreNewEntity` does not touch, so a restored overlay would have silently taken the original-bytes path and dropped its spaces again.

  Closes [#1908](https://github.com/LTplus-AG/ifc-lite/issues/1908).

- Updated dependencies [[`8793ffd`](https://github.com/LTplus-AG/ifc-lite/commit/8793ffd4948840fbd96bf745d8e9db71e139d350), [`80051a5`](https://github.com/LTplus-AG/ifc-lite/commit/80051a51868b7343c4c3e08e335c0d5bdf900424), [`0571583`](https://github.com/LTplus-AG/ifc-lite/commit/05715834ce94a1f8e5dc20d6a60b7468190c2e88)]:
  - @ifc-lite/wasm@4.2.2
  - @ifc-lite/mutations@1.22.0
  - @ifc-lite/export@2.7.1
  - @ifc-lite/parser@3.12.0
  - @ifc-lite/ids@1.15.37
  - @ifc-lite/merge@0.3.2

## 0.21.0

### Minor Changes

- [#1870](https://github.com/LTplus-AG/ifc-lite/pull/1870) [`f6cd29a`](https://github.com/LTplus-AG/ifc-lite/commit/f6cd29a3f9822bc62b6ed3fc251ea6ed8fa696fd) Thanks [@louistrue](https://github.com/louistrue)! - New `ifc-lite gym` command: a deterministic reset/step/reward environment
  loop (JSONL over stdin/stdout) that scores data-mutation ops against the
  existing schema/clash/ids checks, plus an episode factory:
  `--seed`/`--family`/`--corrupt` (and mid-session `reset` messages with a
  `seed`) serve procedurally generated, deterministic world-gym models through
  the same protocol, so RL-style consumers get labeled episodes without
  touching generator internals. `--model <file.ifc>` wraps a fixed model
  instead. The generator is loaded lazily from a repo checkout; the published
  package prints a clear error if the world-gym tooling is unavailable.

### Patch Changes

- [#1872](https://github.com/LTplus-AG/ifc-lite/pull/1872) [`05785c3`](https://github.com/LTplus-AG/ifc-lite/commit/05785c3e9f24f59554ac3c37735e0b675be84525) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite clash --json` now emits exactly one JSON document on stdout. Geometry and opening-pipeline diagnostics ("[IFC-LITE] ..." lines from the wasm print bindings and geometry processing) are routed to stderr for the whole clash run, in both JSON and human output modes, so consumers can `JSON.parse` stdout directly instead of scraping the trailing JSON. The JSON payload schema is unchanged.

- [#1868](https://github.com/LTplus-AG/ifc-lite/pull/1868) [`6340135`](https://github.com/LTplus-AG/ifc-lite/commit/6340135248056dcd4249f9b88d8702ef8ad7d1b8) Thanks [@louistrue](https://github.com/louistrue)! - `ifc-lite validate` gains a reference-integrity rule: every `#N` attribute reference is checked against the parsed entity index, and each reference to a nonexistent expressId is reported as an error with the referencing entity id, attribute slot, and missing target (additive issue fields; existing issue shape unchanged). The validation rules are also exported as `computeValidationIssues(store)` for programmatic reuse.

- Updated dependencies [[`0cfb88b`](https://github.com/LTplus-AG/ifc-lite/commit/0cfb88b3ac3e5615c7e125c5076ea75cf2039a09), [`382fa7c`](https://github.com/LTplus-AG/ifc-lite/commit/382fa7cf97c04bad07963e25052cbaeb6c2ba7e3), [`6792dd1`](https://github.com/LTplus-AG/ifc-lite/commit/6792dd11ad7049acb7329221ea8809d6333aefb7), [`35c157d`](https://github.com/LTplus-AG/ifc-lite/commit/35c157d9a0513f368e83c4884465b5ad162c6ba0), [`401ab18`](https://github.com/LTplus-AG/ifc-lite/commit/401ab1842662c4e8ca26eae01b879f0290962b6d), [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661), [`6842c56`](https://github.com/LTplus-AG/ifc-lite/commit/6842c56c72065fd9f43ac282cacb766b7808c282), [`6869d5c`](https://github.com/LTplus-AG/ifc-lite/commit/6869d5ced2d19ac4ab8b2591847f3ffd52236d14), [`d7065f9`](https://github.com/LTplus-AG/ifc-lite/commit/d7065f9bd08cd12d8b17c9f11f0adcd38e0ee1f3), [`8799484`](https://github.com/LTplus-AG/ifc-lite/commit/87994844a5edb66404fa12b0719c89f5ec026c4d), [`22bffac`](https://github.com/LTplus-AG/ifc-lite/commit/22bffac737efa9bdd6ca583518f637593cb4d4bc), [`87f3507`](https://github.com/LTplus-AG/ifc-lite/commit/87f3507f6fb67a3fd834a190737ea33d7e9ad661), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`205a136`](https://github.com/LTplus-AG/ifc-lite/commit/205a136ee69e378ea01cd0d0a8a6dc81cf2fb08f), [`b716fd7`](https://github.com/LTplus-AG/ifc-lite/commit/b716fd7b045c918dc1bd2ecc1da6fed21e59f110), [`428c5ae`](https://github.com/LTplus-AG/ifc-lite/commit/428c5ae54bac236a3950f451ee12a0dc23226336), [`3dc3eb5`](https://github.com/LTplus-AG/ifc-lite/commit/3dc3eb56bd372ddd0e317347db1cad888dffd609)]:
  - @ifc-lite/clash@1.6.4
  - @ifc-lite/wasm@4.2.0
  - @ifc-lite/create@1.17.0
  - @ifc-lite/data@3.0.0
  - @ifc-lite/parser@3.11.0
  - @ifc-lite/export@2.7.0
  - @ifc-lite/mutations@1.21.1
  - @ifc-lite/sandbox@1.16.4
  - @ifc-lite/ifcx@2.3.2
  - @ifc-lite/geometry@3.5.0
  - @ifc-lite/ids@1.15.35
  - @ifc-lite/mcp@0.9.2
  - @ifc-lite/query@1.14.14
  - @ifc-lite/sdk@1.21.3

## 0.20.0

### Minor Changes

- [#1769](https://github.com/LTplus-AG/ifc-lite/pull/1769) [`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0) Thanks [@Blogbotana](https://github.com/Blogbotana)! - Demesher: selective per-element mesh simplification with lightweight IFC re-export ([#1767](https://github.com/LTplus-AG/ifc-lite/issues/1767)). `@ifc-lite/export` gains `DemeshSession` — pick elements (usually the heaviest, see `heaviest(n)`), escalate simplification one level per `simplify()` call (levels 1-4 = internal-cavity removal + vertex-clustering decimation at target ratios 0.5/0.25/0.10/0.03, level 5 = bounding-box collapse) with render-ready replacement meshes for live scene updates, then export a lighter IFC separately via `exportIfc()`, which authors `IfcTriangulatedFaceSet` geometry and prunes the replaced representation subgraphs (IFC2X3 input auto-upconverts to IFC4). Also exported: `applySimplifiedGeometry` and the supporting types.

  `@ifc-lite/geometry` gains `GeometryProcessor.simplifyMeshes()` backed by the new wasm `simplifyMeshes` API (`SimplifiedMeshes`). `@ifc-lite/cli` gains `ifc-lite simplify <file.ifc> --level 1..5 [--ids ...] --out light.ifc [--json]` for dev/testing. `@ifc-lite/data` / `@ifc-lite/mutations` widen `IfcAttributeValue` with a write-only `{ real: number }` marker (serialized by `stepReal()` in `@ifc-lite/export`) so tessellation coordinates always carry a decimal point.

### Patch Changes

- Updated dependencies [[`37224e8`](https://github.com/LTplus-AG/ifc-lite/commit/37224e8cd852d246cf463622cd612a38e0cf6e27), [`2a7c7ff`](https://github.com/LTplus-AG/ifc-lite/commit/2a7c7ffe0ac27a8cc315e5d4a633c56469646cf0), [`90522d2`](https://github.com/LTplus-AG/ifc-lite/commit/90522d218d5a9c4df0760349b5bfc60916a23f8f), [`613a1bf`](https://github.com/LTplus-AG/ifc-lite/commit/613a1bf6e8f6b3678ce6bd214e746e82dd11f73d), [`502c61b`](https://github.com/LTplus-AG/ifc-lite/commit/502c61bc7c0ae1ac313ed93ab335fdd942471c72), [`05c8bdf`](https://github.com/LTplus-AG/ifc-lite/commit/05c8bdf348c5afae8978293cd324d45104e24940), [`7194c95`](https://github.com/LTplus-AG/ifc-lite/commit/7194c95002f2c84cd3c9444d710a50190a976a90), [`502bdbf`](https://github.com/LTplus-AG/ifc-lite/commit/502bdbf5c4c4c86999f4e662b71ee5b0b16307ae), [`6102a22`](https://github.com/LTplus-AG/ifc-lite/commit/6102a222a6a71afcdab89855f1dcfa9437d3994f)]:
  - @ifc-lite/export@2.6.0
  - @ifc-lite/geometry@3.3.0
  - @ifc-lite/wasm@4.1.0
  - @ifc-lite/data@2.7.0
  - @ifc-lite/mutations@1.21.0
  - @ifc-lite/ids@1.15.33
  - @ifc-lite/parser@3.10.0
  - @ifc-lite/ifcx@2.3.1

## 0.19.0

### Minor Changes

- [#1727](https://github.com/LTplus-AG/ifc-lite/pull/1727) [`7dac702`](https://github.com/LTplus-AG/ifc-lite/commit/7dac702db0092a3a3d6a447b2e49bc9591f5dfc4) Thanks [@louistrue](https://github.com/louistrue)! - Check evidence becomes fetchable (08-review.md §8.4): the registry gains `PUT/GET /api/v1/reports/<digest>` (blake3-verified, content-addressed, durable on the fs store), `ifc-lite layer publish --check` keeps the spec/report bytes in the local store, and the new `ifc-lite layer push` uploads a ref's stack (or one layer) plus its evidence to a registry.

### Patch Changes

- Updated dependencies [[`5e90494`](https://github.com/LTplus-AG/ifc-lite/commit/5e904942e3fd167d0d0e1a9c37b391d638eb6932), [`cd6c9bd`](https://github.com/LTplus-AG/ifc-lite/commit/cd6c9bda1066b7c7cda19e164d787d15b57e3483), [`b54f704`](https://github.com/LTplus-AG/ifc-lite/commit/b54f70478a7b92055750f11267ffe7fa47ed7da1)]:
  - @ifc-lite/merge@0.3.0
  - @ifc-lite/mutations@1.20.0
  - @ifc-lite/mcp@0.9.0

## 0.18.0

### Minor Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer PRs surfaces:

  - **cli**: new `layer` namespace (`create`, `status`, `publish`, `diff`, `merge --preview`, `log`, `bake`, `revert`, `rebase`) and `ref` namespace (`list`, `create`, `move`, `protect`) over a local content-addressed layer store, with stable exit codes (0 clean, 2 conflicts, 3 required-check/policy failure, 4 scope violation).
  - **mcp**: draft-layer tool family — `create_draft_layer`, `draft_apply_ops` (write-time scope enforcement), `publish_layer` (publish-time claim-vs-ops verification), `diff_layer`, `dry_run_merge`, `list_conflicts`, `request_review`, `add_review_feedback`, `get_review_feedback`, `respond_to_review`.

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer store and merge hardening:

  - **cli**: `loadLayer` verifies the blake3 content address on every read (a tampered or corrupted layer file fails loudly instead of composing silently); refs.json, layer files, and draft.json are written atomically (temp file + rename); `layer publish --check <spec.ids>=<report.json>` stamps verified check evidence into the provenance manifest — pass/fail derived from the `ifc-lite ids --json` report, spec and report content-addressed; `layer merge` refuses a candidate whose declared base matches nothing on the target ref (exit 5) unless `--allow-unrelated` is passed.
  - **mcp**: `diff_layer`, `dry_run_merge`, and `list_conflicts` report `base_resolved` so agents can tell when a preview ran against an empty ancestor (the placeholder `would_fail_checks` field is gone).

### Patch Changes

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Layer registry v1 (10-registry.md):

  - **merge**: the ref-merge flow (fast-forward, three-way planning, ref-policy enforcement, unrelated-base refusal) moved into `@ifc-lite/merge` as store-agnostic `mergeIntoRef`/`resolveAncestor`/`checkRefPolicy` over a `LayerRefStore` interface — the CLI and the registry run one decision procedure.
  - **collab-server**: opt-in `layerRegistry` mounts `/api/v1/layers|refs|reviews` — push with a server-side blake3 integrity gate (id recomputed, provenance validated), pull by id, refs with policies (policy-protected refs move only through the merge endpoint, where required checks and approval rules run), and review (PR) objects. Authorization derives from the websocket `authenticate` hook like the blob route: one token scheme for sync, blobs, and the registry; writes require write capability.
  - **cli**: `layer merge` now delegates to the shared flow (behavior unchanged).

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - Session-scoped layer workspaces and ownership checks ([#1030](https://github.com/LTplus-AG/ifc-lite/issues/1030)): layer drafts are keyed by transport session id (private per Streamable HTTP session, disposed on session end; stdio keeps the local draft space) while published layers, refs, and reviews are process-shared so reviewers can act on them from their own sessions. `ToolContext` carries a `SessionIdentity`, drafts/reviews record their creating principal, mutating layer tools are owner-gated (reviews also visible to listed reviewers), and unknown-id error details only enumerate ids visible to the caller. `HttpTransport` enforces the same scope identity on DELETE/SSE-attach as on POST and rejects session factories that don't bind the provided session id; both in-repo factories (`@ifc-lite/mcp` CLI and `ifc-lite mcp`) bind it.

- [#1027](https://github.com/LTplus-AG/ifc-lite/pull/1027) [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486) Thanks [@louistrue](https://github.com/louistrue)! - The layer-diff JSON is now one shared contract: `diffStackStates`/`diffLayerStacks` (`StackDiff` shape, deterministically ordered) live in `@ifc-lite/merge`, and the CLI `layer diff` command and the MCP `diff_layer` tool consume the identical implementation — the two previously separate copies had already drifted on ordering. A byte-exact contract test pins the wire shape the review UI will consume.

- Updated dependencies [[`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`8f3fafd`](https://github.com/LTplus-AG/ifc-lite/commit/8f3fafd7cc777e60cdc006956f8336680723c440), [`a2c31a1`](https://github.com/LTplus-AG/ifc-lite/commit/a2c31a185e868d15183df8360badb001789bd978), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`6ed4de6`](https://github.com/LTplus-AG/ifc-lite/commit/6ed4de6a46100e097b41137a65e91b581df34486), [`a1bbd6c`](https://github.com/LTplus-AG/ifc-lite/commit/a1bbd6c209ded2da1405a8d1c816a193601ae625)]:
  - @ifc-lite/ifcx@2.3.0
  - @ifc-lite/extensions@0.4.0
  - @ifc-lite/mutations@1.19.0
  - @ifc-lite/merge@0.2.0
  - @ifc-lite/mcp@0.8.0
  - @ifc-lite/geometry@3.2.0
  - @ifc-lite/wasm@4.0.0
  - @ifc-lite/clash@1.6.3
  - @ifc-lite/parser@3.8.5
  - @ifc-lite/viewer-core@0.2.10
  - @ifc-lite/ids@1.15.30

## 0.17.2

### Patch Changes

- [#1691](https://github.com/LTplus-AG/ifc-lite/pull/1691) [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a) Thanks [@louistrue](https://github.com/louistrue)! - Documentation moved to https://ifclite.dev/docs/ - README links and package homepage fields now point at the new home (the GitHub Pages site remains as a mirror whose canonical URLs point there).

- [#1693](https://github.com/LTplus-AG/ifc-lite/pull/1693) [`1ab3ef4`](https://github.com/LTplus-AG/ifc-lite/commit/1ab3ef4525bdce9b439b1be52a718a45361bc7ea) Thanks [@louistrue](https://github.com/louistrue)! - `extract-entities` fixes: void/fill relations now close over their own references (a
  relation-only OwnerHistory no longer leaves a dangling `#ref` in the subset), raw
  Latin-1 high bytes round-trip byte-identically instead of being mangled to U+FFFD,
  and files beyond the V8 string cap fail with a clear error instead of crashing.
- Updated dependencies [[`41794cd`](https://github.com/LTplus-AG/ifc-lite/commit/41794cde27d31904773bf2042eb0a0331aadf770), [`26af236`](https://github.com/LTplus-AG/ifc-lite/commit/26af236a9128f5fc97493d75d7c9642958343a7a), [`d0647c9`](https://github.com/LTplus-AG/ifc-lite/commit/d0647c9a1801fc03b7c5d32314e53ef922c56f2f), [`633882f`](https://github.com/LTplus-AG/ifc-lite/commit/633882fa15940f5faddb9dcb32031fcf3f38e287), [`40ac0a8`](https://github.com/LTplus-AG/ifc-lite/commit/40ac0a85d5aaac1b6fed9ad96b3e2f9d0378d65b), [`47bf759`](https://github.com/LTplus-AG/ifc-lite/commit/47bf759b1b801d44f6a0ba7408f65d368096cb04), [`3267aaf`](https://github.com/LTplus-AG/ifc-lite/commit/3267aaf5dfe98f9550695d44c1d12644f2c04b88), [`26de705`](https://github.com/LTplus-AG/ifc-lite/commit/26de705b8608b9cd75e90411288c7ada96b3352b), [`bc1531f`](https://github.com/LTplus-AG/ifc-lite/commit/bc1531f899e5f8d18d1a6ff1ef6d997236a01243)]:
  - @ifc-lite/wasm@3.0.14
  - @ifc-lite/bcf@1.16.2
  - @ifc-lite/clash@1.6.2
  - @ifc-lite/create@1.16.4
  - @ifc-lite/data@2.5.2
  - @ifc-lite/export@2.5.2
  - @ifc-lite/extensions@0.3.5
  - @ifc-lite/geometry@3.1.4
  - @ifc-lite/ids@1.15.27
  - @ifc-lite/mcp@0.7.2
  - @ifc-lite/mutations@1.18.1
  - @ifc-lite/parser@3.8.2
  - @ifc-lite/query@1.14.13
  - @ifc-lite/sandbox@1.16.3
  - @ifc-lite/sdk@1.21.2
  - @ifc-lite/viewer-core@0.2.9

## 0.17.1

### Patch Changes

- [#1676](https://github.com/LTplus-AG/ifc-lite/pull/1676) [`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39) Thanks [@louistrue](https://github.com/louistrue)! - Docs refresh: correct stale README claims and API samples against the current codebase; add READMEs to the ten published packages that shipped without one (cli, create, sdk, sandbox, lens, lists, embed-sdk, embed-protocol, encoding, viewer-core).

- Updated dependencies [[`da04601`](https://github.com/LTplus-AG/ifc-lite/commit/da0460183dcb4e2b26ceb53cfebd8cca33c78c39), [`84cd5aa`](https://github.com/LTplus-AG/ifc-lite/commit/84cd5aa3b59bfb5cb5599423f22406f56f3c0e6c), [`2c52076`](https://github.com/LTplus-AG/ifc-lite/commit/2c5207631c3dbc164ffde0147a3cd71104006d36), [`a90182b`](https://github.com/LTplus-AG/ifc-lite/commit/a90182bac110fdd4c15b8b51866e31deefc0378e)]:
  - @ifc-lite/bcf@1.16.1
  - @ifc-lite/clash@1.6.1
  - @ifc-lite/create@1.16.3
  - @ifc-lite/data@2.5.1
  - @ifc-lite/export@2.5.1
  - @ifc-lite/extensions@0.3.4
  - @ifc-lite/ids@1.15.26
  - @ifc-lite/mcp@0.7.1
  - @ifc-lite/parser@3.8.1
  - @ifc-lite/query@1.14.12
  - @ifc-lite/sandbox@1.16.2
  - @ifc-lite/sdk@1.21.1
  - @ifc-lite/viewer-core@0.2.8
  - @ifc-lite/wasm@3.0.13

## 0.17.0

### Minor Changes

- [#1656](https://github.com/LTplus-AG/ifc-lite/pull/1656) [`94f4713`](https://github.com/LTplus-AG/ifc-lite/commit/94f471365b7185822f15f02202ef52c81e4f203e) Thanks [@louistrue](https://github.com/louistrue)! - Add `ifc-lite extract-entities` — isolate a handful of entities from a large IFC into a small, valid, viewable standalone model, the "reproduce a suspect element" step of a geometry-triage loop.

  Selectors (unioned): `--product <GUID|expressId>` (repeatable / comma-list), `--type <IfcType>`, `--storey <GUID|name|expressId>` (every product placed under a storey via its placement chain), and `--detect [--top N]` (the meshes a geometry-triage pass ranks most unusual). The output carries each selected product's full forward reference closure plus the shared context roots (IfcProject, unit assignment, geometric contexts, and the site/building/storey spatial skeleton) and every spatial-containment relation whose members are all kept — so the result parses and renders on its own with zero dangling references. Add `--view` to open it in the viewer.

  Crucially, a selected element also carries its openings and their fillers: every `IfcRelVoidsElement` whose host is kept (plus the `IfcOpeningElement` cutter) and every `IfcRelFillsElement` whose opening is kept (plus the window/door). These relations point _backward_ to the host, so forward closure alone never reaches them — without this an isolated wall extracts as an uncut box, hiding the very void-cut geometry a triage loop needs to reproduce.

  `extract-entities <file> --detect --report [--json]` prints a triage report without extracting, separating HARD defects (non-finite or `|coord|>1e4` vertices after the per-element local-frame/RTC recentre — genuine corruption) from REVIEW heuristics (oversized AABB) that are frequently legitimate for thin or large elements and must be eyeballed, not trusted.

### Patch Changes

- [#1651](https://github.com/LTplus-AG/ifc-lite/pull/1651) [`52d861c`](https://github.com/LTplus-AG/ifc-lite/commit/52d861cdace765965dc79953916403b3ab0e3da6) Thanks [@louistrue](https://github.com/louistrue)! - Surface the rect-fast `deferTooManyOpenings` counter in the geometry diagnostics. The Rust `RectFastSummary` already emits it (the opening-count DoS cap, [#1649](https://github.com/LTplus-AG/ifc-lite/issues/1649)); the `GeometryDiagnostics.rectFast` and server-client types now include it (optional, defaulted to 0 when absent so older payloads merge cleanly), `mergeGeometryDiagnostics` sums it, and the CLI geometry report renders it in the rect_fast defer breakdown.

- Updated dependencies [[`5e1fe56`](https://github.com/LTplus-AG/ifc-lite/commit/5e1fe568b007f5f434db5f585e90551979f32aae), [`52d861c`](https://github.com/LTplus-AG/ifc-lite/commit/52d861cdace765965dc79953916403b3ab0e3da6)]:
  - @ifc-lite/wasm@3.0.12
  - @ifc-lite/geometry@3.1.3

## 0.16.1

### Patch Changes

- Updated dependencies [[`1d53646`](https://github.com/LTplus-AG/ifc-lite/commit/1d536460663b8ce607fb648ab2e996ac445ff651), [`fcbb667`](https://github.com/LTplus-AG/ifc-lite/commit/fcbb6679dd752f5b8be670c6a9e2d3fdc0b57e3d), [`7c65f23`](https://github.com/LTplus-AG/ifc-lite/commit/7c65f232952dcf0c1f7f6ebee3605fd556323035), [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47), [`3a2cd42`](https://github.com/LTplus-AG/ifc-lite/commit/3a2cd42158313d8e22f21885e62b6c705814ab47)]:
  - @ifc-lite/wasm@3.0.5
  - @ifc-lite/parser@3.7.0
  - @ifc-lite/data@2.4.0
  - @ifc-lite/mutations@1.18.0
  - @ifc-lite/mcp@0.7.0
  - @ifc-lite/ids@1.15.24

## 0.16.0

### Minor Changes

- [#1564](https://github.com/LTplus-AG/ifc-lite/pull/1564) [`0762522`](https://github.com/LTplus-AG/ifc-lite/commit/076252241ec4201462f7fcf0555c83606de5fecd) Thanks [@louistrue](https://github.com/louistrue)! - `diagnose-geometry` gains `--product <expressId|GlobalId>` and `--type <IfcType>` flags to narrow the worst-failing-hosts detail list to a single product or IFC type. Worst-failing hosts now also report a world-space bounding box and final triangle count when a void cut captured them, surfaced in both `--json` and the human-readable report.

  Fixed `--quiet`/`--verbose` on `diagnose-geometry`: its status line ("Wrote diagnostics to...") now routes through the leveled logger like every other command, so `--quiet` actually silences it instead of always printing to stdout via a raw `console.log`. The JSON/report payload itself is unaffected by verbosity, same as every other command.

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

- [#1562](https://github.com/LTplus-AG/ifc-lite/pull/1562) [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db) Thanks [@louistrue](https://github.com/louistrue)! - Weld per-face-duplicated faceted-brep vertices at the mesh SOURCE instead of per export. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicates every shared corner once per incident face (~3-6x). That collapse now happens once, at the single per-element mesh funnel (`build_mesh_data` in `produce_element_meshes`), so every element -- render, GLB/OBJ export, and analysis -- arrives welded in its `MeshData`, and the previously separate per-export welds (from-bytes `to_yup` and the viewer's from-meshes GLB path) are removed as redundant. The weld keys on the exact position plus a quantized normal, so creases (a cube corner shared by three faces with distinct normals) stay split and flat/crease shading is preserved; world triangles, winding, and the world AABB are unchanged. It is deterministic and byte-identical cross-arch (native == wasm32, positions and topology identical, only the documented libm-trig normals differ), and closes the volume/watertightness gap for non-voided faceted breps on the render path (voided elements already welded via the coplanar-facet pass). The mesh-output determinism manifests are re-pinned for the one affected battery element (the round column [#500](https://github.com/LTplus-AG/ifc-lite/issues/500), an extruded circular profile: 216 -> 144 vertices, triangle count unchanged).

- Updated dependencies [[`218e613`](https://github.com/LTplus-AG/ifc-lite/commit/218e613b06cc5ca2a74c84f72e039b430be6caee), [`0762522`](https://github.com/LTplus-AG/ifc-lite/commit/076252241ec4201462f7fcf0555c83606de5fecd), [`d7a3205`](https://github.com/LTplus-AG/ifc-lite/commit/d7a3205524e023f936b29ee1bc113d1d10e3b0b1), [`52dd7a1`](https://github.com/LTplus-AG/ifc-lite/commit/52dd7a16788375a9507c40fbde106b78236801db), [`47bde10`](https://github.com/LTplus-AG/ifc-lite/commit/47bde10dcacddf8f99e1e6b2bf036c78c192c5ff), [`b157b48`](https://github.com/LTplus-AG/ifc-lite/commit/b157b4841bfa795f8a937a9be20c21b645757fbe)]:
  - @ifc-lite/clash@1.5.0
  - @ifc-lite/geometry@3.1.0
  - @ifc-lite/parser@3.6.0
  - @ifc-lite/mcp@0.6.0
  - @ifc-lite/wasm@3.0.4
  - @ifc-lite/export@2.5.0
  - @ifc-lite/ids@1.15.23

## 0.15.1

### Patch Changes

- [#1553](https://github.com/LTplus-AG/ifc-lite/pull/1553) [`369ee9b`](https://github.com/LTplus-AG/ifc-lite/commit/369ee9b680309ca70c569b3f26bd07acfb83c19d) Thanks [@louistrue](https://github.com/louistrue)! - Shrink GLB exports by welding per-face-duplicated vertices. The faceted-brep mesher emits geometry per `IfcFace` with no cross-face vertex sharing, so a closed shell duplicated every shared corner once per incident face (~3-6x) -- the direct cause of the ~8x-larger GLBs seen on structural (faceted-brep-heavy) models versus reference extractors. Exports now collapse vertices that share an identical position and coinciding normal at the single glTF write funnel, then remap indices. World triangles, the world AABB, and flat/crease shading are preserved exactly (creases keep distinct normals and stay split); the weld is deterministic and cross-arch, applies to every GLB path (in-memory, streaming, bounded, and the viewer's from-meshes export), and leaves `process_geometry` output and the mesh-output determinism manifests untouched.

- Updated dependencies [[`369ee9b`](https://github.com/LTplus-AG/ifc-lite/commit/369ee9b680309ca70c569b3f26bd07acfb83c19d)]:
  - @ifc-lite/wasm@3.0.3
  - @ifc-lite/geometry@3.0.3
  - @ifc-lite/export@2.4.1

## 0.15.0

### Minor Changes

- [#1512](https://github.com/LTplus-AG/ifc-lite/pull/1512) [`452b1c0`](https://github.com/LTplus-AG/ifc-lite/commit/452b1c0d9e7db215b9194f38503dec683a5d6046) Thanks [@louistrue](https://github.com/louistrue)! - CLI-wide verbosity convention: global `--verbose`, `--quiet`, `--debug`, and `--log-level <error|warn|info|debug>` flags (parsed and stripped before dispatch, so positional file paths are never confused with flag values). Human logs go to stderr only; stdout stays reserved for payloads and `--json`. Failures now print `Error [<command>]: <message>` with a remediation hint, and stack traces show under `--debug`/`--verbose` (the `DEBUG` env var still works). Parser diagnostics are no longer hard-silenced: they surface on stderr under `--verbose`. `export` gains `--diagnostics` (implied by `--verbose`), printing the same CSG/opening geometry report as `diagnose-geometry` from the export's own context.

- [#1491](https://github.com/LTplus-AG/ifc-lite/pull/1491) [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53) Thanks [@louistrue](https://github.com/louistrue)! - feat(export): large-model GLB reliability - bounded memory, fail-closed, byte returns

  Three related hardening changes on the export surface:

  - **Bounded-memory GLB.** Inputs at or above 64 MB (native override
    `IFC_LITE_GLB_STREAM_THRESHOLD_MB`, `0` disables) are exported through a
    two-pass streaming assembler: pass 1 records per-mesh metadata only, pass 2
    re-streams and bakes vertex bytes directly into an exactly-preallocated GLB.
    Peak memory is the final artifact plus one mesh batch instead of the whole
    model's meshes plus multiple full-buffer copies - this fixes the wasm
    `RuntimeError: unreachable` / OOM on large in-browser exports. Models without
    instanceable groups produce byte-identical output; instanced models keep
    identical world geometry (rep-identity instancing is skipped above the
    threshold, content-hash dedup is kept).

  - **Fail-closed empty GLB at the boundary.** `exportGlb` now throws a typed
    `Error` whose message starts with `NO_RENDER_GEOMETRY` when the visible mesh
    set is empty, instead of returning a structurally valid but empty GLB.
    `@ifc-lite/geometry` exports `NO_RENDER_GEOMETRY` and
    `isNoRenderGeometryError(err)` to match it; the CLI and MCP map it to their
    existing tailored messages.

  - **BREAKING: sibling exporters return bytes.** `exportObj`, `exportCsv`,
    `exportJson`, `exportJsonld`, `exportIfcx`, `exportStep`, `exportMerged` and
    `exportHbjson` (wasm boundary, `IfcLiteBridge`, and `GeometryProcessor`) now
    return `Uint8Array` (UTF-8) instead of `string`, so output is no longer capped
    by the V8 max-string ceiling (~512 MB) - the same escape GLB already had.
    Decode with `TextDecoder` where a string is genuinely needed; file writers
    should write the bytes directly.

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

- Updated dependencies [[`8e43ecf`](https://github.com/LTplus-AG/ifc-lite/commit/8e43ecf540b88b942a4ec2127dd9bcf24ec244fa), [`d1e16f9`](https://github.com/LTplus-AG/ifc-lite/commit/d1e16f944ea9f3a35a7153959f13db168a35c229), [`6d2cb21`](https://github.com/LTplus-AG/ifc-lite/commit/6d2cb21a170413c6c98aadf10d254667b2ed2b53), [`66f31ac`](https://github.com/LTplus-AG/ifc-lite/commit/66f31acb761209f7cf78e83ef01c02a1ec3dc13a), [`54b5c6b`](https://github.com/LTplus-AG/ifc-lite/commit/54b5c6b043ebd83dc9b10bd15e9973e6a58293cb), [`204cab4`](https://github.com/LTplus-AG/ifc-lite/commit/204cab48f8e3b6326a8005628ed5b7174d9d694c), [`a48abac`](https://github.com/LTplus-AG/ifc-lite/commit/a48abacfacdf226702f2454859afe9abe018e029), [`3d25765`](https://github.com/LTplus-AG/ifc-lite/commit/3d25765edc2cee40268a6d5a27d4055f88f76489), [`6a515ba`](https://github.com/LTplus-AG/ifc-lite/commit/6a515ba31bbe31bb6f018f7476cc9616e4691448), [`b66ff1d`](https://github.com/LTplus-AG/ifc-lite/commit/b66ff1dd915a0ff4f60198a511adb7ed7f714079)]:
  - @ifc-lite/wasm@3.0.0
  - @ifc-lite/geometry@3.0.0
  - @ifc-lite/data@2.3.0
  - @ifc-lite/query@1.14.11
  - @ifc-lite/mcp@0.5.0
  - @ifc-lite/extensions@0.3.3
  - @ifc-lite/export@2.4.0
  - @ifc-lite/clash@1.4.1
  - @ifc-lite/parser@3.5.2
  - @ifc-lite/viewer-core@0.2.7
  - @ifc-lite/ids@1.15.22

## 0.14.0

### Minor Changes

- 909c1b0: Add a typed `GeometryDiagnostics` contract for CSG / opening diagnostics.

  The WASM batch path already computed a rich CSG / opening diagnostic summary
  (opening classification, per-reason failure breakdown, per-host detail, silent
  rectangular no-op detection, rect_fast fast-path engagement) and then discarded it,
  logging only to the browser console. A package consumer could not subscribe to it
  without scraping console output.

  This surfaces it as a typed, serializable contract:

  - `rust/geometry` exposes a `GeometryDiagnostics` struct and a wasm-free
    `aggregate_diagnostics` built from the drained router data, so the same shape is
    producible on the WASM and native paths from a single drain.
  - The WASM `MeshCollection` exposes the per-batch `diagnostics` as a JS object
    (replacing the earlier two scalar getters).
  - `@ifc-lite/geometry` exports the `GeometryDiagnostics` type and
    `mergeGeometryDiagnostics`, and surfaces a per-load `diagnostics` object on the
    streaming `complete` event: the geometry worker merges per-batch diagnostics
    across batches and the parallel loader merges across workers, logging one
    aggregate console summary.
  - The viewer reads `event.diagnostics` and logs a concise summary when CSG failures
    or silent no-ops occur; the full typed object rides the streaming event for a UI
    or telemetry consumer to subscribe to.
  - Native parity: the `rust/processing` geometry pass drains opening classification +
    per-host diagnostics from each per-element router and aggregates them through the
    same `aggregate_diagnostics`, attaching the full contract to
    `ProcessingStats.geometry_diagnostics` (the WASM bundle and the server emit it). The
    native streaming bridge forwards it onto the viewer `complete` event, so the
    native-only deployed viewer surfaces the same diagnostics as the WASM path, and
    `@ifc-lite/server-client` types it on the stats response.
  - CLI / SDK surface: a new wasm `diagnoseGeometry(bytes)` binding runs the same
    `process_geometry` pass and returns only its `GeometryDiagnostics`, exposed as
    `GeometryProcessor.diagnoseGeometry` and an `ifc-lite diagnose-geometry <file.ifc>`
    command (human-readable report, or `--json` for the raw contract).

  `totalCsgFailures` and the classification counts are exact; `productsWithFailures`,
  `hostsWithOpenings` and `silentNoOps` are batch-summed upper bounds.

### Patch Changes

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

- 7c45192: Instance repeated geometry in GLB/glTF export (50-85% smaller on repetitive models).

  The from-bytes GLB assembler baked every element occurrence in full, so a model with
  hundreds of identical windows, doors, or steel parts (one IFC `RepresentationMap`
  referenced by many `IfcMappedItem`s) emitted that geometry hundreds of times. The
  exporter now reuses the same representation-identity collation the GPU/native
  instancing path uses: each repeated shape is emitted ONCE and every occurrence is
  placed with a glTF node matrix carrying its world pose.

  Each occurrence's node matrix is recomputed in f64 from the per-occurrence world
  placement, the model RTC / site-local offset the baker subtracted, and the Z-up to Y-up
  basis change, then folded against the model-wide scene centre before the single f32
  downcast. Doing the relative transform in the post-RTC baked frame (not the placement's
  pre-RTC frame) is what keeps a ROTATED occurrence correct under a non-zero site/georef
  offset — otherwise it is mis-translated by `(R - I) * rtc`, kilometres at national-grid
  coordinates. The f64 composition keeps the absolute-magnitude terms cancelling to a
  model-relative, f32-precise translation even at national-grid scale.

  Only exact-bit groups are instanced (the template's local geometry IS each occurrence's),
  so the exported per-occurrence geometry is byte-faithful; rigid-tier and any
  singular-placement groups fall back to the flat path. Two round-trip tests reconstruct
  every instanced occurrence's world geometry from `root.translation * node.matrix *
template_local` and match the baked geometry to under a millimetre — one on a real model,
  one synthetic with a rotated instance at national-grid coordinates.

  Non-instanced occurrences keep the existing self-contained `world - scene_center` vertex
  bake (no node transform), so a consumer that ignores node transforms still sees them
  correctly placed. The flat remainder is additionally content-hash deduped (byte-identical
  baked meshes share one mesh placed by a node translation), so the output never regresses
  below the prior per-occurrence baseline on models without representation-level repeats.

  Measured GLB size: C20-Institute 4.0 -> 1.3 MB (-68%), AC20-Smiley 13.0 -> 2.4 MB (-82%),
  schependomlaan 15.5 -> 7.6 MB (-51%); models with no repeats are unchanged. Output is
  byte-deterministic. The viewer's from-meshes GLB path is unaffected (it carries no
  instancing side-channel and falls back to the flat content-hash dedup).

- Updated dependencies [e6bd2dd]
- Updated dependencies [24e1648]
- Updated dependencies [f9f0784]
- Updated dependencies [7c45192]
- Updated dependencies [6eb46f1]
- Updated dependencies [775e479]
- Updated dependencies [4f76955]
- Updated dependencies [909c1b0]
- Updated dependencies [3f25a72]
  - @ifc-lite/geometry@2.13.0
  - @ifc-lite/wasm@2.14.0
  - @ifc-lite/export@2.3.0
  - @ifc-lite/mcp@0.4.1

## 0.13.0

### Minor Changes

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
  - @ifc-lite/wasm@2.11.0
  - @ifc-lite/mcp@0.4.0
  - @ifc-lite/export@2.0.0
  - @ifc-lite/sdk@1.20.1

## 0.12.0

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

- Updated dependencies [[`b6acbc4`](https://github.com/LTplus-AG/ifc-lite/commit/b6acbc4b84bcdb4a2d774515200d27edd7e831cb), [`1693b95`](https://github.com/LTplus-AG/ifc-lite/commit/1693b9593a07791439a6577bed5046d22fd21384)]:
  - @ifc-lite/mutations@1.16.0
  - @ifc-lite/export@1.21.0
  - @ifc-lite/data@2.2.0
  - @ifc-lite/geometry@2.8.0
  - @ifc-lite/sdk@1.20.0
  - @ifc-lite/wasm@2.10.0
  - @ifc-lite/ids@1.15.15

## 0.11.3

### Patch Changes

- [#1071](https://github.com/LTplus-AG/ifc-lite/pull/1071) [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe) Thanks [@louistrue](https://github.com/louistrue)! - Dead-code and dependency hygiene: remove unused internal barrels/shims (clash engine-ts re-exports, collab doc barrel, sdk transport/types) and drop unused dependencies (renderer/cli: @ifc-lite/wasm; cli/mcp: @ifc-lite/encoding; mcp: @types/node out of runtime dependencies; collab: ws devDeps; data: @types/proj4). No public API changes.

- Updated dependencies [[`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`891efef`](https://github.com/LTplus-AG/ifc-lite/commit/891efef5fa9fca04bf2e01be9a1de04bbb84aafe), [`da1999f`](https://github.com/LTplus-AG/ifc-lite/commit/da1999fc6e482fa3d668b9aa98a840d2bb838112)]:
  - @ifc-lite/create@1.16.2
  - @ifc-lite/export@1.19.6
  - @ifc-lite/parser@3.2.0
  - @ifc-lite/geometry@2.6.1
  - @ifc-lite/clash@1.1.3
  - @ifc-lite/sdk@1.18.3
  - @ifc-lite/mcp@0.3.3
  - @ifc-lite/data@2.0.3
  - @ifc-lite/ids@1.15.10

## 0.11.2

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
  - @ifc-lite/sdk@1.18.2

## 0.11.1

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
  - @ifc-lite/encoding@1.14.7
  - @ifc-lite/export@1.19.5
  - @ifc-lite/extensions@0.3.2
  - @ifc-lite/geometry@2.4.1
  - @ifc-lite/ids@1.15.6
  - @ifc-lite/mcp@0.3.2
  - @ifc-lite/mutations@1.15.3
  - @ifc-lite/parser@3.1.1
  - @ifc-lite/query@1.14.10
  - @ifc-lite/sandbox@1.15.2
  - @ifc-lite/sdk@1.18.1
  - @ifc-lite/viewer-core@0.2.6
  - @ifc-lite/wasm@2.5.1

## 0.11.0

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
  - @ifc-lite/wasm@2.5.0
  - @ifc-lite/sdk@1.18.0

## 0.10.1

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

- Updated dependencies [[`b33e1f7`](https://github.com/LTplus-AG/ifc-lite/commit/b33e1f7c4706fe4b0d850d3da782ea84267dd525), [`55fd14e`](https://github.com/LTplus-AG/ifc-lite/commit/55fd14e5017f626567b10622bb41ddac3311e70c), [`6378998`](https://github.com/LTplus-AG/ifc-lite/commit/6378998ec146f7f9297ef5fcc5953b155fd6b5e0), [`ca293ed`](https://github.com/LTplus-AG/ifc-lite/commit/ca293ed7080495b29dd555b191ae0095ff267e4b), [`90060b7`](https://github.com/LTplus-AG/ifc-lite/commit/90060b7eaad7a07bdab13907c1b52bb24fbc8597)]:
  - @ifc-lite/parser@3.1.0
  - @ifc-lite/geometry@2.3.0
  - @ifc-lite/query@1.14.9
  - @ifc-lite/mutations@1.15.2
  - @ifc-lite/export@1.19.4
  - @ifc-lite/viewer-core@0.2.5
  - @ifc-lite/mcp@0.3.1
  - @ifc-lite/data@2.0.1
  - @ifc-lite/sdk@1.17.1
  - @ifc-lite/clash@1.1.1
  - @ifc-lite/bcf@1.15.5
  - @ifc-lite/sandbox@1.15.1
  - @ifc-lite/extensions@0.3.1
  - @ifc-lite/wasm@2.3.0
  - @ifc-lite/ids@1.15.5

## 0.10.0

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

- Updated dependencies [[`d6b8986`](https://github.com/LTplus-AG/ifc-lite/commit/d6b89866b4c058531ce0c5c7472a297adc6580a8), [`94d9116`](https://github.com/LTplus-AG/ifc-lite/commit/94d91161abc58b5804bd979d841d7475714ee5ad)]:
  - @ifc-lite/clash@1.1.0
  - @ifc-lite/sdk@1.17.0
  - @ifc-lite/mcp@0.3.0
  - @ifc-lite/wasm@2.1.1

## 0.9.1

### Patch Changes

- Updated dependencies [[`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85), [`e73ac09`](https://github.com/LTplus-AG/ifc-lite/commit/e73ac0931b85cd299ae9b723073e956b6b124c85)]:
  - @ifc-lite/parser@3.0.0
  - @ifc-lite/export@1.19.3
  - @ifc-lite/wasm@2.0.0
  - @ifc-lite/data@2.0.0
  - @ifc-lite/extensions@0.3.0
  - @ifc-lite/create@1.15.1
  - @ifc-lite/ids@1.15.4
  - @ifc-lite/mcp@0.2.1
  - @ifc-lite/query@1.14.8
  - @ifc-lite/sdk@1.16.1
  - @ifc-lite/viewer-core@0.2.4
  - @ifc-lite/mutations@1.15.1

## 0.9.0

### Minor Changes

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Introduce `@ifc-lite/extensions` package and the `ifc-lite ext` CLI
  subcommand — the Phase 0 foundation of the user-customization /
  AI-authored-extensions system designed in
  `docs/architecture/ai-customization/`.

  The package exposes:

  - **Manifest validator** — hand-rolled, dependency-free; produces
    structured `{ path, code, hint }` errors for use by the future
    AI repair loop.
  - **Capability grammar** — parser, matcher, OCAP catalogue, risk
    classifier, and set-diff for re-consent flows.
  - **`when` clause language** — parser + evaluator for the slot
    visibility expressions used by host UI.
  - **`SlotRegistry`** — in-memory pub/sub for contribution points;
    the substrate for Phase 1's host UI bindings.
  - **Bundle loader and `.iflx` pack/unpack** — directory and gzipped
    JSON envelope variants, deterministic round-trip.

  The CLI adds `ifc-lite ext validate <path>` (returns structured JSON
  with `--json`) and `ifc-lite ext init <dir>` (scaffolds a minimal
  valid bundle).

  No host integration yet. UI loader, runtime activation, sandbox
  wiring, audit log, AI authoring, flavors, and self-improvement loops
  arrive in subsequent phases.

- [#690](https://github.com/LTplus-AG/ifc-lite/pull/690) [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d) Thanks [@louistrue](https://github.com/louistrue)! - Phase 5 prototype — Ed25519 signing for extension bundles.

  The hosted registry is gated on a decision criterion (50 flavors / 10
  authors before opening), but the cryptographic kernel ships today so
  the design isn't abstract and authors can sign bundles before any
  registry exists.

  New design doc:
  `docs/architecture/ai-customization/10-registry-and-signing.md` —
  distribution threat model, signing scheme, key management, signed
  envelope shape, verification flow, registry architecture sketch,
  trust UX (TOFU), revocation, phase 5 build plan, non-goals, open
  questions.

  New `@ifc-lite/extensions/signing` module:

  - **Keys** — `generateKeyPair`, `exportPublicKey`, `exportPrivateKey`,
    `importPublicKey`, `importPrivateKey`, `fingerprintFromBytes`.
    Uses WebCrypto Ed25519 (Node ≥ 18.17, modern browsers). Keys
    serialise as `.iflk` JSON files with format/version/algorithm
    discriminator. Fingerprints are colon-separated SHA-256 of the
    raw 32-byte public key.
  - **Canonical hashing** — `canonicalContentHash` produces a
    deterministic SHA-256 over the bundle's file map. Insertion-order-
    independent; uses ASCII unit/record separators between
    path/bytes/record to make segment boundaries unambiguous.
  - **Sign / verify** — `signBundle` produces a `SignatureBlock`
    committed to the canonical hash. `verifyBundle` recomputes, checks
    format, imports key, runs `crypto.subtle.verify`. Throws
    `SignatureMismatchError` on any failure;
    `SignatureFormatError` for envelope-shape problems;
    `KeyFormatError` for malformed key files.

  `.iflx` envelope extension:

  - Optional `signature` field on pack / unpack.
  - `packBundle(bundle, signature?)` accepts a signature argument.
  - New `unpackBundleWithSignature(bytes)` returns
    `{ bundle, signature? }` so callers (loader, CLI) can verify and
    display the signer fingerprint.
  - Existing `unpackBundle` continues to work — signed bundles unpack
    fine, the signature is silently ignored. Backward-compatible.

  New CLI subcommands under `ifc-lite ext`:

  - `keygen --out <prefix> [--label <name>]` — Ed25519 keypair, writes
    `.public.iflk` and `.private.iflk`. Best-effort POSIX 0600 on the
    private file.
  - `pack <bundle-dir> [--out <bundle.iflx>] [--sign --key <private.iflk>]`
    — pack a bundle directory into `.iflx`, optionally signed.
  - `sign <bundle> --key <private.iflk> [--out <bundle.iflx>]` —
    attach a signature to an existing bundle (directory or unsigned
    `.iflx`).
  - `verify <bundle.iflx> [--key <public.iflk>] [--json]` — inspect
    a `.iflx`, optionally checking the signer matches an expected
    public key. JSON mode emits a structured envelope.

  Package-side housekeeping:

  - `packages/extensions/tsconfig.json`: added `"DOM"` to `lib` so
    WebCrypto types (`CryptoKey`, `CryptoKeyPair`) are available. Was
    already implicitly required for `crypto.subtle` calls in
    `storage/hash.ts`.
  - Top-level barrel exports the new signing surface.

  Tests: 333 (up from 307 / +26). New coverage: keypair generation
  identity, public/private key file round-trip, canonical hash
  determinism and order-independence, sign+verify happy path,
  content tamper detection, contentHash tamper, substituted public
  key, algorithm/format error paths, signed `.iflx` envelope
  round-trip, tamper detection through the pack→unpack→verify chain.
  Smoke-tested end-to-end against the canonical `good` bundle
  fixture.

  Plan tracked in `09-implementation-plan.md` — P5.T2 closed,
  P5.T1/T3-T8 remain gated on the registry decision.

### Patch Changes

- Updated dependencies [[`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`8b22fc0`](https://github.com/LTplus-AG/ifc-lite/commit/8b22fc048da4fa94abbb5298aa509d90ab53cb2d), [`f209e34`](https://github.com/LTplus-AG/ifc-lite/commit/f209e342c306041ea045bc108595676efa671eec)]:
  - @ifc-lite/extensions@0.2.0
  - @ifc-lite/wasm@1.19.0

## 0.8.0

### Minor Changes

- [#615](https://github.com/louistrue/ifc-lite/pull/615) [`7a7cf79`](https://github.com/louistrue/ifc-lite/commit/7a7cf79c181004f9974bd303181aeeaa97d6869d) Thanks [@louistrue](https://github.com/louistrue)! - Add `@ifc-lite/mcp` — Model Context Protocol server for ifc-lite, exposing
  the BIM runtime to any MCP-aware LLM agent (Claude Desktop, Cursor,
  ChatGPT, Goose, Windsurf, Zed, custom). v0.1 ships with stdio + Streamable
  HTTP transports, scope-gated tool surface across discovery / query /
  geometry / validation (IDS + audit) / mutation / BCF / bSDD / diff /
  export / viewer, an `ifc-lite://` resource scheme, eleven pre-baked
  prompt templates, and an `ifc-lite mcp` CLI subcommand.

  The 3D viewer is a first-class workflow:
  • `viewer_open` boots the WebGL viewer in-process and swaps streaming
  adapters into the headless backend so every `bim.viewer.*` /
  `bim.visibility.*` call drives the live scene.
  • `viewer_colorize`, `viewer_isolate`, `viewer_fly_to`,
  `viewer_color_by_property`, `viewer_set_section` make agent-driven
  visualization a single tool call.
  • User picks in the browser flow back to MCP via SSE and surface as
  `notifications/resources/updated` on `ifc-lite://viewer/selection`.
  `viewer_get_selection` reads the latest pick; `viewer_wait_for_selection`
  blocks until the next click.
  • `viewer_ask` emits agent-friendly wording so the agent can request
  user permission before opening a browser tab.
  • CLI flags `--viewer`, `--viewer-port`, and `--open` automate startup.

### Patch Changes

- Updated dependencies [[`7a7cf79`](https://github.com/louistrue/ifc-lite/commit/7a7cf79c181004f9974bd303181aeeaa97d6869d), [`7a7cf79`](https://github.com/louistrue/ifc-lite/commit/7a7cf79c181004f9974bd303181aeeaa97d6869d)]:
  - @ifc-lite/ids@1.14.11
  - @ifc-lite/mcp@0.2.0

## 0.7.0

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

- Updated dependencies [[`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`1309f8c`](https://github.com/louistrue/ifc-lite/commit/1309f8cba128b3b6237ebfb9831bf359c426a742), [`16d7a63`](https://github.com/louistrue/ifc-lite/commit/16d7a6361a78bb39a2bd61bba6990db5d3df0c04), [`945bb30`](https://github.com/louistrue/ifc-lite/commit/945bb30061ca044f4a51001f7299c17350ce99cf), [`25c9877`](https://github.com/louistrue/ifc-lite/commit/25c9877969d2dcccb9c4e61f57b188cbf5fbbc3c), [`18c6a37`](https://github.com/louistrue/ifc-lite/commit/18c6a37f1cc1426daa32ee60457dd0580a5257f5)]:
  - @ifc-lite/create@1.15.0
  - @ifc-lite/mutations@1.15.0
  - @ifc-lite/sdk@1.15.0
  - @ifc-lite/sandbox@1.15.0
  - @ifc-lite/parser@2.2.0
  - @ifc-lite/query@1.14.7
  - @ifc-lite/wasm@1.16.7
  - @ifc-lite/export@1.18.0

## 0.6.2

### Patch Changes

- [#494](https://github.com/louistrue/ifc-lite/pull/494) [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5) Thanks [@louistrue](https://github.com/louistrue)! - Remove recursive package `prebuild` hooks and run TypeScript via `pnpm exec` so workspace builds resolve correctly on Windows.

- Updated dependencies [[`7a1aeb7`](https://github.com/louistrue/ifc-lite/commit/7a1aeb7fabdb4b9692d02186fe4254fc561bece4), [`ec0d3a0`](https://github.com/louistrue/ifc-lite/commit/ec0d3a0e4c7f9eaeb26ab0a724fd76d955e52ac5)]:
  - @ifc-lite/wasm@1.16.1
  - @ifc-lite/bcf@1.15.2
  - @ifc-lite/create@1.14.5
  - @ifc-lite/data@1.15.1
  - @ifc-lite/encoding@1.14.6
  - @ifc-lite/export@1.17.2
  - @ifc-lite/ids@1.14.9
  - @ifc-lite/mutations@1.14.5
  - @ifc-lite/parser@2.1.6
  - @ifc-lite/query@1.14.6
  - @ifc-lite/sandbox@1.14.5
  - @ifc-lite/sdk@1.14.6
  - @ifc-lite/viewer-core@0.2.3

## 0.6.1

### Patch Changes

- [#461](https://github.com/louistrue/ifc-lite/pull/461) [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7) Thanks [@louistrue](https://github.com/louistrue)! - Clean up package build health for georeferencing work by fixing parser generation issues, making export tests resolve workspace packages reliably, removing build scripts that masked TypeScript failures, tightening workspace test/build scripts, productizing CLI LOD generation, centralizing IFC GUID utilities in encoding, and adding mutation test coverage for property editing flows.

- Updated dependencies [[`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7), [`6ce40dd`](https://github.com/louistrue/ifc-lite/commit/6ce40ddb0cace5f83c2438d2d4c4bd47703468f7)]:
  - @ifc-lite/data@1.15.0
  - @ifc-lite/export@1.17.1
  - @ifc-lite/parser@2.1.5
  - @ifc-lite/query@1.14.5
  - @ifc-lite/encoding@1.14.5
  - @ifc-lite/bcf@1.15.1
  - @ifc-lite/mutations@1.14.4
  - @ifc-lite/ids@1.14.8

## 0.6.0

### Minor Changes

- [#388](https://github.com/louistrue/ifc-lite/pull/388) [`30e4f04`](https://github.com/louistrue/ifc-lite/commit/30e4f048dba5e615f44d3d358cdec56dfc83eb14) Thanks [@louistrue](https://github.com/louistrue)! - Add 3D viewer package and CLI `view`/`analyze` commands for interactive browser-based model visualization with REST API

### Patch Changes

- [#382](https://github.com/louistrue/ifc-lite/pull/382) [`55a8227`](https://github.com/louistrue/ifc-lite/commit/55a82272390ae9b89d90f121c984c24fe9bd8a73) Thanks [@louistrue](https://github.com/louistrue)! - Fix GlobalId uniqueness validation to only check entity types that inherit from IfcRoot, using the schema registry dynamically instead of scanning all entities

- Updated dependencies [[`30e4f04`](https://github.com/louistrue/ifc-lite/commit/30e4f048dba5e615f44d3d358cdec56dfc83eb14)]:
  - @ifc-lite/viewer-core@0.2.0

## 0.5.1

### Patch Changes

- [#380](https://github.com/louistrue/ifc-lite/pull/380) [`7fb3572`](https://github.com/louistrue/ifc-lite/commit/7fb3572fe3d3eb8076fca19e26a324c66bd819de) Thanks [@louistrue](https://github.com/louistrue)! - Fix 10 bugs from v0.5.0 test report

  **@ifc-lite/cli:**

  - fix(eval): `--type` and `--limit` flags no longer parsed as part of the expression
  - fix(mutate): support multiple `--set` flags and entity attribute mutation (`--set Name=TestWall`)
  - fix(mutate): restrict ObjectType writes to entities that actually define that attribute
  - fix(ask): exterior wall recipe falls back to all walls with caveat when IsExternal property is missing
  - fix(ask): WWR calculation uses exterior wall area per ISO 13790, falls back only when IsExternal data is truly missing
  - fix(ask): generic count recipe matches any type name (`how many piles` → IfcPile)
  - fix(ask): add largest/smallest element ranking recipes
  - fix(stats): add IfcPile and IfcRamp to element breakdown
  - fix(query): warn when group-by aggregation yields all zeros (missing quantity data)

  **@ifc-lite/create:**

  - fix: generate unique GlobalIds using crypto-strong randomness (Web Crypto API) with per-instance deduplication

- Updated dependencies [[`7fb3572`](https://github.com/louistrue/ifc-lite/commit/7fb3572fe3d3eb8076fca19e26a324c66bd819de)]:
  - @ifc-lite/create@1.14.4

## 0.5.0

### Minor Changes

- [#376](https://github.com/louistrue/ifc-lite/pull/376) [`7d3843b`](https://github.com/louistrue/ifc-lite/commit/7d3843b3e94e2d6e24863cc387469df722d48428) Thanks [@louistrue](https://github.com/louistrue)! - Comprehensive CLI bug fixes and new features:

  **Bug fixes:**

  - `--version` now reads from package.json (was hardcoded "0.2.0")
  - `eval --type`/`--limit` flags no longer concatenated into expression string
  - `--where` filter now searches both property sets and quantity sets for numeric filtering
  - `export --storey` properly filters entities by storey (was silently ignored)
  - Quantities available as export columns (e.g. `--columns Name,GrossSideArea`)
  - `--unique material`, `--unique storey`, `--unique type` now supported
  - `--avg`, `--min`, `--max` aggregation flags produce actual computed results
  - `eval --json` wraps output in a JSON envelope
  - `--type Wall` auto-prefixes to `IfcWall` with a note
  - `--sum` with non-existent quantity shows helpful error and suggestions
  - `--group-by` validates keys and errors on invalid options
  - `--limit` with `--group-by` now limits groups, not entities

  **New features:**

  - `stats` command: one-command building KPIs and health check (exterior wall area, GFA, material volumes)
  - `mutate` command: modify properties via CLI with `--set` and `--out`
  - `ask` command: natural language BIM queries with 15+ built-in recipes
  - `--sort`/`--desc` flags for sorting query results by quantity values
  - `--group-by` now works with `--avg`, `--min`, `--max` (not just `--sum`)

## 0.4.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [[`e20157b`](https://github.com/louistrue/ifc-lite/commit/e20157bd8c0a61e3ec99ea8bae963fba4862517c)]:
  - @ifc-lite/sdk@1.14.5

## 0.3.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [[`d2ebb34`](https://github.com/louistrue/ifc-lite/commit/d2ebb3457e261934df41c8f7f647531de6198078)]:
  - @ifc-lite/data@1.14.4
  - @ifc-lite/parser@2.1.2
  - @ifc-lite/ids@1.14.5

## 0.2.0

### Minor Changes

- [#364](https://github.com/louistrue/ifc-lite/pull/364) [`385a3a6`](https://github.com/louistrue/ifc-lite/commit/385a3a62f71f379e13a2de0c3e6c9c4208b9de14) Thanks [@louistrue](https://github.com/louistrue)! - Add @ifc-lite/cli — BIM toolkit for the terminal. Query, validate, export, create, and script IFC files from the command line. Designed for both humans and LLM terminals (Claude Code, Cursor, etc.). Includes headless BimBackend, 10 commands (info, query, props, export, ids, bcf, create, eval, run, schema), JSON output mode, and pipe-friendly design.

### Patch Changes

- Updated dependencies [[`0f9d20c`](https://github.com/louistrue/ifc-lite/commit/0f9d20c3b1d3cd88abffc27a2b88a234ef8c74c8)]:
  - @ifc-lite/parser@2.1.1
  - @ifc-lite/export@1.15.1
