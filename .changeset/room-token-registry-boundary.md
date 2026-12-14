---
"@ifc-lite/collab-server": minor
---

Keep room-link tokens scoped to collaboration rooms instead of promoting them
to layer-registry identities. Registry access in room-token deployments now
requires a separately trusted `authorizeRegistry` policy, and the unsafe
`createRoomTokenRegistryAuthorizer` export is removed.

The token mint and `createRoomTokenAuthenticator` (and so
`createAccessControl`) also refuse the reserved `__layer_registry__` and
`__blobs__` pseudo-room names. An existing room with one of those names can no
longer be joined with a room token.
