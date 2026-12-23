---
"@ifc-lite/parser": patch
"@ifc-lite/viewer": patch
---

An element's property and quantity sets are now listed in the order of the file on every way a model is loaded (#14624).

Before, the order could depend on how the model was opened: a model read with a ready-made record index listed the sets by the number of the record that attaches them, and a model reopened from the viewer's cache by the number of the set. This matters when an element has two sets with the same name: where ifc-lite takes a value from the first one, such as a volume for the material amounts, that value can change for a model opened in one of these two ways. It is now the value a fresh read of the file gives. A model already in the cache keeps the order it was stored with until the file is read again.

A model loaded from the server no longer lists a set twice when the file attaches it to the same element twice.
