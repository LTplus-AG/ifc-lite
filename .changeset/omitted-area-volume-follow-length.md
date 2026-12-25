---
"@ifc-lite/parser": patch
"@ifc-lite/create": patch
"@ifc-lite/export": patch
"@ifc-lite/mcp": patch
"@ifc-lite/sdk": patch
---

When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare (#14995).

**Note:** Areas and volumes that ifc-lite wrote earlier into third-party files without declared area or volume units were saved in `m²` and `m³` and will now read too small.
