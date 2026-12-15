---
"@ifc-lite/collab-server": patch
---

Move three self-contained helpers out of `server.ts`: the CORS policy (`cors.ts`), the keepalive period and its validation (`keepalive.ts`), and the `/metrics` bearer check (`metrics-auth.ts`). `server.ts` re-exports `CorsOptions`, so the package's exports and the server's behaviour are unchanged.
