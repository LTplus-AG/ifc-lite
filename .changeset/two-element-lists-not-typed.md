---
"@ifc-lite/parser": patch
"@ifc-lite/query": patch
"@ifc-lite/export": patch
---

Stop reading two-element STEP lists as typed values in attribute, property, unit, and elevation extraction. Lists of two items (such as a two-element reference list or a pair of reinforcement values) were previously flattened into their second item instead of being left out like lists of other lengths. Typed values under an IFC type name keep returning their underlying value, including through overlays and edited stores. `EntityNode.allAttributes()` no longer returns text, boolean or logical values under type names outside the IFC naming convention, such as `LABEL('A')`.
