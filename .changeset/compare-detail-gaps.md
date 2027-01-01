---
"@ifc-lite/parser": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

The model comparison takes a large value in two units as one value up to about 2.7e11 in SI: 260.958 GPa against 260958000000 Pa could count as a change. Above that, a converted number no longer holds the fourth decimal reliably, so one value in two units can still count as a change, and a difference in the last decimals can be missed.

The change details of the viewer and `git-diff` also list a change when a property or quantity set has the same name twice, and they say `(range)` or `(list)` when one became a single value. The viewer now shows a changed classification and another class of the assigned type, no longer lists a type without a name that only got a new GlobalId, and shows labels in quotes where two of them would read like a single one with a comma.
