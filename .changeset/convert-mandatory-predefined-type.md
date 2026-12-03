---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
---

An IFC2X3 `IfcDiscreteAccessoryType`, `IfcFastenerType` or `IfcMechanicalFastenerType` converted to IFC4 or IFC4X3 now gets `.NOTDEFINED.` in `PredefinedType`, which those schemas require, instead of `$`. The slot did not exist in IFC2X3, so the source offers no value, and `ElementType` and every other carried value are unchanged. The TypeScript and Rust converters read one generated table of required slots whose enum has `NOTDEFINED`, so no other type changes.
