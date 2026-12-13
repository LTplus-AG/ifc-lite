---
"@ifc-lite/oauth-pkce": patch
---

Decompose stored token-set parsing and validation out of `token-manager.ts` into `stored-token-set.ts` and annotate the intentional non-JSON catch in `token-exchange.ts` with `swallow-ok:` (no public API or behavior changes).
