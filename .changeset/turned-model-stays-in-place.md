---
"@ifc-lite/viewer": patch
---

A turned model stays where it was turned when it is opened again and a model far from the origin is added, in whatever order the files are opened. Before, it was drawn thousands of kilometres away as soon as the second model was added, a further step away every time, and that wrong position was saved. A saved rotation now also records where its point was measured from, in the browser and in exported placement files; earlier files and saved places are still read. A rotation saved for a model is no longer lost when it is added to a workspace whose first model has a place of its own. A model whose saved rotation comes from an earlier version cannot be moved, turned or locked until it has loaded; the viewer says so. A model that an earlier version left standing far away stays there: "Clear rotation" in the Reposition panel brings it back (#14889).
