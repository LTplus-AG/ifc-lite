---
"@ifc-lite/viewer": patch
---

"Export modified IFC" now says why an IFCX file does not get georeferencing edits it cannot hold, in the review and in the result, and does not count them as exported. A model with only such edits gets no file. The assistant's export of the changed models says so too. The warnings before unexported edits are lost still include them. A georeferencing value that was changed and undone, or typed back, counts as an unexported edit only if the export still writes it differently from the file. When an IFC file cannot hold all georeferencing edits, the review and the result say so, also when it holds some of them. Edits of which the file holds none still count as unexported. When one model cannot be exported and another has nothing its file can hold, the message names both reasons.
