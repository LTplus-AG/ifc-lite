---
"@ifc-lite/sdk": minor
"@ifc-lite/sandbox": minor
"@ifc-lite/extensions": patch
"@ifc-lite/cli": patch
---

Expose project length, area and volume units via `bim.model.units(modelId?)` (returning `{ symbol, siScale }` or `{ unresolved: true }` per dimension). Resolve owning-project units in multi-project STEP files, mass and time units in single and federated models, and IFCX stated quantity units without a mutation view. Preserve `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved` on quantities returned by `bim.query.quantities()`.

When the project length unit changes during a session, CSV export recalculates the conversion for derived lengths using the new unit if it is readable. Derived areas and volumes become unresolved. Changing only the area or volume unit makes only the corresponding derived quantities unresolved.

In a STEP file with multiple projects, a new element in the second project may use the first project's length unit. If the units differ, the exported length can be scaled incorrectly.

Add optional host-side `targetUnits`, `quantityColumns` (`nameIncludes`, `maxColumns`, `includeOpeningDimensions`), and `onWarnings` on `ExportCsvOptions`, plus optional `QueryBackendMethods.entityUnits(ref)` for per-entity owning-project units (leaving existing `bim.export.csv()` callers byte-identical and falling back to `model.units(modelId)` when `entityUnits` is absent). Planned quantity columns scan all exported entities on the host without re-parsing header text, disambiguate colliding unit symbols by SI scale (such as `(ton, 907.18474 kg)`), keep readable zeros (`0`) and opening-only Door/Window `OverallWidth`/`OverallHeight` fallbacks, and report unreadable, mixed-unit, or `maxColumns`-truncated columns via `onWarnings` (and sandbox script logs).
