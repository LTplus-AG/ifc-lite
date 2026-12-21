---
"@ifc-lite/wasm": patch
---

Advanced-face geometry fails closed where it drew the wrong shape: curve-bounded planes refuse a hole that leaves a concave outer boundary or holds part of it, and a boundary with a NaN gap or height; B-spline surfaces refuse a missing, negative or fractional degree; a band between two rings round a closed B-spline surface is cut around a hole across its seam instead of drawing the hole closed, and a hole spanning a full period or more falls back to the counted untrimmed grid; and a B-spline face whose loop edges split past twice the admitted loop points keeps its counted untrimmed grid.
