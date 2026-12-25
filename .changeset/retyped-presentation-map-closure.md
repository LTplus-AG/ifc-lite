---
"@ifc-lite/export": patch
---

A colour or texture map whose class was changed during a session (for example from `IfcIndexedColourMap` to `IfcIndexedTriangleTextureMap`, or back) now stays with the shape it names when the viewer re-meshes an element and when saving a partial STEP file (#15017).

- `presentationMapTarget` resolves `MappedTo` using the record's post-retype class and attribute slot (via `effectiveAttributeRef`) instead of reading the pre-retype class from the source index or indexing a compacted reference-group list.
- Retyping a source or overlay-created map without explicitly overriding `MappedTo` carries `MappedTo` over by name across the class change, matching `retypeArgTokens`.
- `collectStyleEntities` walks the effective post-edit references of mutated and retyped source style/map records so a partial save pulls in the map's new colour or texture resources instead of scanning pre-edit source bytes.
