---
"@ifc-lite/cli": patch
"@ifc-lite/ifcx": patch
---

`ifc-lite convert --ifcx-mode products` now stops before writing a partial IFC file when a recorded shape is missing or fails its checksum. The error names the element and output so you can regenerate the affected geometry.
