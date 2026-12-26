---
"@ifc-lite/parser": patch
"@ifc-lite/ids": patch
"@ifc-lite/mcp": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
"@ifc-lite/wasm": patch
---

A value in an SI unit with a prefix or a name IFC does not define, such as `.BANANA.`, is no longer labelled or converted as if the prefix were missing or the unit not declared. The property and quantity cards show the number from the file without a unit. The totals of a selection leave such a quantity out and report how many elements are affected. The same holds for a derived unit or a conversion factor built on such a unit. A readable unit for the same measure, and a unit without a prefix, work as before. Quantities in any other unit that cannot be read lose the wrong `m`, `m²` or `m³` label too. A map unit whose conversion factor is stated in such a unit no longer counts as resolved. The MCP tools `geometry_volume` and `geometry_area` return `unit: null` then.
