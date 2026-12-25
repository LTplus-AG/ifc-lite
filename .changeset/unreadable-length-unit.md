---
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

Adding or copying an element is now refused when the file declares a length unit that cannot be read, and the message says so. Until now its lengths were written as if the file were in metres. A file that declares no length unit is still in metres.
