---
"@ifc-lite/create": patch
---

Splitting a room no longer lists the new room in two `IfcRelAggregates`, which made the saved file invalid. The new room is now part of exactly one parent, the same as the original: its storey, or the space that groups the original on that storey. A parent the original was given in the session counts, also when `RelatingObject` was edited by name. If the same layout change merges that space away, the new room is part of the storey. This holds for room layout edits and for the split tool.
