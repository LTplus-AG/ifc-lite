---
"@ifc-lite/parser": patch
"@ifc-lite/cache": patch
---

Harden `@ifc-lite/parser` against malformed-input crashes, exponential hangs, stack overflows, silent type-index truncation, invalid derived unit scales, and unbounded deflate block expansion.
