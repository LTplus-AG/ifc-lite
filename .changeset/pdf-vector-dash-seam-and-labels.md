---
"@ifc-lite/wasm": major
---

`IfcAPI.preparePdfVectorPage` can now throw an error on previously accepted pages when checking closed dashed strokes exceeds the shared page work budget. Catch the preparation error and stop before planning that page. Paints outside the conversion clip do not consume this seam-check budget.

On successful preparation, review the new fidelity report before calling `IfcAPI.planPdfFillAnnotation`. Pages previously classified as exact can now report `dashTopology`. If the report lists visible omissions, obtain the user's acceptance and pass the new report digest when planning.

Preparation now detects coincident caps when an expanded dash wraps a closed path and returns to its start, including PDF 2.0 seams and PDF 1.x endpoints that coincide after snapping or coordinate rounding. A long unused gap cannot close a real opening. Preparation also reports degenerate closed dashes that PDF draws as round dots. The annotation description and provenance now explain `dashVersion` and `dashTopology` in words.

Planning charges round joins once and skips unnecessary occlusion work after the bottom paint and redundant closing vertices. This reduces `geometryWork` and can allow pages that previously exceeded the planning budget.
