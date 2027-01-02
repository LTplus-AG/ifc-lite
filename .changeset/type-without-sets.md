---
"@ifc-lite/parser": patch
"@ifc-lite/sdk": patch
---

Return a typed element's type name and id from `extractTypePropertiesOnDemand` and `bim.typeProperties` when the type owns no property sets, with empty lists. Return null when no type can be resolved.
