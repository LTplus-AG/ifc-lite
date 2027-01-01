---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`validate --verified` can now exit with `2` where it exited with `0` before. A CI job that expects `0` can start to fail without a change to its files, and always does for IFC2X3 files.

- `1`: a confirmed error, that is a finding or a structural error. It now comes before open checks; such a file could give `2` before.
- `2`: no confirmed error, but a check or rule gave no answer. The report says "not fully checked" and names each one: a rule with the result UNKNOWN, an IFC4 rule without a compiled program that applies to the file, and a check that no program makes or whose program or rule table is missing.
- `0`: only a file without an error that was fully checked. No IFC2X3 file reaches this today, because no verified program checks its `INVERSE`, `UNIQUE` and `WHERE` rules and attribute types. Use `--express` there if a job needs `0`.

`report.valid` of `validateWithRattle` follows the same rule, and `report.notEvaluated` lists the open checks and rules. `--json` gains a top-level `status` (`valid`, `invalid`, `not-evaluated`) for `--verified`, which always matches the exit code. The text no longer says "Verified: valid". With `--fallback`, the first line says "(not verified)"; its exit codes stay those of `--express`. Without `--verified` nothing changes.
