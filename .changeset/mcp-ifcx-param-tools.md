---
"@ifc-lite/mcp": minor
---

The MCP server has nine read-only tools to write and check parametric object definitions: `param_examples`, `param_check`, `param_edit`, `param_flex`, `param_cases`, `param_preview`, `param_explain`, `param_print` and `param_pin`. They come from the `ifcx-param` npm package (0.4.0), which is a new dependency. The evaluator loads on the first call, in a worker thread, so long calls do not hold up other tools.
