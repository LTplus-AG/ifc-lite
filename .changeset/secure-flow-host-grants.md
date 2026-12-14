---
'@ifc-lite/cli': patch
'@ifc-lite/flow': patch
'@ifc-lite/flow-nodes': minor
'@ifc-lite/mcp': patch
---

Require independent invocation or digest-bound host grants before Flow documents can read environment secrets or use requested network destinations. Flow content digests now keep a JSON `__proto__` key as data instead of dropping it.
