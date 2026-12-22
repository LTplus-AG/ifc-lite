---
"@ifc-lite/viewer": patch
"@ifc-lite/site-context": patch
---

The site context controls now show which regions have detailed terrain and buildings and which height reference they need, before you place a model. Swiss layers can be shown and hidden one by one, like the worldwide ones, and each layer shows its status, notes and credits.

A large file that is only streamed, or a model that is still loading, is no longer described as not georeferenced.

When map footprints have no usable heights, the panel says how many were left out and offers "estimated 3D" or "flat 2D" instead of failing the load. If a city's own source had failed first, that is shown too.
