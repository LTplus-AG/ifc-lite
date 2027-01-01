---
"@ifc-lite/parser": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

The model comparison takes a large value in two units as one value: 260.958 GPa against 260958000000 Pa could count as a change. A number that needs no conversion still keeps all its digits.

The change details of the viewer and `git-diff` also list a change when a property or quantity set has the same name twice, and they say `(range)` or `(list)` when one became a single value. The viewer now shows a changed classification.
