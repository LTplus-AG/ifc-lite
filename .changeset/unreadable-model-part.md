---
'@ifc-lite/viewer': patch
---

The viewer now says when part of a model could not be read, instead of only writing a console line about the graphics device. A stored copy with such a part is dropped and the model is read from the file again.
