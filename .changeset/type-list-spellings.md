---
"@ifc-lite/parser": patch
"@ifc-lite/create": patch
---

Read an entity reference written in an edit the way the saved file does. A type, element or placement set as `' #20 '` or `'#020'` was exported as a valid reference, but the open session did not find the entity until the file was reopened.
