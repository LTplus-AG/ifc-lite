---
"@ifc-lite/collab": patch
"@ifc-lite/viewer": patch
---

Newly shared spaces keep independent offline edits to their first base quantities when participants reconnect. Restoring a space leaves unchanged null-valued properties alone.

When you split, merge or reshape a room, other participants see the edited areas and volumes in the correct units. After an offline merge and undo arrive together, the live model picks up changed properties and quantities present on the restored space. Removed members and attribute changes can still be stale until you rejoin.
