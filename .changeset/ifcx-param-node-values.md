---
"@ifc-lite/ifcx": major
"@ifc-lite/param-runtime": minor
"@ifc-lite/wasm": minor
"@ifc-lite/viewer": patch
---

Parametric occurrences are evaluated from their whole nodes and with the data packages and supplied meshes their file embeds, so definitions that look values up in a package evaluate. ifcx-param checks the stored values first: a value of the wrong kind or one no catalog row has is reported as `failed` with its code, and the stored geometry stays.

- `EvaluationRequest` has the new members `file` and `nodesJson`, and an `Evaluator` can have a `release(file)`. An evaluator that reads `definitionJson` and `valuesJson` works as before.
- The evaluations of one file may take 120 seconds together (`fileTimeoutMs`). A missed deadline is now `pending`; `createIfcxEvaluator().evaluate` rejected before. An evaluation that needs too much memory and one past the per-file limits of ifcx-param are `pending` too.
- With the evaluator of `@ifc-lite/param-runtime`, an occurrence is no longer evaluated when two inheritance branches supply the same key from a single ancestor: it reports `failed` with code `inheritsConflict`. The same goes for inheritance more than 8 edges deep, with code `unsupported`. Both were evaluated before, and the stored geometry stays. A value from two different ancestors still reports `invalid`, as before.
- `@ifc-lite/wasm/ifcx-param` has the new class `IfcxParamFile`. `evaluateIfcxParamSlice` is unchanged.

**For callers of `@ifc-lite/ifcx`:** code that calls an `Evaluator` itself has to pass the new members `file` and `nodesJson`.
