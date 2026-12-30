---
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
"@ifc-lite/validate": patch
"@ifc-lite/ids": patch
"@ifc-lite/sdk": patch
"@ifc-lite/mcp": patch
---

When a STEP file repeats an express ID, the last record wins. Columnar parsing reports discarded records through `onDiagnostic` and `console.warn`. IDS applicability checks, SDK queries and relationship lookups, and MCP GlobalId lookups now use only the surviving records.

STEP export skips raw source passthrough for repeated IDs, writes each ID once and warns about dropped records. EXPRESS validation checks the last record and still reports `duplicate-id`.
