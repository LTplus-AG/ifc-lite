---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Order local GlobalId reconciliation by source byte offset rather than ascending express ID in `MergedExporter` so intra-model duplicate GlobalIds follow the same `first_local` rule as the Rust exporter, and mark newly introduced repeated GlobalIds as unknown in `PlannerGuids` to match Rust's drop planner. When a model writes one new GlobalId on several non-relationship records, the first in source order now keeps it and the others are re-stamped, as in Rust, so a later model's matching copy unifies onto that record (#12719). A re-stamp no longer takes a GlobalId that a later record of the same model still writes, in both the TypeScript and Rust writers and in the drop planner. The TypeScript writer now emits each model in source order, as Rust does, so every written copy of a repeated GlobalId, relationships included, gets the same re-stamped GlobalId in both writers, and the drop planner replays minting in that order.
