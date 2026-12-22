---
"@ifc-lite/wasm": major
---

`SpacePlateHandle.addFace` now refuses a ring of more than 16,384 vertices (the same ceiling `new SpacePlateHandle` already applies to wall segments) and throws `too many vertices for a space-plate room`. Before, an oversized ring was accepted, and because the ring's simplicity check compares every pair of edges, a large convex ring could block the thread for minutes. A ring at or under the ceiling behaves as before. This is `major` only because a call that used to return now throws for oversized input. No first-party code calls `addFace`.

`SimplifiedMeshes` getters (`renderPositions`, `localPositions`, `elementIds` and the other typed-array columns) now copy each column once, from wasm memory into the returned typed array, instead of first cloning it on the Rust heap. Their types and values are unchanged.
