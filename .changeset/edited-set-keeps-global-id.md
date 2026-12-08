---
"@ifc-lite/export": patch
---

Editing, adding or deleting one property of a property set from the file no longer gives the exported set and its `IfcRelDefinesByProperties` new GlobalIds. A regenerated set that wholly replaces a source set keeps that set's GlobalId, and its relation keeps the GlobalId of a source relation no element is left on. A set or relation still written for another element keeps its own GlobalId and the copy gets a new one, so no GlobalId appears twice; when two elements copy one set, the element edited first keeps it. Merging bakes edited models with new GlobalIds as before, so an edited set cannot unify onto another model's unedited copy. Both writers apply the retention rule to the source records they keep. With overlapping relationships, Rust can replace a source set that TypeScript still writes, so the regenerated sets can receive different GlobalIds.
