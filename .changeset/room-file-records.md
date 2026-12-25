---
"@ifc-lite/viewer": patch
---

In a shared room, records of the file that an added element needs, such as a storey's placement or the geometry context, now refer to each other by their place in the room. They carried the sender's own numbers, which can be other records in someone else's model. What such a record refers to is shared with it, up to a limit; an attribute that goes past it is left out.

Undoing the delete of an element gives it back to everyone as it was in the room, with its name, properties, quantities and position. Before, the others got it back without a name.
