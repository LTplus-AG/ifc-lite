---
"@ifc-lite/bcf": patch
---

`readBCF` opens archives with many topics faster (about a third to a half of the CPU time at 1,000 topics): it lists the viewpoint files of all topics in one pass instead of scanning the whole archive once per topic, and encodes snapshot previews in chunks. Results, warnings and limits are unchanged.
