---
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
"@ifc-lite/geometry": patch
---

The 2D plan symbol extraction now reads a representation in a `Plan` context, or of type `Annotation2D`, whatever its identifier. Bonsai writes a window's plan symbol as `'Body'` / `Annotation2D` in a Plan subcontext, so those symbols were skipped and the windows drew no authored symbol. Representations identified Plan, Annotation, FootPrint or Axis are read as before.
