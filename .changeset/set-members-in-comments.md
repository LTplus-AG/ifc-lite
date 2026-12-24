---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

A number inside a comment in the list of a property set, such as `(#10 /* was #12 */)`, no longer counts as a property of the set when the set is saved again after an edit. A comment also no longer hides the properties that are in the list (#14842).
