---
"@ifc-lite/ids-authoring": minor
"@ifc-lite/viewer": minor
---

IDS Studio opens requirement sheets (`.xlsx` first worksheet, `.csv`) as a new document. `importSheet` reads columns by their headers, finds the header row below a title or legend, and infers each requirement's value from its rows; what it could not read is listed as notes.
