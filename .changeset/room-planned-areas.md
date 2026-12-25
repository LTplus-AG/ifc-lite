---
"@ifc-lite/create": patch
---

Splitting or merging rooms, or giving a room a new boundary, now updates `GrossPlannedArea` and `NetPlannedArea` in `Pset_SpaceCommon` together with the measured areas. This happens only if the planned area was equal to the measured one before; a planned area that someone entered stays, without a message. A new room from a split gets its own areas as planned areas. In a session without a property reader, the planned areas keep their old values.

An imported room's `NetVolume` follows its net area in the same way, so it is never larger than the gross volume.

Splitting a room with the split tool now also updates the measured areas, perimeters and volume of the original room. Before, they kept the values of the whole room. The split tool measures the drawn outline: for a room drawn at the inner faces of its walls, the gross area and volume no longer include the share of the walls.

These areas and volumes are now written in the project's own units, for example square feet, also when rooms change through the room layout. A planned area that has its own unit in the file keeps that unit. If the file's area or volume unit cannot be read, the original room keeps its old values for it, and the new room gets none. In a model opened from a shared room, the units it was shared with are used. If it was shared without any units, splitting or merging rooms, or giving a room a new boundary, is refused with a message and changes nothing. The same happens if the length unit cannot be read.
