---
"@ifc-lite/collab": minor
"@ifc-lite/collab-server": patch
"@ifc-lite/viewer": patch
---

When several people in a shared room move the same element at once, or a script edits the relationship it is leaving, everyone now ends up with it on the same storey, in the tree and in exported files, including people who may only read. A later move by someone with an older viewer is followed. Elements that a file has on several storeys stay on all of them. `readableSnapshot` takes the document as an optional second argument for this, and `roomTreeRules` has the rules for whoever settles such moves in the document.
