---
"@ifc-lite/server-bin": patch
"@ifc-lite/server-client": patch
---

A model processed by the one-shot route is cached as one Parquet row group, and a by-hash streamed replay used to send it as one batch: hundreds of MB of base64 in a single event, decoded in one block before the viewer could upload anything. The server now replays it to a cross-batch client (`stream_shapes=cross-batch`, what the viewer requests) in runs of 16,384 mesh rows, with the vertex and index slices each run needs, so the first batch decodes and draws early. A blob smaller than one run, and replays to batch-local clients, are unchanged. `parseParquetStream` also reads the event stream in time linear in a line's length: it used to re-split everything received so far on every read, which grows with the square of a long `Batch` line.
