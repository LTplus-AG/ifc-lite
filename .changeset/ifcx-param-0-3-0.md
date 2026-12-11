---
"@ifc-lite/wasm": patch
"@ifc-lite/param-runtime": patch
---

The parametric slice now evaluates with ifcx-param 0.3.0. A definition that fails to load reports every load error in the diagnostic message, located at the first invalid member by field path. An expression the evaluator does not support yet reports code `unsupported` with its path. The derived record no longer carries `tolerance`, so the bundled `param-slice.ifcx` sample is rebaked.
