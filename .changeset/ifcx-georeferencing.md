---
"@ifc-lite/export": minor
"@ifc-lite/ifcx": minor
"@ifc-lite/parser": minor
"@ifc-lite/cli": patch
"@ifc-lite/viewer": minor
---

An IFCX export writes the georeferencing of the model, with the edits of the session over it. Before, neither was in the file. The offsets and the scale are converted to metres, the unit of IFCX geometry. A changes-only file holds an edited georeferencing, also when that is the only edit.

`Ifc5Exporter` takes the edits as `georefMutations`. What the format cannot hold, such as a reference system without an EPSG code or an incomplete map conversion, is left out and named with the reason in `stats.georeferencingLeftOut`. The viewer and `ifc-lite convert --schema IFC5` show it. `resolveIfc5Georeference` gives the same answer before an export. A georeferencing that a shared room cleared stays out of the file, and a changes-only file takes it away from its source.

`@ifc-lite/ifcx` exports `checkIfcxGeoreference`, the rule of its reader, for writers, and `parseIfcx` returns the paths of the nodes that carry the value as `georeferencePaths`. In `@ifc-lite/parser`, `MapConversion.unstated` names the coordinates the file does not state, which are still read as 0, `MapConversion.zeroFactors` names factors the file states as 0, `IfcDataStore.sourceGeoreferencing` keeps what the file states where a shared room replaced `georeferencing`, and `GeoreferenceInfo.ifcxPaths` holds those paths.
