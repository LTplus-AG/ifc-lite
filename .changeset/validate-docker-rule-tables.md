---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`validate --verified --rattle-docker` now checks the entity `WHERE` rules and the attribute types. It never read the rule tables that the image carries, so a file that breaks such a rule was reported as valid. The tables are copied out of a container that is created but never started, and `--rattle-verify-sums` covers them.
