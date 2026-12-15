---
"@ifc-lite/provenance": patch
---

Move the merge battery's seeded workload (the mulberry32 PRNG, `buildBaseModel` and `generateClientOps`) out of `merge-battery.ts` into an internal `merge-battery-workload.ts`. `merge-battery.ts` re-exports them, so the package's exports and the battery's results are unchanged.
