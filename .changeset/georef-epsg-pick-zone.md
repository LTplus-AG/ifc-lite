---
"@ifc-lite/viewer": patch
---

Choosing another EPSG code for a georeferenced model now also replaces the map zone. Before, a model in UTM zone 32N that was moved to Swiss LV95 kept `32N` in the exported file. The zone of the new coordinate system is filled in, or the field is cleared when it has none. The height reference stays as you set it.
