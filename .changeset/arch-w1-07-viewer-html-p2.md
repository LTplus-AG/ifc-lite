---
"@ifc-lite/viewer-core": patch
---

Extract the standalone WebGL 2 viewer camera/picking controls and SSE/REST command-handler inline script sections from `packages/viewer/src/viewer-html.ts` into dedicated `viewer-html-controls` and `viewer-html-commands` modules with no public API or rendered HTML output change.
