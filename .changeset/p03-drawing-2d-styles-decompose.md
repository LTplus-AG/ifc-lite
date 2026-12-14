---
"@ifc-lite/drawing-2d": patch
---

Decompose `styles.ts` and `object-styles.ts` below the 400-line ceiling by extracting `HATCH_PATTERNS`/`getHatchPattern` into `hatch-patterns.ts` and object-style interfaces/dash arrays into `object-style-types.ts`, while keeping all `@ifc-lite/drawing-2d` exports unchanged.
