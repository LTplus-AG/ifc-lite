---
'@ifc-lite/flow-nodes': patch
'@ifc-lite/rhino3dm': patch
---

Replace the remaining `as unknown as` casts in `readXlsxTable` and `readApi` with exact `ArrayBuffer` narrowing and an exhaustive runtime binding guard, with no public API or behavior change.
