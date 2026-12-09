---
"@ifc-lite/viewer": patch
---

Schedule edits no longer write dates outside years 0000-9999. A duration edit whose finish would land there is refused, as is a typed or agent-supplied start or finish that does not parse (a 5-digit year) or has an expanded (`+010000-…`) or out-of-range year. Gantt drags now keep seconds in the written duration, like other edits. A Gantt bar dragged past year 9999 stays at its last position that fit, and a task added after a predecessor whose dates can't be extended starts today instead. Before, these wrote `NaN-NaN-…`, `+010000-…` or an unparseable `10239-…` into the task time. A finish derived from start plus duration outside that range is no longer shown as a date either.
