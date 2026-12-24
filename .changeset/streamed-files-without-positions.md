---
"@ifc-lite/viewer": patch
---

A large streamed file in which the scan finds no position for any object no longer opens with an empty view (#14888). The camera goes to the first part of the model that turns out to have a place, once, and stays where it is when the user has already moved it.
