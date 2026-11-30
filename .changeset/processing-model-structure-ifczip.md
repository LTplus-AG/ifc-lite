---
"@ifc-lite/wasm": minor
---

Rust crates (`ifc-lite-processing`), additive. `Features::model_structure` (off by default) makes `process` emit `ProcessingSink::on_model_structure(ModelStructure)` once before the first batch: every `IfcBuildingStorey` as `BuildingStorey` (name, authored `Elevation` and resolved placement Z, both in metres) and the `IfcRelAssociatesMaterial` rows of `DataModel::materials` (layer sets included, thickness in metres), read from the pass's own scan instead of a second read of the file. `unwrap_ifczip(bytes, max_bytes)` accepts `.ifcZIP` input with the TypeScript loader's single-model rule and a bounded decompressed size, and passes other bytes through; it is on by default as the `ifczip` feature, native targets only. The crate docs open with a worked example reading storeys, georeferencing, grids and material layers from one pass. The npm packages do not change.
