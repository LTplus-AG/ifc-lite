---
"@ifc-lite/viewer": patch
---

If a model is moved while clash detection reads its shapes back into memory, the run now always ends and says that the models changed. Before, a run without workers, and the clash analysis of the assistant, could find clashes with repeated shapes at the old place.
