---
"@ifc-lite/export": patch
---

STEP export now warns when a positional edit or a new entity supplies a number that could represent more than one IFC measure type. An edit keeps the previous value. A new entity leaves the affected attribute unset. Supply a typed value to choose the intended measure. Blank text for a required measure is refused in the same way and no longer clears the attribute without a warning.
