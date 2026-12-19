---
"@ifc-lite/wasm": patch
---

Fix three scan defects. `scanEntitiesFast` and `scanEntitiesFastBytes` now report the right `lineNumber` for every record after a multi-line record (it used to drift low). `sparseInstallFiltered` accepts a slice that opens with a parameterised `DATA('name',(schema));` header or carries a second DATA section. `UnboundedStreamScanner` no longer counts every B-rep face, loop and bound after the first 16,384 as a truncated record. It now reports a loss when a placement it already published can no longer be rebuilt because an input was evicted, where before it left the stale transform in place without saying so.
