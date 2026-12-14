# Server operations: admission control and memory

The parse endpoints buffer the whole upload (configured cap 500 MB) and spawn
blocking decode/mesh work whose peak working set is a multiple of the file
size. Admission control derives an effective per-route upload cap from that
peak, bounds buffering by that cap, and reserves the predicted working set
before parsing, so no modeled parse can exceed the active memory budget.

## Knobs (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `IFC_MAX_CONCURRENT_PARSES` | `WORKER_THREADS` (= cores) | Parse jobs running at once (CPU gate) |
| `IFC_MEM_BUDGET_MB` | 70% of the tightest readable ceiling (cgroup, else physical RAM), else 0 | Total predicted working-set bytes admitted at once; `0` is an explicit opt-out that disables the byte gate |
| `IFC_ADMISSION_QUEUE_DEPTH` | `2 * WORKER_THREADS` | Requests allowed to wait for a slot before immediate 503 |
| `IFC_ADMISSION_QUEUE_TIMEOUT_SECS` | `5` | Longest a queued request waits before 503 |
| `IFC_STREAM_IDLE_TIMEOUT_SECS` | `600` | Close a connection whose socket write makes no progress for this long; `0` disables |
| `IFC_MEM_SHED_PCT` | `85` | RSS percentage of the budget above which new work is shed |
| `IFC_METRICS_ENABLED` | off | Expose `GET /api/v1/metrics` (Prometheus text; behind the bearer token when one is set) |

Each upload route uses its measured peak multiplier: `parse`/JSON routes 20x,
`parquet-stream` 23x (the measured 22.5x rounded up), and Parquet routes 33x.
Before reading multipart bytes, the server lowers that route's effective cap
to `min(MAX_FILE_SIZE_MB, IFC_MEM_BUDGET_MB / multiplier)` and reserves two
copies of that cap while compressed and decoded bytes can coexist. Once
decoding reveals the actual source size, the guard is resized to
`actual size * multiplier` before parsing; an impossible growth
is rejected instead of clamped. The reservation is held until decode, hash and
parse work has actually ended, even if the client disconnects or the request
times out first. Uploads above the effective cap receive `413 FILE_TOO_LARGE`;
files at or below it retain the existing parse behavior. With
`IFC_MEM_BUDGET_MB=0`, the configured cap is unchanged and only the CPU gate
applies. The streaming route's data-model fill runs under its stream's
reservation rather than a second one.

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

The active upload ceiling is derived from the measured route multipliers above.
The multiplier remains workload-dependent, so re-measure on your corpus and
leave additional headroom when models exceed those observed peaks. Concretely
for a single-replica box:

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
- treat `MAX_FILE_SIZE_MB` as an upper bound: the active memory budget may
  lower it per route, and raising it alone cannot bypass that safety bound,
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
request, `-json-v2`, `-parquet-vN`, `-parquet-metadata-vN` and `-symbolic-v1`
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

- RSS sampling reads `/proc/self/statm` every 500 ms (Linux; the breaker is
  inert on other platforms - the semaphores still bound admissions there). The
  allocator was deliberately NOT swapped to jemalloc: the release matrix
  includes a musl target where that is a known build risk; the RSS source
  lives behind `admission::resident_bytes_now()` if that decision is revisited.
- gzip and `.ifcZIP` uploads are decompressed on the blocking pool, as is the
  SHA-256 of every upload, so neither stalls the async workers that also
  serve `/health`, `/ready` and every open stream. The admission guard rides
  those tasks, so a cancelled request keeps its slot until they end.
- SSE disconnects cancel the parse at the next batch boundary
  (`StreamingOptions::cancel`), freeing the core and the admission slot early.
  Synchronous (non-streaming) parses run to completion; their admission slot
  is held the whole time so a replacement is not admitted on top of a zombie.
- Per-client rate limiting (429) is not built in; the admission gate is
  per-process. Front with an edge limiter for per-IP fairness.
