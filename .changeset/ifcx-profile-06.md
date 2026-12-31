---
"@ifc-lite/ifcx": minor
"@ifc-lite/wasm": minor
"@ifc-lite/cli": minor
"@ifc-lite/mcp": minor
"@ifc-lite/param-runtime": minor
"@ifc-lite/viewer": patch
---

Use ifcx-param 0.6.0 in the CLI, viewer, MCP and geometry runtime. Batch output and evaluated drafts record the effective bake profile. Readers check stored geometry against the project profile and report missing material nodes. Regenerate older language-1.0 bakes from their original inputs before using the product exporter.
