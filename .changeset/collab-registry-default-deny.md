---
"@ifc-lite/collab-server": minor
---

Require explicit layer-registry authorization. The standalone server accepts a dedicated `COLLAB_REGISTRY_TOKEN` bearer credential; an enabled registry without one denies access. For embedded servers, supply a registry authorizer, opt into your configured WebSocket authenticator with `authorizeRegistry: 'authenticate'`, or set `authorizeRegistry: null` for intentional anonymous access. Direct callers of `handleLayerRegistryRequest` can explicitly allow anonymous access with `authorize: null`. Room tokens for reserved HTTP scopes are refused at signing and verification.
