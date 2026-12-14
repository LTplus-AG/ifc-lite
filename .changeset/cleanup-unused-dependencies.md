---
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer-core": patch
"@ifc-lite/encoding": patch
"@ifc-lite/ifcx": patch
---

Drop dependencies that nothing imports: `@ifc-lite/spatial` (and a duplicate `@ifc-lite/export` devDependency) from `@ifc-lite/sdk`, `@ifc-lite/cache` from `@ifc-lite/cli`, `@ifc-lite/create` from the viewer HTML package, and unused dev tooling from `@ifc-lite/encoding` and `@ifc-lite/ifcx`. No exports or runtime behaviour change.
