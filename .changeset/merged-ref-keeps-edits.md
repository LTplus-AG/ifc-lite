---
"@ifc-lite/viewer": patch
---

"Load merged ref" in the Layers panel no longer discards unexported edits without a question. The viewer asks first, and an edit made while the layers load keeps the open models open. While another model is still loading, the ref is not loaded, so that model is no longer dropped. When publishing session edits fails before the new layer stack is shown, the edits stay in the next draft.
