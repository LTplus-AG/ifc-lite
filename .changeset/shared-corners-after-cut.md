---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Close hairline gaps between faces that meet after a cut. Each face works out its corners on its own, so two faces could store the same corner a rounding step apart, which left the element open and could lose a narrow face beside them, for example a 0.45 mm step along a steel member. Such an element is now produced a second time with corners its faces share, and that result is used if it has fewer open edges and the same shape: corners within 0.1 mm, and a volume within 0.01 % and 100 cm³. All other elements stay exactly as they were.
