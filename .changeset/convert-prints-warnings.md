---
"@ifc-lite/cli": patch
---

`ifc-lite convert` now prints the exporter's warnings, as `anonymize` and `merge` already did: a value
the target schema has no spelling for (for example an `IfcOwnerHistory` `ChangeAction` of `.NOTDEFINED.`
in IFC2X3 output) is reported on stderr as `Warning: ...`, and as a `warnings` field with `--json`. The
written file is unchanged.
