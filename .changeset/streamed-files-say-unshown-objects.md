---
"@ifc-lite/viewer": patch
---

A large streamed model now says in its details when objects cannot be shown (#14800). It gives the number of objects that could not be drawn so far, because their data is unreadable or their shape is too detailed, and the number of objects whose position is not known yet. When a whole part of the model stays empty because the file refers to data that it does not contain, it says that objects may be missing. Moving the view continues the search for objects without a position, and those that are found no longer count. Objects that are only outside the view or found no room in the GPU memory never count.
