---
"@ifc-lite/parser": patch
"@ifc-lite/export": patch
---

Accept STEP comments on either side of an entity's `=` (#13370). `EntityExtractor`, the export passes that read record heads (map units, vertical datum, style flattening, structural axes and diagnostics, internal property-set ids) and the viewer's schedule splice now use the shared ASCII-only `STEP_TRIVIA` there, so a commented record such as `#5 /* c */=IFCWALL(...)` is no longer skipped. Rust and TypeScript share accept and reject vectors for these cases.
