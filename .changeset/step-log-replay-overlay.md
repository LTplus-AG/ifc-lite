---
"@ifc-lite/wasm": patch
---

The native mutation-log STEP writer now replays property edits the way the viewer does (#14048). A `CREATE_PROPERTY` or `UPDATE_PROPERTY` keeps its `unit`. A property whose value is `$` or `.U.` can be deleted. A property added after its set was deleted is written. `IfcDoorStyle`, `IfcWindowStyle` and the other `IfcTypeObject` subtypes read their own property sets, so a member delete on them takes effect. A merged export no longer warns about dropped georeferencing edits for an empty `georefMutations: {}`.
