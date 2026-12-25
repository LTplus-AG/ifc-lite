---
"@ifc-lite/cli": patch
---

Speed up `ifc-lite` startup for read, query, statistics, validation, and JSON export commands by deferring authoring, geometry, and OCI registry modules until a command actually uses them.
