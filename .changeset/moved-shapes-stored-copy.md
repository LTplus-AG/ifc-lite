---
"@ifc-lite/viewer": patch
---

With `?perf.gpuOnly`, clash detection, drawings and exports find elements at their current place when they were moved after their shapes were stored, for example by switching to Exploded, and measuring finds them where they are drawn. A drawing or export that is overtaken by a move starts again instead of mixing two states.
