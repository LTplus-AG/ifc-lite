---
"@ifc-lite/parser": patch
---

Make the parser worker about 310 KB smaller by reading cross-schema entity metadata, inheritance chains, attribute lists, and PredefinedType enum domains from the bundled EXPRESS schema registries the worker already carries instead of importing the three entity tables from `@ifc-lite/data`.
