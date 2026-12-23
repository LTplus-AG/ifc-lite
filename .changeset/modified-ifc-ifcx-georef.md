---
"@ifc-lite/viewer": patch
---

"Export modified IFC" now says that georeferencing edits are not part of an IFCX file, in the review and in the result, and no longer counts them as exported. A model with only such edits gets no file. The assistant's export of the changed models says so too. The warnings before unexported edits are lost still include them. A georeferencing value that was changed and undone, or typed back, counts as an unexported edit only if the export still writes it differently from the file.
