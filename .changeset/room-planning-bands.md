---
"@ifc-lite/create": patch
---

Speed up room planning on large layouts by validating each existing footprint once per linking pass and limiting containment checks to footprints that span the candidate point's height in the floor plan.
