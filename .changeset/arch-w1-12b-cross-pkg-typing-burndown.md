---
"@ifc-lite/bcf": patch
"@ifc-lite/cache": patch
"@ifc-lite/clash": patch
"@ifc-lite/drawing-2d": patch
"@ifc-lite/export": patch
"@ifc-lite/ids": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": patch
"@ifc-lite/sdk": patch
"@ifc-lite/server-client": patch
"@ifc-lite/solar": patch
---

Replace untyped `any` annotations with structural and ambient types across `server-client`, `export`, and `parser`, document intentional catch swallows in `ids` and `sdk`, and remove unused imports/locals across the touched packages.
