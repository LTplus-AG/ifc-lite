---
"@ifc-lite/viewer": patch
---

When the viewer can no longer read a large model opened in read-only streaming mode, F and Frame now ask you to load the file again. Before, they said that zooming works once the whole file has been indexed, which could never happen.
