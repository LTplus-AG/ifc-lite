---
"@ifc-lite/rules": minor
---

A property filter rule without a class rule naming a type class no longer returns `IfcTypeObject` rows after an element is selected, keeping results identical without a mutation view, with an untouched view, and after an unrelated edit (#15341). A rule set that explicitly names a type class now evaluates the type object's own property sets identically with and without a view.

`@ifc-lite/rules` adds `isTypeObjectClass` and `ownTypeObjectPropertySetsFor` as the shared helper for reading a type object's own property sets.
