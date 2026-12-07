---
'@ifc-lite/wasm': patch
---

Reading an IFC file now finds where its model data starts in two cases it got wrong:

- A header longer than 256 KiB no longer has text in its strings read as model entities, as long as no single header statement or comment is over 1 MiB.
- A record whose type is `DATA` no longer hides the records before it in a file without a header.
