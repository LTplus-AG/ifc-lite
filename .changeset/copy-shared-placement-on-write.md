---
"@ifc-lite/mutations": minor
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

Copy shared placement records before moving or rotating an element (#15403).

Real IFC files frequently share a single `(0, 0, 0)` `IfcCartesianPoint`, `IfcDirection`, `IfcAxis2Placement3D`, or `IfcLocalPlacement` across many elements and spatial containers, and duplicating an element also shares `IfcDirection` records between the original and the copy. Moving or rotating one such element previously mutated the shared record in place, silently shifting or turning unrelated elements (and sometimes the site, building, and storeys) in exported IFC files while the live 3D view only moved the selected element.

Files exported by earlier versions after moving, repositioning, or rotating elements with shared placement records may contain wrongly moved or turned elements. Comparing exported element placements against the original file (or checking whether `IfcSite`, `IfcBuilding`, or `IfcBuildingStorey` moved from their original coordinates) reveals affected exports.

`translateProduct`, `setProductPosition`, `rotateProductYaw`, `resizeRectangleWall`, and the viewer's move, position, rotate, attached-target, and generated-room placement actions now clone any shared `IfcCartesianPoint`, `IfcDirection`, `IfcAxis2Placement3D`, or `IfcLocalPlacement` first in one undoable batch so only the edited element (and its unambiguously owned openings, fillings, and non-spatial parts) moves or rotates.
