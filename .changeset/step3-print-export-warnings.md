---
"@ifc-lite/export": patch
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

`StepExporter` now prints export warnings once via `console.warn` (up to 20 lines in full, with routine clean-up marked and a pointer to `onWarnings`) whenever a save produces warnings and no `onWarnings` callback is provided, while existing SDK, viewer, CLI, MCP, merged, and anonymized callers handle them without duplicate output.
