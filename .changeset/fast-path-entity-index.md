---
"@ifc-lite/viewer": patch
---

Opening a small IFC file (2 to 10 MB) reads its records once instead of twice: the model data now reuses the record index that the geometry has already built. If that index is missing, the file is read as before.
