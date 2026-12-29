---
"@ifc-lite/site-context": minor
"@ifc-lite/viewer": patch
---

Dense Dutch areas now load their detailed 3DBAG buildings completely more often, for example all of them within 200 m of the Dam in Amsterdam. `fetchThreeDBagArea` uses the snapshot's metadata allowance for each building instead of one fixed limit for the whole area, may take 60 seconds overall (30 seconds per request), and supports `requireAll: true` with `THREE_D_BAG_AREA_INCOMPLETE`. When 3DBAG still cannot cover a whole area, the viewer fills the area with simpler worldwide buildings using estimated heights, and buildings that stand in for any detailed source now always use estimated heights rather than a height setting chosen at another site.
