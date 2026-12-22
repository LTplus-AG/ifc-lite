---
"@ifc-lite/renderer": patch
"@ifc-lite/viewer": patch
---

A click or hover on a small model in the moment before its scene is finished no longer stops the viewer from saving that scene, so the next open is fast again (#14580). Selecting an element in that moment had the same effect on models of any size. The capture now ignores the mesh copies made for picking and highlighting; any other individual mesh still prevents it.
