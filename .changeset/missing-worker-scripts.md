---
'@ifc-lite/viewer': patch
---

When a worker script for streamed IFC files, Gaussian capture streaming, or alignment sections is missing on the server, the viewer now checks for a newer deployment and shows the localized missing-file message instead of a raw worker error (#14978).
