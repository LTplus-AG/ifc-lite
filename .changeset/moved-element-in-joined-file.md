---
"@ifc-lite/viewer": patch
---

When you join a shared room and save the model as IFC, elements that were moved or turned in the room are now at their real place. Before, they were written near the origin of their storey, lost their own rotation, and in a file in millimetres the move was a thousand times too short. Where the place is not certain, because the room was shared by an older version from a model with a turned storey, or because several elements share one placement, the element stays where it was when the model was shared and the export names it.
