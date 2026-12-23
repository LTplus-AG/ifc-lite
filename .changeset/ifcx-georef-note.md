---
"@ifc-lite/viewer": patch
---

The export dialog now says that georeferencing edits are not part of an IFCX file, before and after the export, for a full and for a changes-only file. It no longer counts them as pending changes of an IFCX file, so the count and the result agree.

The number of pending changes in the export dialog now follows what the file will hold. For IFC, a georeferencing value that was changed and then undone, or typed back, counts only if the export still writes it differently from the file's own records. For "Changes only (JSON delta)", the number follows the records in that file.
