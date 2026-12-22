---
"@ifc-lite/viewer": patch
---

Opening a model while an IFCX file is still being read no longer shows the old file's progress. A model removed while its outdated or unreadable cache entry is being deleted is no longer read again.
