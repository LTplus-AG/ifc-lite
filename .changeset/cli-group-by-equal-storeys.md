---
"@ifc-lite/cli": patch
---

`ifc-lite query --group-by storey` no longer adds different storeys together because they share a name (for example two `"Level 1"` storeys in two buildings), nor unnamed storeys together with elements that have no storey. Matching storeys that share a name get an `#id` in their label, in tables, `--json`, `--count`, `--sum`, `--avg`, `--min` and `--max`. Output stays the same when every matching storey has its own name other than `(no storey)`.
