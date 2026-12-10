---
"@ifc-lite/export": patch
"@ifc-lite/mcp": patch
"@ifc-lite/cli": patch
---

`analyzeConversionLoss(..., { sourcePrePasses: false })` now also skips the tessellation, structural-carrier and document-link pre-passes for merged, partial or edited exports, so face sets preview as blocked and carrier/document-link values preview as lost, matching what the export does. MCP `model_merge` passes it, so a merge into IFC2X3 with an IfcTriangulatedFaceSet is refused by its pre-check with the type named, instead of failing inside the export. `ifc-lite merge` now runs the same pre-check for each model in another schema and refuses before writing anything. Its `--schema` is read case-insensitively, as `convert` reads it, and a missing or unsupported value other than IFC2X3, IFC4, IFC4X3 or IFC5 is refused.
