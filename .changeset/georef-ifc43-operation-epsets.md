---
"@ifc-lite/parser": minor
"@ifc-lite/wasm": minor
"@ifc-lite/viewer": patch
"@ifc-lite/sdk": patch
"@ifc-lite/georef-check": patch
"@ifc-lite/cli": patch
"@ifc-lite/export": patch
---

Georeferencing now reads the IFC4X3 coordinate operations carried as property sets in IFC2x3 and IFC4 files: `ePset_MapConversionScaled`, `ePset_RigidOperation` and `ePset_GeographicCRS` (any casing), with the entity attribute names as property names. They are read after the IFC4 entities, where `ePset_MapConversion` already was.

- `ePset_MapConversionScaled` places the model like `IfcMapConversionScaled`, FactorX/Y/Z included. Beside an `ePset_MapConversion` it supplies the factors, and `ePset_MapConversion` wins where both name a property.
- `ePset_RigidOperation` (FirstCoordinate, SecondCoordinate, Height) is a pure translation, like `IfcRigidOperation`. It is refused in the same cases: mixed or untyped coordinates, plane angles without a geographic CRS, lengths against one, or an angle unit that cannot be resolved. The viewer shows it read-only.
- `ePset_GeographicCRS` declares a lon/lat CRS. Plane-angle coordinates use its `AngleUnit` label (DEGREE, RADIAN, GRAD), else the project's plane-angle unit.

All three report the `ePSetMapConversion` source, so their offsets are read in the project length unit as before. FactorX/Y/Z are now also read from an `ePset_MapConversion` that carries them, and refuse the placement when out of range, like its other members.

An `ePset_RigidOperation` is treated like an `IfcRigidOperation` downstream: the SDK's `bim.georef.get()` reports it as `RigidOperation` and `update` refuses it, georef-check labels it (and an `ePset_GeographicCRS`) as the rigid operation and geographic CRS it carries, and `ifc-lite site-context` refuses it as no map conversion. `bim.georef` counts the three new sets as convention sets when the reader uses them: `update` refuses while one is present (it does not edit them), and `remove` and `set` with `replace` delete every convention copy and list it. While one is present, a property edit makes `get()` report the file's own reading as `untrusted`, with a map unit no write carries. A set the reader ignores (an `ePset_GeographicCRS` beside an `ePset_ProjectedCRS`) neither georeferences the model nor blocks a write.

A normalized merge (`unitReconciliation: 'normalize'`) keeps an `ePset_RigidOperation` model where it was: its coordinates stay as written when the CRS set names a MapUnit, and are rescaled as project lengths otherwise.
