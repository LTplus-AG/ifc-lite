---
"@ifc-lite/parser": patch
---

`WorkerParser.parseColumnar` now honours the per-call `workerUrl` option. It was
declared on `WorkerParserOptions` but never read, so the call spawned the default
bundled (or spare) worker instead. A per-call URL takes precedence over the
constructor's `workerUrl`.
