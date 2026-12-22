---
"@ifc-lite/site-context": minor
---

`matchContextSubject` accepts any project outline instead of only a rectangle, and matches a context building together with its parts. Each match lists the features of the building in `indices`.

The parcel at a footprint is now looked up at the exact centre of the footprint, also when it has many corners. Before, rounding could move that point by several metres.
