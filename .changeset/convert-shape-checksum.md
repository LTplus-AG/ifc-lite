---
"@ifc-lite/cli": minor
"@ifc-lite/ifcx": patch
---

`ifc-lite convert --ifcx-mode products` now stops before writing a partial IFC file when a recorded shape is missing, lacks a valid bake marker, is stored at the wrong content path, or fails its checksum. CLI 0.61.0 documented this as a warning that still wrote the remaining products; the command now exits 1 and writes no output. The error names the element and output so you can regenerate the affected geometry.
