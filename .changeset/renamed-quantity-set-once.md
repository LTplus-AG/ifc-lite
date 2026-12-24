---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

A quantity set that was renamed and then edited in a session is saved once, not twice.

The STEP export looked for the original set under the name it has in the file, so it left it in the file with the old value and wrote a second set with the same new name beside it. It now goes by the current name: the file has one set with the new name, the new value and every quantity nobody changed (#14842).
