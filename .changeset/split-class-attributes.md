---
"@ifc-lite/create": patch
---

The new piece of a split element now has the `PredefinedType` of the original, so a split roof slab no longer produces a floor. A new room also takes over `CompositionType` and `ElevationWithFlooring`. If the original has no name, the new piece has none either; before, it was called "Slab" or "Wall". A generated room that was marked as manual by editing its `ObjectType` is no longer redrawn when a wall moves, and one marked as generated is.
