---
"@ifc-lite/viewer": patch
---

A model that is downloaded again, from a link, a cloud source or the demo, now reopens from the copy stored in the browser when its content is unchanged (#15259). The whole file is compared first, so a changed file is always read anew.
