---
"@ifc-lite/viewer": patch
---

Opening files in place of the open models no longer discards unexported changes without asking. This covers "Open" with one or several files, recent files, samples, scripts that open a model, the file input of the Layers panel, and loading the model again for a geometry setting. The viewer asks before it reads a file, and Cancel leaves the models and the changes as they are. In an empty viewer it asks too when an edited schedule is still there without its model: for the sample and the recent files on the welcome screen, picked or dropped files, files from a cloud source, a model from a registry and a blank model. It also stops with a message if a model is edited while the new file is read, and Retry after a failed load asks again.

This question, and the ones before loading a merged ref or adding an IFCX layer, now also count changes that no export can write, such as an edited schedule of an IFCX model. They count as well the edits of a model that could not be loaded again after a refresh, as long as "Retry" is offered. So do the browser's warning when the page is left and the message about a new version of the viewer. A change that was undone is no longer counted.

When loading the model again for a geometry setting is refused, the offer to do so comes back. The sample tours stop when their model was not loaded.
