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

`GeoreferenceInfo` gains an optional `projectLengthUnitScale`, set only when the georeference belongs to a later project in another length unit; `georeferenceLengthUnitScale(info, fileScale)` returns the unit to read a map conversion with. The metadata of the server answer, and `ModelMetadata` of `@ifc-lite/server-client`, gain `georeferencing_length_unit_scale` and `georeferencing_units_refused`.

For files whose georeference belongs to a later project only, these now return less or say they cannot judge:

- `@ifc-lite/parser`: when the units of that project cannot be read, `extractGeoreferencingOnDemand` returns no map conversion, no matrix and no source, only the CRS, where it returned a placement read in the first project's units; the property sets and the site are not taken instead. The site fallback keeps latitude and longitude and marks the elevation as not stated.
- `@ifc-lite/wasm` and `@ifc-lite/server-bin`: the engine's georeference drops the coordinate operation the same way, or the site elevation, and names the project in `georeferencing_units_refused`.
- `@ifc-lite/export`: the IFCX export writes no map conversion for such a file, and saving edited IFC2X3 map properties leaves them unchanged (`georefSetsNoUnit`) when the unit of the project the map conversion belongs to cannot be read.
- `@ifc-lite/georef-check`: the report carries `notJudged` with the reason, and no findings, when the georeference is in another length unit than the file or its project's units cannot be read.
- `@ifc-lite/sdk`: the georeference doctor derives no site position for such a report (`blockedBy` `unavailable`).
- `@ifc-lite/cli`: `georef doctor` prints the reason under "Not judged". `site-context` now ends with an error when the units of that project cannot be read, where it gave a place read in the wrong unit.
