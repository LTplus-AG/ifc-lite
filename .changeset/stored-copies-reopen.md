---
"@ifc-lite/viewer": patch
---

- A large IFC file that is already open in this tab or another one now says so in plain words, instead of a raw browser message or advice to free disk space.
- A file chosen from the recent files keeps its date, so its stored copy is used and no longer deleted.
- Hiding a model in the model tree now also takes its repeated shapes, such as windows, off the 3D world view.
- A GLB, IFCX or KMZ export that waited while its model was replaced by another file now refuses, instead of mixing up the two models.
- If a stored model cannot be reopened completely, it is taken off the screen before the file is read, and its stored copy is kept.
