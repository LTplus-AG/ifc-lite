---
"@ifc-lite/viewer": patch
---

Models opened before the update are read from the file once more, so saved geometry from an older version no longer hides the geometry corrections in this release. This includes the tiles kept for very large files, which are replaced in place.
