---
"@ifc-lite/sandbox": patch
---

Decompose `sandbox.ts` below the 400-line ceiling by extracting error classes and constants into `sandbox-errors.ts` and evaluation/handle cleanup helpers into `sandbox-eval.ts`, while keeping all `@ifc-lite/sandbox` exports unchanged.
