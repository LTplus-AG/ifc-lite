---
"@ifc-lite/viewer-core": patch
---

Users copying the README's `colorize` examples saw nothing change on models whose walls are stored as `IfcWallStandardCase`, because type-level viewer commands match exact IFC class names. The README now explains exact-class matching and shows sending the command for `IfcWallStandardCase` as well.
