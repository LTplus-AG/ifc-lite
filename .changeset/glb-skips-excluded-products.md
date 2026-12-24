---
"@ifc-lite/wasm": patch
---

`exportGlb` no longer builds the shapes of products it leaves out. The lists of hidden products, isolated products and hidden IFC classes (for example `IfcSpace,IfcOpeningElement`) used to be applied after every shape had been computed; now such a product is skipped. The file that comes out is the same: an opening that is left out still cuts its wall. The same holds for `ifc-lite export --format glb` with a filter such as `--type`.
