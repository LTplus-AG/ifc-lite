---
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Bound work on large solid differences, including a case that previously took about nine seconds to refuse. Check overlapping triangle boxes against both planes. For flush faces, count a pair only when clipping produces a constraint in either direction. Collapsed faces still count. This lets diagonal cuts proceed even when their boxes span most of the host. Some cuts can still be slow. A refused cut keeps the host uncut and reports both triangle counts.
