---
"@ifc-lite/cli": patch
---

`ifc-lite query --group-by storey` previously merged elements from different storeys that had the same name (for example, two `"Level 1"` storeys in two buildings) and grouped unnamed storeys together with elements that have no storey. It now groups by each storey's express ID and uses the same `#id` disambiguation labels as `--spatial` across tables, `--json`, `--count`, `--sum`, `--avg`, `--min`, and `--max`, while keeping output unchanged when every storey has a unique name.
