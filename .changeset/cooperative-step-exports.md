---
"@ifc-lite/export": minor
"@ifc-lite/mutations": minor
---

Large asynchronous IFC exports give the page time to respond while writing records. Use `StepExporter.exportSnapshotAsync` to save the edits present at confirmation, even if editing continues during the upload.

Use `MutablePropertyView.onExportSnapshot` to keep reader settings consistent throughout an asynchronous STEP export. The viewer now keeps the same quantity refresh setting for every element in a save.
