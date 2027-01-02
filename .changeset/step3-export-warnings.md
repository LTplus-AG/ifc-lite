---
"@ifc-lite/export": minor
"@ifc-lite/sdk": minor
---

Saving to IFC STEP now reports what was lost and distinguishes harmless clean-up from real losses:

- `StepExporter.export` and `StepExporter.exportAsync` accept an optional `onWarnings(warnings, details)` callback, called once when an export produces warnings, and `bim.export.ifc`'s existing `onWarnings` now receives the same structured `ExportWarningDetail[]` second argument (existing one-argument callbacks keep working, and thrown callback errors propagate).
- `ExportWarningDetail` gains an optional `routine?: true` flag set only on proven harmless clean-up (such as withholding a relationship or presentation layer whose member list became empty because every listed member was omitted on purpose), carried through `MergedExporter` and `exportAnonymizedSubset` as well. Every line of `stats.warnings` now has a matching entry in `stats.warningDetails`.
- `StepExporter.export` and `StepExporter.exportAsync` now allow omitting `schema` (via overloads that leave `StepExportOptions.schema` required), using the model's own schema version and throwing a clear error naming `schema` if it is unknown or cannot be written.
