---
"@ifc-lite/merge": patch
---

Layer merge, rebase, diff, and revert now keep their incremental fast path when a layer history includes deleted or restored elements, instead of re-reading and hashing the entire model on every side. Mass deletions and deep hierarchies that conflict with edits on descendant elements also scale linearly rather than re-filtering all merge operations or re-walking ancestor chains per conflict.
