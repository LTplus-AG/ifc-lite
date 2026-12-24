---
"@ifc-lite/export": patch
---

Prefix merged export warnings about omitted `IfcQuantityNumber` records with the model label in both the TypeScript and Rust writers, emitting one line per omitted quantity instead of deduplicating identical lines across models (#15066).
