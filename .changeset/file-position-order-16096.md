---
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

Choose `IfcProject`, project units, map conversions, coordinate reference systems, types, and spatial containment by position in the file (`byteOffset`) instead of lowest expressId, so pre-scanned/lazy-indexed loads agree with the JS scan and Rust core (#16096).
