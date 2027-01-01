---
'@ifc-lite/encoding': minor
'@ifc-lite/validate': minor
'@ifc-lite/sdk': minor
'@ifc-lite/cli': minor
---

`ifc-lite validate`, with and without `--express`, now answers `NOT EVALUATED` with exit code `2` for a file that it cannot read completely: when the file contains characters that the checks do not support yet, or when records were skipped. The answer names the reason and the way out. Until now only `--express` and `--verified` used the code `2`. Scripts that accept only `0` stop on such a file. In JSON, `entityCount` can be `null` when the whole file stays open.

In `ifc-lite delivery`, unsupported characters or skipped records give every declared check on that model an `error` with the reason. This includes IDS and rule sets even when the structural check is off. The overall verdict is `fail` and the exit code is `1`.

`@ifc-lite/encoding` exports `ambiguityOf`, `sourceAmbiguity`, the type `Ambiguity`, and the messages `AMBIGUITY_REASONS` and `OPEN_FILE_REASONS`.
