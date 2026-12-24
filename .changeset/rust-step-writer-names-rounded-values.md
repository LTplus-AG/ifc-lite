---
"@ifc-lite/wasm": minor
"@ifc-lite/geometry": minor
---

Saving edits through the Rust writer now says which whole numbers it changed, with the same lines as `StepExporter`.

`exportStepWithWarnings` takes the arguments of `exportStep` and returns `{ content, warnings }`. The warnings name every value rounded because its property, quantity or attribute holds whole numbers only, and every property left without a value for that reason. `exportStep` itself still returns the file alone.

A fraction set by name or by position in an attribute that holds whole numbers only is now rounded here too, also inside a list such as `RefLatitude` of `IfcSite` or `CoordIndex` of a face set. It used to be written as it was, which is not valid there.

In Rust, `export_step_json_with_warnings` returns the same warnings. `export_merged_models_with_logs` lists the rounded values that are in the merged file, and now also passes on every other warning about the edits of a model, with the id of the model in front, each once. The lines about records left out of the file now write the class in the IFC spelling, such as `IfcRelAggregates`, as `StepExporter` does.
