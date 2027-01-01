---
"@ifc-lite/export": patch
---

Leave out unsupported STEP property list edits (empty lists in IFC2X3, `null`/`undefined` members, sparse array gaps, and nested lists) with a warning naming object, set, property, and reason instead of writing invalid STEP or stopping other edits from saving. Existing properties keep their old values, new bad properties leave no empty set or dangling reference behind, and the edit stays pending for correction.
