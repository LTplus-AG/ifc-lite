---
"@ifc-lite/renderer": patch
---

Moving a whole model is now finished by the next call to `setModelTranslation` if memory ran out during the last one, also when it names the same place. Before, a call with the same offset was skipped, and part of the model stayed at its old place (#14787).
