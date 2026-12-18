---
"@ifc-lite/wasm": patch
---

Slab parts that take all openings of their host lose fewer of them. When many of the openings overlapped, attempts to merge them could use up the part's exact-cut allowance, and the remaining openings were cut as boxes or left uncut. Parts that hit this now take longer to mesh, because their openings are really cut. Parts with very many openings can still hit another limit and fall back to boxes, and merging overlapping openings is not faster.
