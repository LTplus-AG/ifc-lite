---
"@ifc-lite/cli": minor
---

`ifc-lite git merge` refuses a merge (`unit-mismatch`) when a project of the file declares other units on one side than on the base, also when the file as a whole still declares the same units, for example because two projects traded theirs. It accepted such a merge before and wrote lengths in the wrong unit.
