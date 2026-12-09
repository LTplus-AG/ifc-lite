---
"@ifc-lite/pointcloud": patch
---

Distinguish genuine E57 file truncation (`src.size < requiredPhysicalEnd`) from an unexpected I/O short read on a full-size source in `readE57LogicalRange`, and reject negative logical offsets or lengths.
