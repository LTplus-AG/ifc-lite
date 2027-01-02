---
"@ifc-lite/viewer-core": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

Report omitted surface textures and UV maps in the lightweight HTML viewer (`@ifc-lite/viewer-core`), CLI `view`, and MCP `viewer_open`/`viewer_status` instead of silently dropping them and rendering flat vertex colors.
