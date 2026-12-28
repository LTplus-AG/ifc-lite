---
"@ifc-lite/create": major
"@ifc-lite/sdk": major
"@ifc-lite/cli": minor
"@ifc-lite/mcp": minor
"@ifc-lite/viewer": patch
---

Doors, windows and openings go to the right place in walls stored as meshes (`IfcTriangulatedFaceSet`, `IfcPolygonalFaceSet`). In an L-shaped, T-shaped, stepped or curved mesh wall, the door stands in the wall and the cut is as deep as the wall at that spot. Before, both came from the box around the whole wall.

Breaking: `addOpeningToStore`, `addHostedDoorToStore`, `addHostedWindowToStore` and `addHostedElementInStore` now throw for such a wall where they already do for an extruded one: on a corner, leg or step, or where another part of the same wall lies in line with the opening. `editHostedElementInStore` refuses to move or widen an opening to such a place, or to one where it would no longer cut through.

In `@ifc-lite/sdk`, `bim.store.addOpening`, `addHostedDoor`, `addHostedWindow` and `editHostedElement` can throw the same errors for placements in mesh walls that used to succeed. Catch them and choose a new position. The CLI passes them through to scripts using `ifc-lite eval` or `ifc-lite run`. The MCP tools `place_opening`, `place_door`, `place_window` and `edit_hosted_element` return `INVALID_INPUT` with the same message.

`resolveHostAnchor` returns `hostOutlines` for these walls too. The box around the wall is used, as before, if a mesh of it is open, has slanted faces or a shaft through it, or if parts of a mesh overlap or share an edge. The same goes for a wall whose meshes together have more than 20,000 faces or points, or more than 2,000 points in their outlines.

In the plan view of the Model workspace, the wall under the cursor is chosen where walls meet, also if its mesh has a point in the middle of its top or the wall is L-shaped or curved.
