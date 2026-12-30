---
"@ifc-lite/export": patch
---

Preserve signed integer properties in standalone Parquet tables and BOS archives. Large counts such as 4,294,967,297 now keep their value in both populated and on-demand property tables. Exact digits that exceed Int64 remain available in ValueString.
