---
"@ifc-lite/bcf": patch
---

`readBCF` opens archives with many topics in less than half the time: it lists the viewpoint files of all topics in one pass instead of scanning the whole archive once per topic, and encodes snapshot previews in chunks. Results, warnings and limits are unchanged.
