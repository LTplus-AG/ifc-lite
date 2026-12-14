---
"@ifc-lite/collab-server": minor
---

Keep room-link tokens scoped to collaboration rooms instead of promoting them
to layer-registry identities. Registry access in room-token deployments now
requires a separately trusted `authorizeRegistry` policy, and the unsafe
`createRoomTokenRegistryAuthorizer` export is removed.
