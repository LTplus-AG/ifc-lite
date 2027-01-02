---
"@ifc-lite/encoding": minor
"@ifc-lite/parser": minor
"@ifc-lite/validate": minor
"@ifc-lite/ids": minor
"@ifc-lite/rules": minor
"@ifc-lite/georef-check": minor
"@ifc-lite/clash": minor
"@ifc-lite/sdk": minor
"@ifc-lite/mcp": minor
"@ifc-lite/flow-nodes": minor
"@ifc-lite/cli": minor
---

Checks now report unread STEP records gently through optional `notEvaluated` entries while unreadable or truncated files stop with a clear error instead of returning a partial verdict.

- `@ifc-lite/encoding` and `@ifc-lite/parser`: retain structured unread-record metadata (`unreadRecords`, `getUnreadRecords`, `getModelNotEvaluated`) across direct and worker parses, and check STEP envelopes and whole-file ambiguity in `assertParsedEntities(store, 'check')` without rejecting partially read files that still yield reliable entities.
- `@ifc-lite/validate`: handle prefixed STEP stores and tabular stores cleanly during ambiguity checks.
- `@ifc-lite/ids`, `@ifc-lite/rules`, and `@ifc-lite/flow-nodes`: scope readable unread IFC classes by inheritance so unaffected passing rules keep passing, potentially affected passing rules report `notEvaluated`, and definite failures stay unmasked; unreadable models throw `IfcInputError`.
- `@ifc-lite/georef-check`, `@ifc-lite/clash`, `@ifc-lite/sdk`, and `@ifc-lite/mcp`: attach optional `notEvaluated` entries (omitted on clean files) to georeference, clash, audit, and validation reports, prepend `records-not-read` alongside structural checks in `computeValidationIssues`, and return `PARSE_FAILED` on unreadable models.
- `@ifc-lite/cli`: exit `2` on unreadable files across `ids`, `check`, `clash`, and `validate`; on partially read files, `ids` exits `1` when any rule definitely fails and `2` when rules remain `notEvaluated`, `check` keeps exit `2` beating `1`, and `clash` reports `notEvaluated` without exiting `0`.
