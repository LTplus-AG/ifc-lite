---
"@ifc-lite/viewer": patch
---

Choosing another EPSG code for a georeferenced model now also replaces the map zone, projection and geodetic datum. Before, a model in UTM zone 32N that was moved to Swiss LV95 kept `32N` in the exported file, and a code listed without a projection kept the old `UTM`. What the new coordinate system names is filled in; what it does not name is cleared. The height reference stays as you set it.
