---
"@ifc-lite/wasm": major
"@ifc-lite/create": major
"@ifc-lite/sdk": major
"@ifc-lite/viewer": patch
---

An edit can no longer give a room in a space plate more than 16,384 corners (#14200). A call that would do so now throws an error whose `name` is `TooManyVertices`, and the plate stays as it was:

- `@ifc-lite/wasm`: `SpacePlateHandle.addFace`, `splitEdge`, `mergeFaces` and `removeEdge`.
- `@ifc-lite/create`: `applyLayoutOp`, for `split` and `remove`. `storeyFootprintFaceInStore`, when the storey's rooms, merged into one outline, have more corners than that; leftover inner walls count too.
- `@ifc-lite/sdk`: `roomCommand`, for `footprint` and `edit`, now rejects in the same cases.

These calls used to return for such a room, so handle the error: check `error.name === 'TooManyVertices'`, keep the plate, and tell the user to simplify the outline or to keep the wall between the two rooms. A room with up to 16,384 corners stays valid, but a `split` adds a corner for each end that lies on a wall between two corners. A room with 16,383 or 16,384 corners can therefore not be cut from one such point to another.

In Rust, `SpacePlate::add_face`, `split_edge`, `merge_faces` and `remove_edge` return the new variant `EditError::TooManyVertices`. Add it to any exhaustive `match` on `EditError`.

The viewer names the reason in the user's language when it refuses a layout edit or a footprint because of this limit.
