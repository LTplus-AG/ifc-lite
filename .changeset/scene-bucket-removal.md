---
"@ifc-lite/renderer": patch
---

Refund the full vertex stride, including the entity ID, when removing a mesh so replacement geometry that fits in the same bucket no longer triggers an unnecessary split.
