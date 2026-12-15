---
"@ifc-lite/server-bin": major
"@ifc-lite/server-client": minor
---

Run every parse in a memory-limited child process, so one upload whose parse outgrows memory fails alone (`413 PARSE_MEMORY_LIMIT`, or `503 PARSE_WORKER_DIED` if the kernel kills it) instead of taking the server down. The worker has no cap when there is no budget: `IFC_MEM_BUDGET_MB=0`, or no memory limit detected (the usual case on macOS), so set `IFC_MEM_BUDGET_MB` there. On macOS and Windows the cap counts the heap only; on Linux it also counts the worker's resident set. Admission now charges a parse for its model plus its parse limit and refuses a request larger than the whole budget with `413 MEMORY_BUDGET_EXCEEDED` rather than clamping it. Upload ceilings are unchanged. A stream's `error` event now carries the envelope `code`, a new optional field on `@ifc-lite/server-client`'s `StreamErrorEvent` and `ParquetStreamErrorEvent`. A stream's worker is killed when it writes nothing for `IFC_STREAM_IDLE_TIMEOUT_SECS`, and exits on its own when the server stops waiting for it or dies. New knobs: `IFC_PARSE_MEM_FACTOR` (default 128; `/parse/metadata` uses at most 4) and `IFC_PARSE_MEM_MIN_MB` (default 1024; `/parse/metadata` at most 256). A stream reads one frame from its worker at a time, so a client that stops reading parks the worker instead of the server buffering its output; geometry batches go out in frames of about 8 MiB (a frame passes that by at most its last mesh).

Breaking for callers:

- A request the budget cannot hold beside its model is refused with `413 MEMORY_BUDGET_EXCEEDED`; before, it was clamped to the budget and ran.
- `IFC_MEM_BUDGET_MB` now admits each parse at its model plus its worker's memory limit. Before, every parse was charged the whole upload ceiling (`MAX_FILE_SIZE_MB`, default 500). A geometry parse is now charged its model plus at least 1 GiB (`/parse/metadata`: 256 MiB) when the budget has that much room beside the model, else what is left, so fewer run at once (3 on a 4 GiB budget for models up to 8 MB); larger ones queue or answer `503 OVERLOADED`.
- A full route's result larger than the whole budget is refused with `413 MEMORY_BUDGET_EXCEEDED` before it is read into the server.
- A parse whose memory passes `IFC_PARSE_MEM_FACTOR` (default 128) times its model (at least `IFC_PARSE_MEM_MIN_MB`, at most the budget's room) fails with `413 PARSE_MEMORY_LIMIT` (on a stream, an `error` event with that `code`); before, there was no per-parse cap.
