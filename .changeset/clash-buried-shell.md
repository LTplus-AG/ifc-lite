---
"@ifc-lite/clash": patch
"@ifc-lite/wasm": patch
---

Detect buried disconnected shells in both the TypeScript and Rust narrow-phase clash kernels even when a sibling shell extends outside the host element's AABB, without misclassifying a solid that exactly fills a hollow cavity. Each mesh is split into its shells once, so a large mesh that meets many elements is not split again for every pair.
