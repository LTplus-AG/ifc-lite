---
"@ifc-lite/viewer": patch
---

Applying an IFCX layer or merging a branch layer in a STEP-seeded shared room no longer shows a false edit-refusal notice for an existing element's unchanged IFC class (`bsi::ifc::class`). Real class changes (including a parent class sent for a wall subtype) and malformed class values are still refused and reported.
