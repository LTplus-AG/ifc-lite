---
"@ifc-lite/pointcloud": patch
---

Match PLY `end_header` only as a standalone trimmed line and compute both PLY and PCD `bodyOffset` values in exact UTF-8 byte offsets so comments containing `end_header` or multi-byte UTF-8 characters do not shift binary payload reads.
