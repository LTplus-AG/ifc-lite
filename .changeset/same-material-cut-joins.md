---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
"@ifc-lite/renderer": patch
---

By default, generated plans and sections now omit interior cut lines between touching walls, slabs, roofs or columns of the same kind, model and `IfcMaterial`. That removes the mitre diagonal at an L corner and the line across a T junction. The viewer’s storey plan uses this default. Layered walls join layer by layer, preserving the boundaries between different materials. Pass `likeCuts: false` to the drawing generator to restore the previous unjoined cut polygons and lines.

Each element keeps its own cut polygon for fills, hatching, picking and per-element export groups. A joined polygon carries an optional `outline` that the SVG, DXF and PDF exports, viewer canvas, storey-plan cut overlay and 3D section cap use for stroking. The 3D cap also accepts `outline` and skips stroking the base fill beneath joined layers.

Use the optional `likeCuts` callback to customize which polygons can join. The default key uses the element kind, model and `materialId`. Elements without a `materialId` join only if a custom callback supplies a matching key.
