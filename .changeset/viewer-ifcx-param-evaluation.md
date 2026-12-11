---
"@ifc-lite/viewer": patch
---

Re-evaluate parametric IFCX occurrences whose inputs changed since their stored bake. Every IFCX parse the viewer runs, single file or composed layers, uses one evaluator per page; its worker and the `@ifc-lite/wasm/ifcx-param` payload load only when an occurrence is stale. An occurrence that cannot be re-evaluated keeps its stored geometry and is reported in the console. A failed or pending evaluation, or a broken embedded definition, also shows one notice per load; a definition the file does not embed is only logged, since baked-only files are normal. New sample `samples/param-slice.ifcx`, with `samples/param-slice-lever-length.ifcx`, a layer that changes the handle's lever length.
