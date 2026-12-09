---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

When two merged models type the same occurrence and the later model's type was edited (written apart with a new GlobalId, #12648), the later model's typing now wins in both `MergedExporter` and the Rust merge. The earlier model's `IfcRelDefinesByType` loses that occurrence and is not written if left with none, so the edited type no longer ends up typing nothing. The merge warning now names each occurrence that took a later model's edited type (#12741).
