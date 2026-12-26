---
"@ifc-lite/extensions": patch
---

`ExtensionRuntime.disposeAll()` now continues disposing the remaining active extension sandboxes when one sandbox fails to dispose, instead of leaving later extensions active across a restart (#15240). A single failure is still thrown directly; multiple failures are surfaced together in an `AggregateError`.
