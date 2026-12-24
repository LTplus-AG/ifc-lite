---
"@ifc-lite/wasm": patch
---

The Rust STEP writer (`exportStep` and `exportStepWithWarnings` with a mutation log, and merges with one) treats units as the TypeScript export does (#14673).

- An edited quantity and the other quantities of its set keep the unit they are stated in. Before, the edited one was saved without it, so 30 mm was read as 30 m in a metre project.
- A unit an edit names by symbol, name or record is written: a unit of the file with that kind and size is reused, otherwise one is added. Before, only a length unit of the project was found.
- The warnings name each unit that could not be written and the values it belongs to.
