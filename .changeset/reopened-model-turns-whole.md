---
"@ifc-lite/viewer": patch
---

A model that the browser reopened from its stored copy now turns and moves as a whole. Before, a new or saved heading, a two-point align or an imported placement turned only its repeated shapes, and adding a second georeferenced model could leave the reopened one in its old place. The viewer now reads the model's shapes into memory first, with progress and Cancel. If that fails or is cancelled, nothing changes and a message says why (#14787).

Adding a model that changes the workspace's coordinate frame no longer replaces the positions saved for that frame with the ones restored for the old frame: the saved ones are applied. Positions you set yourself are still carried over. Points picked for an alignment are given up when someone in a shared room changes the shapes of that model.
