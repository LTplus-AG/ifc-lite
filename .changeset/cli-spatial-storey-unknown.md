---
"@ifc-lite/cli": patch
---

`query --spatial --storey <name>` now resolves the name like `query --storey` does: a name that matches no storey is refused, and a real one narrows the spatial tree to that storey. It used to ignore the flag, so a mistyped storey printed the whole tree and exited 0.
