---
"@ifc-lite/export": patch
---

A merged export no longer writes two records under one id when a source file repeats an express id.

- Only the last record of such an id is written, as in a single export and in the Rust merge. `export`, `exportAsync` and `exportBlobAsync` all wrote both before, which made the merged file invalid.
- `stats.warnings` names each such id, with the name of the model in front.
- The earlier record no longer counts for anything else in the merge, such as a second project or an empty storey it seemed to fill.

A number that is not finite (`Infinity` or `NaN`) leaves an attribute or property without a value. The export now names it in `stats.warnings`; before, only whole-number properties were named.
