---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
"@ifc-lite/viewer": patch
---

Converting an IFC2X3 file to IFC4 or IFC4X3 now warns when populated schedule or order attributes cannot be carried over into the new file. This covers populated dates, durations, criticality, and progress on `IfcScheduleTimeControl`, and populated own attributes on `IfcMove`, `IfcOrderAction`, `IfcTimeSeriesSchedule`, and `IfcProjectOrderRecord` (unset slots are not reported). The warning appears in the export dialog of the viewer, in `ifc-lite convert`, `ifc-lite export --format ifc`, and `ifc-lite merge`, in `bim.export.ifc` via `onWarnings`, and in the MCP tools `model_convert` and `model_merge`.
