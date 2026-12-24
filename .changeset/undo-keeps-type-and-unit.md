---
"@ifc-lite/mutations": minor
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

Undoing a property edit restores its type and unit as well as its value (#14668). Before, a whole number changed to text and undone was saved as the text `'5'`, a range or list came back as plain text or empty, and an undone deletion could lose its unit. Undoing the two records of a rename one by one now puts back exactly what was there before it.

New in `@ifc-lite/mutations`: `replayPropertyMutation`, `MutablePropertyView.removePropertyMutation`, and the optional record fields `oldFromFile` and `oldValueType`. `setProperty` accepts `null` as the unit to drop one set in the session.

The MCP tool `mutation_undo` can now also undo an edit that changed the type after the overlay was saved and restored.
