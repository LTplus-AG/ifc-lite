---
"@ifc-lite/create": major
"@ifc-lite/sdk": major
"@ifc-lite/cli": minor
"@ifc-lite/mcp": minor
"@ifc-lite/viewer": patch
---

A door, window or opening placed in an L-shaped, T-shaped, stepped or curved wall now goes into the wall at that spot. Before, the middle and the thickness of the box around the whole wall were used: the door stood beside the wall, and its opening was cut as deep as the box. The preview in the Model workspace follows the same rule. Plain, mitred and layered walls keep their results along their whole length, also with cavities of up to 0.5 m. Solids further apart than that count as two walls, and an opening through both is refused. A layer that starts or ends more than 0.5 m before the wall does, other than at a mitre, counts as a step.

Breaking are these refusals of `addOpeningToStore`, `addHostedDoorToStore`, `addHostedWindowToStore` and `addHostedElementInStore`, which now throw:

- The opening lies on a corner, a leg or a step of more than 1 cm in the wall, where the wall has no single thickness.
- The entire opening lies in a gap between two solids of the wall.
- Another part of the same wall lies in line with the opening, as in a C-shaped wall, so the cut would have to stop between the two.

`editHostedElementInStore` refuses to move or widen an opening to such a place, if the opening cut its wall cleanly before. As an opening keeps its depth, it also refuses a place where the opening would no longer cut through, such as a thicker part or further along a curved wall. A move that would leave the centre of a door or window outside the wall is refused even when its opening is deep enough.

What to change: if your code places, moves or widens openings by itself, catch these errors, and choose another `Offset`, on a straight stretch of the wall and clear of its other parts. They are plain `Error`s; the messages begin with "The wall has a corner, leg or step here", "Another part of this wall lies in line with the opening" and "The opening does not cut through the wall there". A gap gives "There is a gap in the wall here" and a misplaced filling gives "The door or window would stand outside the wall". For a change of wall thickness, place a new opening there instead of moving the old one. Increasing `CutDepth` cannot move a door or window across the wall.

In `@ifc-lite/sdk`, `bim.store.addOpening`, `addHostedDoor`, `addHostedWindow` and `editHostedElement` can now throw for placements that used to succeed. Catch these errors and choose a new position as described above.

The CLI passes these errors through to scripts using `ifc-lite eval` or `ifc-lite run`. With `eval --type`, each affected entity gets an `error` field.

The MCP tools `place_opening`, `place_door`, `place_window` and `edit_hosted_element` return `INVALID_INPUT` with the same message.

The refusals need the wall's outline in plan. `resolveHostAnchor` reads it from bodies that are extruded vertically and have no holes in their profile, and returns it as the new optional `hostOutlines`. For other walls, such as meshes, the box around the wall is used as before.
