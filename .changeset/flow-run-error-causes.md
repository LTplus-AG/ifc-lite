---
"@ifc-lite/flow": minor
---

`runFlow` takes an optional `onError(entry, error)`: it is called with each error entry of the run log that a node, a lane, a failed removal or an abort caused, and with what was thrown. A host can then word the error itself instead of reading the English message. The run result does not change.
