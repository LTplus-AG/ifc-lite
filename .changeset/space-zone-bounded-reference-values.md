---
"@ifc-lite/server-bin": patch
---

The `properties` map on IfcSpace/IfcZone meshes now writes an `IfcPropertyBoundedValue` range lower bound first (`10..30`, where it wrote `30..10`) and an `IfcPropertyReferenceValue` as the referenced object's name (else its identification, else `#id`) instead of its usage name, as the data model and the TypeScript parser already do. A reference with no target is now left out. The server's JSON response cache moves to `-json-v9`, so each file is parsed once more on its next `POST /api/v1/parse`.
