---
"@ifc-lite/wasm": patch
---

A product now reports each failed `IfcBooleanResult` or `IfcBooleanClippingResult` item of its representation once. Before, a product that produced no mesh could report none (#14193), a discarded meshing attempt could use up the only report of an item that several products share (#14192), and a product that reused another product's cached boolean reported nothing (#4083). For these items, which product meshes first and how work is split between threads or browser workers no longer decide whether a failure is reported. Failures caused by the per-product CSG budget can still vary, because a reused mesh spends none of it. Totals can be higher than before for models with shared or identical failing booleans.

`productsWithFailures` now includes the products these items belong to. In Rust, `ProducedElementMeshes::csg_failures` lists them under the product id and keeps the first 64 records of an item; `StyledElementMeshes::take_failed_items` and `GeometryRouter::finish_product_failures` give the exact counts. Records taken with `take_failed_items` are no longer in `csg_failures`, so a caller that uses both has to add them up.

Some cases still count as before. A product placed from an `IfcMappedItem` whose source mesh or instanced template came from another product does not repeat the failures inside that source, so that count can vary with thread timing. A failed boolean inside an `IfcCsgSolid` is not tracked per item, so one product can report it more than once when its meshing is retried, and it raises the totals without raising `productsWithFailures`.
