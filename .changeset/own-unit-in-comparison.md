---
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

The viewer's model comparison and the details of `git-diff` read a property in its own unit. 2.5 m against 2500 mm is no change, and 2.5 m against 2.5 mm is one, which the viewer missed before. The details list what the comparison counts as a change: one temperature or length in two units no longer shows as a change there, and where the units differ, they stand next to the values. `git-diff` still lists quantities in SI, without a unit.
