---
"@ifc-lite/drawing-2d": patch
---

Door and window plan symbols follow the stated IFC4.3 operation and partitioning (#12632, #12633, #12634).

- `SLIDING_TO_LEFT` / `SLIDING_TO_RIGHT` draw an arrow with a head beside the leaf, pointing to local -X or +X; `DOUBLE_DOOR_SLIDING` draws one per leaf, pointing away from the centre. The arrow used to lie on the leaf line with no head.
- `FOLDING_TO_LEFT` / `FOLDING_TO_RIGHT` draw one connected zigzag of four equal panels, folded against the jamb they fold to. The segments used to be disconnected.
- A door whose operation is `NOTDEFINED`, `$` or not stated keeps its cut body in headless plans with `openingSymbols: true`. It was drawn as a left-hinged single swing door. Pass `operationType` in `openings` to get a symbol.
- `TRIPLE_PANEL_LEFT` / `TRIPLE_PANEL_RIGHT` windows draw the vertical divider at the centre, as `TRIPLE_PANEL_TOP` / `TRIPLE_PANEL_BOTTOM` already did.
