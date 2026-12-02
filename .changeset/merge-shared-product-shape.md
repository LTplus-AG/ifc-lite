---
"@ifc-lite/export": patch
---

Merging two files that hold the same product no longer loses the second file's shape when the first has none. The kept product takes the second file's shape, and its placement too when it has none, as long as the shape cannot move: the placements must resolve to the same position, and the shape must sit in the merged file's own context. When a repeated product's shape or placement differs and is not used, the merge reports it once in its warnings, with the count and the first GlobalIds.
