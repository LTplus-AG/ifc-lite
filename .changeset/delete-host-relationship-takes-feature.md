---
"@ifc-lite/create": patch
"@ifc-lite/sdk": patch
"@ifc-lite/mcp": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

Deleting only the relationship between an opening and its wall now also deletes the opening, as the Rust writer does.

IFC requires each opening, projection and surface feature to belong to an element, so the file was not valid with the relationship alone gone. The feature now goes with its last `IfcRelVoidsElement`, `IfcRelProjectsElement` or `IfcRelAdheresToElement`, and stays while another element still has it. A door or window in the opening stays where it is. One undo brings everything back, and the viewer takes the feature out of the 3D view and the tree (#14854).

Deleting an element that has thousands of such features, such as the markings of a road, no longer takes time that grows with the square of their number. A malformed relationship that names another element, such as a wall, as the opening no longer deletes that element.
