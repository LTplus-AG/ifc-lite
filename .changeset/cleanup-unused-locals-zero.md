---
"@ifc-lite/codegen": patch
"@ifc-lite/validate": patch
---

Stop emitting EXPRESS FUNCTIONs that no rule calls into the generated validator rules (`IfcVectorSum` was declared and never used). The IFC2X3, IFC4 and IFC4X3 `rules.ts` modules shrink by 52 lines each and no longer trip `noUnusedLocals`; validation results are unchanged.
