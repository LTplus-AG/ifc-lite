---
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

Skip disabled layers when attaching federated IFCX buffers to `IfcDataStore` (capturing the enabled composed layers before awaiting `finalizeIfcx` so concurrent `addIfcxOverlay` calls or later toggles cannot split-brain tables vs buffers) and composing them for IFC5 export; refuse viewer IFCX, JSON, and CSV exports with a translated notice when all federated layers are switched off and nothing was created in the session while keeping package exporter return contracts unchanged; and honor deleting or clearing an already-empty IFCX `Description`, `ObjectType`, `Tag`, or `LongName` in both full and changes-only export.
