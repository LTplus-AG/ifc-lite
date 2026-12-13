---
"@ifc-lite/wasm": minor
---

Add compact leaf-tile sparse meshing bindings (`sparseInstallFiltered`, `meshUnboundedTileSparse`, `sparseEndTile`) to `IfcAPI`. Leaf tiles mesh through the canonical `produce_element_meshes_owned_styled` pipeline with full authored `IfcStyledItem`, `IfcRelAssociatesMaterial`, and `IfcIndexedColourMap` resolution via `resolve_prepass`, preserve cross-file `IfcRepresentationMap` instancing at `count == 1` even under RTC shifts, and pack outputs into 20 B/vertex `u16` flat pages, 16 B/vertex prototypes, and 56 B instance records.
