---
"@ifc-lite/viewer": patch
---

An edited schedule in the Gantt panel is no longer lost when another open model becomes active. It stays on screen with a note, together with its undo history, until you discard the changes or close its model. The toolbar button that removed generated tasks now discards all changes to the schedule, and asks first. Generating or importing a schedule for the other model also asks before it replaces the edited one, even if the edited one belongs to a model that waits for "Retry". If the schedule or the active model changes before the answer, nothing is discarded or replaced.
