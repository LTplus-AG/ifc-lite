---
"@ifc-lite/mutations": minor
---

The result of a CSV import has an optional `failures` list: for each entry of `errors`, what was thrown and whether the import stopped or the host's `onApplied` callback failed. `errors` does not change.
