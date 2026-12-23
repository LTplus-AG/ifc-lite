---
"@ifc-lite/viewer": patch
---

A model that is still loading when a large streamed file opens is now refused with a message. It could end up beside the large file with the same ids, so a click on it selected an element of the large file.
