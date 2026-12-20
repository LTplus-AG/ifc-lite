---
"@ifc-lite/viewer": patch
---

The triangle count no longer stays blank after a model loads. The model and object rows in the properties panel showed "—" after every normal open, because a finished load never marked its geometry complete. Showing a modeling command's preview no longer blanks the count either, and the preview's triangles are not counted. A model opened in read-only streaming mode never finishes loading its geometry, so its row now says "Not available while streaming" instead of showing a blank.
