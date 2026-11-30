---
"@ifc-lite/cli": patch
---

`ifc-lite analyze` no longer takes a `--name` value as the input file when
`--name <label>` is written before the file path. Positional detection now
skips the value of every flag `analyze` reads, in any order.
