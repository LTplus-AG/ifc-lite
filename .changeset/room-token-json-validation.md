---
"@ifc-lite/collab-server": patch
---

Reject room tokens with malformed JSON headers or claims. Tokens must declare HS256, and both decoded fields must be JSON objects.
