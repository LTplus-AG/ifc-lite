---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

A beam or wall cut more than once is now closed in more cases when it has a very narrow face. After the second cut, such a face could keep the seams of the wide faces beside it from closing. The narrow face is now put back, and the result is used only if every edge then pairs exactly. An opening that only touches a wall does not cut a shallow notch into it.
