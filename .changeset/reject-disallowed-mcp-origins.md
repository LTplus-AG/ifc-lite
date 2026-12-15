---
"@ifc-lite/mcp": patch
---

Reject browser Origins outside the HTTP transport allowlist before authentication, request-body parsing, or session allocation.

Allowlist entries are normalized to the form browsers send (lowercase host, default port dropped), and an entry that is not a bare http(s) origin stops the transport at startup.
