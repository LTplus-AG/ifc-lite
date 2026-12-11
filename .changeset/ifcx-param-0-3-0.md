---
"@ifc-lite/wasm": patch
"@ifc-lite/param-runtime": patch
---

The parametric slice now evaluates with ifcx-param 0.3.0. A definition that fails to load names its first invalid member by field path, which leads the diagnostic message; the message lists up to ten load errors and counts the rest. An expression the evaluator does not support yet reports code `unsupported` with its path. The derived record no longer carries `tolerance`, so the bundled `param-slice.ifcx` sample is rebaked.
