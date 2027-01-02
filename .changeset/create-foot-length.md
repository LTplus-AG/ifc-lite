---
"@ifc-lite/create": patch
---

Files written with `LengthUnit: 'FOOT'` previously used metres, so if you supplied metre dimensions with that choice, the same numbers now produce a model 0.3048 times the previous size. Use `METRE` to keep the old size or give dimensions in feet. Unknown units still use metres and now produce one warning.
