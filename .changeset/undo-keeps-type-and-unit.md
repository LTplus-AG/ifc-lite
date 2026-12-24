---
"@ifc-lite/mutations": minor
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

Undoing a property edit restores its type and unit as well as its value (#14668). Before, a whole number changed to text and undone was saved as the text `'5'`, a range or list came back as plain text or empty, and an undone deletion could lose its unit. A redo in the viewer dropped the unit of the edit. Undoing the two records of a rename one by one now puts back exactly what was there before it, including an earlier edit, and leaves nothing behind. The undo of an edit of a renamed property restores its source too, so a range stays a range, and an edit that removes a property's unit (`null`) is replayed as such.

New in `@ifc-lite/mutations`: `replayPropertyMutation(view, mutation, 'undo' | 'redo', skipHistory)`, `MutablePropertyView.removePropertyMutation(…)`, and the optional record fields `oldFromFile` and `oldValueType`. Property records also use `oldUnit`, and `setProperty` accepts `null` as the unit to drop one set in the session. History from earlier versions can still be imported and undone; without these fields, its values come back with the type of the edit.

The MCP tool `mutation_undo` can now also undo an edit that changed the type after the overlay was saved and restored.
