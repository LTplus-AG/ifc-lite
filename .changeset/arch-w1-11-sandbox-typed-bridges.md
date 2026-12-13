---
"@ifc-lite/sandbox": patch
---

Replace untyped `any` parameters and `as unknown as` casts in sandbox bridge translators (`bridge-create`, `bridge-schedule`, `bridge-structural`) with structural input types and `Reflect`-based dispatch, and remove an unused `EntityRef` import in `bridge-query`.
