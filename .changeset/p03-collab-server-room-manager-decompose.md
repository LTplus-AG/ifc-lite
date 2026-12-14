---
"@ifc-lite/collab-server": patch
---

Decompose `room-manager.ts` below the 400-line ceiling by extracting `Room` into `room.ts` and y-protocol framing helpers into `room-wire.ts`, while keeping all public `@ifc-lite/collab-server` and `@ifc-lite/collab-server/room-manager` exports unchanged.
