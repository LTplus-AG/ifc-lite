---
"@ifc-lite/viewer": patch
---

Render reads finishes from material names when the file authored none. An element whose `IfcMaterial` name or category says glass, metal, concrete, timber, brick, water or emissive traces with a matching OpenPBR finish: glazing transmits, steel reflects, concrete and brick stay rough. Authored values still win field by field: an authored roughness or metalness is kept, and authored transparency always traces as glass. Layer slices use their own layer material. An element with a layer, profile or constituent set, or with several material associations, gets a preset only when all its materials agree, so a plasterboard stud wall does not trace as metal. Mineral wool gets no preset, other insulation never traces as an opaque finish such as metal, and a fibre composite never takes the look of its fibres: glass fibre reinforced concrete traces as concrete. Colour-merged batches, which hold many elements, keep the plain finish.
