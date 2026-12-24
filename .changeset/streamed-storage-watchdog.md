---
'@ifc-lite/viewer': patch
---

If the browser storage of a very large streamed model stops answering, the viewer now starts it again once and keeps loading tiles. If that does not help, the model shows an error with Retry in less than a minute. Until now, no more tiles appeared, and the error came only after ten minutes (#14653).
