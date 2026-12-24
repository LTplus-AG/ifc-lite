---
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

Extracting part of a damaged IFC file (`extract-entities`, `model_extract`) no longer writes relations with references to records that the file does not have. An assembly keeps the parts, and an element the openings, projections and surface features, that are there. An `OwnerHistory` that is missing in the file is written as `$`.
