---
'@ifc-lite/export': patch
---

IFCX exports keep properties and quantities apart when a set name ends in a colon. Before, `Rate` in the set `Cost:` was written like `:Rate` in the set `Cost`, so one property replaced the other, and such quantities were left out. Editing or deleting such a set in a model that came from IFCX now changes that set only. All other names are written as before.
