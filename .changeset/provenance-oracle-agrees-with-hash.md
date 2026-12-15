---
"@ifc-lite/provenance": patch
---

`canonicalStateBytes` now agrees with `hashModelState` on whether two merge-model states converged: property sets use their node-hash encoding (NFC names, duplicate names rejected, NaN, Infinity and null kept distinct), storeys are sorted, mesh coordinates keep the sign of -0, and states the hash rejects are rejected too, which `attemptBothOrders` reports as `apply-failed`. `attr-set` matches and stores property names in NFC, and `property-numeric` claims match names under NFC; a property set holding two NFC-equal names resolves no value.
