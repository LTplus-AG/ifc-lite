---
"@ifc-lite/ifcx": patch
---

Eliminate quadratic set copying, array shifting, and linear edge-name scans in composed-graph traversal helpers (`findTraversalSeeds`, `walkComposedFrames`, `getFrameLineage`, `collectIncomingEdgeNames`).
