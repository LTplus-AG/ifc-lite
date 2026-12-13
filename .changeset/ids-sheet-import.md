---
"@ifc-lite/ids-authoring": minor
"@ifc-lite/viewer": minor
---

IDS Studio opens requirement sheets (`.xlsx` first worksheet, `.csv`) as a new document. `importSheet` reads columns by their headers, finds the header row below a title or legend, and infers each requirement's value from its rows; what it could not read is listed as notes. A sheet follows the IDS-Light import rules: a requirement the IDS audit refuses (an optional property with no data type) is left out with a note, a prohibited property gets no data type, a cell XML cannot carry is refused with its row and column, and a file over 1 MB is refused before it is read.
