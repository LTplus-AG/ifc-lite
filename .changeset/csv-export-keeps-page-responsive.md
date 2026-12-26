---
"@ifc-lite/viewer": patch
---

Exporting a large model as CSV normally no longer freezes the page (#15259). The export runs in a background worker, and the file is the same as before. If the worker fails, the export runs on the page once, as before.
