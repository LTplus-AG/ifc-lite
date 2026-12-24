---
"@ifc-lite/export": patch
---

Prefix merged export warnings about omitted `IfcQuantityNumber` records with the model label in both the TypeScript and Rust writers, emitting one line per omitted quantity instead of deduplicating identical lines across models, and fall back to the model id in `mergeWarningLabel` when `model.name` is empty or whitespace-only (#15066).
