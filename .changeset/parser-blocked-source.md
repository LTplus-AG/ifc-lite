---
"@ifc-lite/parser": minor
---

Support parsing block-compressed `IfcSourceBytes` / `IfcSourceTransfer` directly in `ColumnarParser`, `IfcParser`, and `WorkerParser`, add LZ4 block decoding (`storedMask === 2`) and zero-alloc `readInto` to `BlockStore`, and order non-resident `on-demand-georeferencing` property-set scans by byte offset.
