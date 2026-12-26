---
"@ifc-lite/viewer": minor
---

A 2D drawing requested while no drawing view is open, for example by the assistant, is cut again when a model moves during the cut. Before, the request ended without a drawing and without an error, or gave back the drawing from before the move (#15204). If the models do not come to rest, the request ends in an error. A model that was moved earlier is also drawn at its place: its walls were cut where it stood before the move, while its annotations had moved.

For assistants that call `drawing.generate`: it now refuses as stale, and does not return the earlier drawing, when a model moves during every attempt or when the cut is abandoned before it finished.
