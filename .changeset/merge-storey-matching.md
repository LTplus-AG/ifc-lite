---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Merging models no longer puts elements on the wrong floor or in the wrong building. A storey of a later model is matched to one of the first model only inside the building its own building was matched to, so two buildings that both have an "EG" keep their storeys apart. All storey names are matched before any elevation. By elevation, a storey goes to the nearest one, at most 0.5 m away in any length unit, instead of the first one within 0.5 model units or 1 % of its elevation, which was a floor too low at absolute heights. A site, building or storey that repeats a GlobalId of the first model is always matched to it. The TypeScript merge reads elevations with the shared STEP number reader, so `1.E400` is no height instead of one that matches every storey. A storey whose building is kept apart, or with two equally near storeys, is now written on its own.
