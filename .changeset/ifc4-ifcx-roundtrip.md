---
"@ifc-lite/export": minor
"@ifc-lite/cli": minor
---

Add lossless `IFC4 -> IFCX -> IFC4` round-trip support via `Ifc5Exporter` (`preserveStep: true`) and `exportIfcxToStep`, and update `ifc-lite convert` to emit real IFCX documents for `--schema IFC5` and convert STEP-backed `.ifcx` inputs back to STEP schemas.
