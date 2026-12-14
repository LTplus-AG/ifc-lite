---
"@ifc-lite/renderer": patch
---

Eliminate 23 `Scene` host `as unknown as` casts across `Scene`, device recovery, released-scene recovery, and quantized requantization via typed host contracts, while omitting internal host members from `ReleasedSceneRebuildContext.scene` so public consumer types stay unchanged.
