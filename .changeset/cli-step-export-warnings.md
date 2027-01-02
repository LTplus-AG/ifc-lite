---
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

`ifc-lite export --format step` now prints conversion and loss warnings to stderr (`Warning: ...`) instead of silently dropping them, matching `--format ifc` while writing the exact same STEP bytes. The MCP `export_3dm` tool now also includes Rhino engine warnings in its text reply alongside `structuredContent.warnings`.
