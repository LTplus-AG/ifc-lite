---
"@ifc-lite/wasm": patch
---

The Rust mutation-log STEP writer now connects quantity edits on type objects to the quantity sets they own through `HasPropertySets`, writing a copy with untouched members preserved and repointing `HasPropertySets` to match the TypeScript exporter.

An export with a mutation log now stops with an error when an edit changes a quantity set that a type object has only through an `IfcRelDefinesByProperties`, as the TypeScript exporter does.
