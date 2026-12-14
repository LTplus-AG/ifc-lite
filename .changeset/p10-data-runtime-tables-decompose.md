---
'@ifc-lite/data': patch
---

Decompose `property-table.ts`, `step-serializers.ts`, and `types.ts` below the 400-line ceiling (`property-table-value.ts`, `step-value-parser.ts`, `ifc-type-enum.ts`) and replace the redundant `as unknown as StepValue` cast in `parseStepValue`, with no public API or behavior change.
