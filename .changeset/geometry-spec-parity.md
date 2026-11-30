---
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
---

Geometry and colour now follow the IFC definitions in several places where they did not:

- `IfcSweptDiskSolid` corners get a half-angle mitre, so bars and pipes keep their full section on both legs instead of tapering towards each bend. Near-reversals (rebar hooks and stirrups) are skipped or capped locally.
- A style on the `FirstOperand` of an `IfcBooleanResult` / `IfcBooleanClippingResult` colours the result. Clipped Revit walls and beams show their authored colour instead of the material or type default.
- Body selection follows the representation identifier: `Body` wins, `Body-FallBack` is used when there is no usable `Body`, and `Clearance`, `Box` and `Reference` are never drawn as body. `AdvancedSurface`, `SurfaceOrSolidModel` and `SectionedSurface` representations are drawn.
- Raw-coordinate opening cutters (B-reps, face sets, surface models) are applied far from the origin in the native pass, with the local frame on or off.
- Curved B-spline faces are trimmed to their bounds, faces on `IfcSurfaceOfLinearExtrusion` are meshed on the surface, and `IfcCurveBoundedPlane`, `IfcRectangularTrimmedSurface` and `IfcCurveBoundedSurface` body items are drawn.

Mesh output changes for models that use these constructs.

Rust: `TypeGeometryPlan::retain_decodable_products` keeps its signature and behaviour; the new `retain_decodable_body_products` also narrows each type's maps to Body.
