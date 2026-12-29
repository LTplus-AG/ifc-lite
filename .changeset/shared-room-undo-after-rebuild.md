---
"@ifc-lite/viewer": patch
---

In a shared room, you can still undo and redo your property, attribute and property set edits after the model was built again because of someone else's change. The step is offered as long as nobody changed the same value or removed the element. Other edits that the room already has, such as moves, renamed sets or properties, and new or deleted elements, still lose their undo and redo then, and so do the steps that would come after them.

When someone else changes another value of an element you edited, your own edit can still be undone. When they change the same value, the first Undo now says that this edit can no longer be undone and changes nothing, instead of taking back an older edit without a word. Redo works the same way.

Undone edits that would be redone before an undone new element are now kept when the model is built again.
