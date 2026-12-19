---
"@ifc-lite/wasm": patch
---

The native mutation-log STEP writer now replays property edits the way the viewer does (#14048). A `CREATE_PROPERTY` or `UPDATE_PROPERTY` keeps its `unit`. A property whose value is `$` or `.U.` can be deleted. A property added after its set was deleted is written. `IfcDoorStyle`, `IfcWindowStyle` and the other `IfcTypeObject` subtypes read their own property sets, so a member delete on them takes effect. Property sets and their members are read through the session's earlier edits, so an edit after a set or member is renamed addresses it by its new name, and a created length property names no unit once the project is deleted. An edit of a predefined set (door or window lining and panel properties) is refused as read-only, as the viewer refuses it, instead of writing a second set of that name. A merged export no longer warns about dropped georeferencing edits for an empty `georefMutations: {}`.
