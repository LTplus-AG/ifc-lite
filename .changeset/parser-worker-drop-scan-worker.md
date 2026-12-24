---
"@ifc-lite/parser": patch
---

Drop the unused inline scan worker (`scan-worker-inline.ts` / `scan-worker-source.ts`) from `parser.worker.ts` by injecting it from main-thread entry points (`scanIfcEntities`, `IfcParser`), keeping the default worker-scan path and public API unchanged while shrinking the parser worker bundle by ~23 KB.
