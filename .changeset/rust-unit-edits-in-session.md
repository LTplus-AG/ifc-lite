---
"@ifc-lite/wasm": patch
---

`exportStep` with a mutation log now finds a length unit as the session left it (#15062).

If the same log renamed the project's length unit, changed its type or prefix, or gave the project another one, a value that named a unit got the wrong reference, or none at all and was read in the project's unit. The project, its unit assignment and the units are now read with the edits of the log, as `StepExporter` does.

A unit that the log takes out of the assignment but leaves in the file can still be named.
