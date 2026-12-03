---
"@ifc-lite/server-client": patch
---

`decodeDataModel` reads each Parquet table one row group at a time through `ParquetFile`, instead of decoding the whole file at once. On a 16.8M-entity model the whole-file read took the wasm32 heap past 4 GiB and trapped with `RuntimeError: unreachable`, so the viewer showed no IFC types or properties. Works with every parquet-wasm version in the peer range (0.7, 0.8, 0.9).
