---
"@ifc-lite/export": patch
---

Report selected openings, projections, and surface features omitted from visible-only IFC and IFCX exports when their host element is excluded.

`StepExporter` and `MergedExporter` now add a warning for each selected, non-hidden hosted feature left out with its host, and `Ifc5Exporter` reports it in `stats.leftOutElements` with reason `'host-excluded'` so the viewer export notice names it.
