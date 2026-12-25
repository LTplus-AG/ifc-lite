---
"@ifc-lite/viewer": patch
---

A model can no longer be edited while its properties are still loading, or after they failed to load. An edit made then could replace a property or quantity set of the file with one that held only the new value, also in the exported file. The properties panel, scripts, the assistant, bulk edits and shared rooms now say "The model's properties are still loading" or "The model's properties could not be loaded, so it cannot be edited".
