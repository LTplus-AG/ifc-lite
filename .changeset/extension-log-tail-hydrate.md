---
"@ifc-lite/extensions": patch
---

Speed up restoring large action and audit logs at startup by trimming directly to the retained tail instead of shifting evicted entries one by one.
