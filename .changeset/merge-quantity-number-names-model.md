---
"@ifc-lite/export": patch
---

Name the model in TypeScript and Rust merge warnings for omitted `IfcQuantityNumber` records. Each omitted quantity gets its own warning. For a blank model name, TypeScript uses the ID or the input index if the ID is also blank (#15066).
