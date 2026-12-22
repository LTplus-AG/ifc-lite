---
"@ifc-lite/renderer": patch
---

Move the state and the host objects of `Renderer` into base classes. No behaviour change. The published types no longer list most of the class's internal members, so bracket access such as `renderer['device']` no longer type-checks.
