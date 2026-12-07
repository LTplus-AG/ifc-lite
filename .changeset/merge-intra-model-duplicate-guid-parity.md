---
"@ifc-lite/export": patch
---

Order local GlobalId reconciliation by source byte offset rather than ascending express ID in `MergedExporter` so intra-model duplicate GlobalIds follow the same `first_local` rule as the Rust exporter, and mark newly introduced repeated GlobalIds as unknown in `PlannerGuids` to match Rust's drop planner (#12719).
