---
"@ifc-lite/parser": minor
"@ifc-lite/wasm": minor
"@ifc-lite/viewer": patch
---

Georeferencing now reads the IFC4X3 coordinate operations carried as property sets in IFC2x3 and IFC4 files: `ePset_MapConversionScaled`, `ePset_RigidOperation` and `ePset_GeographicCRS` (any casing), with the entity attribute names as property names. They are read after the IFC4 entities, where `ePset_MapConversion` already was.

- `ePset_MapConversionScaled` places the model like `IfcMapConversionScaled`, FactorX/Y/Z included. Beside an `ePset_MapConversion` it supplies the factors, and `ePset_MapConversion` wins where both name a property.
- `ePset_RigidOperation` (FirstCoordinate, SecondCoordinate, Height) is a pure translation, like `IfcRigidOperation`. It is refused in the same cases: mixed or untyped coordinates, plane angles without a geographic CRS, lengths against one, or an angle unit that cannot be resolved. The viewer shows it read-only.
- `ePset_GeographicCRS` declares a lon/lat CRS. Plane-angle coordinates use its `AngleUnit` label (DEGREE, RADIAN, GRAD), else the project's plane-angle unit.

All three report the `ePSetMapConversion` source, so their offsets are read in the project length unit as before. A model that carries `ePset_MapConversion` only reads exactly as it did.
