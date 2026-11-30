---
"@ifc-lite/bcf-api": minor
"@ifc-lite/bcf": minor
"@ifc-lite/opencde-foundation": minor
---

BCF API 3.0 support. `discoverBcfService` now negotiates the version (3.0 preferred, 2.1 fallback) and returns it as `version`; pass it to `BcfApiClient`. New `negotiateBcfVersion`, and `resolveBcfService`, which resolves an address without credentials and keeps the version discovery negotiated; `resolveBcfServiceBaseUrl` is deprecated in its favour. On 3.0 the client reads `/auth` and `/current-user` from the Foundation API, `getExtensions` returns `users` and `user_id_type` on both versions, and topics map `server_assigned_id` to the new optional `BCFTopic.serverAssignedId`. New `findFoundationApiBaseUrl` and `foundationApiBaseUrlFrom` in `@ifc-lite/opencde-foundation` read the Foundation API base from `/foundation/versions`.
