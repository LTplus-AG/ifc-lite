---
"@ifc-lite/renderer": patch
---

Grouping many distinct instanced geometry templates that share the same sampled hash now indexes crowded buckets by their full geometry hash instead of scanning every group in the bucket linearly, keeping full-array comparison on matches and continuing to match groups after `releaseCpu()` drops their CPU arrays (#15098).
