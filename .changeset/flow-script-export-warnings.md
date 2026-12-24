---
"@ifc-lite/flow-nodes": minor
"@ifc-lite/viewer": patch
---

A Script node in a Flow writes the warnings of `bim.export.ifc()` to the log of the run. A host can also receive them through the new optional `FlowHost.onExportWarnings`; the viewer uses it to keep showing its notice, as its Flow panel lists only errors (#14672).
