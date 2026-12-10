---
"@ifc-lite/export": patch
---

Extract spatial unification and single-entity rendering stages from `MergedExporter` into dedicated `merged-spatial-unify` and `merged-entity-render` modules, bringing `merged-exporter.ts` under the 400-line module limit with no public API change.
