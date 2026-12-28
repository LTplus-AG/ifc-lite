---
"@ifc-lite/sandbox": patch
---

Marshal binary `Uint8Array` returns from `bim.export.ifc()` as genuine QuickJS `Uint8Array` instances matching the declared `string | Uint8Array` return type, and decode returned or logged `Uint8Array` values as byte lists. Viewer and sandbox scripts now receive a `Uint8Array` rather than a plain `Array` (`Array.isArray` is `false`; use `Array.from(content, ...)` before mapping bytes to text).
