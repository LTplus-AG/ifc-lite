# Server operations: admission control and memory

The parse endpoints buffer the whole upload (default cap 500 MB) and spawn
blocking decode/mesh work whose peak working set is a multiple of the file
size. Admission control bounds how much of that runs at once so concurrent
large uploads return `503 Retry-After` instead of OOM-killing the (single)
replica.

## Knobs (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `IFC_MAX_CONCURRENT_PARSES` | `WORKER_THREADS` (= cores) | Parse jobs running at once (CPU gate) |
| `IFC_MEM_BUDGET_MB` | 70% of the tightest readable ceiling (cgroup, else physical RAM), else 0 | Total admitted bytes at once (models plus their parse limits); `0` is an explicit opt-out that disables the byte gate and the worker's cap |
| `IFC_ADMISSION_QUEUE_DEPTH` | `2 * WORKER_THREADS` | Requests allowed to wait for a slot before immediate 503 |
| `IFC_ADMISSION_QUEUE_TIMEOUT_SECS` | `5` | Longest a queued request waits before 503 |
| `IFC_STREAM_IDLE_TIMEOUT_SECS` | `600` | Close a connection after this many seconds without socket write progress. `0` disables the idle timer. Live parse streams still enforce the rate limit below. |
| `IFC_MEM_SHED_PCT` | `85` | RSS percentage of the budget above which new work is shed |
| `IFC_METRICS_ENABLED` | off | Expose `GET /api/v1/metrics` (Prometheus text; behind the bearer token when one is set) |

An upload reserves `MAX_FILE_SIZE_MB` (at most the whole budget) while its
body arrives (multipart rarely declares a length up front), and the body read
refuses anything past `MAX_FILE_SIZE_MB`, as before. Once the model is in memory the charge is
resized to the model plus its parse limit (below), and it is held until the
worker has exited, even if the client disconnects first. A request that needs
more than the whole budget is refused with `413 MEMORY_BUDGET_EXCEEDED`
rather than clamped down to it. A cache read is the exception: its charge is
an estimate for an entry a parse within the budget wrote, so one above the
budget runs alone at the whole budget, as before. To take its parse charge an
upload gives back its upload reservation and waits for the whole charge, so
two uploads never each hold a share the other is waiting for. Its model stays
resident meanwhile, uncharged for at most `IFC_ADMISSION_QUEUE_TIMEOUT_SECS`;
holding the upload share while waiting would let two uploads deadlock. The streaming
route's data-model fill runs under its stream's reservation rather than a
second one.

## Parse worker

Each child gets `WORKER_THREADS / IFC_MAX_CONCURRENT_PARSES` Rayon threads,
rounded down with a minimum of one (including when `WORKER_THREADS=0`).
With the defaults that is one thread per parse. Reduce the number of slots
to give a single parse more parallelism. Idle slots do not lend threads.
Each thread reserves 256 MiB of address space for deep geometry recursion.
Setting more slots than threads still reserves one stack per active slot.
The server has its own pool. A worker that cannot build its large-stack
pool exits before parsing and reports `PARSE_WORKER_DIED` (503, or a stream
error event).

Every parse runs in a child process: the server binary started again with
`--parse-worker`. The server sends it the model over stdin and reads frames
back, so a parser that runs out of memory takes down its worker, not the
server. The worker's heap is capped by its allocator at the parse limit:

```
limit = min(max(model x IFC_PARSE_MEM_FACTOR, IFC_PARSE_MEM_MIN_MB), budget - model)
```

The request is charged its model plus this limit, so the limits of the
parses running at once never add up past the budget. On a budget too small
for the floor beside the model the limit is what is left, below the floor.
The worker reads its own copy of the model inside that limit, so it parses
in the limit less the model: a 100 MB model on a 200 MB budget gets a
100 MB limit, which its copy fills, and fails with `413 PARSE_MEMORY_LIMIT`;
it needs a budget of about two models plus its parse. A model that fills the
whole budget is refused up front with `413 MEMORY_BUDGET_EXCEEDED`. A
stream's worker always gets the limit less the server's reserve (see below),
so a model a full route parses can end a stream in a `PARSE_MEMORY_LIMIT`
error.

| Variable | Default | Meaning |
|---|---|---|
| `IFC_PARSE_MEM_FACTOR` | `128` | Parse limit as a multiple of the model size (`/parse/metadata`, which builds no geometry, uses at most 4) |
| `IFC_PARSE_MEM_MIN_MB` | `1024` | Smallest parse limit, for small models with a large fixed cost (`/parse/metadata`: at most 256) |

A parse's peak depends on its geometry, not only its size. Measured resident
peaks, which the Linux worker is held to (release build): about 37x the model
for `parquet` on a 35 MB model of mostly flat geometry, 43x on extruded
walls, and 71x (`parquet`) to 102x (`parse`) on a 6.8 MiB model of 20,000
round columns. Heap peaks run lower (20-33x on a 53.7 MiB model). The
default factor of 128 leaves about 25% above the curved case, and the 1 GiB
floor covers small models with a large fixed cost. A model denser still
fails with a typed `413`, not an OOM.

The cost is concurrency. On a 4 GiB budget: a model up to 8 MB is charged
the 1 GiB floor, so 3 run at once (at 48x and a 256 MB floor, 10 to 15);
a 20 MB model is charged 2.5 GiB, so 1 runs (at 48x, 4); from about 32 MB
a model is held to what the budget leaves beside it and runs alone. Lower
the factor or the floor on a box whose models are known to be simple, to
run more at once. A worker
that passes its limit exits, and the request answers `413 PARSE_MEMORY_LIMIT`
(a stream ends in an `error` event). A worker killed by a signal, the kernel
OOM killer included, answers `503 PARSE_WORKER_DIED`. A stream's `error` event
carries the same `code`.

The allocator cap counts the Rust heap only. On Linux a thread in the worker
also checks its anonymous resident set (thread stacks, mmaps, allocator
overhead) every 20 ms against the same limit, and the worker sets its
`oom_score_adj` to 1000, so when the cgroup itself runs out the kernel picks
a worker over the server (the largest worker, not necessarily the one that
caused it). On macOS and Windows only the heap cap applies.
With no budget (`IFC_MEM_BUDGET_MB=0`, or no memory limit detected, which is
the usual case on macOS) the worker runs without any cap, still in its own
process: set `IFC_MEM_BUDGET_MB` to get one.

The server holds the worker's stdin open until the worker exits. A worker
whose stdin ends (the request was dropped, or the server died) stops: a full
job exits at once, a stream stops meshing and exits once the server is gone.
A stream's worker that writes nothing for `IFC_STREAM_IDLE_TIMEOUT_SECS` is
killed as stalled (an `error` event with `PARSE_WORKER_DIED`; `REQUEST_TIMEOUT_SECS`
when that is `0`); a full route's
worker is bounded by `REQUEST_TIMEOUT_SECS`. A stream whose client leaves
while its worker is silent notices at once rather than at the next event.
The bound covers quiet phases too: the symbolic scan after the last batch,
and the data model a stream's worker still owes after its client left. One
that takes longer than the idle timeout (600 s by default; a 177 MB model
parses whole in about 2 s) is killed, and its stream ends in an error or its
data model is not cached. Raise `IFC_STREAM_IDLE_TIMEOUT_SECS` for models
that need more.

A stream reads its worker's output one frame at a time, as its client takes
it, so a client that stops reading parks the worker at its pipe. Live JSON
and Parquet streams allow 30 seconds of blocked socket writes. Every 8 KiB
written restores one second, up to 30 seconds. A trickle therefore cannot
keep a slot indefinitely. Time spent producing events does not count.
When the allowance runs out the server closes the connection and stops
the worker, even if a Parquet data model is still pending. The slot and
charge return once the worker has exited and outstanding writes have ended.
The client sees a truncated stream and should check for `complete`.
This bound also applies with `IFC_STREAM_IDLE_TIMEOUT_SECS=0`. A shorter
idle timeout still runs from the start of the blocked write. The rate
bound covers the final buffered bytes until the socket flush succeeds,
even if the worker has exited and the response body has ended. For
pipelined HTTP/1 requests, the next handler waits for that flush before
it can start a worker or acquire admission. Each response therefore has
its own deadline. A later keep-alive request cannot cancel an earlier
background fill. Cache replays and other responses keep their usual
idle timeout.

While the server turns a frame into an event it holds copies of it (the
frame, the decoded meshes, the JSON or base64 event, the SSE line), measured
at up to 9 times the frame on Linux release builds. Under a memory budget the
server and its workers hand freed pages back to the OS at once (mimalloc's
purge delay is set to 0), so those copies do not stay resident after the
frame; this costs full parses some speed. A stream's charge keeps a
reserve for them and for the parquet stream's geometry cache fill: the worker
is held to its limit less the reserve, which is 30% of the limit, at least
64 MiB and at most half the limit (a 1 GiB limit keeps about 307 MiB, so its
worker gets about 70%; a 200 MiB limit keeps 64 MiB, 68%). Of the reserve:

- A frame gets a sixteenth (about 19 MiB on a 1 GiB limit, down to 4 MiB
  or less on small limits), so its copies take a little over half. The
  worker cuts geometry into frames of at most that or 8 MiB, whichever is
  smaller; only a single mesh goes past the cut, and one past the frame cap
  ends the stream (`200`, then an `error` event with code
  `PARSE_MEMORY_LIMIT`) naming the mesh and the cap.
- The cache fill gets a quarter (about 77 MiB), counted by what its buffers
  have allocated, footers included: a chunk is taken from it before it is
  allocated. Past it the fill is dropped, that model is not cached, and the
  stream goes on. Finishing the fill copies it once more, after the last
  frame, so it then holds up to half the reserve.

Frames other than geometry batches are not in the reserve: they are held to
the worker's limit. That is the `Complete` event, which carries the model's
symbolic data, and the parquet stream's data model, which the server keeps
while it writes it to the cache.

Full (non-streaming) routes spool the worker's output to a file in
`CACHE_DIR` (writable, and on disk) that is unlinked at once and read back
after the worker exits, so the result is never held by both processes. On
an overlay filesystem that costs about 1 s per 180 MB of result (the JSON
route on a 35 MB model). A worker adds a few to a few tens of milliseconds
to a request (the metadata route on a 4 MB model, release build, Linux
container: 8-11 ms before, 15-45 ms after).

Cache reads are admitted as well (#7676). A route that hands back a stored
model reserves the entry's stored size against the byte budget, without a
parse slot when it only copies the entry out (data model, symbolic sidecar,
cached geometry, the optimized `?sha256=` probe), and with one when it
transforms it (the `GET /api/v1/cache/{key}` re-encode, the stream replay).
Every response that holds a model in memory, live parse or cache hit, keeps
its bytes reserved until the client has read the whole body, and gives its
parse slot back as soon as the work is done: a slow reader costs budget, not
a core. `GET /api/v1/cache/check/{hash}` and cache misses read no stored
content and take nothing.

Cache reads feed the same counters as parses: one refused for memory, a full
queue or the RSS breaker adds to
`ifc_server_admission_rejected_total{reason="overloaded"|"queue_full"|"rss_shed"}`
and answers `503` with `Retry-After`, as `GET /api/v1/parse/data-model/{key}`,
`.../symbolic/{key}`, `GET /api/v1/cache/geometry/{hash}`,
`GET /api/v1/cache/{key}` and the `?sha256=` probes now can on a cache hit.
Alert on those counters knowing that cache traffic is part of them, and that a
burst of 503s can be clients downloading stored models, not uploading new
ones. A hit on an upload route (`POST /api/v1/parse`, `/parse/parquet`,
`/parse/parquet/optimized`, `/parse/parquet-stream`) is charged the stored
entries' size, not the upload's, for as long as it holds them: a replay holds
about three times the stored geometry while it builds, and the JSON route
about three times the stored response. A reader that drains slowly keeps its
bytes charged for as long as it takes (up to the write-idle timeout); there is
no download-rate floor yet like the upload one below.

An upload must keep arriving to keep its reservation: one that goes 30 s
without a byte, or whose average rate falls below 8 KiB/s once it has run
15 s, is refused with `408 REQUEST_TIMEOUT`, so a trickling client cannot hold
a parse slot for the whole `REQUEST_TIMEOUT_SECS`.

## Sizing rule

Budget roughly `file_size x (1x upload buffer + 3-6x decode/mesh working set)`
for geometry-heavy models; the multiplier is workload-dependent, re-measure on
your corpus. Concretely for a single-replica box:

- `IFC_MEM_BUDGET_MB` defaults to 70% of the tightest readable memory ceiling:
  the cgroup limit inside containers, or physical RAM on a bare VM, so the
  memory gate is active out of the box on both. Only when neither is readable
  (non-Linux, or `/proc` unavailable) does it fall back to `0` (gate off), which
  the server logs a startup `WARN` about. Set it explicitly to override, or to
  `0` to opt out deliberately. Caveat: the physical-RAM fallback reads
  `/proc/meminfo` `MemTotal`, which is HOST-wide. In a container run with **no**
  cgroup memory limit, that budget reflects the whole host, not the pod's usable
  RAM, so set `IFC_MEM_BUDGET_MB` explicitly (or give the container a memory
  limit) in that case,
- keep `IFC_MAX_CONCURRENT_PARSES` at the core count,
- lower `MAX_FILE_SIZE_MB` below 500 unless the box has multiple GB of
  headroom per concurrent slot,
- front the deployment with an edge rate limiter when it is internet-facing
  and unauthenticated (see the startup warning).

## Probes

- `GET /api/v1/health` - liveness. Static, never load-gated. Railway's
  `healthcheckPath` points here; do NOT repoint it at readiness or the box
  restart-loops exactly when it is busiest.
- `GET /api/v1/ready` - readiness. Returns 503 while the RSS breaker is
  shedding, so an external balancer can drain the instance.
- `GET /api/v1/metrics` - admission gauges/counters + resident memory
  (`ifc_server_resident_bytes`, `ifc_server_admission_in_flight`,
  `ifc_server_admission_queued`, `ifc_server_admission_rejected_total{reason}`,
  `ifc_server_mem_budget_bytes`), plus cache size gauges
  (`ifc_server_cache_entries`, `ifc_server_cache_bytes`), when
  `IFC_METRICS_ENABLED=1`.

## Cache

The disk cache (`CACHE_DIR`) has no size limit; it is bounded by age only.
`CACHE_MAX_AGE_DAYS` (default `7`) expires an entry that many days after it
was WRITTEN (its index row's write time; reads do not refresh it, a re-parse
does):

- an expired entry is a miss on every read path, so a route holding the
  upload re-parses and writes a fresh entry, and a read-only route answers
  its miss status;
- a sweep at startup and then every hour removes expired index rows and
  reclaims their content blobs, except a blob a younger entry still shares.
  It takes the same two gates as `DELETE` below: it waits for the index-walk
  slot (a `DELETE` arriving mid-sweep is shed with `503`), and only when its
  first, lock-free walk found an expired row does it take the cache write
  lock for the removal walk, pausing cache writes for that walk.

`CACHE_MAX_AGE_DAYS=0` turns expiry off: entries then stay until something
removes them. A value that does not parse as a whole number falls back to
`7`. `DELETE /api/v1/cache/{cache_key}` removes on demand. It
takes the `cache_key` a parse returned (`{sha256}-{opening_filter}`, plus
`-q{quality}` for a non-default tessellation quality), the same key
`GET /api/v1/cache/{cache_key}` takes, and removes every cache entry derived
from the source file that key names (the
request, `-json-vN`, `-parquet-vN`, `-parquet-metadata-vN` and `-symbolic-vN`
entries, across every opening-filter/tessellation-quality combination) and
reclaims any content blob none of them, or any unrelated entry, still
references. It
is idempotent: deleting a key nothing is cached under is a `200` with
`{"key": "<cache_key>", "deleted": 0}`, not a `404`, so a caller can invoke it
unconditionally (e.g. "the model behind this key was removed, drop whatever is
cached for it")
without checking existence first. Use it to bound cache size from an
external job, or to invalidate the geometry for a model an application has
deleted.

Like every other route, `DELETE` is UNAUTHENTICATED when no token is
configured -- anyone who can reach the port can empty the cache file by file.
The server reads `IFC_SERVER_API_TOKEN` first and uses `API_TOKEN` only when the
primary variable is absent. A blank or whitespace-only selected value disables
authentication. Set a nonblank token on any deployment whose port is not
already private.

The path segment must be a request `cache_key`; anything else is a `400` and
never touches the index. That includes the bare 64-character sha256 this
route took before #5750: pass the `cache_key` a parse returned instead. Each call
walks the whole cache index once, under the cache's write lock (cache writes
wait for it), and removes nothing until that walk has completed, so a walk
error leaves the cache untouched. One such walk runs at a time: a `DELETE`
that arrives while another, or the `CACHE_MAX_AGE_DAYS` sweep, is in flight
is shed with `503` and a `Retry-After` header rather than queued. The route is idempotent, so retrying is always safe.

`DELETE` does not cancel or outrank an in-flight parse for the same hash: a
cache fill that is already running (or queued behind the reclaim lock)
re-inserts its entries after the `200` returns. If you are invalidating
because the source bytes changed, note that different bytes hash to a
different key anyway; if you are invalidating to reclaim space, re-issue the
`DELETE` once the in-flight parse has finished.

## Behavior notes

- RSS sampling reads `/proc/self/statm`, plus `/proc/<pid>/statm` of every
  running parse worker, every 500 ms (Linux; the breaker is
  inert on other platforms - the semaphores still bound admissions there). The
  allocator was deliberately NOT swapped to jemalloc: the release matrix
  includes a musl target where that is a known build risk; the RSS source
  lives behind `admission::rss::resident_bytes_now()` if that decision is revisited.
- gzip and `.ifcZIP` uploads are decompressed on the blocking pool, as is the
  SHA-256 of every upload, so neither stalls the async workers that also
  serve `/health`, `/ready` and every open stream. The admission guard rides
  those tasks, so a cancelled request keeps its slot until they end.
- SSE disconnects close the worker's stdin, which cancels the parse at the
  next batch boundary. A full-route request that is dropped kills its worker;
  either way the admission slot is held until the worker has exited, so a
  replacement is not admitted on top of a zombie.
- Per-client rate limiting (429) is not built in; the admission gate is
  per-process. Front with an edge limiter for per-IP fairness.
