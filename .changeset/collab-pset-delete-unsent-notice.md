---
"@ifc-lite/viewer": patch
---

In a shared room, when another person deletes a property set or quantity set, any unshared local edits inside that set are now dropped consistently live and across rebuilds (the deleted set no longer comes back after a rebuild) and named in the dropped-edits notice (#15110).
