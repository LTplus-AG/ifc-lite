---
"@ifc-lite/wasm": patch
---

The Rust mutation-log writer (`exportStep` with a mutation log) now handles an `IfcRelDefinesByProperties` over several sets as `StepExporter` does. An edit that takes an element off one of the sets gives that element its own relation for the sets it keeps, instead of leaving the old set on it or dropping the others. A relation the session created or edited is written with the typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))`, each set gets its own relation in IFC2X3, and these relations keep their order in the file.
