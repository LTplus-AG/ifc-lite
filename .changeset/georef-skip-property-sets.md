---
"@ifc-lite/wasm": minor
---

Rust only, in `ifc-lite-core`; nothing in the wasm package changes. `GeoRefExtractor::extract_with_details_skipping_property_sets` reads a model's georeference from its entities and `IfcSite` alone, without the property sets (`ePSet_MapConversion`, `ePSet_ProjectedCRS` and the IFC4X3 operation sets). `GeoRefExtractor::candidate_type` and `GeoRefExtractor::scan_candidates` give the `entity_types` the extract functions take, so callers no longer copy the candidate list.
