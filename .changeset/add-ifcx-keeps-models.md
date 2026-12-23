---
"@ifc-lite/viewer": patch
---

"Add model" with an IFCX file no longer removes the other open models when the active one is IFCX. With other models open, the file is added as a model of its own; with only the IFCX model open, it is still laid on it as a layer. The same holds for a model that is still loading, or that opens while the file is read: it is no longer dropped, and a message says why the file is not a layer. A file that only changes values of another IFCX file is now refused when it is added on its own, and the message says how to load it, instead of becoming an empty model.
