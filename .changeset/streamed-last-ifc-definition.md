---
"@ifc-lite/viewer": patch
---

When a streamed IFC file repeats a record number, the finished model uses the last definition for its tiles, geometry, and property lookups. The initial preview can briefly show the first definition while the file is still being indexed.
