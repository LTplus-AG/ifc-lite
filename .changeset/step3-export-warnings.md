---
"@ifc-lite/export": minor
"@ifc-lite/sdk": minor
---

Saving to IFC STEP now reports what was lost and distinguishes harmless clean-up from real losses:

- `StepExporter.export` and `StepExporter.exportAsync` accept an optional `onWarnings(warnings, details)` callback, captured once at the start of each call (including `exportSnapshotAsync`) and called once when an export produces warnings; `bim.export.ifc`'s existing `onWarnings` receives the same structured `ExportWarningDetail[]` second argument (existing one-argument callbacks keep working, and thrown callback errors propagate).
- `ExportWarningDetail` gains an optional `routine?: true` flag set only on a positive list of exact relationship and presentation-layer record types and slots where an emptied list loses nothing any kept element had and every omitted id is positively proven intentional; carried through `MergedExporter` and `exportAnonymizedSubset`, with real losses always winning over routine clean-up when causes share a message.
- Every line of `stats.warnings` now has a matching entry in `stats.warningDetails`. Nine new `ExportWarningCode` values are added for previously uncoded export warnings: `attributeEditRefused`, `recordEditsDropped`, `propertyListAsStrings`, `propertyListFallback`, `propertyListEditLeftOut`, `quantityNegativeRefused`, `materialReferentUnreadable`, `mapGeometryRefused`, and `mergeRelationOverrideBlocked`. TypeScript code with a complete `switch` or `Record<ExportWarningCode, ...>` over `ExportWarningCode` will need to handle these nine new codes.
- `StepExporter.export` and `StepExporter.exportAsync` now allow omitting `schema` (via overloads that leave `StepExportOptions.schema` required), validating the file's real `FILE_SCHEMA` declaration (including for cached models and before `preserveSource` shortcuts) or the model's own version for source-free models, and throwing a clear error naming `schema` when it is missing, unknown, or unwritable.
