---
"@ifc-lite/cli": patch
---

`ifc-lite analyze --where` reads its numeric threshold whole. `>3,5` used to
compare against 3 and `>0x1` against 0; a threshold that is not a decimal number
now matches nothing and prints a warning.
