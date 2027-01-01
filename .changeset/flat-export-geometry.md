---
"@ifc-lite/export": patch
"@ifc-lite/mcp": patch
---

Keep repeated parts in browser LOD1 exports and simplification. LOD1 now excludes duplicate type shapes while preserving pure catalogues. LOD1 and DemeshSession keep valid projects when another project has an unusable length unit. Both reject a full unit refusal. The MCP model_lod description explains when fallback boxes are unavailable. If you supply your own GeometryProcessor for DemeshSession to mesh the file, set `enableInstancing: false`. The session rejects packed geometry instead of silently skipping parts.
