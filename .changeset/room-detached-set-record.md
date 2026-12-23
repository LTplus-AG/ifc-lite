---
"@ifc-lite/viewer": patch
---

A shared room exported as STEP now finds a detached property or quantity set by its GlobalId. It used to send the room's own record number along, which could belong to another set in the source file, and the export then failed.
