---
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/ids": patch
---

- `@ifc-lite/parser`: add optional `lengthUnitUnknown?: true` on `IfcDataStore` so sourceless tabular stores can explicitly mark an unknown, refused, absent (including older servers omitting `length_unit_scale`), or multi-project length unit without conflating it with an absent scale on synthetic stores.
- `@ifc-lite/export`: refuse STEP exports upfront in `StepExporter` and `MergedExporter` for `sourceKind: 'tabular'` stores; leave out file quantities with `reason: 'unknown-unit'` in IFC5 export when `lengthUnitUnknown` is set, when a sourceless tabular store has more than one `IfcProject`, or when a sourceless tabular store has `lengthUnitScale !== 1` and a file area/volume quantity has no explicit unit; emit `stats.serverLengthUnitNote` once per IFC5 export when lengths are converted with a non-1 project scale on a sourceless tabular store.
- `@ifc-lite/ids`: keep area and volume values unconverted (`1`) for sourceless tabular stores instead of squaring/cubing `lengthUnitScale`, and ignore `lengthUnitScale` when `lengthUnitUnknown` is set or a sourceless tabular store has more than one `IfcProject`.
