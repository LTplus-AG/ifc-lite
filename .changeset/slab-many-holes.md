---
"@ifc-lite/wasm": patch
---

Slabs with many holes in their own outline keep the void formers cast into them. Such holes leave tiny seams in the slab's surface. A slab with many of them counted as open, and its closed cavities went through the slow cuts, which could fail or cut them through the slab without a report. The seams are now closed first, when every one of them can be closed without moving a corner and the volume stays the same (#14136).
