---
"@ifc-lite/cli": patch
---

`query`, `props`, `schedule`, `clash` and `ext init` no longer read a flag's
value as their input when the flag comes first: `query --type IfcWall m.ifc`
tried to open `IfcWall` as the model, and `props --id 5 m.ifc` read `5`. Each
now skips the values of its own value flags when finding the input.
