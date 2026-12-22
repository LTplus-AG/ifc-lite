---
"@ifc-lite/wasm": minor
"@ifc-lite/param-runtime": minor
"@ifc-lite/mcp": minor
"@ifc-lite/viewer": minor
---

Parametric definitions now evaluate with ifcx-param 0.5.0, and the `difference` and `union` of solids are computed with ifc-lite's exact boolean kernel in double precision. A boolean the kernel cannot compute is an evaluation error with the code `kernelBoolean`; one that needs more than its work budget reports `pending`. Circles have 32 points and no longer 16, so a round solid evaluated again has another mesh and `outputDigest`. The `param_*` tools of the MCP server and the definition editor of the viewer use the same version. The bundled `param-slice.ifcx` sample is rebaked.
