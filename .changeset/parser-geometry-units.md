---
"@ifc-lite/parser": minor
---

New exports for readers that build geometry. `resolveLengthUnit()` returns the length scale of a project with its source, and `unusableFactor: true` when a conversion factor in the unit's chain is unusable, where the native reader refuses to build geometry. `declaredPlaneAngleToRadians()` returns the size of the project's angle unit in radians as the native geometry reader reads it, or `undefined` when the project declares none that can be used; it reports an unknown SI prefix through its `onDiagnostic` argument. The type `ResolvedLengthUnit` is exported too.

`EntityExtractor.isReference()` tells whether an attribute is an entity reference (`#` and a record number), which is decoded to the same value as the plain number. The length unit uses it: a conversion factor that is a reference or a bare list is now unusable as in the native reader. For example, an `IFCMEASUREWITHUNIT` whose value is a reference to record 99 used to be read as 99.

`EntityExtractor.referencesInList()` gives the entities that a list names, without the plain numbers in it. Units are now found only through real references, and a unit type or an SI prefix counts only as an enumeration such as `.MILLI.`, as in the native reader. The number `3` used to be taken for the unit in record 3, and the text `'MILLI'` for the prefix, which made such a model a thousand times too small.
