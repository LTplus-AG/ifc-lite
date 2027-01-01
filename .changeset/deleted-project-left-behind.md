---
"@ifc-lite/parser": minor
"@ifc-lite/export": minor
"@ifc-lite/wasm": minor
"@ifc-lite/server-bin": minor
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

A save says so when a deleted `IfcProject` leaves its contents behind in another length unit (#16082).

- Deleting an `IfcProject` keeps its elements and its map conversion in the file. Readers then take their numbers in the length unit of a project that is left, so between metres and millimetres they are 1000 times too large or too small. Both STEP exporters now warn, with the deleted project, both units, the number of elements and the factor. The viewer shows the warning in every language, and the SDK, the CLI and the MCP server report it like the other warnings of a save.
- The new warning codes of `@ifc-lite/export` are `deletedProjectElements` and `deletedProjectMap`, and `deletedProjectUnknownUnit` and `deletedProjectMapUnknownUnit` where a unit cannot be read.
- The written file is the same as before. There is no warning if the units are equal or nothing of the project is left.
- `@ifc-lite/parser` exports `projectLengthUnitScale` and `propertySetOwnerProject`.
