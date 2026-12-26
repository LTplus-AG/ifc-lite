---
"@ifc-lite/export": minor
---

Large asynchronous IFC exports give the page time to respond while writing records. Use `StepExporter.exportSnapshotAsync` to save the edits present at confirmation, even if editing continues during the upload.
