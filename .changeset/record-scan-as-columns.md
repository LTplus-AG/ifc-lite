---
"@ifc-lite/parser": patch
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
---

Large IFC files open faster in the CLI and the MCP server, and in `parseColumnar` when it is given `wasmApi`. The records are read from the WASM engine as number columns instead of one JavaScript object per record. The model, its order, and all warnings stay the same. A file the columns cannot be proven correct for, such as one with a damaged record, is read as before, and so are small files in the CLI and the MCP server.
