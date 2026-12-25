---
'@ifc-lite/viewer': patch
---

A file of the app that is missing from the site no longer reloads the page and takes the open model with it. The viewer first asks the site whether a newer version is live. If there is none, the action fails with a message, every time, and the model, the edits and the surroundings stay. If there is one and something is open, the viewer offers the reload and says when unsaved changes, or entries not saved yet, would be lost; it reloads by itself only when nothing is open and the page has not been used yet. The context menu, the search window, the anonymized export, the share dialog and the BCF drafts say so every time they are opened while their code is missing, and the panel or tab around them stays. Swiss surroundings say that a file could not be loaded instead of reporting a crash. Surroundings that fail to load no longer say that the model could not be loaded.
