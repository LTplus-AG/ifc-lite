---
"@ifc-lite/collab": minor
"@ifc-lite/export": minor
"@ifc-lite/viewer": patch
---

A shared room keeps the paths of an IFCX file as they are. `wall` and `/wall` of one file were one element in the room, and a file saved from the room had a slash before every path, so laid over the original it added elements and changed none. Rooms created before stay as they were.

`@ifc-lite/collab`: a model slot has an optional `paths: 'verbatim'`, on `ModelSlotRecord` and `ModelSlotRef`. It is written once, with `createModelSlot`, and `prefixPathForSlot` spells paths by it; without it nothing changes.

`@ifc-lite/export`: a `stripPathPrefix` that ends in a slash (`/m1/`) removes that slash as well, which gives the paths of the original file.
