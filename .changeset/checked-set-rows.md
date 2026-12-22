---
'@ifc-lite/mutations': patch
---

Importing a change file now checks the rows of a created property or quantity set. A malformed row is left out with a console warning; before, it was written into the model as it was.
