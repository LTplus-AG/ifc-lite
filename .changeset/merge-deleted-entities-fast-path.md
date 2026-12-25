---
"@ifc-lite/merge": patch
---

Merging, rebasing, comparing and reverting layers stay fast when the history contains deleted or restored elements: only the elements the new layers can affect are read, instead of the whole model on every side. Two copies of a layer that share an id but differ in raw content (Unicode form of a path, derived nodes, node order) are no longer taken for identical, so a merge plans the same operations as the full computation.
