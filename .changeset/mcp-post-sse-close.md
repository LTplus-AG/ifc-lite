---
"@ifc-lite/mcp": patch
---

In sessions of the 2025 MCP protocol generations, HTTP POST requests answered as an event stream (`Accept: text/event-stream`) previously left the response open after writing the final JSON-RPC reply, so clients that read the stream to completion hung and the session could not be reclaimed when idle; disconnecting while a new session was still initializing could leave that session pinned, and an unhandled failure after event-stream headers had been sent appended plain text to the stream. The server now closes the POST stream once its response has been sent (or ends it with a `-32603` JSON-RPC error frame without internal details on an unhandled failure), ends a newly opened session if the client disconnected before headers were sent, keeps active sessions protected until their stream closes without ending draining streams twice on `DELETE` or shutdown, and leaves standalone `GET` event streams open as before.
