---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
"@ifc-lite/viewer": patch
---

Converting an IFC2X3 file to IFC4 or IFC4X3 now warns when data of its schedule is missing from the new file. This covers the dates, durations and progress of tasks, and the data that IfcMove, IfcOrderAction, IfcTimeSeriesSchedule and IfcProjectOrderRecord lose. The warning appears in the export dialog of the viewer, in `ifc-lite convert` and `ifc-lite merge`, and in the MCP tools `model_convert` and `model_merge`.
