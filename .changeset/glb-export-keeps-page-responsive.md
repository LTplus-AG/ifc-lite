---
"@ifc-lite/viewer": patch
---

You can keep using the viewer while it exports a large model as GLB. If the background worker fails, the viewer retries the export once on the page. Cancelling an agent export stops the worker.
