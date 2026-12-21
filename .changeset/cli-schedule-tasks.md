---
"@ifc-lite/cli": minor
---

Add `ifc-lite schedule tasks <file.ifc> [--json] [--format table|json|csv]` to report IFC 4D construction schedules through `@ifc-lite/parser`'s canonical `extractScheduleOnDemand` API.

- Surfaces `IfcWorkPlan`, `IfcWorkSchedule`, `IfcWorkCalendar`, `IfcTask` (with effective start/finish timestamps, source attribute attribution, full `IfcTaskTime` data, and unified input/output product assignments), and `IfcRelSequence` dependencies (with lag duration/seconds and per-task predecessors/successors) in table, JSON, and RFC-4180 CSV formats.
- Preserves CLI input validation, `oci://` and `.ifczip` loading, `--out` refusal, stdout purity, and structured diagnostics for incomplete STEP scans, IFC2X3 partial schedule extraction, and undated tasks without adding a second parser.
