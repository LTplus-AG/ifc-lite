---
"@ifc-lite/viewer": patch
---

The number of pending changes in the export dialog now follows what the file will hold. For IFC, a georeferencing value that was changed and then undone, or typed back, counts only if the export still writes it differently from the file's own records. For IFCX, georeferencing edits count when the format can hold them. For "Changes only (JSON delta)", the number follows the records in that file.
