---
"@ifc-lite/create": patch
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

STEP export keeps every property set of an element or a type that has several sets of one name. After an edit in one of them, a type could lose the other set, and the sets lost their GlobalIds, their descriptions and the value types of properties nobody had edited. Each set is now written with its own, wherever valid and distinct GlobalIds tell the sets apart. Where sets of one name have different descriptions, the Rust export leaves them out.

A copy of an element with an edited property now keeps the other properties of that set as the file has them, also where the edit view reads the file only. Values with bounds came back empty, and lists, tables and nested properties came back as text.
