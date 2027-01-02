---
"@ifc-lite/mcp": patch
---

HTTP POST requests answered as an event stream (`Accept: text/event-stream`) previously left the response open after writing the final JSON-RPC reply, so clients that read the stream to completion hung and the session could not be reclaimed when idle. The server now closes the POST stream once its response has been sent, while standalone `GET` event streams stay open as before.
