---
"@ifc-lite/query": patch
"@ifc-lite/flood-check": patch
"@ifc-lite/flow-nodes": patch
"@ifc-lite/geo": patch
"@ifc-lite/host-protocol": patch
"@ifc-lite/load-trace": patch
---

Replace avoidable `any`, `as unknown as`, and unannotated promise-swallow escape hatches with typed interfaces and explicit guards. `EntityQuery.whereProperty` and `QueryInterface.getProperties` now declare `PropertyValue` / `Map<string, PropertySet>` instead of `any`, matching the values they already accepted and returned at runtime.
