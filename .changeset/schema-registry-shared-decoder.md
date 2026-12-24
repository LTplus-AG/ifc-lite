---
"@ifc-lite/codegen": patch
"@ifc-lite/parser": patch
---

Carry the decoder of the generated schema registries once instead of once per IFC version.

The registries of IFC2X3, IFC4 and IFC4X3 each contained the same decoder. The generator now writes it to its own file, `schema-registry-decoder.ts`, and the three registries in `@ifc-lite/parser` share one copy, which makes a bundle that holds all three about 2.3 KB smaller. The registries, the package exports and the text `generateTypeScript` returns are unchanged.
