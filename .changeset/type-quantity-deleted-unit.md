---
'@ifc-lite/export': patch
---

Editing a quantity of a type in STEP export no longer leaves a reference to a unit that was deleted in the same session. The type's quantities that had this unit are now written without one, and the export warns about them, as it already did for the quantities of an element.
