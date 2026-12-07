---
"@ifc-lite/wasm": minor
---

`ifc-lite-core`: `GeoRefExtractor::extract_with_details_skipping_property_sets` reads a model's georeference from its entities and `IfcSite` alone, without the IFC2X3 property sets. `GeoRefExtractor::candidate_type` and `GeoRefExtractor::scan_candidates` give the `entity_types` the extract functions take, so callers no longer copy the candidate list.
