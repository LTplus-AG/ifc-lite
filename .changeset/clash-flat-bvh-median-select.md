---
'@ifc-lite/clash': patch
---

The Rust clash engine builds its per-element triangle BVH 2-5× faster: nodes live in one flat array and each split takes the median with `select_nth_unstable_by` instead of a full sort. The tree, the traversal order and every reported clash are unchanged, bit for bit.
