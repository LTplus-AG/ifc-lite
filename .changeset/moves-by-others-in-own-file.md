---
"@ifc-lite/viewer": patch
"@ifc-lite/collab": minor
---

When you share an IFC model, elements that others move or turn in the shared room are now also at their new place in the file you save. Before, you saw the move, but the saved file had the old place. This includes moves made while the room was still being filled, elements on a turned storey, and elements that use the same point as others. If a move can't be written into the file, a message names the element. A move by someone else is not on your undo list. On a turned storey, the others now see your moves in the right direction. An element that was moved and then got a new shape, for example because it was resized, no longer appears moved twice for others, and someone who joins sees an element that was both moved and turned at the right place.

`@ifc-lite/collab`: a model slot can record `movesAlong: 'model'`, which says that all moves in it follow the axes of the model.
