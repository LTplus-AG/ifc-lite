---
"@ifc-lite/create": patch
"@ifc-lite/parser": patch
---

`resolveEffectiveEntityRecord` and `effectiveMetadataRecord` now apply `EntityTypeMutation.predefinedType` (matching `StepExporter`: known enum symbol, `.USERDEFINED.` + `ObjectType`/`ElementType` fallback, or clearing an out-of-domain carried enum). The new piece of a split element now carries the `PredefinedType` of the original (including elements drawn or reassigned in the current session, `.ROOF.`, `.USERDEFINED.`, and unset `$` across IFC2X3 and IFC4). A new room also takes over `CompositionType` and `ElevationWithFlooring` and keeps `Pset_SpaceCommon.IsExternal` in sync with `.EXTERNAL.`. A generated room that was marked as manual by editing its `ObjectType` by attribute name is no longer redrawn when a wall moves, and one marked as generated is.
