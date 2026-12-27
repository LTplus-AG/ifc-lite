---
"@ifc-lite/parser": patch
---

Keep every IFCX layer on the store when `buildIfcxDataStore` receives a federated parse result, so a later export can read overlay edits and nulls.
