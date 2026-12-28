---
"@ifc-lite/ids": patch
---

Fail closed on `xs:integer` (and derived integer base) restriction bounds and length/digit counts outside the JavaScript safe integer range across XML parsing, validation, diagnostics, auditing, and XML serialization instead of silently rounding them. Evaluate `xs:length`, `xs:minLength`, and `xs:maxLength` using Unicode code points rather than UTF-16 code units in both matching and mismatch diagnostics.
