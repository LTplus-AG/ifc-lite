---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

A changes-only IFCX export states each deletion as an `ifclite::deleted: true` node at the deleted element's path (#14757). Before, a deleted element had no row, so a file that only deleted elements could be empty and still report success. Applying the file to the original, with `bakeLayers`, now removes the element. A changes-only export with nothing in it is reported as having no pending changes instead of downloading an empty file. Full exports are unchanged.
