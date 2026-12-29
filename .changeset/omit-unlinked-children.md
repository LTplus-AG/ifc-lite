---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

When an editor unlinks the last child of an IfcRelAggregates or IfcRelNests relationship, a saved IFC file now omits that relationship and keeps the child. The room retains the relationship so later edits can restore its members.
