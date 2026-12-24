---
"@ifc-lite/wasm": patch
---

The Rust mutation-log writer (`exportStep` with a mutation log) now handles an `IfcRelDefinesByProperties` over several sets as `StepExporter` does. An edit that takes an element off one of the sets gives that element its own relation for the sets it keeps, instead of leaving the old set on it or dropping the others. A relation the session created or edited is written with the typed `IFCPROPERTYSETDEFINITIONSET((#a,#b))`. In IFC2X3 every relation names one set and every set is named by one relation, with the same warnings. An added relation never takes a `GlobalId` that another record of the model has. Text marked with `stepString`, such as a name `#12`, is saved as that text and no longer as `[object Object]`.
