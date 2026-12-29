---
"@ifc-lite/bcf": patch
---

Drive BCF viewpoint import from markup `<Viewpoints>`/`<ViewPoint>` declarations with topic-scoped O(1) lookups, match unused `.bcfv` files by GUID before falling back to snapshot-only entries, isolate topic-level `snapshot.png` from unrelated viewpoints, and omit `.bcfv` on BCF 3.0 export for snapshot-only viewpoints so BCF 2.1 and 3.0 round-trip cleanly.
