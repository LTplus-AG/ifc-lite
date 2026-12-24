---
"@ifc-lite/viewer": patch
---

**Export modified IFC** now shows the warnings of the export, as the export dialog does: after the download, a list names each file and what was changed or could not be written, for example an edited georeference. An export with warnings is no longer reported as a plain success. The agent operation `exports.changedModels` returns the warnings of each file.
