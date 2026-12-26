---
"@ifc-lite/parser": patch
"@ifc-lite/rules": minor
"@ifc-lite/viewer": patch
---

A property or quantity filter rule without a class rule naming a type class no longer returns `IfcTypeObject` rows (including for missing-property rules like `isNotSet`, even before any element is selected), keeping results identical without a mutation view, with an untouched view, and after an unrelated edit (#15341). A rule set that explicitly names a type class now evaluates the type object's own property and quantity sets identically across all three states, and `extractTypeEntityOwnProperties`, `extractTypePropertiesOnDemand`, and `extractTypeEntityOwnQuantities` validate `HasPropertySets` with the same checked reference reader across source and live view reads.

In the viewer, Lens auto-colour and discovery leave `IfcTypeObject` rows out across all three states, typed Lists targeting a type class read the type object's own property and quantity sets consistently (including filtered lists), and Search schema discovery includes type-object property and quantity sets only when the filter names a type class.

`@ifc-lite/rules` adds `isTypeObjectClass`, `ownTypeObjectPropertySetsFor`, and `ownTypeObjectQuantitySetsFor` as the shared helpers for reading a type object's own property and quantity sets.
