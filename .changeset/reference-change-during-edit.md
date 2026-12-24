---
"@ifc-lite/viewer": patch
---

Choosing another reference model now finishes when an element is rebuilt while the map projection is still being downloaded. Before, the change was given up without a message, and models could stand hundreds of metres apart from then on. All models now move in one step, with the new shape of the edited element. If the change really cannot finish, for example because the chosen model was closed meanwhile, every model stays where it is, the former reference model is chosen again, and a message says so.
