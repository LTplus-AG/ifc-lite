---
"@ifc-lite/ifcx": patch
"@ifc-lite/collab": patch
---

Deleting an IFCX node that others inherit from, such as a type, no longer deletes those others and what they hold. `ifclite::deleted` now counts only for the node that states it and for its children, in `composeIfcx`, `composeFederated`, `bakeLayers` and shared rooms.
