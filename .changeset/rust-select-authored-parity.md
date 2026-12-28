---
"@ifc-lite/wasm": patch
---

The Rust STEP log writer treats positional edits and created-entity values in SELECT attributes as the TypeScript writer does. A bare number that fits several members, a boolean, an enumeration token, a list, a typed value that is not a member, a reference in a value-only SELECT and blank text in a required measure are refused with the same warnings. Blank text in a required measure is also refused when the edit names the attribute. A refused edit leaves the last value the log could write, or an explicit clear, in place. Unambiguous members, references in SELECTs that hold entities, quoted literals and explicit real markers in `IfcValue` are written as before.
