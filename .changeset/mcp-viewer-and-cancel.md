---
"@ifc-lite/mcp": patch
---

`createMCPServer` now passes the supplied `viewer` to tools. For direct `callTool` calls, a validated call that is already cancelled returns `CANCELLED` without starting the handler, and clash calls check cancellation after the geometry engine has started successfully and before meshing. While a handler is running, explicit tool errors are preserved, other throws return `CANCELLED` only when the caller signal is aborted and the handler throws the signal's own reason or an `AbortError`, and a successful return stays as returned. Protocol clients still receive no reply to a cancelled request.
