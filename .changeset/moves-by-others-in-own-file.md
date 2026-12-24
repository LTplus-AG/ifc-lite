---
"@ifc-lite/viewer": patch
"@ifc-lite/collab": minor
---

When you share an IFC model, moves and turns by others in the shared room are now also in the file you save. Before, you saw them, but the saved file had the old place. This includes moves made while the room was still being filled, elements on a turned storey, and elements that use the same point as others. If a move or turn can't be written into the file, a message names the element. The file turns an element about its placement point and the room shows it turned about its middle, so a turned element can still be off. A move by someone else is not on your undo list. On a turned storey, the others now see your moves in the right direction. An element that was moved and then got a new shape, for example because it was resized, no longer appears moved twice for others, and someone who joins sees an element that was both moved and turned at the right place.

`@ifc-lite/collab`: a model slot can record `movesAlong: 'model'`, which says that all moves in it follow the axes of the model.
