---
"@ifc-lite/collab": minor
---

`snapshotToIfcx` and `flattenStructuredBranches` now return plain strings for STEP-quoted text in `bsi::ifc::prop::` attributes. For example, a name stored as `{ literal: '.A.' }` now appears as `'.A.'` in IFCX snapshots, user layers and minimal layers, so readers can display it.

Callers that previously read `.literal` from these values should read the string directly. To retain the marker when flattening, call `flattenStructuredBranches(json, { preserveLiteralText: true })`. Internal branch layer merges still preserve the marker.
