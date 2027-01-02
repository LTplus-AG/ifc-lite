# IFC-Lite Collaborative 3D Example

Two-tab live 3D editing built on `@ifc-lite/collab` (the CRDT runtime) and
`@ifc-lite/collab-server` (the websocket sync server), rendered with Three.js.
For a minimal 2D board demo without Three.js, see [`examples/collab-demo`](../collab-demo/README.md).
For deploying the sync server, see the [collaboration server guide](../../docs/guide/collab-server.md).

**What it shows:** each entity is a real 3D box on a floor grid. Position, size,
rotation, and color are CRDT attributes - drag a wall in tab A and the same wall
moves in tab B. Peer selections are outlined in each
user's color, and undo/redo is scoped per tab.

> **Runs inside the ifc-lite monorepo only.** This example depends on
> `@ifc-lite/collab` via `workspace:*` and on the locally built
> `@ifc-lite/collab-server`, so it cannot be copied out and installed on its
> own. Run it from a checkout of this repository.

## How it works

- `createCollabSession` from `@ifc-lite/collab` opens a Yjs-backed session and
  connects to the server over a websocket (`ws://<host>:1234`, room
  `demo/three-walls`).
- Entity creates, deletes, and attribute edits go through the collab helpers
  (`createEntity`, `deleteEntity`, `setAttribute`, `iterEntities`, ...), so every
  change is a CRDT operation that merges across tabs.
- Presence and conflict UI are wired via `mountPresenceInViewer` and
  `createConflictUIBridge`; local history uses `MemoryHistorySidecar`.

## Quick start

From the repository root, use the pinned pnpm version. The driver builds the
collaboration packages, starts a sync server and launches Vite. Stop any other
demo using port 1234 first. In a POSIX shell, run

```sh
pnpm install
COLLAB_HOST=127.0.0.1 COLLAB_PORT=1234 pnpm collab:demo:3d
```

Open `http://127.0.0.1:5175` in two browser profiles. If Vite selects a
different port, use that port in both windows. Tabs in one profile share
the user ID stored in `localStorage`.

1. Wait for **connected** in both windows. Click **+ wall** in the first
   window, then drag the box across the grid with the left mouse button.
   Its position should update in the second window.
2. Click the wall in the second window and press the **delete** button.
   It should disappear in both windows. Click **undo** in the second
   window to restore it.

This demo allows BroadcastChannel sync between tabs in the same browser.
Separate profiles help verify the WebSocket connection. If the wall stays
local, check `curl -f http://127.0.0.1:1234/healthz` in a second terminal
and look for `"ok":true`. The demo expects an anonymous server on port
1234 and uses a different room from the 2D board.

Stop the driver with Ctrl+C. If the packages are already built and the
server is running, start only the frontend from the repository root with
`pnpm --filter ifc-lite-collab-3d-demo dev`.

## Key files

| File | Purpose |
|------|---------|
| `src/main.ts` | Three.js scene, collab session, drag-to-edit, presence + conflict UI |

## License

MPL-2.0
