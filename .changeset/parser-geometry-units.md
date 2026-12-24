---
"@ifc-lite/parser": minor
---

New exports for readers that build geometry. `resolveLengthUnit()` returns the length scale of a project with its source, and `unusableFactor: true` when a conversion factor in the unit's chain is unusable, where the native reader refuses to build geometry. `declaredPlaneAngleToRadians()` returns the size of the project's angle unit in radians as the native geometry reader reads it, or `undefined` when the project declares none that can be used. The type `ResolvedLengthUnit` is exported too.
