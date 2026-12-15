---
"@ifc-lite/drawing-2d": patch
---

Move the object-style, graphic-override, DXF-import and drawing-sheet re-exports out of `index.ts` into an internal `sheet-style-exports.ts`, which `index.ts` re-exports whole. The package's exports are unchanged.
