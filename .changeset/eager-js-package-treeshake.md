---
"@ifc-lite/renderer": minor
"@ifc-lite/bcf": patch
"@ifc-lite/bcf-api": patch
"@ifc-lite/cache": patch
"@ifc-lite/clash": patch
"@ifc-lite/collab": patch
"@ifc-lite/data": patch
"@ifc-lite/diff": patch
"@ifc-lite/documents-api": patch
"@ifc-lite/drawing-2d": patch
"@ifc-lite/embed-protocol": patch
"@ifc-lite/embed-sdk": patch
"@ifc-lite/encoding": patch
"@ifc-lite/extensions": patch
"@ifc-lite/export": patch
"@ifc-lite/flood-check": patch
"@ifc-lite/flow": patch
"@ifc-lite/flow-nodes": patch
"@ifc-lite/geometry": patch
"@ifc-lite/georef-check": patch
"@ifc-lite/ids": patch
"@ifc-lite/lens": patch
"@ifc-lite/lists": patch
"@ifc-lite/merge": patch
"@ifc-lite/mutations": patch
"@ifc-lite/oauth-pkce": patch
"@ifc-lite/opencde-foundation": patch
"@ifc-lite/parser": patch
"@ifc-lite/plugin-api": patch
"@ifc-lite/pointcloud": patch
"@ifc-lite/query": patch
"@ifc-lite/regex-guard": patch
"@ifc-lite/rhino3dm": patch
"@ifc-lite/rules": patch
"@ifc-lite/sandbox": patch
"@ifc-lite/semantic": patch
"@ifc-lite/server-client": patch
"@ifc-lite/solar": patch
"@ifc-lite/source-autodesk": patch
"@ifc-lite/source-dalux": patch
"@ifc-lite/source-dropbox": patch
"@ifc-lite/source-msgraph": patch
"@ifc-lite/spatial": patch
---

Enable package tree-shaking metadata and lazy loaders:
- Export `isRenderablePointCloud` and `loadCompactPages` from `@ifc-lite/renderer/core`, lazily upgrade point-cloud/deviation collaborators when the root entry is imported, and declare `sideEffects` metadata.
- Load generated IFC schema tables on demand through the async `@ifc-lite/data` getters. Synchronous descendant queries retain the compressed entity tables and decode them on first use.
- Dynamically import `jszip` in `@ifc-lite/parser`'s `.ifczip` reader only when zip archives are opened.
- Split `emptyFilterGroup` into a pure leaf module in `@ifc-lite/rules`.
- Declare `"sideEffects"` metadata across published workspace packages so bundlers can tree-shake unused re-exports.
