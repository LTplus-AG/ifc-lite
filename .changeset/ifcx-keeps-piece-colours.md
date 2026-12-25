---
"@ifc-lite/export": patch
"@ifc-lite/viewer": patch
---

An IFCX export keeps every colour and opacity of an element that is drawn in several pieces. It gave the whole element those of its first piece, so a wall with a fully transparent piece could end up invisible. Such an element now has one child mesh node per colour; an element in one colour is written as before. The file no longer depends on the order of the pieces, so a model that is reopened from the browser's stored copy gives the same data as on its first opening.

`stats.meshCount` of `Ifc5Exporter` now counts the mesh nodes in the file. Before, it counted an element without textures once, however many pieces it had. An element in several colours now counts once per colour, so the number can be higher than before.

`changesOnly` of `Ifc5Exporter` is refused together with geometry: laid over its source, the file would draw the element twice. Set `includeGeometry` to `false`, as the viewer does.
