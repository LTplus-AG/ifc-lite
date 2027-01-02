---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Sectioned solids along an alignment, such as bridge decks, follow its curve. Along an IFC4X3 gradient curve, sections stand square to the line, arc or clothoid itself instead of to a chord up to one metre long. Objects placed along such a curve with `IfcLinearPlacement`, such as railings, read the same curve, so they keep their distance to the deck. Between two sections, a solid is cut finely enough for the 0.5 mm limit of medium detail: in `Viadotto_Acerno.ifc`, a 26 m deck slab was one straight piece and 129 mm off. A span that needs more than 4,096 pieces is drawn with that many, and the load report names the solid. A solid swept along a gradient curve whose heights cannot be read is left out and counted in the load report, instead of being drawn flat at height 0.
