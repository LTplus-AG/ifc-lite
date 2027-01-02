---
"@ifc-lite/parser": patch
---

`parseColumnar(buffer)` without options opens IFC files faster in the browser, and blocks the page for less time. The scan worker looks type names up more cheaply and hands its records over as number columns, instead of one string and one JavaScript object per record. The model, its order, and all warnings stay the same, and pages that forbid workers are read on the main thread as before.
