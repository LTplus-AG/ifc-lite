---
"@ifc-lite/export": patch
"@ifc-lite/wasm": patch
---

Cascade records withheld by the STEP reference filter across all remaining records (both TypeScript and Rust writers, single export and merge, with and without schema conversion), removing references to withheld records from lists, nulling optional attributes, and withholding records whose required attributes or lists have nothing left (#15065).
