---
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
"@ifc-lite/ifcx": patch
---

Keep the last explicit PredefinedType when changing IFC classes or editing the attribute. Undo restores the earlier choice, and STEP export warns when the new class cannot represent it. IFCX exports and published layers include the chosen value.
