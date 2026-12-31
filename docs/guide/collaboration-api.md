# Collaboration Engine API

IFClite supports real-time collaborative BIM editing. The `@ifc-lite/collab` package puts the model in a CRDT (a Yjs document mirroring the IFCX data model), so any number of peers can edit concurrently and converge without a central lock, online or offline. `@ifc-lite/collab-server` is the reference websocket sync server.

The shared document uses IFCX paths and attributes. Convert STEP models through IFCX before seeding a session. A snapshot exports the current entities. For the limits of per-client layers and model metadata, see below.

## Quick Start

Install `@ifc-lite/collab` in a browser project (`npm install @ifc-lite/collab`).
Run this in a module with top-level `await` support. It uses browser storage
and needs neither a model file nor a server.

```typescript
import { createCollabSession, createEntity, getAttribute, hasEntity } from '@ifc-lite/collab';

const session = await createCollabSession({
  roomId: 'tutorial/walls',
  user: { id: 'alex', name: 'Alex', color: '#5b8def' },
  provider: 'indexeddb',
});

try {
  await session.whenSynced;
  const path = 'wall-1';
  const restored = hasEntity(session.doc, path);
  if (!restored) {
    session.transact(() => {
      createEntity(session.doc, path, {
        ifcClass: 'IfcWall',
        attributes: { Name: 'North wall' },
      });
    });
  }
  console.log(restored ? 'Restored' : 'Created', getAttribute(session.doc, path, 'Name'));
  console.log(session.snapshot());
} finally {
  session.dispose();
}
```

On the first run, look for `Created North wall`. Reload the same page in the
same browser profile and expect `Restored North wall`. If it creates the wall
again, check the origin (including the port), room ID and browser storage
settings. IndexedDB uses `dbName` if supplied, otherwise `roomId`. Give
unrelated models separate storage keys. For a disposable Node example, use
`provider: 'memory'` (the default) and expect `Created` on every run.

### Connect a second editor

Start the [sync server](#running-the-sync-server). Serve the page locally over HTTP for this test. Use a fresh
room ID in both browser profiles, give each editor a distinct `user.id` and
set `provider: 'indexeddb+websocket'` and `serverUrl: 'ws://127.0.0.1:1234'`
in the session options.

Run the first editor before opening the second so only one initializes the
wall. The second editor should read `Restored North wall` from the shared
room. For an interactive editor, keep the session open until the editor
closes. Use `session.transact` for local edits, `session.undo()` and
`session.redo()` for local history, and `session.presence.setSelection([path])`
to share a selection. The [demos](#try-it-two-runnable-demos) keep both
sessions open so you can see changes arrive.

- `websocket` connects without a browser database. Both network providers require `serverUrl`. For a protected room, the client sends `token` in the WebSocket URL query string.
- `session.whenSynced` waits for every configured provider's first sync. With both providers, it can stay pending while offline even after IndexedDB has loaded. Keep offline controls independent of that promise and use `session.onStatus` to show connection changes. Disposing a session before sync rejects the promise.
- To start from a file, have one editor call `session.seed(ifcxContent)` in a new room with IFCX text, bytes or a parsed file. Joining editors should load the existing room. The `reset: true` option clears existing state.
- `session.snapshot()` exports the whole entity snapshot. Capture a state vector with `const baseline = session.captureBaseline()`. By default `session.extractUserLayer(baseline)` selects surviving writes by the current Yjs client ID, including those made before the baseline. The delete set does not identify who removed a value.

## Running the Sync Server

For a local test, bind the Node server to loopback. Without a token secret
anyone who can reach the server can edit its rooms.

```sh
COLLAB_HOST=127.0.0.1 COLLAB_PORT=1234 npx @ifc-lite/collab-server
```

Leave it running. In another terminal, `curl -f http://127.0.0.1:1234/healthz`
should return JSON with `"ok":true`. This checks the listener. Verify room
sync separately with the second editor. If the port is busy, use another
`COLLAB_PORT` and update both clients' `serverUrl`. Room files persist under
the server's working directory by default.

Configuration is via environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `COLLAB_PORT` | `1234` | Listen port |
| `COLLAB_HOST` | `0.0.0.0` | Bind address |
| `COLLAB_DATA_DIR` | `./.collab-data` | Room persistence directory |
| `COLLAB_MAX_ROOMS` | `1024` | Maximum loaded rooms |
| `COLLAB_METRICS_TOKEN` | unset | Token protecting the `/metrics` endpoint |
| `COLLAB_TOKEN_SECRET` | unset | Enables signed room links; unset runs the server open (anonymous editor) |

The [Collaboration Server](collab-server.md#configuration) guide lists every variable, including blob GC, idle unload and the layer registry.

The server also exposes `/healthz`, Prometheus `/metrics`, and a content-addressed blob store under `/blobs/`.

For programmatic use, import `startCollabServer(opts)` from `@ifc-lite/collab-server`. Pluggable persistence backends include `FilePersistence`, `MemoryPersistence`, `S3Persistence`, and `RedisPersistence`. For production hardening (TLS, JWT authentication, per-role rate limits, path locks, JSONL audit logging), use `startSecureCollabServer` - see [Testing collab end-to-end](../contributing/collaboration-testing.md#7-run-the-server-with-tls-locks-audit) for a full example.

## Beyond Basic Sync

These ship in `@ifc-lite/collab` today (mention-level; see the package README for details):

- **Branching and history** - `forkSession` forks a session into a branch, `mergeBranch` merges it back (op-based or layer-based strategies), and `buildBranchTree` reconstructs the branch graph from a history sidecar (`MemoryHistorySidecar` or `AutomergeHistorySidecar`, attached with `attachHistorySidecar`)
- **Federation** - `createFederationSession` composes one session per model plus a shared federation document for cross-model relationships
- **End-to-end encryption** - AES-GCM-256 per-room keys: `generateRoomKey` / `deriveRoomKey`, `encryptFrame` / `decryptFrame`, and `createKeyRing` for rotation
- **Privacy/GDPR** - `exportAndLeave` and `redactAuthorMeta`

## Try It: Two Runnable Demos

Run one demo at a time from the repository root after `pnpm install`.
Each command starts its own server on port 1234. Stop any standalone
server first. These commands use POSIX shell syntax.

| Command | Default page | What to try |
|---|---|---|
| `COLLAB_HOST=127.0.0.1 COLLAB_PORT=1234 pnpm collab:demo` | `http://127.0.0.1:5174` | Click **+ wall** in one window and **undo** there. Watch the wall appear and disappear in the other window. |
| `COLLAB_HOST=127.0.0.1 COLLAB_PORT=1234 pnpm collab:demo:3d` | `http://127.0.0.1:5175` | Create a wall, then drag it across the floor in one window and watch it move in the other. |

Use separate browser profiles for distinct identities. For the 3D demo this
also avoids same-browser BroadcastChannel sync when testing the server.

## Conflict Semantics

Concurrent edits converge automatically. Attribute writes resolve last-writer-wins by Lamport clock; the conflict detector then surfaces what happened through `session.onConflict` so the UI can offer keep-mine/accept-theirs. Geometry replacement keeps both candidates for explicit resolution, and delete-versus-edit prompts a restore. The full semantics table is in the [package README](https://github.com/LTplus-AG/ifc-lite/tree/main/packages/collab).

## Testing

For everything from unit suites to latency simulation, curl smoke tests, audit-log inspection, and the determinism harness, see the dedicated guide: [Testing @ifc-lite/collab end-to-end](../contributing/collaboration-testing.md).

## Status

The collab stack is early (0.x). APIs are functional and tested, but expect breaking changes between minor versions.

Model slot records may include an immutable `spatialContext` object. The
collaboration library preserves this consumer-defined metadata through Yjs
updates and persisted room reloads without depending on a geometry or IFC
parser. Old slot records omit it. Consumers must validate the object's schema
and numbers before using it; `snapshotToIfcx` exports entity snapshots and does
not export these slot records.
