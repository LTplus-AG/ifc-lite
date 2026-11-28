---
"@ifc-lite/server-client": patch
---

`fetchDataModel`, `fetchSymbolic` and `getMetadata` no longer fail a response that has already arrived because reading its body took longer than 30 s. The 30 s budget now covers only the wait for the response headers; a `fetchDataModel`/`fetchSymbolic` header stall is still retried. Reading the body, including an error response's body, now has its own budget: the client's `timeout` (5 minutes by default), started when the headers arrive. A client configured with a `timeout` shorter than 30 s therefore now ends a body read at that `timeout`, where it used to get whatever remained of the 30 s. An error body that stalls no longer waits without limit: it ends at the `timeout` and is reported by its status. The ignored bodies of `404` and `202` responses are now released.

Why: in the browser the body is read on the main thread. While another model's finalize held that thread for 30 s, a federation slot's 18 MB data model, delivered in 0.5 s, timed out mid-read and the slot failed with "The processed model could not be loaded from the server".
