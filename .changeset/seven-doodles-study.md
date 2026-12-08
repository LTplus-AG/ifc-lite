---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
"@ifc-lite/mutations": minor
"@ifc-lite/viewer": patch
---

Add `preserveSource` (`boolean | 'prefer'`) to STEP export options. Whole-file saves to the loaded schema keep the original STEP bytes when there are no edits. A single edit to a privately owned `IfcPropertySingleValue` can keep the original property, set and relationship IDs and change only the `FILE_NAME` timestamp and `NominalValue`. The CLI uses this behavior for unfiltered IFC export, same-schema conversion and eligible property edits. In the viewer, whole-model STEP exports to the source schema use `preserveSource: 'prefer'` (keeping source bytes when eligible and preserving fallback `description`/`application` headers on any regular-writer fallback) and skip schedule splicing when `applyMutations` is `false`.
