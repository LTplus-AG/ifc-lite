---
'@ifc-lite/encoding': minor
'@ifc-lite/validate': minor
'@ifc-lite/sdk': minor
'@ifc-lite/cli': minor
---

`ifc-lite validate`, with and without `--express`, now answers `NOT EVALUATED` with exit code `2` for a file that it cannot read completely: when the file contains characters that the checks do not support yet, or when records were skipped. The answer names the reason and the way out. Until now only `--express` and `--verified` used the code `2`. Scripts that accept only `0` stop on such a file. In `ifc-lite delivery`, the structural check of a file with such characters is an `error` with the reason, not a `pass` or a `fail`. `@ifc-lite/encoding` exports the search as `ambiguityOf` and `sourceAmbiguity`.
