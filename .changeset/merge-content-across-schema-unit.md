---
"@ifc-lite/export": patch
---

Compare repeated GlobalId records across source schemas in TypeScript and Rust merged STEP exports. TypeScript `normalize` also compares records after conversion to the primary project's dimensional units and keeps a separate project when inherited area, volume, or profile units cannot be resolved. Under `Normalize`, native Rust keeps differing length units in separate projects and reports `unit_rescale_required`. The comparison recognizes equivalent fixed work-control durations and resolves IFC2X3 calendar references for either target schema.

When normalizing IFC2X3 input, use its source dimensional slots, including the areas of `IfcSpaceProgram` and the thicknesses of `IfcStructuralSurfaceMemberVarying`.
