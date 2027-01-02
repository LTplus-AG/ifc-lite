---
"@ifc-lite/export": patch
"@ifc-lite/parser": patch
---

In the plain case (a property keeping its name in the only set with that name on the element, or a wholly new property), leave out unsupported STEP property list edits (empty lists in IFC2X3, `null`/`undefined` members, sparse array gaps, nested lists, and non-null non-array values such as `'a, b'` with `PropertyValueType.List`; `null` still clears) with a warning naming object, set, property, and reason while saving all other edits. Existing properties keep their exact old values, new bad properties leave no empty set or dangling reference behind, and the edit stays pending for correction. When the property or set was renamed or moved, the element has multiple sets with the same name, or the list in the file has no members and the target is IFC2X3 (which does not allow that), the exporter keeps writing the existing fallback output with a warning that says so.

Keep literal `'null'` and `'undefined'` string members when reading property lists, enumerations, and tables by checking the raw member instead of its stringified text (saving and reading back is covered for lists).
