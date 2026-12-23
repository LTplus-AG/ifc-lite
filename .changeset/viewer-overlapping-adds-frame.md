---
"@ifc-lite/viewer": patch
---

Two models with large coordinates that load at the same time into a scene without them now land at the right distance from each other. Before, a model with repeated parts could end up shifted, because each of the two chose its own coordinate offset.
