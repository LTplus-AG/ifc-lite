---
"@ifc-lite/param-runtime": minor
---

`@ifc-lite/param-runtime/local` now expects ifcx-param 0.6.1 and refuses 0.6.0.

**For callers:** if you pass your own evaluator to `createLocalParamHost` or `createLocalValues`, install `ifcx-param@0.6.1`. Results, errors and limits are the same as in 0.6.0.
