---
"@ifc-lite/parser": patch
"@ifc-lite/export": major
"@ifc-lite/ids": patch
---

- `@ifc-lite/parser`: add optional `lengthUnitUnknown?: true` on `IfcDataStore` so sourceless tabular stores can explicitly mark an unknown, refused, absent (including older servers omitting `length_unit_scale`), or multi-project length unit without conflating it with an absent scale on synthetic stores.
- `@ifc-lite/export`: leave out file quantities with `reason: 'unknown-unit'` in IFC5 export when `lengthUnitUnknown` is set, when a sourceless tabular store has more than one `IfcProject`, or when a sourceless tabular store has `lengthUnitScale !== 1` and a file area/volume quantity has no explicit unit; emit `stats.serverLengthUnitNote` once per IFC5 export when lengths are converted with a non-1 project scale on a sourceless tabular store.
- `@ifc-lite/ids`: keep area and volume values unconverted (`1`) for sourceless tabular stores instead of squaring/cubing `lengthUnitScale`, and ignore `lengthUnitScale` when `lengthUnitUnknown` is set or a sourceless tabular store has more than one `IfcProject`.

**Breaking for `@ifc-lite/export`:** `StepExporter`, `exportToStep` and `MergedExporter` now throw for a model without STEP records (`sourceKind: 'tabular'`), for example one opened from an IFCX file or through the server. Before, they wrote an IFC file without the content of that model, and gave no warning.

- A merge that includes such a model now stops as a whole. Before, the file held the other models and left this one out without a warning. Remove such models from the list before you merge.
- Elements created in the session on top of such a model can no longer be written to STEP. Before, the file held only those elements.

To export such a model with its content, use `Ifc5Exporter`, which writes IFCX.
