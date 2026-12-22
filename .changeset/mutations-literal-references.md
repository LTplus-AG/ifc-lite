---
"@ifc-lite/mutations": minor
---

Lookups by reference now also return created and edited rows that hold `{ literal: '#12' }`, because effective readers return that value as `#12`. As before, these are candidates to check, not confirmed references. The new `getReferenceLookupSize()` reports about how many values the lookups read, so a caller can choose between many lookups and one index.
