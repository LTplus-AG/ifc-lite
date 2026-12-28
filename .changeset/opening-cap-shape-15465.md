---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

Flush-cap opening extension now checks each end independently before moving its ring of vertices, preserving hollow cutter inner walls and sloped opening faces instead of shifting or pivoting them.
