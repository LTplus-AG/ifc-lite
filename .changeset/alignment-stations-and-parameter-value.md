---
"@ifc-lite/wasm": patch
---

Fix IFC 4.3.2.0 alignment station and `IfcParameterValue` handling across `IfcLinearPlacement`, `IfcSectionedSolidHorizontal`, and `AlignmentAxis::evaluate` (#15022).

- **Bug-fix rationale (`patch` bump):** No public `@ifc-lite/wasm` TypeScript/WASM API signature changed (`ifc-lite.d.ts` is unchanged). `AlignmentAxisJs.evaluate` preserves its existing out-of-range error contract (admitting exact endpoints within `1e-9` relative tolerance). In WASM batch mesh exports (`processGeometryBatch*`), per-element placement and sectioned-solid refusals are caught, counted, and skipped rather than thrown out of the batch API.
- **Sectioned-solid mesh generation:** Removed the straight-world-`+Y` fallback when no alignment exists; sections follow the authored directrix (including bare/trimmed `IfcEllipse`, and bare `IfcLine`/`IfcCircle`/`IfcEllipse` linear bases with finite direction ratios) and refuse stations outside the bounded curve domain instead of silently extrapolating.
- **`IfcPointByDistanceExpression.DistanceAlong`:** Shared IFC 4.3.2.0 `IfcParameterValue` conversion for `IfcCircle` (plane-angle units within `[0, 2π]`, scaled by radius) and `IfcLine` (scaled by positive `Dir.Magnitude`), refusing unsupported basis curve types consistently across linear placements and sectioned solids.
- **Fixture output impact (Viadotto Acerno):** 12 intermediate diaphragms authored 0.20 m past their directrix are now refused instead of extrapolated, and 62 foundation products sharing endpoint placement entity 183791 shift by 0.723 µm due to exact endpoint evaluation.
