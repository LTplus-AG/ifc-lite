---
"@ifc-lite/viewer-core": patch
---

Extract the standalone WebGL 2 viewer shader/math and scene-buffer inline script sections from `packages/viewer/src/viewer-html.ts` into dedicated `viewer-html-shaders` and `viewer-html-scene` modules with no public API or rendered HTML output change.
