---
"@ifc-lite/viewer": patch
---

When you join a shared room and save the model as IFC, elements that were moved in the room are now at their real place, and elements that were turned keep their own direction plus the turn. Before, they were written near the origin of their storey, lost their own rotation, and in a file in millimetres the move was a thousand times too short. Where the place is not certain, because the room was shared by an older version from a model with a turned storey, because several elements share one placement, or because a turned element stands on a tilted storey or leans itself, the element stays where it was when the model was shared and the export names it. The same goes for a turned element in a room shared by an older version. The file has everything the room holds when you save, also a change by someone else a moment before; if an element was added or deleted in that moment, the export asks you to use IFC5 instead of leaving it out.
