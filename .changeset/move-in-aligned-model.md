---
"@ifc-lite/viewer": patch
---

Moving an element in a model that is turned, by its alignment to another model or by hand, now shows it where the saved file will place it. Before, the file got the move along its own axes and the picture showed it along the scene's axes, so the element stood somewhere else after saving and opening again. This includes an element whose storey, building or site is turned in the file. Undo, redo and moves by others in a room follow the same way; a move by someone else on a turned storey is still shown along the model's axes. Aligning the models again, choosing another reference model or turning the model by hand no longer puts a moved element back at its old place, and an element moved while that runs is shown at its new place when it ends. Where they differ from the view, the edit card says that X, Y and Z follow the placement in the file.
