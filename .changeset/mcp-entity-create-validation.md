---
"@ifc-lite/mcp": patch
---

Validate `entity_create` entity types and positional STEP attributes against the IFC schema before mutating the model overlay. Refuse unknown or abstract IFC classes with `INVALID_INPUT` (instead of `INTERNAL_ERROR`), reject plain enum strings (explaining dot-wrapped STEP enum syntax such as `.DIFFERENCE.` and `.AREA.`), wrong argument shapes (such as nested coordinates instead of `IfcCartesianPoint` references on `IfcPolyline`), invalid positive lengths/radii (such as negative `IfcCircleProfileDef.Radius`), and unresolved `#N` references while keeping valid staged overlay references accepted.
