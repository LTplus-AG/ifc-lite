---
"@ifc-lite/lca": minor
"@ifc-lite/cli": minor
"@ifc-lite/viewer": minor
---

Life cycle assessments now flag conflicting material assignments as unresolved. Matching assignments still count once.

The viewer and CLI flag assumed equal splits without changing totals. LCA rows can report `fractionSource`. CLI reports include `summary.assumedEqualShares` in JSON and `AssumedEqualShares` in CSV.
