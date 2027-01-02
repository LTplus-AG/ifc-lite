# Collaboration Server

`@ifc-lite/collab-server` is the reference sync server for [real-time
collaboration](collaboration.md). It's a y-websocket-compatible CRDT relay with
content-addressed blob storage and optional signed-link access control. You only
need it for multi-user sessions across machines — a single browser syncs
tab-to-tab without one.

## Quick start (local)

Bind the relay to loopback for a local anonymous test (the default host
`0.0.0.0` exposes the relay on every IPv4 interface). With a published npm
package:

```sh
COLLAB_HOST=127.0.0.1 COLLAB_PORT=1234 npx @ifc-lite/collab-server
```

Inside a checkout of this repository with workspace dependencies installed:

```sh
COLLAB_HOST=127.0.0.1 COLLAB_PORT=1234 pnpm collab:server
```

Wait for the listening message. With `COLLAB_TOKEN_SECRET` unset, expect an
open-access warning and `auth: anonymous`. In a second terminal, check the
relay:

```sh
curl -fsS http://127.0.0.1:1234/healthz
```

A fresh relay returns `{"ok":true,"rooms":0}`. With `COLLAB_METRICS_TOKEN`
set, the same unauthenticated probe returns only `{"ok":true}`. This checks
the listener. To verify room sync,
[connect a second editor](collaboration-api.md#connect-a-second-editor). Room
files persist under the relay’s working directory by default. If you change
`COLLAB_PORT`, update the health URL and both editors’ `serverUrl` values. To
start the viewer from a repository checkout, run the following from its root
with the same relay port.

```sh
VITE_COLLAB_ENABLED=true VITE_COLLAB_SERVER_URL=ws://127.0.0.1:1234 pnpm dev
```

Restart the relay and viewer after changing ports. For a viewer on another
machine, follow [Deploying to production](#deploying-to-production).

There's also a one-command demo that boots the server plus a tiny client:
`pnpm collab:demo` (see [Testing collaboration](../contributing/collaboration-testing.md)).

## Configuration

### Server (environment variables)

| Variable | Default | Purpose |
| --- | --- | --- |
| `COLLAB_PORT` | `PORT`, else `1234` | Listen port. Hosts that inject `PORT` (Railway, Render, Fly) need no setting. |
| `COLLAB_HOST` | `0.0.0.0` | Bind address. |
| `COLLAB_DATA_DIR` | `./.collab-data` | Directory for durable Y.Doc persistence (`FilePersistence`). |
| `COLLAB_MAX_ROOMS` | `1024` | Hard cap on concurrently loaded rooms. |
| `COLLAB_MAX_CLAIMED_ROOMS` | `100000` | Hard cap on room claims, pending and confirmed together (only with `COLLAB_TOKEN_SECRET`). |
| `COLLAB_TOKEN_SECRET` | _(unset)_ | **Enables signed-link access control.** Unset = anonymous (open). See [Access control](#access-control). |
| `COLLAB_TRUST_PROXY` | off | With `COLLAB_TOKEN_SECRET` set, `1` or `true` trusts `X-Forwarded-For` for the per-IP token mint limit. Enable only behind a reverse proxy you control. |
| `COLLAB_IDLE_UNLOAD_MS` | `300000` (5 min) | Unload rooms that have had no peers this long; they reload from disk on the next connect. `0` disables. |
| `COLLAB_METRICS_TOKEN` | _(unset)_ | Bearer token required for `/metrics`; `/healthz` then omits the room count unless it is presented. |
| `COLLAB_BLOB_GC` | on | `0`/`false` turns off blob garbage collection. |
| `COLLAB_BLOB_GC_INTERVAL_MS` | `21600000` (6 h) | How often blob GC runs in milliseconds (`1` to `2147483647`). The first sweep runs at startup when enabled. |
| `COLLAB_BLOB_GC_GRACE_MS` | `86400000` (24 h) | Minimum age before an unreferenced blob is deleted (at least `60000`). |
| `COLLAB_LAYER_REGISTRY` | off | `1`/`true` mounts the layer registry (`/api/v1/…`) under `COLLAB_DATA_DIR`. |
| `COLLAB_REGISTRY_TOKEN` | unset | Dedicated operator bearer token. An enabled registry returns `401` without it and refuses to start if it equals `COLLAB_TOKEN_SECRET`. |
| `COLLAB_REGISTRY_WEBHOOK_URL` | off | POST layer-registry events to this URL. |
| `COLLAB_REGISTRY_WEBHOOK_SECRET` | _(unset)_ | HMAC-SHA256 signing secret for webhook payloads. Used only when `COLLAB_REGISTRY_WEBHOOK_URL` is set. |

The relay validates both blob-GC durations even when `COLLAB_BLOB_GC=0`. If it
refuses to start with a `[blob-gc]` error, set the named variable in
milliseconds or unset it to restore the default.

!!! note "Blob storage"
    The CLI server stores geometry blobs on disk under `COLLAB_DATA_DIR/blobs`
    (`FsBlobStorage`), next to the Y.Doc logs. `startCollabServer` without a
    `blobStorage` option keeps blobs in memory, so pass a durable one (S3, GCS,
    filesystem) when you [embed it](#programmatic-embedding).

### Viewer (build environment)

| Variable | Example | Purpose |
| --- | --- | --- |
| `VITE_COLLAB_ENABLED` | `true` | Show the Share button + collab UI. |
| `VITE_COLLAB_SERVER_URL` | `wss://collab.example.com` | Server websocket URL. Omit for local-only (single-browser) mode. |

## Access control

By default (no `COLLAB_TOKEN_SECRET`) the server accepts **anonymous** connections
as *editor* — fine for a laptop or a trusted network, not for the public internet.

Set `COLLAB_TOKEN_SECRET` to switch on **signed room tokens**:

- Every websocket join must present a valid signed token (HS256 JWT carrying the
  room id, role, expiry, and a `jti`). Roles are tamper-proof.
- **First-touch creator → admin:** the first token minted for a brand-new room
  makes its requester admin (room creation). Afterwards, only an admin token for
  that room may mint further links — so a link holder can't escalate.
- **Revoke** (`POST /collab/revoke`, admin-only) adds a link's `jti` to a
  deny-list; future joins with it are refused.
- **Kick** (`POST /collab/kick`, admin-only) force-disconnects a peer by its
  awareness client id and revokes its token so it can't reconnect.
- **Unused claims are returned:** a room's first-touch claim stays *pending*
  until the room's first join. If creating the room fails before that (the
  Share dialog could not prepare the model, or the join failed), the client
  hands the claim back with `POST /collab/release` (body `{ roomId }`, bearer:
  an admin token minted for that claim). That frees its slot in
  `COLLAB_MAX_CLAIMED_ROOMS` and revokes every token minted for the claim. A
  pending claim nobody releases (a closed tab, an older viewer) expires once
  all of its tokens have expired. A room that was joined, or has data on disk,
  is never released or expired: the release answers `409`. A pending claim
  can mint at most 4 tokens, each paying the per-IP mint budget. A release
  that would take the deny-list past 1024 live entries answers `503`, and the
  claim then expires on its own.

The CLI server enables pending claims. When embedding `createAccessControl`
yourself, pass `claimsPendingUntilJoin: true` only if the server authenticates
joins with `accessControl.serverOptions.authenticate`, as is or wrapped by a
function that calls it: a join through that function is what confirms a room.
With your own `authenticate` (or custom persistence that the data-dir check
cannot see), leave the option off. Every claim is then permanent from its first
mint, as before, and `POST /collab/release` answers `409`.

Room tokens never authorize the server-wide layer registry. Configure a
separate `COLLAB_REGISTRY_TOKEN` for the standalone server and present it in
the `Authorization: Bearer <token>` header from trusted operator tooling.
An enabled registry without this credential returns `401` and logs
`registry: fs (locked)`. Keep operator credentials out of viewer settings.

Embedded deployments deny registry requests by default. Supply a trusted
`authorizeRegistry` function, pass `'authenticate'` to opt into your custom
WebSocket authenticator's `__layer_registry__` scope, or pass `null` for an
intentionally anonymous registry.

Room tokens are never minted or accepted for the `__layer_registry__` and
`__blobs__` pseudo-rooms. An existing room with either name can no longer be
joined after upgrading.

Supply the same signing secret on each start so existing links keep working.
With the server built and the data directory writable, run

```sh
COLLAB_TOKEN_SECRET="${COLLAB_TOKEN_SECRET:?Set the persistent room signing secret}" \
  COLLAB_DATA_DIR=/var/lib/ifc-collab node packages/collab-server/dist/bin.js
```

Check for `auth: room-token` in the startup log. The viewer's Share dialog
calls `POST /collab/token` to mint links.

### Restarting a signed relay

The CLI saves room claims and revoked token IDs in
`COLLAB_DATA_DIR/access-control.json`. Keep that file with the room logs and
blobs on the persistent volume. Send `SIGTERM` and wait for a clean exit
before replacing the process so it can finish pending writes.

If startup reports `refusing to start open`, check the volume mount and file
permissions. Restore corrupted state from a trusted backup. Deleting the
file loses revocations even though the server marks rooms found on disk
as claimed.

## HTTP routes

| Route | Method | Notes |
| --- | --- | --- |
| `/<roomId>` | WS upgrade | y-websocket sync (room id is the path; `?token=` for auth). |
| `/healthz` | GET | `{ ok, rooms }` (`rooms` only when no metrics token is set or it is presented). |
| `/metrics` | GET | Prometheus text (`collab_rooms`, `collab_room_peers`, `collab_updates_total`, …). `401` without the bearer when `COLLAB_METRICS_TOKEN` is set. |
| `/blobs`, `/blobs/<hash>` | GET / PUT / HEAD / DELETE | Content-addressed geometry blobs. |
| `/collab/token` | POST | Mint a signed token (only when `COLLAB_TOKEN_SECRET` is set). |
| `/collab/revoke` | POST | Admin: invalidate a link by token. |
| `/collab/release` | POST | Admin of a never-joined room: hand its claim back (`409` once joined). |
| `/collab/kick` | POST | Admin: disconnect a peer by client id. |
| `/api/v1/…` | various | Layer registry, only with `COLLAB_LAYER_REGISTRY` (see the package README). |

All HTTP routes send permissive CORS headers (reflecting the request `Origin`)
and answer `OPTIONS` preflights, so the viewer can reach them from a different
origin. Restrict or disable this via the programmatic `cors` option.

## Programmatic embedding

For custom auth policies, durable blob storage, or embedding in an existing HTTP
server, call `startCollabServer` directly:

```ts
import {
  startCollabServer,
  createRoomTokenAuthenticator,
  FilePersistence,
} from '@ifc-lite/collab-server';

const secret = process.env.COLLAB_TOKEN_SECRET!;
const revoked = new Set<string>();

const handle = await startCollabServer({
  port: 1234,
  persistence: new FilePersistence({ dataDir: '/var/lib/ifc-collab' }),
  // Verify signed tokens + consult a revocation deny-list.
  authenticate: createRoomTokenAuthenticator({ secret, isRevoked: (jti) => revoked.has(jti) }),
  // Mint policy (here: only an admin bearer for the same room may mint more links).
  tokenEndpoint: {
    secret,
    isRevoked: (jti) => revoked.has(jti),
    authorize: (req, { bearerClaims }) =>
      bearerClaims?.role === 'admin' && bearerClaims.room === req.roomId ? req.role : null,
  },
  revokeEndpoint: { secret, recordRevocation: (jti) => { revoked.add(jti); } },
  kickEndpoint: { secret },
  // Room tokens never pass the default blob authorizer; supply authorizeBlob
  // (as createAccessControl does) if clients upload blobs.
  // blobStorage: new S3BlobStorage(...),   // durable geometry blobs
  // cors: { origin: ['https://app.example.com'] },
});
```

See `packages/collab-server/src/bin.ts` for the exact reference policy the CLI
uses, and `packages/collab-server/src/server.ts` for every option. Pluggable
persistence backends include `FilePersistence`, `MemoryPersistence`,
`S3Persistence`, and `RedisPersistence`. For production hardening (TLS, JWT
authentication, per-role rate limits, path locks, and JSONL audit logging),
use `startSecureCollabServer` — see
[Testing collaboration](../contributing/collaboration-testing.md#7-run-the-server-with-tls-locks-audit)
for a complete example.

`FilePersistence.loadLogFile(file, requireComplete = false)` reads a log by its
actual file path, without decoding or re-encoding its filename. Like `load(roomId)`,
the default recovers complete frames before an incomplete tail. Pass `true` to
require complete framing: an incomplete frame body or trailing partial header
returns `null`. Blob garbage collection uses this strict mode and aborts on a
nonempty incomplete log, since its unreadable suffix may contain blob references.

## Deploying to production

Collaboration is **two deployables** with different shapes:

| Piece | What it is | Where it goes |
| --- | --- | --- |
| Viewer (`apps/viewer`) | Static Vite SPA | **Vercel** (already at `ifclite.com`) — just add env vars |
| Collab server (`@ifc-lite/collab-server`) | Long-lived, stateful WebSocket relay | A **container host** (Railway / Render / Fly / a VM) — **not** Vercel functions |

!!! warning "The collab server is not a serverless function"
    A room keeps a single authoritative Y.Doc + live WebSocket connections **in
    one process's memory**. Serverless/edge functions are per-request and can't
    guarantee every peer of a room hits the same instance, so the relay needs a
    persistent process — the same way `apps/server` is hosted. Vercel stays the
    perfect home for the viewer; the relay lives next to it on a stateful host.

### 1. Viewer on Vercel

Set two **build-time** environment variables on the Vercel project (Production +
Preview), then redeploy — Vite inlines them at build:

```ini
VITE_COLLAB_ENABLED   = true
VITE_COLLAB_SERVER_URL = wss://collab.ifclite.com
```

The viewer's required cross-origin-isolation headers (`COOP`/`COEP`) are already
set in `vercel.json`. Cross-origin calls from the viewer to the relay's
`/blobs` + `/collab/*` routes work because the relay sends CORS headers.

### 2. Collab server on Railway (mirrors `apps/server`)

The repo ships a reference `packages/collab-server/Dockerfile` and
`railway.toml`. On Railway:

1. New service → deploy from this repo → it picks up `railway.toml`
   (Dockerfile build, `/healthz` healthcheck, single replica).
2. Set service variables:
    - `COLLAB_TOKEN_SECRET` — a strong, **stable** secret (rotating it invalidates
      every live link). Keep it secret.
    - (`PORT` is injected by Railway; the server already reads it.)
3. Attach a **volume mounted at `/data`** (the image sets `COLLAB_DATA_DIR=/data`)
   for durable room persistence.
4. Add the custom domain `collab.ifclite.com` and point a DNS `CNAME` at the
   Railway domain. Railway terminates TLS, so the public URL is `wss://…`.

Render/Fly/a plain VM work identically — run `node packages/collab-server/dist/bin.js`
with the same env, behind TLS.

### Checklist

- [ ] Viewer: `VITE_COLLAB_ENABLED=true` + `VITE_COLLAB_SERVER_URL=wss://collab.ifclite.com`, redeployed.
- [ ] Relay served over `wss://` (TLS) — required, since `ifclite.com` is HTTPS.
- [ ] Strong, stable `COLLAB_TOKEN_SECRET` (never run a public instance anonymous).
- [ ] Durable persistence: `COLLAB_DATA_DIR` on a real volume.
- [ ] **Single replica** (`numReplicas = 1`) unless you add room-affinity routing
      **plus** a shared blob store and a shared revocation deny-list.
- [ ] Geometry blobs: the CLI stores them on disk under `COLLAB_DATA_DIR/blobs`
      (`FsBlobStorage`) — durable as long as `/data` is a real volume. Wire a
      custom `blobStorage` (S3/GCS) via the [programmatic API](#programmatic-embedding)
      if you need object storage instead.
- [ ] Optionally lock CORS down (`cors: { origin: ['https://ifclite.com'] }`).
- [ ] Set `COLLAB_METRICS_TOKEN`, then scrape `/metrics` with it; alert on `collab_rooms` / peer counts.

## See also

- [Real-Time Collaboration](collaboration.md) — the user-facing feature.
- [Testing collaboration](../contributing/collaboration-testing.md) — unit/integration/live test recipes.
- [Architecture: collaboration](../architecture/collaboration.md) — the CRDT-on-IFCX design.
