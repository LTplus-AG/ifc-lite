---
"@ifc-lite/viewer": patch
---

When GPU memory fills while streaming a very large model, city-wide and displaced tiles without a voxel box can receive sampled stand-ins after an upload is refused. After eviction, a tile can receive stand-ins only while it remains a demand target. Flat stand-ins sample across the tile beyond the first 64 products, and long mapped shapes reserve slots alongside shorter instances.

The missing-parts warning also checks the measured bounds of refused tiles without a voxel box when the camera moves to an overview.
