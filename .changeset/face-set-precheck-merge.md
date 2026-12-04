---
"@ifc-lite/export": minor
"@ifc-lite/mcp": patch
---

`analyzeConversionLoss` takes an optional `{ sourcePrePasses: false }` for a merged, partial or edited export. Such an export does not convert IFC4 or IFC4X3 face sets for IFC2X3, so the preview then reports them blocked, as the export refuses them. MCP `model_merge` passes it, so a merge into IFC2X3 with an IfcTriangulatedFaceSet is refused by its pre-check with the type named, instead of failing inside the export.
