---
"@ifc-lite/cli": patch
---

`diff --by-content --geometry` and `git-diff` no longer report unchanged elements of a model at map coordinates as changed when another element was added, removed or moved, and `git-merge` pairs elements with new GlobalIds in such a model. Files that are compared are now meshed against the same offset.
