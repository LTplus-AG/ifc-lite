# `@ifc-lite/collab` demo

Two-tab live 2D board demo of the CRDT runtime + presence overlay. For a 3D Three.js collaboration demo, see [`examples/threejs-collab`](../threejs-collab/README.md). For deploying the sync server, see the [collaboration server guide](../../docs/guide/collab-server.md).

> **Runs inside the ifc-lite monorepo only.** This example depends on
> `@ifc-lite/collab` via `workspace:*` and on the locally built
> `@ifc-lite/collab-server`, so it cannot be copied out and installed on its
> own. Run it from a checkout of this repository.

From the repository root, use the pinned pnpm version. The driver builds the
collaboration packages, starts a sync server and launches Vite. Stop any other
demo using port 1234 first. In a POSIX shell, run

```sh
pnpm install
COLLAB_HOST=127.0.0.1 COLLAB_PORT=1234 pnpm collab:demo
```

Open `http://127.0.0.1:5174` in two browser profiles. If Vite selects a
different port, use that port in both windows. Tabs in one profile share
the user ID stored in `localStorage`.

1. Wait for **connected** in both windows. Click **+ wall** in the first.
   The same wall should appear on both boards in room `demo/board`.
2. Click **undo** and then **redo** in the first window. The wall should
   disappear and return in both. Move the pointer to check peer cursors.
3. Click **capture snapshot**. The history entry is local to that page and
   disappears on reload. The server stores the shared board separately.
4. To try conflict handling, click **force conflict** in both windows in
   quick succession. Each click renames the last wall. A single click on
   an empty board does nothing. If the detector sees competing writes to
   the same wall within its time window, **keep mine** writes a new name
   ending in `-keep-mine`. **Accept theirs** closes the conflict without
   writing another value.

The board disables BroadcastChannel, so edits must pass through the server.
If they do not arrive, check `curl -f http://127.0.0.1:1234/healthz` in a
second terminal. Expect `"ok":true`. The demo sends no room token and expects
an anonymous local server on port 1234. Stop the driver with Ctrl+C.

See the [collaboration testing guide](../../docs/contributing/collaboration-testing.md).
