---
"@ifc-lite/export": patch
---

Editing, adding or deleting one property of a property set from the file no longer gives the exported set and its `IfcRelDefinesByProperties` new GlobalIds. A regenerated set that wholly replaces a source set keeps that set's GlobalId, and its relation keeps the source relation's GlobalId when that related this element alone. A set or relation still written for another element keeps its own GlobalId and the copy gets a new one, so no GlobalId appears twice. The TypeScript exporter and the Rust mutation-log writer behave the same.
