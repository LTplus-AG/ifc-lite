---
"@ifc-lite/create": patch
"@ifc-lite/export": patch
---

Splitting a room now carries all non-area properties of the original room's `Pset_SpaceCommon` (such as `PubliclyAccessible`, a custom `Reference`, or `IsExternal = true` when `PredefinedType` is unset) onto the new room. When a room has one saved `Pset_SpaceCommon` record, the new room's set reuses its non-area property records so list, enumerated, bounded, table, reference and complex properties keep their IFC class and values on export (if a room has multiple distinct saved sets both named `Pset_SpaceCommon`, structured properties fall back to flattened values as the exporter already does for duplicate set names). `@ifc-lite/export` also reads overlay-created `IfcPropertySet` base records on copy-on-write so editing one property on such a set keeps its untouched members. When the room's `PredefinedType` is `.EXTERNAL.`, `IsExternal` stays `true` on the new room; `GrossPlannedArea` and `NetPlannedArea` continue to be recalculated in the project's own area unit for the new room's footprint.
