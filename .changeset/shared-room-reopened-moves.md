---
"@ifc-lite/viewer": patch
---

When you share a model that the browser opened again from its stored copy, elements that other people move or turn now go to their new place in the view, in clash checks and in the exported file, once the viewer has loaded the shapes of the model. A file that you export while they are still being loaded does not have these changes yet. Before, ordinary elements stayed where they were, and the viewer said that the move was shown.

If the shapes cannot be loaded, the viewer says that some of these changes are missing.
