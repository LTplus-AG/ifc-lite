---
"@ifc-lite/export": patch
"@ifc-lite/create": patch
---

Relations naming several property sets: carrying an element's sets over to its copy a second time no longer adds a second relation for a quantity set the copy already has, and a relation the STEP export adds never takes the GlobalId of another record in the file, whatever its class, also when that GlobalId was edited in the session.
