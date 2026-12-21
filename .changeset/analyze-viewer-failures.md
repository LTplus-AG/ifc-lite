---
"@ifc-lite/cli": patch
---

`ifc-lite analyze` now reports a viewer that cannot be reached or that answers with an HTTP error, and exits with code 1. Both used to be ignored. The matches are still printed or written to `--out`.
