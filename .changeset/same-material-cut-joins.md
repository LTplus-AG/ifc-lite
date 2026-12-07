---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
"@ifc-lite/renderer": patch
---

Walls, slabs, roofs and columns of one `IfcMaterial` that meet on a plan or a section draw as one cut region: no mitre diagonal at an L corner, no line across a T. A layered wall joins layer by layer, so the line between its layers stays. Each element keeps its own cut polygon for fills, hatching, picking and per-element export groups; a polygon that joins carries `outline` (the parts of its rings that outline the joined region), which the SVG, DXF and viewer canvas, SVG and PDF renderers, the storey plan's cut overlay and the 3D section cap stroke instead of its rings (the cap's `CutPolygon2D` takes the same `outline`, and a joined element's base fill under its layers strokes nothing), and the joined elements' cut lines lose their interior parts. The new `likeCuts` generator option sets what counts as alike (default `sameMaterialCutKey`: the element's kind, model and `materialId`; elements without a `materialId` never join unless the host's key says so) or turns the join off with `false`.
