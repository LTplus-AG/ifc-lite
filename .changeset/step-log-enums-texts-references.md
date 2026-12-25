---
"@ifc-lite/wasm": patch
---

Rust only, in `ifc-lite-export`. An export with a mutation log now writes enumerations and texts set by name as the schema of the file declares them. In IFC2X3 and IFC4X3 files some enumerations were written as text, and a text such as `#7` as a reference. A reference with leading zeros, such as `#0028`, is now found and written as `#28`; the record it names could be missing from the file before (#14996).
