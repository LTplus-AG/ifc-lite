---
"@ifc-lite/viewer": patch
---

A 2D drawing requested while no drawing view is open, for example by the assistant, is cut again when a model moves during the cut. Before, the request ended without a drawing and without an error, or gave back the drawing from before the move (#15204). If the models do not come to rest, the request ends in an error. A model that was moved earlier is also drawn at its place: its walls were cut where it stood before the move, while its annotations had moved.
