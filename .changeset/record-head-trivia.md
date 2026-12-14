---
"@ifc-lite/parser": patch
"@ifc-lite/export": minor
---

Accept STEP comments on either side of an entity's `=` (#13370). `EntityExtractor` accepts them, the export passes that read record heads (map units, vertical datum, style flattening, structural axes and diagnostics, internal property-set ids) now read heads through `step-record-frame`, `stepRecordFrame`, `frameArgs`, `literalClosedCleanly` and `skipStepTrivia` are exported so the viewer shares the same STEP record framing rules, and the viewer's schedule splice uses the shared ASCII-only `STEP_TRIVIA`, so a commented record such as `#5 /* c */=IFCWALL(...)` is no longer skipped. Rust and TypeScript share accept and reject vectors for these cases.
