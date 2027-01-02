---
"@ifc-lite/mutations": patch
---

Add a per-process monotonic counter to `generateMutationId` and `generateChangeSetId` while keeping the existing prefix, timestamp, and random suffix. Rapid bursts of edits or change-set operations within the same millisecond previously relied solely on a 7-character base-36 `Math.random()` suffix, which can collide and cause duplicate journal identities or overwritten change sets.
