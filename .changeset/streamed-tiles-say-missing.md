---
"@ifc-lite/viewer": minor
---

A large streamed model says when parts of the view are missing because the graphics memory has no room for them, and suggests moving closer (#14618). The note is below the streaming badge. It goes away once everything in the picture is loaded, and tiles that are still loading never cause it. Files that place all their objects at the origin do not show the note from every view yet: there it only appears near the origin.
