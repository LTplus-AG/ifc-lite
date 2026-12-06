---
"@ifc-lite/viewer": patch
---

Render reads finishes from material names when the file authored none. An element whose `IfcMaterial` name or category says glass, metal, concrete, timber, brick, water or emissive traces with a matching OpenPBR finish: glazing transmits, steel reflects, concrete and brick stay rough. Authored values still win field by field: an authored roughness or metalness is kept, and authored transparency always traces as glass. Layer slices use their own layer material; an unsliced layer, profile or constituent set gets a preset only when all its materials agree, so a plasterboard stud wall does not trace as metal.
