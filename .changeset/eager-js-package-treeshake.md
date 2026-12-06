---
"@ifc-lite/renderer": minor
"@ifc-lite/data": patch
"@ifc-lite/parser": patch
"@ifc-lite/rules": patch
---

Enable package tree-shaking metadata and lazy loaders:
- Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
- Load generated IFC schema tables in `@ifc-lite/data` via dynamic `import()` getters instead of eagerly bundling them.
- Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
- Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
