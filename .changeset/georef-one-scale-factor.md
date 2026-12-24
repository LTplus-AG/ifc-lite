---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

A STEP export writes a single changed `FactorX`, `FactorY` or `FactorZ` onto an `IfcMapConversionScaled` the file already has and keeps the other two (#14852). Before, it wrote none of them and warned that all three were required. A new `IfcMapConversionScaled` still needs all three. The viewer's export review counts such a change and no longer says it cannot be written.
