---
"@ifc-lite/viewer": patch
---

A large streamed model now says in its details when objects cannot be shown (#14800). It gives the number of objects that could not be drawn so far, because their data is unreadable or their shape is too detailed, and the number of objects whose position is not known yet. Moving the view continues the search for these, and those that are found no longer count. Objects that are only outside the view or found no room in the GPU memory never count.
