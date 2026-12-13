---
"@ifc-lite/geodata-ch": patch
---

Stop exporting internal constants, helpers and test types that nothing outside their module uses, and delete the unused `mapLayer` helper. The public API surface is unchanged.
