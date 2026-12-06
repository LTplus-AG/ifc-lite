---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
"@ifc-lite/mutations": minor
---

Add `preserveSource` to STEP export options. Whole-file saves to the loaded schema keep the original STEP bytes when there are no edits. A single edit to a privately owned `IfcPropertySingleValue` can keep the original property, set and relationship IDs and change only `NominalValue`. The CLI uses this behavior for unfiltered IFC export, same-schema conversion and eligible property edits.
