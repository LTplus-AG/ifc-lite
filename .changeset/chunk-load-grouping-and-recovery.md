---
"@ifc-lite/viewer": patch
---

Group browser script-load failures across Safari, Chrome and Firefox under one error-tracking fingerprint (`chunk_load_failed`) while keeping failed script/chunk and build attribution, and route remaining unhandled dynamic imports and lazy tool overlays through the shared outdated-file recovery so they report once without crashing, looping, or discarding open work.
