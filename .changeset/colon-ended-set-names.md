---
'@ifc-lite/ifcx': patch
'@ifc-lite/collab': patch
'@ifc-lite/mcp': patch
'@ifc-lite/viewer': patch
---

Property and quantity sets whose name ends in a colon keep their name in IFCX snapshots of a shared room, in published viewer edits and in layers drafted over MCP. Before, `Rate` in the set `Cost:` was written like `:Rate` in the set `Cost`, so one value replaced the other. All other names are written as before.
