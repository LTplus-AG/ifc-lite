---
"@ifc-lite/export": patch
---

Include type-owned `IfcTypeObject.HasPropertySets` property definitions (within `WORK_BUDGET`) when `collectRelatedEntities` is called with `IfcRelDefinesByProperties: true`, and narrow omitted `HasPropertySets` references in `StepExporter` across source, rewritten, and overlay-created type records (collapsing empty lists to `$`). Selected STEP exports (`StepExporter` `subsetEntityIds` and `exportAnonymizedSubset`) no longer emit dangling references for retained, omitted, or truncated type-owned property definitions, while redaction when property retention is off stays unchanged.
