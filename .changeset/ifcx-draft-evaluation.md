---
"@ifc-lite/ifcx": minor
---

Add `applyParamDraftOps` and `viewParamDraft` for editing and previewing parametric IFCX objects in a draft layer. Placement and input changes use a caller-supplied evaluator to update properties, geometry and dependency stamps. Moves and deletions work offline.

Placement also keeps base paths reserved when a full draft snapshot omits a deleted object.
