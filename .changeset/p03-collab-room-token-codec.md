---
"@ifc-lite/collab-server": patch
---

Move the room-token HS256 codec (claims, `signRoomToken`, `verifyRoomToken`) out of `room-token.ts` into an internal `room-token-codec.ts`. `room-token.ts` keeps the websocket authenticator, the reserved auth rooms and the HTTP mint route, and re-exports the codec, so the package's exports are unchanged.
