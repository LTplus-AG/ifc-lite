---
"@ifc-lite/drawing-2d": minor
"@ifc-lite/viewer": patch
---

Draw door swings and window frames on the viewer's plan cut, and in its SVG and DXF export. The viewer cut never produced plan symbols, so doors showed as cut bodies. Each door now follows the operation the model states, the occurrence's or else its type's. `buildOpeningSymbols` is exported from `@ifc-lite/drawing-2d`. With "Use symbolic representations" on, a door or window that carries the model's own plan symbol keeps that symbol instead and gets no generated one, so it is not drawn twice.
