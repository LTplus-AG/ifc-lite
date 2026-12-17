---
"@ifc-lite/renderer": patch
---

Internal refactor: extract `Renderer` barrel re-exports to `renderer-exports.ts` and move GPU teardown, authored-owner staging, overlay theme repainting, and external tile-layer wiring helpers into `renderer-lifecycle-helpers.ts`. Rendering behavior and public API are unchanged.
