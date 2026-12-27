---
"@ifc-lite/wasm": patch
---

Preserve quantities written into a previously deleted quantity set in the Rust STEP mutation-log exporter, starting a fresh set with only the newly written quantities and without restoring old members or units. An export with a mutation log now stops with an error when a quantity with an explicit unit is written into a deleted set, because its unit cannot be written yet.
