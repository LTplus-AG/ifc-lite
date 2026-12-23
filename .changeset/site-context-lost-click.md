---
"@ifc-lite/viewer": patch
---

A click on "Load site context" shortly after a model opened could do nothing, without a message. The panel was rebuilt when the model's search index finished in the background, and a button that disappears between press and release gets no click. The panel now stays in place unless the site itself changes.
