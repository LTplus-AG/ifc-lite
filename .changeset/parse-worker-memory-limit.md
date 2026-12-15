---
"@ifc-lite/server-bin": major
"@ifc-lite/server-client": patch
---

Run every parse in a memory-limited child process, so one upload whose parse outgrows memory fails alone (`413 PARSE_MEMORY_LIMIT`, or `503 PARSE_WORKER_DIED` if the kernel kills it) instead of taking the server down. Admission now charges a parse for its model plus its parse limit and refuses a request larger than the whole budget with `413 MEMORY_BUDGET_EXCEEDED` rather than clamping it. Upload ceilings are unchanged. A stream's `error` event now carries the envelope `code` (typed in `@ifc-lite/server-client`). A stream's worker is killed when it writes nothing for `IFC_STREAM_IDLE_TIMEOUT_SECS`, and exits on its own when the server stops waiting for it or dies. New knobs: `IFC_PARSE_MEM_FACTOR` (default 48) and `IFC_PARSE_MEM_MIN_MB` (default 256).

Breaking for callers:

- A request the budget cannot hold beside its model is refused with `413 MEMORY_BUDGET_EXCEEDED`; before, it was clamped to the budget and ran.
- `IFC_MEM_BUDGET_MB` now admits each parse at its model plus its worker's memory limit, not its upload size, so fewer parses run at once and more can queue or answer `503 OVERLOADED`.
- A parse whose memory passes `IFC_PARSE_MEM_FACTOR` (default 48) times its model fails with `413 PARSE_MEMORY_LIMIT` (on a stream, an `error` event with that `code`); before, there was no per-parse cap.
