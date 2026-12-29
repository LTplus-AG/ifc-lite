---
"@ifc-lite/mutations": patch
"@ifc-lite/parser": patch
"@ifc-lite/create": patch
"@ifc-lite/export": patch
---

After `createPropertySet` or `createQuantitySet` over a set added in the session, `getPropertyValue` and `getQuantityMutation` no longer find the members that the new set replaced, also in a view without a file reader. Lookup and list now agree. The replaced edits are kept, so undo brings them back, and they count again if a reader that is attached later finds the set in the file. In a view without a property reader, `getPropertyMutation` still returns such an edit.

Code that reads the sets of the file itself can pass `{ includeReplaced: true }` to `getQuantityMutation` to find these edits. The quantity readers of the parser, the update of wall quantities after a height change, copies of elements and the STEP and Parquet exports do so. If you call `getQuantityMutation` for quantities you read from the file with a view without a quantity reader, pass it too.
