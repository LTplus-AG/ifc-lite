---
"@ifc-lite/cli": patch
---

`query --spatial --storey <name>` now resolves the name like `query --storey` does: a name that matches no storey is refused, and a real one narrows the spatial tree to that storey. It used to ignore the flag, so a mistyped storey printed the whole tree and exited 0.

`export --storey <name>` now uses the same resolver. It refuses a name that matches no storey and refuses a substring that matches differently named storeys. It also exports every storey that shares an exact Name, where it used to export only the first match.

In `query --spatial` and its `--summary`, storeys that share a Name are now listed separately as `Name #<expressId>`. They used to overwrite each other, so one storey's elements were dropped.
