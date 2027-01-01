---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`validate --verified` no longer calls a file valid when a rule is broken that the verified programs do not check, such as 99 minutes in `IfcSite.RefLatitude` or a `FILE_NAME` author that is not a list. The ordinary TypeScript checker now checks those rules in the same run. It is not proved, so a rule that it finds broken, cannot decide or fails on is an open check: exit code `2` instead of `0`, never `1`. A confirmed error still gives `1`.

The first line of a clean file now says `VALID (not everything proved)`, and a `Not proved` line says what the ordinary checker did. The JSON gains `verified.ordinary`. In `@ifc-lite/validate/rattle`, `validateWithRattle` lists these rules in `notEvaluated` with the owner `@ifc-lite/validate` and gains `report.ordinary`; `ordinaryChecks: false` turns this off.

Large files take longer and need more memory. If the memory is not enough, this part stays open and the message says how to raise the limit.
