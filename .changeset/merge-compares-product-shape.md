---
"@ifc-lite/export": patch
---

Merged STEP export now compares a repeated product's `ObjectPlacement` and `Representation`, and a repeated type product's `RepresentationMaps`, by the records they reach before unifying it by GlobalId. A later copy whose only edit is a moved placement or a changed shape is kept apart with a new GlobalId and reported, instead of being unified and losing the edit (#13040). An unset slot on either side still matches, so shape adoption (#12265) is unchanged.
