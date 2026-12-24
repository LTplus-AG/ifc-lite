---
'@ifc-lite/viewer': patch
---

If the browser storage of a very large streamed model stops answering, the viewer can now also carry on when the file was opened while another tab was removing its old stored data. Before, that model ended with an error and Retry (#14653).
