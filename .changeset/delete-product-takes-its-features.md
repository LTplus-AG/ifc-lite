---
"@ifc-lite/create": patch
"@ifc-lite/export": minor
"@ifc-lite/sdk": patch
"@ifc-lite/mcp": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

Deleting an element now also deletes the projections and surface features attached to it.

An opening already went with its wall, but a projection (`IfcRelProjectsElement`) and a surface feature such as a road marking (`IfcRelAdheresToElement`) stayed in the model without the host that IFC requires. They now go with it, with their own shape and placement, and undo brings them all back. A feature that another element also has stays, which is new for openings too. In a file older than IFC4X3, whose schema has no `IfcRelAdheresToElement`, surface features stay. This covers `bim.store.removeEntity`, the MCP `entity_delete` tool, the CLI and the delete in the viewer, where they also leave the 3D view and the tree (#14626).

`@ifc-lite/export/step-records` exports `HOST_FEATURE_RELATIONS`, the relationships that tie such a feature to its host.
