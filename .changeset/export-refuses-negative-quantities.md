---
"@ifc-lite/export": major
"@ifc-lite/cli": minor
"@ifc-lite/viewer": patch
---

Edited STEP and IFCX exports now refuse negative lengths, areas, volumes, counts, weights and times: negative additions are omitted and negative edits keep the original file value, while untouched file values stay as they were and IFC4X3 `IfcQuantityNumber` remains signed.

Warning format: `Element #<id>, set 'BaseQuantities': Quantity 'NetVolume': -1 is negative, and IfcQuantityVolume must be at least 0` (for set edits, in STEP `stats.warnings` and IFCX `stats.quantitiesLeftOut[].warning`) or `entity #<id>: attribute CountValue not written - -1 is negative, and IfcQuantityCount must be at least 0` (for direct STEP attribute edits).

Migration (`@ifc-lite/export` 12 → 13): validate physical quantities are `>= 0` before editing (omit unknown values instead of `-1`) and inspect export warnings for rejected edits:

```ts
if (value >= 0) view.setQuantity(wallId, 'BaseQuantities', 'NetVolume', value, QuantityType.Volume);
const exported = new StepExporter(store, view).export({ schema: 'IFC4' });
if (exported.stats.warnings.length > 0) console.warn(exported.stats.warnings);
```
