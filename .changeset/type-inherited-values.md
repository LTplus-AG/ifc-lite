---
"@ifc-lite/cli": patch
"@ifc-lite/sdk": minor
---

A property or quantity defined on an element's type (`IfcRelDefinesByType`, then the type's `HasPropertySets`, `IfcElementQuantity` included) now reaches `export` and `schedule` columns, `query --where`, `--sum` and the other aggregations, sorting and grouping, and `props`. Before, only what the element itself carried was read, so `export --type IfcSlab --columns Name,Pset_SlabCommon.SurfaceSpreadOfFlame` printed an empty cell where the slab's type held `A2 s1 d0`. The merge is per property and per quantity, and the element's own value wins over the type's.

`TypePropertiesData` gains an optional `quantities` field: the type's quantity sets, filled by the headless backend (so `props` and `query --type-props` show them too). The headless backend's query filters (`.where()`, `.select()`, and so `export --where` and `query --select`) read the same merged sets, so they return the rows `query --where` does. `bim.properties()` and `bim.quantities()` are unchanged and still answer for the element alone.
