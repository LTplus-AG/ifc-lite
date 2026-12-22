---
"@ifc-lite/wasm": patch
---

Mesh checks no longer certify degenerate input as closed. A rejected edge walk no longer reports clean defect counts. Exact closure rejects missing vertices, partial triangles and non-finite corners. The orienter refuses incomplete triangles and preserves valid large grid keys throughout the signed 64-bit range. The orienter no longer reports a lone needle or collapsed triangle, or a mesh with a NaN or infinite corner, as closed and orientable. Volume references ignore unreferenced positions. The T-junction repair now handles position buffers with stray floats and, where it may add vertices, a `-0.0` corner. The index cleanups, the T-junction repair and the clip to a box now clear stale plane tags when they drop a triangle. Weld and clip scratch buffers are sized to the vertices a mesh actually uses.
