---
"@ifc-lite/viewer": patch
---

In a shared room, you can still undo and redo your edits after the model was built again because of someone else's change: properties, attributes, quantities, property and quantity sets with their units and lists, renamed properties and sets, and moves and turns of elements you added. The step is offered as long as nobody changed the same value, its type or its unit, or removed the element.

New and deleted elements, a changed class and raw attribute values can still not be undone after the model was built again. The first Undo now says so and changes nothing, and the next one goes on with your older edits, which are no longer lost with it.

When someone else changes another value of an element you edited, your own edit can still be undone. When they change the same value, the first Undo now says that this edit can no longer be undone and changes nothing, instead of taking back an older edit without a word. With no older edit left, the message about the cleared history comes at once, as before. Redo works the same way.
