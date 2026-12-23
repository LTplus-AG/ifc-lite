---
"@ifc-lite/viewer": patch
---

Publishing a layer draft or a flow run no longer closes the other open models and drops their edits. With other models open, publishing is disabled and says what to do: export the changes to keep in them and close them. The same holds while a model is still loading: publishing used to cancel that load without a word. The draft stays as it is. Agents that call `layers.publishLocalDraft` get the same refusal, as `UNSUPPORTED_OPERATION` with the reason, before a layer is written.
