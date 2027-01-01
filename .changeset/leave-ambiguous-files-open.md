---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`validate --verified` now leaves a file open when it contains characters that the check does not support yet. This search is ordinary code in the CLI and in `@ifc-lite/validate`, not part of the programs. The file gets exit code `2`, no finding, and a message that says what to do. A CI job that expects `0` can start to fail for such files. Please update if you rely on `--verified`, and check your files again.
