---
"@ifc-lite/ids-authoring": patch
---

`parseStudioDocument` and `fromPersisted` now refuse malformed node indexes, unknown facet types and invalid undo entries with an error that names the problem. Some of these used to throw a raw `TypeError`, and `fromPersisted` accepted others. `attachSidecar` now logs the error when a sidecar snapshot cannot be matched and the document gets fresh node ids.
