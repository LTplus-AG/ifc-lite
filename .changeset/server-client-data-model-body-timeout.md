---
"@ifc-lite/server-client": patch
---

`fetchDataModel` and `fetchSymbolic` no longer fail a response that has already arrived because reading its body took longer than 30 s. The 30 s budget now covers only the wait for the response headers (a stall there is still retried); reading and decoding the body gets the client's `timeout` (5 minutes by default). In the browser the body is read on the main thread, so while another model's finalize held that thread for 30 s, a federation slot's 18 MB data model, delivered in 0.5 s, timed out mid-read and the slot failed with "The processed model could not be loaded from the server".
