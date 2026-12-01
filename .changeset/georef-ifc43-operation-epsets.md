---
"@ifc-lite/parser": minor
"@ifc-lite/wasm": minor
"@ifc-lite/viewer": patch
"@ifc-lite/sdk": patch
"@ifc-lite/georef-check": patch
---

Georeferencing now reads the IFC4X3 coordinate operations carried as property sets in IFC2x3 and IFC4 files: `ePset_MapConversionScaled`, `ePset_RigidOperation` and `ePset_GeographicCRS` (any casing), with the entity attribute names as property names. They are read after the IFC4 entities, where `ePset_MapConversion` already was.

- `ePset_MapConversionScaled` places the model like `IfcMapConversionScaled`, FactorX/Y/Z included. Beside an `ePset_MapConversion` it supplies the factors, and `ePset_MapConversion` wins where both name a property.
- `ePset_RigidOperation` (FirstCoordinate, SecondCoordinate, Height) is a pure translation, like `IfcRigidOperation`. It is refused in the same cases: mixed or untyped coordinates, plane angles without a geographic CRS, lengths against one, or an angle unit that cannot be resolved. The viewer shows it read-only.
- `ePset_GeographicCRS` declares a lon/lat CRS. Plane-angle coordinates use its `AngleUnit` label (DEGREE, RADIAN, GRAD), else the project's plane-angle unit.

All three report the `ePSetMapConversion` source, so their offsets are read in the project length unit as before. FactorX/Y/Z are now also read from an `ePset_MapConversion` that carries them, and refuse the placement when out of range, like its other members.

The SDK's `bim.georef` counts the three new sets as convention sets: `update` refuses beside them, and `remove` / `set` with `replace` delete them. georef-check labels an `ePset_RigidOperation` and an `ePset_GeographicCRS` as the rigid operation and geographic CRS they carry.
