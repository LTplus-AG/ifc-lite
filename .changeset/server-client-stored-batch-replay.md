---
"@ifc-lite/server-client": minor
---

Export the per-batch decoders of a cross-batch Parquet stream (`StreamShapeStore`, `SharedShapeTracker`, `decodeCrossBatch`, `decodeCrossBatchShapes`). A consumer that stored the batches of a `stream_shapes=cross-batch` stream, in object storage or a browser cache, can now replay them without the live SSE response that `parseParquetStream` reads. No behaviour change.
