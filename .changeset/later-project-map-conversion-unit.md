---
"@ifc-lite/parser": minor
"@ifc-lite/export": minor
"@ifc-lite/georef-check": minor
"@ifc-lite/sdk": minor
"@ifc-lite/cli": minor
"@ifc-lite/server-client": minor
"@ifc-lite/server-bin": minor
"@ifc-lite/wasm": minor
"@ifc-lite/viewer": patch
---

In a file with several projects, the map conversion of a later project is read in that project's length unit, not the first project's. Before, a model in millimetres next to one in metres landed in the wrong place on the map and at the wrong size, and saving the IFC2X3 map properties (`ePSet_MapConversion`) wrote numbers in the wrong unit. This holds for the viewer, the globe, the location map, KMZ, DXF and IFCX export, merging, saving in TypeScript and in the Rust engine, the CLI site context, shared rooms and the server answer. A rigid operation of a later project is read in that project's plane-angle unit, or in the first project's when it declares none. Files with one project, or with several projects in the same units, are unchanged.

Saving follows the same rule. When such a file has only property sets, or its map conversion is replaced, the new `IfcMapConversion` goes on a representation context of the project the georeference belongs to, so its numbers are read back in the unit they were written in. Map conversions and property sets of different projects are each written in the unit of their own project, which is the one the saved file puts them in when this session moved their object. A new georeference that belongs to no later project is in the first project's unit, so it goes on a context of a project in that unit. Which project a context belongs to is taken from the file as it is saved. If no such context exists, no map conversion is written (`georefNoContext`). Property sets named in an `IfcPropertySetDefinitionSet` are found like those named alone.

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
