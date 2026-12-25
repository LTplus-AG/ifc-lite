---
'@ifc-lite/viewer': patch
---

Design-grid snapping (`ifcGridSource`) and the skipped curved/bent grid-axis HUD counter (`useSkippedGridAxes`) now honour hidden grids and axes (`hiddenEntities` via `toGlobalIdFromModels`), `typeVisibility.ifcGrid`, `hostHiddenIfcTypes`, and `model.visible` (#15253).
