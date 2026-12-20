---
"@ifc-lite/cli": minor
---

Support `--express` on `ifc-lite validate <file> [--express] [--json]` using `@ifc-lite/validate`'s public API (`validateDataStore`).

- Lazily loads `@ifc-lite/validate` only when `--express` is passed, preserving the lightweight default structural check when omitted.
- Rejects unknown flags and extra positional arguments on `validate` instead of silently ignoring them.
- Preserves original `FILE_SCHEMA` identifiers, exposes complete structured `express` diagnostics (`status`, `valid`, `schema`, `schemaIdentifiers`, `schemaNote`, `findings`, `notEvaluated`, `stats`, `error`) using the bundled `IFC2X3` (TC1), `IFC4_ADD2_TC1`, and `IFC4X3_DEV_923b0514` tables, and surfaces bounded EXPRESS summaries (with `[evaluation_error]` labeling in text output) in `issues` and error counts.
- Returns tri-state exit codes under `--express`: `0` when valid, `1` on structural or EXPRESS validation findings, and `2` when requested validation cannot run or complete (unreadable/non-STEP/truncated/unparseable input, unsupported/missing schema, unevaluated rules / `evaluation_error`, or runtime validator failure), never reporting false `valid`.
