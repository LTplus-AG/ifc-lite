---
"@ifc-lite/query": patch
"@ifc-lite/viewer": patch
---

Room areas now show for IFC2X3 files: a `Qto_SpaceBaseQuantities.NetFloorArea` (or any `Qto_<X>BaseQuantities`) lookup falls back to the legacy `BaseQuantities` set when no `Qto_` set carries the quantity, so the space schedule, export columns and 2D space tags are no longer blank.
