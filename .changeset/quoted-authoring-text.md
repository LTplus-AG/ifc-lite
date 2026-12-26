---
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

Preserve names, descriptions, tags and other text that looks like STEP syntax when creating or copying IFC records. A name such as `#12` now stays text during export, even when a copy gets its own geometry.
