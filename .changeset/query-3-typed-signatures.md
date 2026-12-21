---
"@ifc-lite/query": major
---

Type the two public `any` signatures (#14301).

- `EntityQuery.whereProperty` now takes `value: PropertyValue` (`string | number | boolean | null | PropertyValue[]`, from `@ifc-lite/data`). Passing `unknown`, `undefined` or an object fails with TS2345. Narrow the value first. Callers that pass literals, typed values or `any` compile unchanged.
- `QueryInterface.getProperties` now returns `Map<string, PropertySet>` (`PropertySet` from `@ifc-lite/parser`). Under `strictNullChecks`, reading `.get(name)` without a check fails with TS2532. Check the result or use optional chaining.

Runtime behaviour is unchanged. See "Migrating from 2.x" in the `@ifc-lite/query` README.
