---
"@ifc-lite/export": minor
"@ifc-lite/mcp": patch
"@ifc-lite/cli": patch
---

`analyzeConversionLoss` takes an optional `{ sourcePrePasses: false }` for a merged, partial or edited export, which runs none of a whole export's source pre-passes. Such an export does not convert IFC4 or IFC4X3 face sets for IFC2X3, so the preview then reports them blocked, as the export refuses them. Nor does it keep what the structural carriers or the document link move would, so the preview names those values lost. MCP `model_merge` passes it, so a merge into IFC2X3 with an IfcTriangulatedFaceSet is refused by its pre-check with the type named, instead of failing inside the export. `ifc-lite merge` now runs the same pre-check for each model in another schema and refuses before writing anything. Its `--schema` is read case-insensitively, as `convert` reads it, and a value other than IFC2X3, IFC4, IFC4X3 or IFC5 is refused.
