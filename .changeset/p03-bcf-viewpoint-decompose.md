---
"@ifc-lite/bcf": patch
---

Decompose `@ifc-lite/bcf` viewer coordinate and camera conversions out of `viewpoint.ts` and remove the internal import cycle with `section-plane-conversion.ts` with no public API change.
