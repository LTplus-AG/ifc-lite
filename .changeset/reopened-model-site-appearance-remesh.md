---
"@ifc-lite/viewer": patch
"@ifc-lite/renderer": patch
---

Site-context building outlines, appearance editing and re-meshing now read back the stored shapes of a model reopened from the browser's copy (#14770). Site-context subject matching finds the model's own building outline after reopening and reports a refusal when stored shapes are unreadable or displaced. Re-meshing and appearance editing promote a reopened model's stored flat shapes into live geometry while keeping GPU-instanced templates and the camera in place, so edits never leave ghost snapshot geometry behind and refuse cleanly when the stored copy cannot be read or was turned.
