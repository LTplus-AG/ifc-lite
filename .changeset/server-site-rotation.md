---
"@ifc-lite/viewer": patch
---

Preserve site rotation when opening a moved and rotated model through the processing server's one-shot JSON and Parquet responses (`mesh_coordinate_space: "site_local"` with `site_transform`), keeping 3D geometry, instanced shapes, bounds, and world-position exports aligned with the file's placement.
