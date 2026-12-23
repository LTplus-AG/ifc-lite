---
"@ifc-lite/viewer": patch
---

The export dialog now says that georeferencing edits are not part of an IFCX file, before and after the export, for a full and for a changes-only file. It no longer counts them as pending changes of an IFCX file, so the count and the result agree.

A georeferencing value of the file that was changed and then undone, or typed back, no longer counts as a pending change in the export dialog, for IFC either.
