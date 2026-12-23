---
"@ifc-lite/viewer": patch
---

"Add model" with an IFCX file no longer discards the unexported changes of the open IFCX model without asking. The viewer asks first, and stops with a message if the model is edited while the file is read. Retry after a failed add makes the same check, and no longer drops a model that was opened in the meantime.

When a published layer is stored but cannot be loaded, because another model was being opened or a workflow was started meanwhile, the message now says that the layer is stored with the published edits and that publishing them again would add a second one. Agents that call `layers.publishLocalDraft` get this as `UNSUPPORTED_OPERATION` instead of `INTERNAL_ERROR`.
