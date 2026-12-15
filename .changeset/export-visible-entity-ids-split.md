---
"@ifc-lite/export": patch
---

Move visible-only export classification (`getVisibleEntityIds` and the opening-exclusion pass) out of `reference-collector.ts` into its own module. No behaviour or API change: `getVisibleEntityIds` is still exported from the same entry points.
