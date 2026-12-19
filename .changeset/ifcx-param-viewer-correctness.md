---
"@ifc-lite/ifcx": minor
---

Read parametric IFCX as the ifcx-param 1.0 draft defines it.

- Geometry on a type node is no longer drawn as a placed object. Occurrences still draw what they inherit.
- `ParamDiagnostic` has the status `unverified`: the stored bake was not evaluated by this reader. It has no code when every stamp and digest matches. Checks that could not finish used to report `pending` with code `unverified`; they now report `unverified` with that code, or `limitMesh` for a baked mesh over the point limit.
- Each occurrence reports at most one status. One that the evaluator refreshed reports none.
- A bake whose digests do not match is reported as `invalid` also when the file does not hold its definition.
- A digest mismatch is reported before any check that could not finish. Baked geometry without a derived record is checked too.
- An evaluation that has the stored source hash but other geometry is reported as `unverified` with code `outputDigest`.
- `checkBakedNodes` is exported. It checks the baked geometry of a composed file and returns the result for each node that shows it.
