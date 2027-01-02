---
"@ifc-lite/mcp": minor
---

Validate `entity_create` entity classes and positional STEP attributes against the loaded model's active IFC schema before mutating the overlay.

**Behavior changes:**
- `entity_create` now refuses invalid inputs that it previously accepted (plain un-dotted enum strings such as `"DIFFERENCE"` or `"AREA"`, surplus positional arguments, omitted mandatory attributes, `"*"` on non-derived attributes, non-positive lengths/radii, wrong 1D/2D list shapes such as non-3D rows in `IfcCartesianPointList3D`, unresolved or wrong-type `#N` references and `SELECT` members, ambiguous bare scalars, and unsupported aggregate-valued `SELECT` members such as `IfcComplexNumber`).
- Unknown IFC classes (e.g. `IfcWallx`), classes absent from the active model schema, and abstract supertypes in that schema now return `INVALID_INPUT` instead of `INTERNAL_ERROR`.
- Validated `[typeName, value]` tuples and explicit `IFCTYPE(...)` tokens in `SELECT` slots are normalized to `{ typed: { type, value } }` before staging (preserving exact integer digits beyond `Number.MAX_SAFE_INTEGER`) so accepted values survive `model_save` intact instead of exporting as `$`.
