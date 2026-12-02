---
"@ifc-lite/viewer": patch
---

Reopening a saved federation setup no longer reviews or applies the wrong setup when the files finish reading out of order. A setup file or a set of model files still being read when another setup is picked is dropped, so its slots can no longer appear in the review of, or be restored with the tags of, the setup that replaced it.
