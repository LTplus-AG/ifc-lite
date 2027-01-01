---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Close hairline gaps between faces that meet after a cut. Each face works out its corners on its own, so two faces could store the same corner a rounding step apart, which left the element open. Where a finished element is open, the ends of its open edges that are a rounding step apart are now one corner, if that closes gaps and changes the volume of the element by less than 1 cm³. All other elements stay exactly as they were.
