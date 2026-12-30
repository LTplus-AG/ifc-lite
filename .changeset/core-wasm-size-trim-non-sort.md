---
"@ifc-lite/wasm": patch
---

Reduce core WebAssembly binary size without changing geometry output or public APIs by size-optimizing cold leaf dependencies in the core WASM profile, deduplicating fixed-width exact-integer arithmetic and plane-weld helpers on wasm32, moving cold rational/error/console formatters and JS property setters out of line, omitting no-op wasm32 stderr formatting, and consolidating order-independent internal hash tables onto FxHash.
