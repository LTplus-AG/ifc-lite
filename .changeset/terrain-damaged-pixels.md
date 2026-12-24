---
"@ifc-lite/site-context": patch
"@ifc-lite/viewer": patch
---

Worldwide terrain takes no height from a transparent or damaged pixel (#14828). A pixel without a value was read as 32,768 m below sea level, which put a hole in the terrain and a wrong ground height under buildings near it. Such points are now marked as missing.
