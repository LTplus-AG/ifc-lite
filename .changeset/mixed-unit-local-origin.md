---
"@ifc-lite/geometry": patch
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Files that hold projects in different units, far from the origin, are drawn whole and beside their grid lines. The browser pre-pass and the grid, alignment and symbol overlays now read each project's coordinates, and those of its site, in that project's own units when they pick the local origin of the file, as the native pipeline does. A streamed file whose second project appears after the 50th element reports a corrected `meta` event before its first job. Files with one project are unchanged.
