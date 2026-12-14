---
"@ifc-lite/mcp": patch
"@ifc-lite/flow": patch
---

Bind MCP file outputs and flow checkpoints to retained allowed-root directories so parent swaps, leaf symlinks, and hard-link aliases cannot redirect writes outside the configured roots.
