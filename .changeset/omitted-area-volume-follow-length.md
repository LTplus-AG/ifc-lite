---
"@ifc-lite/parser": patch
"@ifc-lite/create": patch
"@ifc-lite/export": patch
"@ifc-lite/mcp": patch
"@ifc-lite/sdk": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

**Note for existing files:** If a file declares a length unit (such as millimetres) without declaring an area or volume unit, any area or volume quantities written into it by an earlier version of ifc-lite were stored in `m²` and `m³` and will now appear far too small (for example, `38.7 m²` read as `38.7 mm²`). Write those quantities again so they are saved in the derived unit.

When an IFC file declares a length unit without declaring an area or volume unit, omitted area and volume units now follow the square and cube of the length unit everywhere (properties panel, room tags, zone volumes and write-back, drawn walls/slabs/beams/roofs, MCP, SDK, and merged-export unit checks, in both TypeScript and Rust), matching lists, `stats`, IDS, rules, and compare (#14995).

In copy, Duplicate, array, copy to storeys, and assistant preview, refusing an element in a file whose declared length unit cannot be read (or a shared model with unknown units) now reports the unit refusal instead of claiming the element has no placement to copy from.
