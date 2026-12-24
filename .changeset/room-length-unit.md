---
"@ifc-lite/viewer": patch
"@ifc-lite/create": patch
"@ifc-lite/sdk": patch
---

Lengths written to a model that was joined through a shared room are now in the unit of the shared file: 3 m is 3000 in a millimetre file, and no longer 3. If the file's length unit is not known or cannot be read, nothing that needs it is written, and the message says why.
