---
"@ifc-lite/viewer-core": patch
---

Extract the standalone WebGL 2 viewer render loop, SSE client, and WASM pre-pass streaming runtime script section from `packages/viewer/src/viewer-html.ts` into `viewer-html-runtime`, completing the `viewer-html.ts` decomposition (`341L -> 86L`) with no public API or rendered HTML output change.
