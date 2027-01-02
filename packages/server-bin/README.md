# @ifc-lite/server-bin

Pre-built native binary for the IFClite server. Recommended for quick local and CI runs (no Docker, no Rust toolchain) — just `npx @ifc-lite/server-bin`. For production, scaffold Docker Compose with `npx create-ifc-lite my-server --template server`. Auto-downloads the right binary for your platform on first run.

## Quick Start

```bash
# Run the server (downloads the binary on first run)
npx @ifc-lite/server-bin

# Or install once, run anywhere
npm install -g @ifc-lite/server-bin
ifc-lite-server
```

The server listens on all IPv4 interfaces (`0.0.0.0`) on port 8080 by default, so it is reachable from other machines unless a firewall blocks it; on the same host use `http://localhost:8080`. Set `IFC_SERVER_API_TOKEN` before exposing it. Point [`@ifc-lite/server-client`](https://www.npmjs.com/package/@ifc-lite/server-client) at it and you've got a parsing backend with caching, streaming, and parallel processing.

## CLI

```bash
npx @ifc-lite/server-bin                # start server on PORT (default 8080)
PORT=3001 npx @ifc-lite/server-bin       # custom port
npx @ifc-lite/server-bin --port 3001     # same, as a flag
npx @ifc-lite/server-bin download        # pre-fetch the binary (CI / pre-deploy)
npx @ifc-lite/server-bin info            # show platform target + cache state
npx @ifc-lite/server-bin version         # print the package version
npx @ifc-lite/server-bin help            # full help
```

## Configuration

The server reads its configuration from environment variables only. For convenience, `start` (the default command) also takes each variable below as a flag named after it in kebab case: `--port 3001` sets `PORT`, `--cache-max-age-days 30` sets `CACHE_MAX_AGE_DAYS`, `--ifc-mem-budget-mb=2048` sets `IFC_MEM_BUDGET_MB`. A flag overrides the same variable already set in the environment. An unknown flag or a stray argument is an error (exit code 2) rather than being ignored. `IFC_SERVER_API_TOKEN` / `API_TOKEN` are environment-only, since a command line is readable by other users of the machine.

```bash
PORT=8080 \
RUST_LOG=info \
MAX_FILE_SIZE_MB=500 \
WORKER_THREADS=8 \
CACHE_DIR=./.cache \
REQUEST_TIMEOUT_SECS=300 \
INITIAL_BATCH_SIZE=100 \
MAX_BATCH_SIZE=1000 \
CACHE_MAX_AGE_DAYS=7 \
npx @ifc-lite/server-bin
```

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8080` | Server port |
| `RUST_LOG` | `info,tower_http=debug,ifc_lite_server=debug` | Log filter — e.g. `error` / `warn` / `info` / `debug` |
| `MAX_FILE_SIZE_MB` | `500` | Max upload size |
| `WORKER_THREADS` | CPU cores | Total Rayon thread budget shared across concurrent parses; each parse job gets `max(1, floor(WORKER_THREADS / IFC_MAX_CONCURRENT_PARSES))` threads, so with both variables at their defaults a single parse uses 1 thread. Set `IFC_MAX_CONCURRENT_PARSES=1` to give one parse all `WORKER_THREADS` threads |
| `CACHE_DIR` | `/app/cache` in Docker (when `/.dockerenv` exists), else `.cache` under the current working directory | Where to persist parsed-file cache |
| `REQUEST_TIMEOUT_SECS` | `300` | Per-request timeout |
| `INITIAL_BATCH_SIZE` | `100` | First streaming batch size (snappy first paint) |
| `MAX_BATCH_SIZE` | `1000` | Steady-state streaming batch size (throughput) |
| `CACHE_MAX_AGE_DAYS` | `7` | Cache entries written more than this many days ago are misses on read and are deleted by a sweep that runs at startup and then hourly; a re-parse writes a fresh entry. `0` keeps entries until deleted. Needs a server binary from this release or later: an older fallback binary (see [When a version has no release binaries](#when-a-version-has-no-release-binaries)) ignores it and never expires entries |
| `CORS_ORIGINS` | `http://localhost:3000`, `:5173` and the `127.0.0.1` equivalents | Comma-separated allowed origins (`*` for all, development only) |
| `IFC_SERVER_API_TOKEN` (or `API_TOKEN`) | unset | Bearer token required on the parse and cache routes; unset leaves them open and logs a warning. Health stays open |
| `IFC_STREAM_IDLE_TIMEOUT_SECS` | `600` | Close a connection whose socket write makes no progress this long (`0` disables) |
| `IFC_MAX_CONCURRENT_PARSES` | `WORKER_THREADS` | Parse jobs allowed to run at once |
| `IFC_MEM_BUDGET_MB` | 70% of the tighter of the cgroup memory limit and physical RAM; `0` (off) only when neither is readable | Total MB admitted at once: each parse is charged its model plus its worker's memory limit. An explicit `0` turns memory admission off (parses still run in a worker, without a limit) |
| `IFC_ADMISSION_QUEUE_DEPTH` | `2 × WORKER_THREADS` | Requests that may wait for an admission slot before rejection |
| `IFC_ADMISSION_QUEUE_TIMEOUT_SECS` | `5` | Longest a queued request waits for a slot |
| `IFC_MEM_SHED_PCT` | `85` | Shed new parse jobs above this RSS share of the memory budget |
| `IFC_PARSE_MEM_FACTOR` | `128` | A parse worker's memory limit: the model size times this, at least `IFC_PARSE_MEM_MIN_MB`, at most what the budget has left beside the model (which can be below the floor). The request is charged its model plus that limit. A parse that needs more fails with `413 PARSE_MEMORY_LIMIT`; the server keeps running |
| `IFC_PARSE_MEM_MIN_MB` | `1024` | The smallest parse worker memory limit, unless the budget has less left |
| `IFC_METRICS_ENABLED` | `false` | Expose `GET /api/v1/metrics` (behind the bearer token when one is set) |

## Programmatic usage

For embedding the server in a Node.js process or CI script:

```typescript
import { runBinary, ensureBinary, getBinaryInfo } from '@ifc-lite/server-bin';

// Make sure the binary is on disk (downloads if missing)
const path = await ensureBinary();
console.log(`Binary at ${path}`);

// Inspect the target
const info = getBinaryInfo();
console.log(`Platform: ${info.platform.targetTriple}, cached: ${info.isCached}`);

// Run the server, configured through the environment variables above
// (default: process.env); resolves with the exit code
const exitCode = await runBinary([], { env: { ...process.env, PORT: '3001' } });
```

## Supported platforms

| Platform | Architecture |
|----------|--------------|
| macOS | x64 (Intel) ✅ &nbsp; arm64 (Apple Silicon) ✅ |
| Linux | x64 glibc ✅ &nbsp; arm64 glibc ✅ &nbsp; x64 musl (Alpine) ✅ |
| Windows | x64 ✅ |

The Linux glibc builds need glibc 2.35 or newer (Ubuntu 22.04, Debian 12,
`node:*-bookworm-slim`). CI fails a release whose binary needs more.

## Skip auto-download

Useful for hermetic CI builds:

```bash
IFC_LITE_SKIP_DOWNLOAD=1 npm install @ifc-lite/server-bin
# Later, fetch on demand:
npx @ifc-lite/server-bin download
```

## When a version has no release binaries

The binary is downloaded from the GitHub release `server-v<package version>`. (Up to 1.22.1, server-bin releases were tagged `v<package version>`; `v*` tags now belong to the root product release only.) If that release is missing, or has no archive for your platform (every URL returns 404), the downloader uses the newest **older** release of the **same major version** that has your platform's archive and a checksum. It never crosses a major version, since the server API differs between majors. It verifies that archive the same way and prints a warning naming both versions. The warning is repeated on every run that uses the fallback binary. A network error, 5xx response or rate limit never triggers the fallback. If `GITHUB_TOKEN` or `GH_TOKEN` is set, the release lookup is authenticated.

A new version reaches npm shortly before its server archives are published, so an install in between gets such a fallback. Later starts replace it on their own: they try the exact release again, at most every 10 minutes at first and then less often, down to once a day. If GitHub does not answer within 5 seconds, or the attempt takes longer than 60 seconds or fails, the server starts with the binary it has and prints the reason. To try again right away, run `npx @ifc-lite/server-bin download`.

## Falling back

If pre-built binaries don't fit (unsupported platform, locked-down corp environment, custom config), fall back to:

```bash
# Docker-based server
npx create-ifc-lite my-server --template server
cd my-server && docker compose up -d

# Build from source (--profile server-release sets panic = "unwind" so the server's panic catches work)
git clone https://github.com/LTplus-AG/ifc-lite
cd ifc-lite
cargo build --profile server-release -p ifc-lite-server
```

## API

| Function | Description |
|---|---|
| `runBinary(args?, { env? })` | Run the server with the given environment (default `process.env`) — resolves with exit code. `args` go to the binary verbatim; it reads no configuration flags, so configure it through `env` |
| `ensureBinary(onProgress?)` | Download if missing, and try to replace an older [fallback binary](#when-a-version-has-no-release-binaries) — resolves with binary path |
| `downloadBinary(onProgress?)` | Force re-download — resolves with binary path |
| `getBinaryInfo()` | Returns `{ platform, binaryPath, cacheDir, isCached }` |
| `getBinaryPath(platformInfo?)` | Path the binary is cached at (inside the package's `.cache` directory) |
| `isBinaryCached()` | Resolves with a boolean — is the binary for this package version on disk? |
| `getPlatformInfo()` | Detects the platform, architecture, musl and target triple; throws on an unsupported combination |
| `getPlatformDescription(info)` | Human-readable name for a `PlatformInfo` |

## Docs

See the [Server Guide](https://ifclite.dev/docs/guide/server/).

## License

[MPL-2.0](https://mozilla.org/MPL/2.0/)
