---
"@ifc-lite/mutations": patch
"@ifc-lite/mcp": patch
---

Undoing an unrecorded delete of an added entity keeps the entity's history rows in their old places, so the next undo reverts the step before it. If the inverse does not restore the entity, as in `mutation_undo`, the undo now fails with an error and changes nothing. A recorded step that deletes and restores the same entity no longer moves its history rows.
