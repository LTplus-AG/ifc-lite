---
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

In streamed IFC files, objects without an `ObjectPlacement` (`$`) now get an unknown position instead of being placed at the origin, so objects whose geometry lies far from the origin open in view without triggering redundant placement lookups. Objects with an explicit placement at the origin keep their position. If a product has no usable placement and produces no drawable geometry, the viewer reports it. Saved scans are rebuilt once.
