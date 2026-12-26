---
"@ifc-lite/flow-nodes": patch
"@ifc-lite/viewer": patch
---

Bound BCF outbox failure messages to 2,000 characters, align receipt GUID validation with the outbox codec, recover legacy oversized-message and invalid-GUID rows as `uncertain` on read, fail closed on structurally unreadable outbox rows so unresolved writes cannot be resent, and surface outbox storage unavailability in BCF drafts & publication (#15359).
