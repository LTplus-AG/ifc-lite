---
"@ifc-lite/viewer": patch
---

Moving an element in a model that is turned, by its alignment to another model or by hand, now shows it where the saved file will place it. Before, the file got the move along its own axes and the picture showed it along the scene's axes, so the element stood somewhere else after saving and opening again. Undo, redo and moves by others in a room follow the same way. Aligning the models again, choosing another reference model or turning the model by hand no longer puts a moved element back at its old place. On a turned model the edit card says that X, Y and Z are the axes of its own file.
