---
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
---

CSV import and bulk edit now look up attribute positions of overlay-created entities (`GlobalId`, `Name`, `Tag`) using the model's declared schema (`schemaVersion`) and effective entity layout instead of always reading the newest bundled schema (#14984):

- `createdEntityStringAttribute` resolves attributes in export order: effective class after retype first, then positional attribute overrides (including `null` clears), then queued named edits, then the authored payload re-laid out by name.
- `CsvConnector` and `buildMatchContext` accept an optional trailing `schemaVersion` argument (matching `BulkQueryEngine`), and the viewer's Data Connector passes the active model's `schemaVersion` so created IFC2X3 records such as `IfcApproval` match by their actual `Name` attribute rather than a different slot.
- `CsvConnector` matching on `Name` and `GlobalId` now also applies pending named attribute edits on parsed source entities, matching `Tag` and `BulkQueryEngine`.
