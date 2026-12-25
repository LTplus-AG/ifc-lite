---
"@ifc-lite/cli": patch
---

Start `info`, `props`, `query`, `stats`, `validate`, `ask` and `schedule` faster: they no longer load the authoring, export, geometry and OCI registry modules unless they need them.
