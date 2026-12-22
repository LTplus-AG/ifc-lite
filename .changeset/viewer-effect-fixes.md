---
"@ifc-lite/viewer": patch
---

Several viewer panels no longer lose or repeat work:

- Compare keeps two different models when one of three or more is hidden or removed, or the panel is reopened. Before, it could compare a model with itself.
- A property category can be discovered again in the lens editor after an edit.
- An unrelated edit no longer resets playback and selection in the schedule panel.
- Starting a new filter from another panel replaces the one that is still running.
- Loading a model or moving the camera no longer jumps back to the last search result.
- Charts and document tables that use a saved grouping update when its lens changes.
- The location map always draws the model footprint, and the precision grid badge follows a change of coordinate system.
- The "Move to" list in the delete storey panel works with the keyboard: arrow keys open it and typing picks a storey.
- The playground marks a model swap in the chat again.
- A saved clash report no longer opens again by itself.
- Cancelled annotation runs say so.
