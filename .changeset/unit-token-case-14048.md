---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

The native readers of the project length unit, the plane-angle unit and the displayed units now accept SI prefixes in any case, and the first two also unit types in any case, as `@ifc-lite/parser` does. A length unit written `.milli.` used to be read as metres, so the model meshed 1000 times too large, and `.centi.` areas were labelled cm² but scaled as m².
