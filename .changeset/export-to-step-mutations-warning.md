---
"@ifc-lite/export": patch
---

`exportToStep(store, options)` now emits a `console.warn` when called with `applyMutations: true` and no georeferencing edits, noting that entity and property mutations are not included without a `mutationView` and pointing callers to `new StepExporter(store, mutationView)` or `bim.export.ifc`. `StepExporter` itself remains quiet when constructed without a `mutationView`.
