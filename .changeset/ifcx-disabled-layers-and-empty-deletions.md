---
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
---

Skip disabled layers when attaching federated IFCX buffers to `IfcDataStore` (pinning the composed layer snapshot to `parseFederatedIfcx`/`addIfcxOverlay` results so later toggles without recomposition cannot split-brain) and composing them for IFC5 export, refuse exporting when all federated layers are switched off and nothing was created in the session, and honor deleting or clearing an already-empty IFCX `Description`, `ObjectType`, `Tag`, or `LongName` in both full and changes-only export.
