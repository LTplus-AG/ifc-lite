---
"@ifc-lite/wasm": patch
---

A product now reports each failed `IfcBooleanResult` or `IfcBooleanClippingResult` item of its representation once. Before, a product that produced no mesh could report none (#14193), a discarded meshing attempt could use up the only report of an item that several products share (#14192), and a product that reused another product's cached boolean reported nothing (#4083). For these items the totals no longer depend on element order, thread timing or browser workers. They can be higher than before for models with shared or identical failing booleans.

Two cases still count as before. A product placed from an `IfcMappedItem` whose source mesh or instanced template came from another product does not repeat the failures inside that source, so that count can vary with thread timing. A failed boolean inside an `IfcCsgSolid` is not tracked per item, so one product can report it more than once when its meshing is retried.
