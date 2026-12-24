---
'@ifc-lite/geometry': patch
---

An engine file that answers 404 is recognised as missing again. The current engine glue reports it as "failed to fetch Wasm: 404 …", which `isWasmAssetUnavailableError` did not know, so no `ifclite:wasm-asset-unavailable` event was sent for it.
