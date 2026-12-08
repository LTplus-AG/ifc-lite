---
"@ifc-lite/drawing-2d": patch
---

Mark the package `"sideEffects": false` so bundlers can drop the modules an app does not use. Small helpers moved into their own modules so code that needs only them does not pull in the section generator, the outline-depth index or the DXF parser: `createSectionConfig` to `section-config.ts`, `applyDxfPlacement` to `dxf/types.ts`, and `signedDepth`, `signedAxisDepth`, `projectPointForPlane` and `getViewDirectionForPlane` to `projection-depth.ts`. The public exports are unchanged.
