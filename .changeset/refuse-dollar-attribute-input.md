---
"@ifc-lite/ai": patch
"@ifc-lite/mcp": patch
"@ifc-lite/mutations": patch
"@ifc-lite/sdk": patch
"@ifc-lite/viewer": patch
---

Document that `"$"` clears optional attributes in programmatic attribute-editing APIs (`setAttribute`, `SET_ATTRIBUTE`, `entity_set_attribute`, `attribute.set`), refuse a lone `"$"` in viewer name/attribute text inputs, and preserve a file's literal `"$"` across edit and undo.
