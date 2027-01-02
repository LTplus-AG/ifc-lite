---
"@ifc-lite/ids": minor
"@ifc-lite/bcf": minor
"@ifc-lite/cli": minor
"@ifc-lite/mcp": minor
---

Report unreadable IDS inputs and unverifiable bounds as not-evaluated instead of silently passing prohibiting rules:

- `@ifc-lite/ids`: fail closed on unverifiable numeric or unparseable restriction bounds before applying `prohibited` inversion, preserve source STEP reference and unit-context evidence through applicability and requirement evaluation (including nested complex members and type-inherited sets), and expose optional `SpecificationResult.notEvaluated` and `IDSValidationSummary.notEvaluatedSpecifications` while keeping fail-closed `status: 'fail'` compatibility and definite-failure precedence.
- `@ifc-lite/cli`: exit with code `2` from `ids` when no specification genuinely failed and at least one could not be evaluated, surface unreadable-input details, and report unknown IFC entity or standard property warnings.
- `@ifc-lite/mcp`: include `notEvaluatedSpecifications` and IDS structure warnings in `ids_validate` results, and honor cancellation signals during validation.
- `@ifc-lite/bcf`: emit dedicated "could not be checked" topics for incomplete IDS specifications while emitting failure topics only for proven violations when both occur.
