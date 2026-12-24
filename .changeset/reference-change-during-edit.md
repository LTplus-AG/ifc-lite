---
"@ifc-lite/viewer": patch
---

Choosing another reference model now finishes when an element is rebuilt while the map projection is still being downloaded. Before, the change was given up without a message, and models could stand hundreds of metres apart from then on. All models now move in one step, with the new shape of the edited element. If the change really cannot finish, for example because the chosen model was closed meanwhile, every model stays where it is, the former reference model is chosen again, and a message says so. The same holds for a georeference that is edited, or a reference model that is chosen anew, while the change is calculated.

An element that is edited in an aligned model stays beside its neighbours when the georeference of the model was edited since, and when a model far away is added at that moment. Opening a saved federation no longer reports its reference model as restored when that file has no georeference and another model took its place.

A model that is still loading while another reference model is chosen is aligned to the new one. Lines of a LandXML file stay on their model when a model far away is added. If a scan cannot be moved to the new reference, the models stay where they are too.
