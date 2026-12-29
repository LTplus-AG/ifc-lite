---
"@ifc-lite/mutations": patch
---

Speed up repeated property and quantity edits on `MutablePropertyView`: index newly created property and quantity set members in O(1) by name instead of linearly scanning each set on every edit, and read base property sets once per property write or deletion instead of re-reading them across the predefined-set guard, prior-value lookup, and overlay write.
