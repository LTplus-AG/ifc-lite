---
"@ifc-lite/wasm": patch
---

Advanced faces now follow the specified trims on circles, ellipses, lines and B-splines. Arcs use the file’s angle unit and keep short sweeps across zero. Lines run from `Trim1` to `Trim2` in either sense. When a bound gives both a point and a parameter, `MasterRepresentation` selects which one to use. B-splines retain bends in narrow parameter intervals and report incomplete searches for trim points.
