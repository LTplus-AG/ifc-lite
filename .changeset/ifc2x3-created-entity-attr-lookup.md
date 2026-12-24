---
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
---

CSV import and bulk edit now look up attribute positions of overlay-created entities (`GlobalId`, `Name`, `Tag`) using the model's declared schema (`schemaVersion`) instead of always reading the newest bundled schema (#14984). `CsvConnector` and `buildMatchContext` accept an optional trailing `schemaVersion` argument (matching `BulkQueryEngine`), and the viewer's Data Connector passes the active model's `schemaVersion` so created IFC2X3 records such as `IfcApproval` match by their actual `Name` attribute rather than a different slot.
