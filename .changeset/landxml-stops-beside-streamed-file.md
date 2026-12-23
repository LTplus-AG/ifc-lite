---
"@ifc-lite/viewer": patch
---

A LandXML file that is still loading when a large streamed file opens now stops at once. What it had already drawn is removed, and the message says that nothing can be added to the large file. It could stay beside the large file until it was fully read, with ids that also belong to the large file.
