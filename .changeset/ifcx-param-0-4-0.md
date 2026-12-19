---
"@ifc-lite/wasm": patch
"@ifc-lite/param-runtime": patch
---

The parametric slice now evaluates with ifcx-param 0.4.0, which adds the `polygon` profile, the `revolve` solid and profiles placed by their own `at`. An input value outside its `range`, `step`, `allowed` or `steps` is now an evaluation error; it evaluated before. Work that an evaluator watchdog stops reports `pending`, and limit, slot and unresolved mesh failures carry their error code. The `path` of a `load-error` now starts with `#`, as the path of an evaluation error does. The bundled `param-slice.ifcx` sample is rebaked; only the evaluator version in it changes.
